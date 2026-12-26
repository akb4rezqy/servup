package io.github.akb4rezqy.servup

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private fun status(app: FleetApp): Pair<String, Tone> = when {
    app.deploying -> "Deploying" to Tone.Warn
    app.status == "running" -> "Running" to Tone.Ok
    app.status == "starting" -> "Starting" to Tone.Warn
    app.status == "failed" -> "Failed" to Tone.Bad
    app.status == "stopped" -> "Stopped" to Tone.Neutral
    app.status == "not-deployed" -> "Not deployed" to Tone.Neutral
    else -> "Unknown" to Tone.Neutral
}

@Composable
fun AppsScreen(id: String) {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("apps:$id") { app.api.get<AppList>("servers", id, "apps") }

    fun send(target: FleetApp, name: String) = actions.run(target.id, "$name sent to ${target.name}.") {
        app.api.post<Map<String, String>, Ok>("servers", id, "apps", target.id, "action", body = mapOf("action" to name))
        loader.load()
    }

    fun deploy(target: FleetApp) = actions.run(target.id) {
        app.api.post<Ok>("servers", id, "apps", target.id, "deploy")
        app.open(Screen.Deploy(id, target))
    }

    Page("Apps", serverName(id), actions = { IconButton({ app.open(Screen.AppForm(id, null)) }) { Icon(Icons.Outlined.Add, "New app") } }) {
        LoadedList(loader) { list ->
            list.statusError?.let { item { Notice("Live status unavailable: $it", Tone.Bad) } }
            if (list.apps.isEmpty()) item { Empty("No apps yet", "Define an app from a git repository, an existing folder, or a Docker Compose file, then deploy it from here.") }
            items(list.apps, key = { it.id }) { target ->
                val free = actions.busy == null
                val (label, tone) = status(target)
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f), Arrangement.spacedBy(4.dp)) {
                            Heading(target.name)
                            Badge(label, tone)
                        }
                        Menu("Actions for ${target.name}", listOfNotNull(
                            MenuItem("Start", enabled = free) { send(target, "start") },
                            MenuItem("Restart", enabled = free) { send(target, "restart") },
                            MenuItem("Stop", enabled = free) {
                                app.confirm = Confirm("Stop ${target.name}?", "The app goes offline until you start it again.", "Stop app") { send(target, "stop") }
                            },
                            MenuItem("Edit") { app.open(Screen.AppForm(id, target)) },
                            target.rollbackCommit?.takeIf { target.sourceType == "git" }?.let { commit ->
                                MenuItem("Roll back", danger = true, enabled = free) {
                                    app.confirm = Confirm("Roll back ${target.name}?", "This runs git reset --hard to commit ${commit.take(12)} in ${target.directory}, rebuilds, and restarts the app. Local changes on the server will be lost.", "Roll back") {
                                        actions.run(target.id) {
                                            app.api.post<JsonObject, Ok>("servers", id, "apps", target.id, "rollback", body = JsonObject(mapOf("confirm" to JsonPrimitive(true))))
                                            app.open(Screen.Deploy(id, target))
                                        }
                                    }
                                }
                            },
                            MenuItem("Delete", danger = true, enabled = free) {
                                val body = if (target.sourceType == "compose") "This stops the compose stack (docker compose down, volumes kept), removes the env file Servup wrote, and deletes the definition. The compose file and app directory stay on the server."
                                else "This stops and removes the systemd unit ${target.unit}, removes the env file Servup wrote, and deletes the definition. The app directory stays on the server."
                                app.confirm = Confirm("Delete ${target.name}?", body, "Delete app") {
                                    actions.run(target.id) {
                                        val result = app.api.delete<AppSaved>("servers", id, "apps", target.id)
                                        app.notify(result.warning ?: "${target.name} deleted. Its directory was kept on the server.")
                                        loader.load()
                                    }
                                }
                            },
                        ))
                    }
                    MonoText(listOfNotNull(target.slug, target.sourceType, target.port?.let { ":$it" }, target.domain).joinToString(" · "))
                    Muted(when (target.sourceType) {
                        "git" -> "${target.repoUrl} (${target.branch}) → ${target.directory}"
                        "compose" -> target.composeFile ?: ""
                        else -> target.directory
                    })
                    val last = target.deploys.firstOrNull()
                    if (last != null) {
                        Text(
                            "Last ${last.kind} ${dateTime(last.at)}: ${last.status}" + if (last.status == "failed") " during ${last.stage}" else "",
                            color = (if (last.status == "success") Tone.Ok else Tone.Bad).color(),
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (target.deploying) Button({ app.open(Screen.Deploy(id, target)) }) { Text("Watch") }
                        else Button({ deploy(target) }, enabled = free) { Text("Deploy") }
                        OutlinedButton({ app.open(Screen.TextView("${target.name} logs", id, TextSource.App(target.id))) }) { Text("Logs") }
                        if (last != null && last.logTail.isNotEmpty()) TextButton({ app.open(Screen.TextView("Last ${last.kind}", id, TextSource.Plain(last.logTail))) }) { Text("Last output") }
                    }
                }
            }
        }
    }
}

private class EnvRow(val existing: Boolean, key: String) {
    var key by mutableStateOf(key)
    var value by mutableStateOf("")
}

@Composable
fun AppFormScreen(id: String, target: FleetApp?) {
    val app = LocalApp.current
    val actions = rememberActions()
    var name by remember { mutableStateOf(target?.name ?: "") }
    var slug by remember { mutableStateOf(target?.slug ?: "") }
    var slugTouched by remember { mutableStateOf(target != null) }
    var source by remember { mutableStateOf(target?.sourceType ?: "git") }
    var repo by remember { mutableStateOf(target?.repoUrl ?: "") }
    var branch by remember { mutableStateOf(target?.branch ?: "main") }
    var directory by remember { mutableStateOf(target?.directory ?: "") }
    var compose by remember { mutableStateOf(target?.composeFile ?: "") }
    var build by remember { mutableStateOf(target?.buildCommand ?: "") }
    var start by remember { mutableStateOf(target?.startCommand ?: "") }
    var port by remember { mutableStateOf(target?.port?.toString() ?: "") }
    var domain by remember { mutableStateOf(target?.domain ?: "") }
    var health by remember { mutableStateOf(target?.healthPath ?: "/") }
    var buildMemory by remember { mutableStateOf(target?.buildMemoryMb?.toString() ?: "") }
    var runtimeMemory by remember { mutableStateOf(target?.runtimeMemoryMb?.toString() ?: "") }
    val env = remember { mutableStateListOf<EnvRow>().apply { target?.env?.forEach { add(EnvRow(true, it.key)) } } }
    var error by remember { mutableStateOf<String?>(null) }

    fun save() {
        val rows = env.filter { it.key.isNotBlank() || it.value.isNotEmpty() }
        val numbers = listOf("Port" to port, "Build memory" to buildMemory, "Runtime memory" to runtimeMemory)
        error = when {
            name.isBlank() -> "Name is required."
            rows.any { it.key.isBlank() } -> "Every environment row needs a key."
            else -> numbers.firstOrNull { it.second.isNotBlank() && it.second.trim().toIntOrNull() == null }?.let { "${it.first} must be a whole number." }
        }
        if (error != null) return
        val draft = AppDraft(
            name.trim(), slug.trim(), source, repo.trim(), branch.trim(), directory.trim(), compose.trim(), build.trim(), start.trim(),
            port.trim().toIntOrNull(), domain.trim(), health.trim().ifEmpty { "/" }, buildMemory.trim().toIntOrNull(), runtimeMemory.trim().toIntOrNull(),
            rows.map { EnvValue(it.key.trim(), if (it.existing && it.value.isEmpty()) null else it.value) },
        )
        actions.run("save") {
            try {
                val result = if (target == null) app.api.post<AppDraft, AppSaved>("servers", id, "apps", body = draft)
                else app.api.put<AppDraft, AppSaved>("servers", id, "apps", target.id, body = draft)
                app.back()
                app.notify(result.warning ?: "${draft.name} saved.")
            } catch (e: ApiException) {
                error = e.readable()
            }
        }
    }

    Page(if (target == null) "New app" else "Edit ${target.name}") {
        Form("Save app", actions.busy != null, error, ::save) {
            Field("Name", name, {
                name = it
                if (!slugTouched) slug = slugify(it)
            })
            Field("Slug", slug, { slug = it; slugTouched = true }, hint = if (target != null) "Slug names the systemd unit, so it cannot change." else "Becomes the unit name fleetdeck-app-<slug>.service.", mono = true, enabled = target == null)
            Section("Source")
            Choice(listOf("git" to "Git", "folder" to "Folder", "compose" to "Compose"), source) { source = it }
            if (source == "git") {
                Field("Repository URL", repo, { repo = it }, hint = "Cloned on the server with its own git credentials.", placeholder = "https://github.com/you/app.git", mono = true)
                Field("Branch", branch, { branch = it }, mono = true)
            }
            if (source == "compose") Field("Compose file", compose, { compose = it }, placeholder = "/root/my-app/docker-compose.yml", mono = true)
            else {
                Field("Directory on server", directory, { directory = it }, placeholder = "/root/apps/my-app", mono = true)
                Field("Build command", build, { build = it }, hint = "Optional", placeholder = "npm ci && npm run build", mono = true)
                Field("Start command", start, { start = it }, placeholder = "npm start", mono = true)
            }
            Field("Port", port, { port = it }, hint = "Optional", number = true)
            Field("Domain", domain, { domain = it }, hint = "Optional", mono = true)
            Field("Health path", health, { health = it }, mono = true)
            if (source != "compose") {
                Field("Build memory (MB)", buildMemory, { buildMemory = it }, hint = "Optional limit", number = true)
                Field("Runtime memory (MB)", runtimeMemory, { runtimeMemory = it }, hint = "Optional limit", number = true)
            }
            Section("Environment") { TextButton({ env.add(EnvRow(false, "")) }) { Text("Add variable") } }
            env.forEach { row ->
                Panel {
                    Field("Key", row.key, { row.key = it }, mono = true, enabled = !row.existing)
                    Field("Value", row.value, { row.value = it }, hint = if (row.existing) "Leave empty to keep the stored value." else null, secret = true)
                    TextButton({ env.remove(row) }) { Text("Remove", color = Tone.Bad.color()) }
                }
            }
        }
    }
}
