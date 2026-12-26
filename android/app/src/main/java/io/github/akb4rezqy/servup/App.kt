package io.github.akb4rezqy.servup

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

sealed interface Screen {
    data object Fleet : Screen
    data object Activity : Screen
    data object Settings : Screen
    data class ServerForm(val server: Server?) : Screen
    data class ServerHome(val id: String) : Screen
    data class ServerTab(val id: String, val tab: Tab) : Screen
    data class TextView(val title: String, val id: String, val source: TextSource) : Screen
    data class FileEditor(val id: String, val path: String) : Screen
    data class AppForm(val id: String, val app: FleetApp?) : Screen
    data class Deploy(val id: String, val app: FleetApp) : Screen
    data class DbForm(val id: String, val connection: DbConnection?) : Screen
    data class DbBrowser(val id: String, val connection: DbConnection) : Screen
    data class DbTableView(val id: String, val connection: DbConnection, val database: String?, val table: String) : Screen
    data class DbQuery(val id: String, val connection: DbConnection, val database: String?) : Screen
    data class AiForm(val connection: AiConnection?) : Screen
    data object Licenses : Screen
}

/** Where a read-only text screen gets its text, and its live stream if it has one. */
sealed interface TextSource {
    data class Docker(val container: String) : TextSource
    data class App(val appId: String) : TextSource
    data class Nginx(val path: String) : TextSource
    data class Journal(val unit: String) : TextSource
    data class Plain(val text: String) : TextSource
}

class Confirm(val title: String, val body: String, val action: String, val run: () -> Unit)

enum class Auth { Checking, Unreachable, SignedOut, SignedIn }

@Stable
class AppState(val api: Api, val prefs: Prefs) {
    /** Outlives single screens, so leaving one does not abort a restart halfway. */
    val scope = MainScope()
    val stack = mutableStateListOf<Screen>(Screen.Fleet)
    val snackbar = SnackbarHostState()
    val cache = HashMap<String, Any>()

    var auth by mutableStateOf(Auth.Checking)
    var setupRequired by mutableStateOf(false)
    var authError by mutableStateOf<String?>(null)
    var confirm by mutableStateOf<Confirm?>(null)
    var theme by mutableStateOf(prefs.theme)
    var locked by mutableStateOf(prefs.appLock)

    init {
        api.onUnauthorized = { scope.launch { signedOut() } }
    }

    fun open(screen: Screen) {
        // Two quick taps must not open the same screen twice.
        if (stack.last() != screen) stack.add(screen)
    }

    fun back() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
    }

    fun root(screen: Screen) {
        stack.clear()
        stack.add(screen)
    }

    fun notify(text: String) {
        scope.launch {
            snackbar.currentSnackbarData?.dismiss()
            snackbar.showSnackbar(text, withDismissAction = true)
        }
    }

    fun checkSession() {
        if (prefs.panel.isEmpty()) {
            auth = Auth.SignedOut
            return
        }
        auth = Auth.Checking
        scope.launch {
            try {
                val status = api.get<AuthStatus>("auth", "status")
                setupRequired = status.setupRequired
                auth = if (status.authenticated) Auth.SignedIn else Auth.SignedOut
            } catch (e: Exception) {
                authError = e.readable()
                auth = Auth.Unreachable
            }
        }
    }

    fun signedOut() {
        api.forgetSession()
        cache.clear()
        confirm = null
        root(Screen.Fleet)
        auth = Auth.SignedOut
    }

    fun signOut() {
        scope.launch {
            // Even if the request fails, this phone forgets the session.
            runCatching { api.post<Ok>("auth", "logout") }
            signedOut()
        }
    }
}

val LocalApp = staticCompositionLocalOf<AppState> { error("AppState is missing") }

/** Loads one thing for a screen; keeps showing the last answer while it refreshes or when that fails. */
@Stable
class Loader<T : Any>(private val app: AppState, private val key: String, private val scope: CoroutineScope, private val fetch: suspend () -> T) {
    @Suppress("UNCHECKED_CAST")
    var data by mutableStateOf(app.cache[key] as T?)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    private var job: Job? = null

    fun reload() {
        job?.cancel()
        job = scope.launch { load() }
    }

    fun set(value: T) {
        data = value
        app.cache[key] = value
    }

    suspend fun load() {
        loading = true
        try {
            set(fetch())
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.readable()
        } finally {
            loading = false
        }
    }
}

/** [key] names the answer in the cache; a new key starts a new loader. */
@Composable
fun <T : Any> rememberLoader(key: String, fetch: suspend () -> T): Loader<T> {
    val app = LocalApp.current
    val scope = rememberCoroutineScope()
    val loader = remember(key) { Loader(app, key, scope, fetch) }
    LaunchedEffect(loader) { loader.load() }
    return loader
}

/** Refreshes [loader] while the app is on screen, and not while it sits in the background. */
@Composable
fun Refresh(loader: Loader<*>, everyMs: Long) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(loader) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(everyMs)
                loader.load()
            }
        }
    }
}

/** Runs one action at a time and reports how it went. */
@Stable
class Actions(private val app: AppState) {
    var busy by mutableStateOf<String?>(null)
        private set

    fun run(key: String, done: String? = null, action: suspend () -> Unit) {
        if (busy != null) return
        busy = key
        app.scope.launch {
            try {
                action()
                if (done != null) app.notify(done)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                app.notify(e.readable())
            } finally {
                busy = null
            }
        }
    }
}

@Composable
fun rememberActions(): Actions {
    val app = LocalApp.current
    return remember { Actions(app) }
}
