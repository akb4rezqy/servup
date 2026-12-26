package io.github.akb4rezqy.servup

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

private const val MAX_LINES = 2000

/** Reads one of the panel's JSON log sockets into lines. State only changes on the main thread. */
@Stable
class LiveLog(private val app: AppState) {
    enum class State { Idle, Connecting, Live, Closed }

    val lines = mutableStateListOf<String>()
    var state by mutableStateOf(State.Idle)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var stage by mutableStateOf<String?>(null)
        private set
    /** Set by the deploy stream's last frame. */
    var result by mutableStateOf<StreamFrame?>(null)
        private set
    private var partial = ""
    private var socket: WebSocket? = null

    val running get() = state == State.Connecting || state == State.Live

    fun start(path: List<String>, query: Map<String, String?> = emptyMap(), onDone: () -> Unit = {}) {
        stop()
        lines.clear()
        partial = ""
        error = null
        stage = null
        result = null
        state = State.Connecting
        socket = app.api.socket(path, query, object : WebSocketListener() {
            // Late events of a socket that was replaced or stopped are dropped.
            private fun main(webSocket: WebSocket, block: () -> Unit) {
                app.scope.launch { if (socket === webSocket) block() }
            }

            override fun onOpen(webSocket: WebSocket, response: Response) = main(webSocket) { state = State.Live }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val frame = runCatching { json.decodeFromString<StreamFrame>(text) }.getOrNull() ?: return
                main(webSocket) {
                    when (frame.type) {
                        "data", "line" -> append(frame.data)
                        "stage" -> stage = frame.stage
                        "done" -> {
                            stage = null
                            result = frame
                            onDone()
                        }
                        "error" -> error = frame.message ?: "The stream failed."
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                main(webSocket) { finish() }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                // A refused stream explains itself in the response body.
                val detail = if (code == 400 || code == 404) runCatching { response.body?.string()?.trim() }.getOrNull() else null
                if (code == 401) app.api.onUnauthorized()
                main(webSocket) {
                    if (error == null) error = detail?.ifEmpty { null } ?: "The live connection was lost."
                    finish()
                }
            }
        })
    }

    private fun append(chunk: String) {
        val parts = (partial + chunk).split('\n')
        partial = parts.last()
        if (parts.size == 1) return
        lines.addAll(parts.dropLast(1).map { it.trimEnd('\r') })
        if (lines.size > MAX_LINES) lines.removeRange(0, lines.size - MAX_LINES)
    }

    private fun finish() {
        if (partial.isNotEmpty()) lines.add(partial)
        partial = ""
        socket = null
        state = State.Closed
    }

    fun stop() {
        val open = socket ?: return
        socket = null
        open.send("{\"type\":\"stop\"}")
        open.close(1000, null)
        state = State.Closed
    }
}

/** A live log that ends with the screen, so the server is not left tailing for nobody. */
@Composable
fun rememberLiveLog(): LiveLog {
    val app = LocalApp.current
    val log = remember { LiveLog(app) }
    DisposableEffect(log) { onDispose { log.stop() } }
    return log
}

@Composable
fun LogsScreen(id: String) {
    val app = LocalApp.current
    val context = LocalContext.current
    val live = rememberLiveLog()
    var source by rememberSaveable { mutableStateOf("journal") }
    var unit by rememberSaveable { mutableStateOf("nginx.service") }
    var path by rememberSaveable { mutableStateOf("/var/log/syslog") }
    var text by remember { mutableStateOf<List<String>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val actions = rememberActions()

    fun valid(): Boolean {
        error = when {
            source == "journal" && unit.isBlank() -> "Enter a systemd unit, for example nginx.service."
            source == "file" && !path.trim().startsWith("/") -> "Enter an absolute file path, for example /var/log/syslog."
            else -> null
        }
        return error == null
    }

    val lines = text ?: live.lines
    Page("Logs", serverName(id), actions = {
        IconButton({ copyText(context, lines.joinToString("\n")); app.notify("Log copied.") }, enabled = lines.isNotEmpty()) { Icon(Icons.Outlined.ContentCopy, "Copy log") }
    }) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp)) {
                Choice(listOf("journal" to "Journal", "file" to "File"), source, enabled = !live.running) { source = it }
                if (source == "journal") Field("Unit", unit, { unit = it }, mono = true, enabled = !live.running)
                else Field("Path", path, { path = it }, mono = true, enabled = !live.running)
                Row(Modifier.padding(bottom = 8.dp), Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({
                        if (valid()) {
                            live.stop()
                            actions.run("load") {
                                text = try {
                                    val result = if (source == "journal") app.api.get<TextResult>("servers", id, "logs", "journal", query = mapOf("unit" to unit.trim()))
                                    else app.api.get<TextResult>("servers", id, "logs", "file", query = mapOf("path" to path.trim()))
                                    result.text.trimEnd().lines()
                                } catch (e: ApiException) {
                                    error = e.readable()
                                    null
                                }
                            }
                        }
                    }, enabled = actions.busy == null) { Text(if (actions.busy != null) "Loading…" else "Load") }
                    if (live.running) {
                        OutlinedButton(live::stop) { Text("Stop live") }
                    } else {
                        Button({
                            if (valid()) {
                                text = null
                                live.start(listOf("ws", "logs", id), if (source == "journal") mapOf("source" to source, "unit" to unit.trim()) else mapOf("source" to source, "path" to path.trim()))
                            }
                        }) { Text("Follow live") }
                    }
                }
                (error ?: live.error)?.let { Notice(it, Tone.Bad) }
            }
            LogOutput(lines, if (live.running) "Waiting for new lines…" else "Load the last lines, or follow the log live.")
        }
    }
}

/** Read-only text: container logs, app logs, a unit's journal, or an Nginx site file. */
@Composable
fun TextScreen(screen: Screen.TextView) {
    val app = LocalApp.current
    val context = LocalContext.current
    val live = rememberLiveLog()
    val source = screen.source
    val loader = rememberLoader("text:${screen.id}:$source") {
        val base = arrayOf("servers", screen.id)
        when (source) {
            is TextSource.Docker -> app.api.get<TextResult>(*base, "docker", "containers", source.container, "logs")
            is TextSource.App -> app.api.get<TextResult>(*base, "apps", source.appId, "logs")
            is TextSource.Nginx -> app.api.get<TextResult>(*base, "nginx", "site", query = mapOf("path" to source.path))
            is TextSource.Journal -> app.api.get<TextResult>(*base, "logs", "journal", query = mapOf("unit" to source.unit))
            is TextSource.Plain -> TextResult(source.text)
        }
    }
    val stream = when (source) {
        is TextSource.App -> mapOf("source" to "app", "appId" to source.appId)
        is TextSource.Journal -> mapOf("source" to "journal", "unit" to source.unit)
        else -> null
    }
    var watched by remember { mutableStateOf(false) }
    val lines = if (watched) live.lines else remember(loader.data) { loader.data?.text?.trimEnd()?.lines() ?: emptyList() }
    Page(screen.title, serverName(screen.id), actions = {
        if (stream != null) TextButton({
            if (live.running) live.stop() else {
                watched = true
                live.start(listOf("ws", "logs", screen.id), stream)
            }
        }) { Text(if (live.running) "Stop live" else "Follow live") }
        IconButton({ copyText(context, lines.joinToString("\n")); app.notify("Copied.") }, enabled = lines.isNotEmpty()) { Icon(Icons.Outlined.ContentCopy, "Copy") }
        if (source !is TextSource.Plain) IconButton({ live.stop(); watched = false; loader.reload() }) { Icon(Icons.Outlined.Refresh, "Refresh") }
    }) {
        val failure = if (watched) live.error else loader.error
        Column(Modifier.fillMaxSize()) {
            if (failure != null) Box(Modifier.padding(16.dp)) { Notice(failure, Tone.Bad) }
            if (!watched && loader.data == null && loader.error == null) Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
            else LogOutput(lines, if (live.running) "Waiting for new lines…" else "Nothing to show.")
        }
    }
}

@Composable
fun DeployScreen(id: String, target: FleetApp) {
    val live = rememberLiveLog()
    LaunchedEffect(target.id) { live.start(listOf("ws", "apps", id, target.id, "deploy")) }
    Page("Deploy ${target.name}", live.stage?.let { "Stage: $it" } ?: serverName(id)) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), Arrangement.spacedBy(8.dp)) {
                live.result?.let { Notice(it.message ?: "Deploy finished.", if (it.status == "success") Tone.Ok else Tone.Bad) }
                if (live.result == null) live.error?.let { Notice(it, Tone.Bad) }
                Muted("The deploy keeps running on the server if you leave this screen.")
            }
            LogOutput(live.lines, "Waiting for deploy output…")
        }
    }
}
