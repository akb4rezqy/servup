package io.github.akb4rezqy.servup

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Article
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Apps
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Cable
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Layers
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.ShowChart
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material.icons.outlined.Save
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.unit.dp

enum class Tab(val label: String, val group: String, val icon: ImageVector) {
    Monitoring("Monitoring", "Observe", Icons.Outlined.ShowChart),
    Logs("Logs", "Observe", Icons.AutoMirrored.Outlined.Article),
    Copilot("Copilot", "Observe", Icons.Outlined.AutoAwesome),
    Terminal("Terminal", "Access", Icons.Outlined.Terminal),
    Files("Files", "Access", Icons.Outlined.Folder),
    Apps("Apps", "Workloads", Icons.Outlined.Apps),
    Docker("Docker", "Workloads", Icons.Outlined.Inventory2),
    Databases("Databases", "Workloads", Icons.Outlined.Storage),
    Services("Services", "System", Icons.Outlined.Layers),
    Processes("Processes", "System", Icons.Outlined.Memory),
    Cron("Cron", "System", Icons.Outlined.Schedule),
    Disk("Disk", "System", Icons.Outlined.Save),
    Nginx("Nginx", "Network", Icons.Outlined.Language),
    Ports("Ports", "Network", Icons.Outlined.Cable),
}

/** The server's name for title bars, from whatever was loaded last. */
@Composable
fun serverName(id: String): String {
    val app = LocalApp.current
    val entry = app.cache["server:$id"] as? FleetEntry
        ?: (app.cache["fleet"] as? Fleet)?.servers?.firstOrNull { it.server.id == id }
    return entry?.server?.name ?: "Server"
}

@Composable
fun FleetScreen() {
    val app = LocalApp.current
    val loader = rememberLoader("fleet") { app.api.get<Fleet>("fleet") }
    Refresh(loader, 30_000)
    Page("Servers", actions = {
        IconButton({ app.open(Screen.ServerForm(null)) }) { Icon(Icons.Outlined.Add, "Add server") }
    }) {
        LoadedList(loader) { fleet ->
            if (fleet.servers.isEmpty()) item { Empty("No servers yet", "Add a server with its SSH login to start managing it from here.") }
            items(fleet.servers, key = { it.server.id }) { entry -> ServerCard(entry) { app.open(Screen.ServerHome(entry.server.id)) } }
        }
    }
}

@Composable
private fun ServerCard(entry: FleetEntry, onClick: () -> Unit) {
    val online = entry.status == "online"
    Panel(onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Heading(entry.server.name)
                MonoText("${entry.server.username}@${entry.server.host}", maxLines = 1)
            }
            Badge(if (online) "Online" else "Offline", if (online) Tone.Ok else Tone.Bad)
        }
        val metrics = entry.metrics
        if (metrics != null) {
            Row(Modifier.fillMaxWidth().padding(top = 4.dp), Arrangement.spacedBy(16.dp)) {
                Stat("CPU", percent(metrics.cpuPercent), Modifier.weight(1f))
                Stat("Memory", percent(percentOf(metrics.memoryUsedBytes, metrics.memoryTotalBytes)), Modifier.weight(1f))
                Stat("Disk", percent(percentOf(metrics.diskUsedBytes, metrics.diskTotalBytes)), Modifier.weight(1f))
            }
            if (entry.cpuSparkline.count { it != null } > 1) Sparkline(entry.cpuSparkline)
        } else if (entry.error != null) {
            Text(entry.error, color = LocalTones.current.bad, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun Stat(label: String, value: String, modifier: Modifier) {
    Column(modifier) {
        Muted(label)
        Text(value, style = MaterialTheme.typography.titleMedium)
    }
}

/** Recent CPU on a fixed 0 to 100 scale; missing samples leave a gap. */
@Composable
private fun Sparkline(values: List<Double?>) {
    val color = LocalTones.current.chart[0]
    Canvas(Modifier.fillMaxWidth().height(28.dp)) {
        val path = Path()
        var drawing = false
        values.forEachIndexed { index, value ->
            if (value == null) {
                drawing = false
                return@forEachIndexed
            }
            val point = Offset(size.width * index / (values.size - 1), size.height * (1 - (value / 100).toFloat().coerceIn(0f, 1f)))
            if (drawing) path.lineTo(point.x, point.y) else path.moveTo(point.x, point.y)
            drawing = true
        }
        drawPath(path, color, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

@Composable
fun ServerHomeScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("server:$id") { app.api.get<FleetEntry>("servers", id, "overview") }
    Refresh(loader, 15_000)
    val server = loader.data?.server ?: (app.cache["fleet"] as? Fleet)?.servers?.firstOrNull { it.server.id == id }?.server
    Page(serverName(id), server?.host, actions = {
        if (server != null) {
            Menu("Server actions", listOf(
                MenuItem("Test connection") {
                    actions.run("test") {
                        val result = app.api.post<Map<String, String>, TestResult>("servers", "test", body = mapOf("id" to id))
                        app.notify("Connection OK in ${result.latencyMs} ms.")
                    }
                },
                MenuItem("Edit") { app.open(Screen.ServerForm(server)) },
                MenuItem("Delete", danger = true) {
                    app.confirm = Confirm("Delete ${server.name}?", "The server and its stored SSH credential are removed from Servup. Nothing changes on the server itself.", "Delete server") {
                        actions.run("delete", "${server.name} deleted.") {
                            app.api.delete<Ok>("servers", id)
                            app.cache.remove("server:$id")
                            app.root(Screen.Fleet)
                        }
                    }
                },
            ))
        }
    }) {
        LoadedList(loader) { entry ->
            val metrics = entry.metrics
            item {
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Heading(metrics?.hostname?.ifEmpty { null } ?: entry.server.name, Modifier.weight(1f))
                        Badge(if (entry.status == "online") "Online" else "Offline", if (entry.status == "online") Tone.Ok else Tone.Bad)
                    }
                    if (metrics == null) {
                        Notice(entry.error ?: "The server did not answer.", Tone.Bad)
                    } else {
                        Muted("${metrics.os} · up ${uptime(metrics.uptimeSeconds)}")
                        Meter("CPU", metrics.cpuPercent, "Load ${metrics.load.joinToString(" ") { "%.2f".format(java.util.Locale.US, it) }} · ${metrics.cpuCount} cores")
                        Meter("Memory", percentOf(metrics.memoryUsedBytes, metrics.memoryTotalBytes), "${bytes(metrics.memoryUsedBytes)} of ${bytes(metrics.memoryTotalBytes)}")
                        Meter("Disk", percentOf(metrics.diskUsedBytes, metrics.diskTotalBytes), "${bytes(metrics.diskUsedBytes)} of ${bytes(metrics.diskTotalBytes)}")
                    }
                }
            }
            Tab.entries.groupBy { it.group }.forEach { (group, tabs) ->
                item(key = group) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Section(group)
                        Panel {
                            tabs.forEach { tab ->
                                Row(
                                    Modifier.fillMaxWidth().clickable { app.open(Screen.ServerTab(id, tab)) }.padding(vertical = 11.dp),
                                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(tab.icon, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text(tab.label)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ServerFormScreen(server: Server?) {
    val app = LocalApp.current
    val actions = rememberActions()
    var name by remember { mutableStateOf(server?.name ?: "") }
    var host by remember { mutableStateOf(server?.host ?: "") }
    var port by remember { mutableStateOf((server?.port ?: 22).toString()) }
    var username by remember { mutableStateOf(server?.username ?: "root") }
    var authType by remember { mutableStateOf(server?.authType ?: "key") }
    var credential by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }

    fun draft(): ServerDraft? {
        val number = port.toIntOrNull()
        error = when {
            name.isBlank() -> "Name is required."
            host.isBlank() -> "Host is required."
            number == null || number !in 1..65535 -> "Port must be a number between 1 and 65535."
            username.isBlank() -> "Username is required."
            server == null && credential.isBlank() -> "Credential is required."
            else -> null
        }
        if (error != null || number == null) return null
        return ServerDraft(name.trim(), host.trim(), number, username.trim(), authType, credential, server?.id)
    }

    fun act(key: String, block: suspend (ServerDraft) -> Unit) {
        val draft = draft() ?: return
        actions.run(key) {
            try {
                block(draft)
            } catch (e: ApiException) {
                error = e.readable()
            }
        }
    }

    Page(if (server == null) "Add server" else "Edit ${server.name}") {
        Form("Save server", actions.busy == "save", error, {
            act("save") { draft ->
                if (server == null) app.api.post<ServerDraft, Ok>("servers", body = draft)
                else app.api.put<ServerDraft, Ok>("servers", server.id, body = draft)
                app.back()
                app.notify("${draft.name} saved.")
            }
        }) {
            Field("Name", name, { name = it }, placeholder = "Production")
            Field("Host", host, { host = it }, mono = true, placeholder = "203.0.113.10")
            Field("Port", port, { port = it }, number = true)
            Field("Username", username, { username = it }, mono = true)
            Section("Authentication")
            Choice(listOf("key" to "SSH key", "password" to "Password"), authType) {
                authType = it
                credential = ""
            }
            val kept = if (server?.hasCredential == true) "Leave empty to keep the stored one." else "Stored encrypted on the panel."
            if (authType == "key") Field("Private key", credential, { credential = it }, hint = kept, mono = true, lines = 5)
            else Field("Password", credential, { credential = it }, hint = kept, secret = true)
            OutlinedButton({
                act("test") { draft ->
                    val result = app.api.post<ServerDraft, TestResult>("servers", "test", body = draft)
                    app.notify("Connection OK in ${result.latencyMs} ms.")
                }
            }, enabled = actions.busy == null) { Text(if (actions.busy == "test") "Testing…" else "Test connection") }
        }
    }
}
