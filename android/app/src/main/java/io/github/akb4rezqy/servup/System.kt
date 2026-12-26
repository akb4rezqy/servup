package io.github.akb4rezqy.servup

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

private fun action(name: String) = mapOf("action" to name)

@Composable
fun ServicesScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("services:$id") { app.api.get<ServiceList>("servers", id, "services") }
    var filter by rememberSaveable { mutableStateOf("") }

    fun send(unit: SystemdUnit, name: String) = actions.run(unit.unit, "$name sent to ${unit.unit}.") {
        app.api.post<Map<String, String>, Ok>("servers", id, "services", "systemd", unit.unit, "action", body = action(name))
        loader.load()
    }

    Page("Services", serverName(id)) {
        LoadedList(loader, header = { Field("Filter", filter, { filter = it }, placeholder = "name or state") }) { list ->
            val needle = filter.trim()
            val units = list.systemd.filter { needle.isEmpty() || it.unit.contains(needle, true) || it.description.contains(needle, true) || it.active.contains(needle, true) }.distinctBy { it.unit }
            if (list.screen.isNotEmpty()) {
                item { Section("Screen sessions") }
                items(list.screen, key = { "screen:${it.session}" }) { session ->
                    Panel {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(session.name)
                                Muted("${session.session} · ${session.state}")
                            }
                            TextButton({
                                app.confirm = Confirm("Kill screen session ${session.session}?", "The session and every process running inside it will be terminated.", "Kill session") {
                                    actions.run(session.session, "Screen session ${session.session} killed.") {
                                        app.api.post<Ok>("servers", id, "services", "screen", session.session, "kill")
                                        loader.load()
                                    }
                                }
                            }, enabled = actions.busy == null) { Text("Kill", color = Tone.Bad.color()) }
                        }
                    }
                }
            }
            item { Section("Systemd units: ${units.size}") }
            items(units, key = { it.unit }) { unit ->
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                            Text(unit.unit, maxLines = 2)
                            if (unit.description.isNotEmpty()) Muted(unit.description, maxLines = 2)
                            Badge("${unit.active} (${unit.sub})", when (unit.active) {
                                "active" -> Tone.Ok
                                "failed" -> Tone.Bad
                                "activating", "deactivating" -> Tone.Warn
                                else -> Tone.Neutral
                            })
                        }
                        val free = actions.busy == null
                        Menu("Actions for ${unit.unit}", listOf(
                            MenuItem("Start", enabled = free) { send(unit, "start") },
                            MenuItem("Restart", enabled = free) { send(unit, "restart") },
                            MenuItem("Stop", danger = true, enabled = free) {
                                app.confirm = Confirm("Stop ${unit.unit}?", "The service will be stopped on the server. Anything depending on it will go down with it.", "Stop service") { send(unit, "stop") }
                            },
                            MenuItem("Logs") { app.open(Screen.TextView(unit.unit, id, TextSource.Journal(unit.unit))) },
                        ))
                    }
                }
            }
        }
    }
}

@Composable
fun ProcessesScreen(id: String) {
    val app = LocalApp.current
    val loader = rememberLoader("processes:$id") { app.api.get<ProcessList>("servers", id, "processes") }
    Page("Processes", serverName(id)) {
        LoadedList(loader) { list ->
            items(list.processes, key = { it.pid }) { process ->
                Panel {
                    MonoText(process.command, maxLines = 3)
                    Muted("CPU ${percent(process.cpuPercent)} · Memory ${percent(process.memoryPercent)} · ${process.user} · PID ${process.pid}")
                }
            }
        }
    }
}

@Composable
fun PortsScreen(id: String) {
    val app = LocalApp.current
    val loader = rememberLoader("ports:$id") { app.api.get<PortList>("servers", id, "ports") }
    Page("Ports", serverName(id)) {
        LoadedList(loader) { list ->
            items(list.ports) { port ->
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Heading(port.port.toString(), Modifier.weight(1f))
                        Muted("${port.protocol} ${port.state}".trim())
                    }
                    MonoText(port.address)
                    if (port.process.isNotEmpty()) Muted(port.process)
                }
            }
        }
    }
}

@Composable
fun DockerScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("docker:$id") { app.api.get<DockerOverview>("servers", id, "docker") }

    fun send(container: DockerContainer, name: String) = actions.run(container.id, "$name sent to ${container.name}.") {
        app.api.post<Map<String, String>, Ok>("servers", id, "docker", "containers", container.id, "action", body = action(name))
        loader.load()
    }

    Page("Docker", serverName(id)) {
        LoadedList(loader) { docker ->
            if (!docker.available) {
                item { Empty("Docker is not available", docker.reason ?: "Docker was not found on this server.") }
                return@LoadedList
            }
            item { Section("Containers: ${docker.containers.size}" + (docker.version?.let { " · Docker $it" } ?: "")) }
            items(docker.containers, key = { it.id }) { container ->
                val running = container.state == "running"
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                            Heading(container.name)
                            Muted(container.image, maxLines = 1)
                            Badge(container.status.ifEmpty { container.state }, if (running) Tone.Ok else if (container.state == "restarting") Tone.Warn else Tone.Neutral)
                        }
                        val free = actions.busy == null
                        Menu("Actions for ${container.name}", listOf(
                            MenuItem("Start", enabled = free && !running) { send(container, "start") },
                            MenuItem("Restart", enabled = free) { send(container, "restart") },
                            MenuItem("Stop", danger = true, enabled = free && running) {
                                app.confirm = Confirm("Stop ${container.name}?", "The container stops and whatever it serves goes offline until you start it again.", "Stop container") { send(container, "stop") }
                            },
                            MenuItem("Logs") { app.open(Screen.TextView(container.name, id, TextSource.Docker(container.id))) },
                        ))
                    }
                    if (container.ports.isNotEmpty()) MonoText(container.ports, maxLines = 2)
                }
            }
            if (docker.images.isNotEmpty()) item { Section("Images: ${docker.images.size}") }
            items(docker.images) { image ->
                Panel {
                    Text("${image.repository}:${image.tag}")
                    Muted("${image.size} · ${image.createdSince}")
                }
            }
        }
    }
}

@Composable
fun CronScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("cron:$id") { app.api.get<CronList>("servers", id, "cron") }
    var adding by remember { mutableStateOf(false) }
    Page("Cron", serverName(id), actions = { IconButton({ adding = true }) { Icon(Icons.Outlined.Add, "Add cron job") } }) {
        LoadedList(loader) { list ->
            if (list.entries.isEmpty()) item { Empty("No cron jobs", "Scheduled commands on this server show up here.") }
            items(list.entries, key = { it.id }) { entry ->
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                            Heading(entry.schedule)
                            MonoText(entry.command)
                            Muted(listOfNotNull(entry.user, entry.source).joinToString(" · "))
                        }
                        if (entry.editable) TextButton({
                            app.confirm = Confirm("Delete this cron job?", "${entry.schedule} ${entry.command}", "Delete job") {
                                actions.run(entry.id, "Cron job deleted.") { loader.set(app.api.delete<CronList>("servers", id, "cron", entry.id)) }
                            }
                        }, enabled = actions.busy == null) { Text("Delete", color = Tone.Bad.color()) }
                    }
                }
            }
        }
    }
    if (adding) {
        var schedule by remember { mutableStateOf("0 3 * * *") }
        var command by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { adding = false },
            title = { Text("Add cron job") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Field("Schedule", schedule, { schedule = it }, hint = "Minute, hour, day, month, weekday", mono = true)
                    Field("Command", command, { command = it }, mono = true, lines = 2)
                }
            },
            confirmButton = {
                Button({
                    actions.run("add", "Cron job added.") {
                        loader.set(app.api.post<Map<String, String>, CronList>("servers", id, "cron", body = mapOf("schedule" to schedule.trim(), "command" to command.trim())))
                        adding = false
                    }
                }, enabled = actions.busy == null && schedule.isNotBlank() && command.isNotBlank()) { Text("Add job") }
            },
            dismissButton = { TextButton({ adding = false }) { Text("Cancel") } },
        )
    }
}

@Composable
fun NginxScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("nginx:$id") { app.api.get<NginxOverview>("servers", id, "nginx") }
    var output by remember { mutableStateOf<NginxResult?>(null) }
    Page("Nginx", serverName(id)) {
        LoadedList(loader) { nginx ->
            if (!nginx.available) {
                item { Empty("Nginx is not available", nginx.reason ?: "Nginx was not found on this server.") }
                return@LoadedList
            }
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({ actions.run("test") { output = app.api.post<NginxResult>("servers", id, "nginx", "test") } }, enabled = actions.busy == null) { Text("Test config") }
                    OutlinedButton({
                        app.confirm = Confirm("Reload Nginx?", "The configuration is tested first; Nginx then picks up the current files.", "Reload") {
                            actions.run("reload") { output = app.api.post<NginxResult>("servers", id, "nginx", "reload") }
                        }
                    }, enabled = actions.busy == null) { Text("Reload") }
                }
            }
            output?.let { result ->
                item { Notice(result.output.trim().ifEmpty { if (result.ok) "OK" else "Failed" }, if (result.ok) Tone.Ok else Tone.Bad) }
            }
            item { Section("Sites: ${nginx.sites.size}" + (nginx.version?.let { " · $it" } ?: "")) }
            items(nginx.sites, key = { it.id }) { site ->
                Panel({ app.open(Screen.TextView(site.name, id, TextSource.Nginx(site.path))) }) {
                    Heading(site.name)
                    if (site.serverNames.isNotEmpty()) Text(site.serverNames.joinToString(", "))
                    Muted(listOfNotNull(site.listen.joinToString(", ").ifEmpty { null }, site.root).joinToString(" · "))
                    site.error?.let { Notice(it, Tone.Bad) }
                }
            }
        }
    }
}

@Composable
fun DiskScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("disk:$id") { app.api.get<DiskReport>("servers", id, "disk") }
    var folders by remember { mutableStateOf<List<FolderSize>?>(null) }
    val running = loader.data?.job?.state == "running"
    // Follow the cleanup; a lost request is simply asked again.
    LaunchedEffect(running) {
        while (running) {
            delay(2_000)
            val job = runCatching { app.api.get<DiskJobResult>("servers", id, "disk", "job") }.getOrNull() ?: continue
            if (job.job?.state != "running") {
                loader.data?.let { loader.set(it.copy(job = job.job)) }
                loader.reload()
                break
            }
        }
    }
    Page("Disk", serverName(id)) {
        LoadedList(loader) { report ->
            report.job?.let { job ->
                item {
                    when (job.state) {
                        "running" -> Notice("Cleaning ${job.label}…", Tone.Warn)
                        "done" -> Notice("${job.label} cleaned. ${bytes(job.freedBytes ?: 0.0)} freed.", Tone.Ok)
                        else -> Notice("${job.label} could not be cleaned: ${job.error ?: "unknown error"}", Tone.Bad)
                    }
                }
            }
            item {
                Panel {
                    report.filesystems.forEach { Meter(it.mount, percentOf(it.usedBytes, it.usedBytes + it.freeBytes), "${bytes(it.freeBytes)} free of ${bytes(it.totalBytes)}") }
                }
            }
            item { Section("Can be cleaned") }
            if (report.items.isEmpty()) item { Muted("Nothing worth cleaning was found.") }
            items(report.items, key = { it.id }) { item ->
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Heading(item.label)
                            Muted(bytes(item.bytes))
                        }
                        OutlinedButton({
                            app.confirm = Confirm("Clean ${item.label}?", "${item.description}\n\nThis runs on the server:\n${item.command}", "Clean") {
                                actions.run(item.id) {
                                    val started = app.api.post<DiskClean, DiskJobResult>("servers", id, "disk", "clean", body = DiskClean(item.id, item.packages))
                                    loader.data?.let { loader.set(it.copy(job = started.job)) }
                                }
                            }
                        }, enabled = !running && actions.busy == null) { Text("Clean") }
                    }
                    Text(item.description)
                }
            }
            item {
                Section("Largest folders") {
                    TextButton({ actions.run("folders") { folders = app.api.get<FolderSizes>("servers", id, "disk", "largest").folders } }, enabled = actions.busy == null) {
                        Text(if (actions.busy == "folders") "Measuring…" else "Measure")
                    }
                }
            }
            folders?.let { list ->
                item { Panel { list.forEach { Fact(it.path, bytes(it.bytes), mono = true) } } }
            }
        }
    }
}

@Composable
fun ActivityScreen() {
    val app = LocalApp.current
    val loader = rememberLoader("audit") { app.api.get<AuditList>("audit") }
    Page("Activity") {
        LoadedList(loader) { audit ->
            if (audit.entries.isEmpty()) item { Empty("Nothing yet", "Sign-ins and changes made through Servup are listed here.") }
            items(audit.entries, key = { it.id }) { entry ->
                Panel {
                    Text(entry.detail)
                    Muted("${entry.action} · ${dateTime(entry.at)}")
                }
            }
        }
    }
}
