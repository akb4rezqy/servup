package io.github.akb4rezqy.servup

import android.os.Bundle
import android.os.SystemClock
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Dns
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider

/** Keeps the app's state while Android recreates the activity. */
class AppHolder : ViewModel() {
    var state: AppState? = null
}

const val LOCK_METHODS = BIOMETRIC_WEAK or DEVICE_CREDENTIAL
private const val LOCK_AFTER_MS = 60_000L

class MainActivity : FragmentActivity() {
    private lateinit var app: AppState
    private var leftAt = 0L
    private var prompting = false

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        val holder = ViewModelProvider(this)[AppHolder::class.java]
        app = holder.state ?: Prefs(applicationContext).let { prefs ->
            AppState(Api(prefs), prefs).also {
                holder.state = it
                it.checkSession()
            }
        }
        setContent {
            val dark = when (app.theme) {
                "dark" -> true
                "light" -> false
                else -> isSystemInDarkTheme()
            }
            LaunchedEffect(dark) {
                val clear = android.graphics.Color.TRANSPARENT
                val style = if (dark) SystemBarStyle.dark(clear) else SystemBarStyle.light(clear, clear)
                enableEdgeToEdge(style, style)
            }
            ServupTheme(dark) {
                CompositionLocalProvider(LocalApp provides app) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { Root(::unlock) }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        if (app.prefs.appLock && leftAt > 0 && SystemClock.elapsedRealtime() - leftAt > LOCK_AFTER_MS) app.locked = true
        if (app.locked) unlock()
    }

    override fun onStop() {
        super.onStop()
        if (!isChangingConfigurations) leftAt = SystemClock.elapsedRealtime()
    }

    private fun unlock() {
        if (prompting) return
        // Without a screen lock there is nothing to check against, so the lock cannot hold anyone out.
        if (BiometricManager.from(this).canAuthenticate(LOCK_METHODS) == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED) {
            app.signedOut()
            app.prefs.appLock = false
            app.locked = false
            app.notify("This phone no longer has a screen lock, so you were signed out.")
            return
        }
        prompting = true
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prompting = false
                app.locked = false
            }

            override fun onAuthenticationError(code: Int, message: CharSequence) {
                prompting = false
            }
        })
        prompt.authenticate(
            BiometricPrompt.PromptInfo.Builder()
                .setTitle("Unlock Servup")
                .setAllowedAuthenticators(LOCK_METHODS)
                .build(),
        )
    }
}

@Composable
private fun Root(unlock: () -> Unit) {
    val app = LocalApp.current
    Box(Modifier.fillMaxSize()) {
        when {
            app.locked -> Locked(unlock)
            app.auth == Auth.Checking -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
            app.auth == Auth.Unreachable -> Unreachable()
            app.auth == Auth.SignedOut -> LoginScreen()
            else -> SignedIn()
        }
        SnackbarHost(app.snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding().padding(bottom = 72.dp))
        if (!app.locked) ConfirmHost()
    }
}

@Composable
private fun Locked(unlock: () -> Unit) {
    Column(Modifier.fillMaxSize(), Arrangement.spacedBy(16.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
        Icon(Icons.Outlined.Lock, null)
        Text("Servup is locked", style = MaterialTheme.typography.titleMedium)
        Button(unlock) { Text("Unlock") }
    }
}

@Composable
private fun Unreachable() {
    val app = LocalApp.current
    Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
        ErrorState(app.authError ?: "Could not reach the panel.", app::checkSession)
        TextButton({ app.auth = Auth.SignedOut }) { Text("Change panel address") }
    }
}

@Composable
private fun SignedIn() {
    val app = LocalApp.current
    val screen = app.stack.last()
    val states = rememberSaveableStateHolder()
    // A screen that was closed starts fresh the next time; one further back keeps its place.
    val open = app.stack.map { it.toString() }
    val kept = remember { mutableSetOf<String>() }
    LaunchedEffect(open) {
        (kept - open.toSet()).forEach(states::removeState)
        kept.clear()
        kept.addAll(open)
    }
    BackHandler(enabled = app.stack.size > 1) { app.back() }
    val home = screen == Screen.Fleet || screen == Screen.Activity || screen == Screen.Settings
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        Box(Modifier.weight(1f)) {
            states.SaveableStateProvider(screen.toString()) { ScreenContent(screen) }
        }
        if (home) {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceContainerLow) {
                listOf(
                    Triple(Screen.Fleet, "Servers", Icons.Outlined.Dns),
                    Triple(Screen.Activity, "Activity", Icons.Outlined.History),
                    Triple(Screen.Settings, "Settings", Icons.Outlined.Settings),
                ).forEach { (target, label, icon) ->
                    NavigationBarItem(screen == target, { app.root(target) }, { Icon(icon, null) }, label = { Text(label) })
                }
            }
        }
    }
}

@Composable
private fun ScreenContent(screen: Screen) {
    when (screen) {
        Screen.Fleet -> FleetScreen()
        Screen.Activity -> ActivityScreen()
        Screen.Settings -> SettingsScreen()
        Screen.Licenses -> LicensesScreen()
        is Screen.ServerForm -> ServerFormScreen(screen.server)
        is Screen.ServerHome -> ServerHomeScreen(screen.id)
        is Screen.ServerTab -> when (screen.tab) {
            Tab.Monitoring -> MonitoringScreen(screen.id)
            Tab.Logs -> LogsScreen(screen.id)
            Tab.Copilot -> CopilotScreen(screen.id)
            Tab.Terminal -> TerminalScreen(screen.id)
            Tab.Files -> FilesScreen(screen.id)
            Tab.Apps -> AppsScreen(screen.id)
            Tab.Docker -> DockerScreen(screen.id)
            Tab.Databases -> DatabasesScreen(screen.id)
            Tab.Services -> ServicesScreen(screen.id)
            Tab.Processes -> ProcessesScreen(screen.id)
            Tab.Cron -> CronScreen(screen.id)
            Tab.Disk -> DiskScreen(screen.id)
            Tab.Nginx -> NginxScreen(screen.id)
            Tab.Ports -> PortsScreen(screen.id)
        }
        is Screen.TextView -> TextScreen(screen)
        is Screen.FileEditor -> FileEditorScreen(screen.id, screen.path)
        is Screen.AppForm -> AppFormScreen(screen.id, screen.app)
        is Screen.Deploy -> DeployScreen(screen.id, screen.app)
        is Screen.DbForm -> DbFormScreen(screen.id, screen.connection)
        is Screen.DbBrowser -> DbBrowserScreen(screen.id, screen.connection)
        is Screen.DbTableView -> DbTableScreen(screen.id, screen.connection, screen.database, screen.table)
        is Screen.DbQuery -> DbQueryScreen(screen.id, screen.connection, screen.database)
        is Screen.AiForm -> AiFormScreen(screen.connection)
    }
}
