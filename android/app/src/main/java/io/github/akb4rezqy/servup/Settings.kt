package io.github.akb4rezqy.servup

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.biometric.BiometricManager
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Composable
fun SettingsScreen() {
    val app = LocalApp.current
    Page("Settings") {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(10.dp)) {
            PhoneSection()
            PasswordSection()
            TwoFactorSection()
            AlertSection()
            AiSection()
            Section("Session")
            Panel {
                Fact("Panel", app.api.base.host, mono = true)
                Fact("App version", BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({ app.confirm = Confirm("Sign out?", "You need the admin password to sign in again.", "Sign out", app::signOut) }) { Text("Sign out") }
                    TextButton({ app.open(Screen.Licenses) }) { Text("Licenses") }
                }
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun PhoneSection() {
    val app = LocalApp.current
    val context = LocalContext.current
    var lock by remember { mutableStateOf(app.prefs.appLock) }
    Section("This phone")
    Panel {
        Text("Theme")
        Choice(listOf("system" to "System", "dark" to "Dark", "light" to "Light"), app.theme) {
            app.theme = it
            app.prefs.theme = it
        }
        Toggle("Lock with fingerprint or PIN", "Asks when you open the app, and after a minute away from it.", lock) { on ->
            if (on && BiometricManager.from(context).canAuthenticate(LOCK_METHODS) != BiometricManager.BIOMETRIC_SUCCESS) {
                app.notify("Set up a fingerprint or screen lock in Android's settings first.")
            } else {
                lock = on
                app.prefs.appLock = on
            }
        }
    }
}

@Composable
private fun PasswordSection() {
    val app = LocalApp.current
    val actions = rememberActions()
    var open by remember { mutableStateOf(false) }
    var current by remember { mutableStateOf("") }
    var next by remember { mutableStateOf("") }
    var repeat by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    Section("Password")
    Panel {
        if (!open) {
            Muted("Changing it signs out every other device.")
            OutlinedButton({ open = true }) { Text("Change password") }
            return@Panel
        }
        Field("Current password", current, { current = it }, secret = true)
        Field("New password", next, { next = it }, hint = "At least 10 characters.", secret = true)
        Field("Repeat new password", repeat, { repeat = it }, secret = true)
        error?.let { Notice(it, Tone.Bad) }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button({
                error = when {
                    current.isEmpty() -> "Enter your current password."
                    next.length < 10 -> "New password must be at least 10 characters."
                    next != repeat -> "New passwords do not match."
                    else -> null
                }
                if (error == null) actions.run("password", "Password changed. Other sessions have been signed out.") {
                    try {
                        app.api.post<Map<String, String>, Ok>("auth", "change-password", body = mapOf("currentPassword" to current, "newPassword" to next))
                        open = false
                        current = ""
                        next = ""
                        repeat = ""
                    } catch (e: ApiException) {
                        error = e.readable()
                        throw e
                    }
                }
            }, enabled = actions.busy == null) { Text("Change password") }
            TextButton({ open = false; error = null; current = ""; next = ""; repeat = "" }) { Text("Cancel") }
        }
    }
}

private enum class TwoFactorStep(val submit: String) { Password("Continue"), Scan("Turn on"), Disable("Turn off"), Regenerate("Create new codes") }

@Composable
private fun TwoFactorSection() {
    val app = LocalApp.current
    val context = LocalContext.current
    val actions = rememberActions()
    val loader = rememberLoader("2fa") { app.api.get<TwoFactorStatus>("auth", "2fa") }
    var step by remember { mutableStateOf<TwoFactorStep?>(null) }
    var password by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var setup by remember { mutableStateOf<TwoFactorSetup?>(null) }
    var codes by remember { mutableStateOf<List<String>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    fun move(to: TwoFactorStep?) {
        step = to
        password = ""
        code = ""
        error = null
        if (to != TwoFactorStep.Scan) setup = null
    }

    fun submit(at: TwoFactorStep) = actions.run("2fa") {
        try {
            val both = mapOf("password" to password, "code" to code.trim())
            when (at) {
                TwoFactorStep.Password -> {
                    val result = app.api.post<Map<String, String>, TwoFactorSetup>("auth", "2fa", "setup", body = mapOf("password" to password))
                    move(TwoFactorStep.Scan)
                    setup = result
                    return@run
                }
                TwoFactorStep.Scan -> codes = app.api.post<Map<String, String>, RecoveryCodes>("auth", "2fa", "enable", body = mapOf("code" to code.trim())).recoveryCodes
                TwoFactorStep.Regenerate -> codes = app.api.post<Map<String, String>, RecoveryCodes>("auth", "2fa", "recovery-codes", body = both).recoveryCodes
                TwoFactorStep.Disable -> app.api.post<Map<String, String>, Ok>("auth", "2fa", "disable", body = both)
            }
            move(null)
            loader.load()
        } catch (e: ApiException) {
            error = e.readable()
        }
    }

    Section("Two-factor login")
    Panel {
        val status = loader.data
        val at = step
        when {
            status == null -> if (loader.error != null) Notice(loader.error!!, Tone.Bad) else Muted("Loading…")
            at != null -> {
                setup?.let { shown ->
                    Text("Add Servup to your authenticator app, then enter the code it shows.")
                    OutlinedButton({
                        try {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(shown.uri)))
                        } catch (e: ActivityNotFoundException) {
                            app.notify("No authenticator app found. Copy the key instead.")
                        }
                    }) { Text("Open authenticator app") }
                    SelectionContainer { MonoText(shown.secret, color = MaterialTheme.colorScheme.onSurface) }
                    TextButton({ copyText(context, shown.secret, secret = true); app.notify("Key copied.") }) { Text("Copy key") }
                }
                if (at != TwoFactorStep.Scan) Field("Password", password, { password = it }, secret = true)
                if (at != TwoFactorStep.Password) Field("Code", code, { code = it }, mono = true)
                error?.let { Notice(it, Tone.Bad) }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button({ submit(at) }, enabled = actions.busy == null) { Text(at.submit) }
                    TextButton({ move(null) }) { Text("Cancel") }
                }
            }
            status.enabled -> {
                Badge("On", Tone.Ok)
                Muted("${status.recoveryCodesLeft} recovery codes left")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton({ move(TwoFactorStep.Regenerate) }) { Text("New recovery codes") }
                    TextButton({ move(TwoFactorStep.Disable) }) { Text("Turn off", color = Tone.Bad.color()) }
                }
            }
            else -> {
                Muted("Off. Signing in only needs the password.")
                Button({ move(TwoFactorStep.Password) }) { Text("Turn on") }
            }
        }
    }
    codes?.let { list ->
        AlertDialog(
            // These are shown once, so a stray tap outside must not close them.
            onDismissRequest = { },
            properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false),
            title = { Text("Save your recovery codes") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Each code signs you in once if you lose your authenticator. They are not shown again.")
                    SelectionContainer { MonoText(list.joinToString("\n"), color = MaterialTheme.colorScheme.onSurface) }
                }
            },
            confirmButton = { Button({ codes = null }) { Text("I saved them") } },
            dismissButton = { TextButton({ copyText(context, list.joinToString("\n"), secret = true) }) { Text("Copy") } },
        )
    }
}

@Composable
private fun AlertSection() {
    val app = LocalApp.current
    val loader = rememberLoader("alerts") { app.api.get<AlertSettings>("settings", "alerts") }
    Section("Telegram alerts")
    Panel {
        val saved = loader.data
        if (saved == null) {
            if (loader.error != null) Notice(loader.error!!, Tone.Bad) else Muted("Loading…")
        } else {
            AlertForm(saved, loader)
        }
    }
}

@Composable
private fun AlertForm(saved: AlertSettings, loader: Loader<AlertSettings>) {
    val app = LocalApp.current
    val actions = rememberActions()
    var token by remember { mutableStateOf("") }
    var chat by remember(saved) { mutableStateOf(saved.chatId) }
    var draft by remember(saved) { mutableStateOf(saved) }
    var cpu by remember(saved) { mutableStateOf(saved.cpuThreshold.toInt().toString()) }
    var memory by remember(saved) { mutableStateOf(saved.memoryThreshold.toInt().toString()) }
    var disk by remember(saved) { mutableStateOf(saved.diskThreshold.toInt().toString()) }

    Field("Bot token", token, { token = it }, hint = if (saved.configured) "Saved. Enter a new token to replace it." else "From @BotFather. Stored encrypted.", secret = true)
    Field("Chat ID", chat, { chat = it }, mono = true)
    Toggle("Server goes offline", null, draft.offline) { draft = draft.copy(offline = it) }
    Toggle("High CPU", null, draft.cpuEnabled) { draft = draft.copy(cpuEnabled = it) }
    if (draft.cpuEnabled) Field("CPU limit (%)", cpu, { cpu = it }, number = true)
    Toggle("High memory", null, draft.memoryEnabled) { draft = draft.copy(memoryEnabled = it) }
    if (draft.memoryEnabled) Field("Memory limit (%)", memory, { memory = it }, number = true)
    Toggle("High disk use", null, draft.diskEnabled) { draft = draft.copy(diskEnabled = it) }
    if (draft.diskEnabled) Field("Disk limit (%)", disk, { disk = it }, number = true)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Button({
            val limits = listOf(cpu, memory, disk).map { it.trim().toIntOrNull()?.takeIf { value -> value in 1..100 } }
            if (limits.any { it == null }) app.notify("Limits must be between 1 and 100.") else actions.run("save", "Alerts saved.") {
                loader.set(app.api.put<JsonObject, AlertSettings>("settings", "alerts", body = JsonObject(mapOf(
                    "botToken" to JsonPrimitive(token.trim()), "chatId" to JsonPrimitive(chat.trim()), "offline" to JsonPrimitive(draft.offline),
                    "cpuEnabled" to JsonPrimitive(draft.cpuEnabled), "cpuThreshold" to JsonPrimitive(limits[0]),
                    "memoryEnabled" to JsonPrimitive(draft.memoryEnabled), "memoryThreshold" to JsonPrimitive(limits[1]),
                    "diskEnabled" to JsonPrimitive(draft.diskEnabled), "diskThreshold" to JsonPrimitive(limits[2]),
                ))))
                token = ""
            }
        }, enabled = actions.busy == null) { Text("Save alerts") }
        if (saved.configured) OutlinedButton({ actions.run("test", "Test message sent.") { app.api.post<Ok>("settings", "alerts", "test") } }, enabled = actions.busy == null) { Text("Send test") }
    }
    if (saved.configured) TextButton({
        app.confirm = Confirm("Remove the bot token?", "Alerts stop until you enter a token again.", "Remove") {
            actions.run("token", "Bot token removed.") { loader.set(app.api.delete<AlertSettings>("settings", "alerts", "token")) }
        }
    }) { Text("Remove token", color = Tone.Bad.color()) }
}

private val approvals = listOf(
    Triple("auto-readonly", "Read-only runs automatically", "Checks like df, free and systemctl status run without a tap. Anything that changes state waits for you. Recommended."),
    Triple("always-ask", "Ask for every command", "Every proposed command waits for Approve, including read-only checks."),
    Triple("auto-except-destructive", "Everything except destructive runs automatically", "Warning: service restarts, package installs and file edits run as soon as the model proposes them. Only destructive commands still ask."),
)

@Composable
private fun AiSection() {
    val app = LocalApp.current
    val actions = rememberActions()
    val loader = rememberLoader("ai") { app.api.get<AiSettings>("settings", "ai") }
    Section("AI connections")
    Panel {
        val settings = loader.data
        if (settings == null) {
            if (loader.error != null) Notice(loader.error!!, Tone.Bad) else Muted("Loading…")
            return@Panel
        }
        settings.connections.forEach { connection ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).clickable { app.open(Screen.AiForm(connection)) }) {
                    Text(connection.name)
                    Muted("${parsePanelHost(connection.baseUrl)} · ${connection.models.size} models" + if (connection.hasKey) "" else " · no API key")
                    if (settings.active?.connectionId == connection.id) Muted("In use: ${settings.active.model}")
                }
                Menu("Actions for ${connection.name}", listOf(
                    MenuItem("Edit") { app.open(Screen.AiForm(connection)) },
                    MenuItem("Remove", danger = true) {
                        app.confirm = Confirm("Remove ${connection.name}?", "Its API key and model list are deleted from Servup. Conversations are kept.", "Remove") {
                            actions.run("remove", "${connection.name} removed.") { loader.set(app.api.delete<AiSettings>("settings", "ai", "connections", connection.id)) }
                        }
                    },
                ))
            }
        }
        OutlinedButton({ app.open(Screen.AiForm(null)) }) { Text("Add connection") }
        Section("Command approval")
        approvals.forEach { (value, title, detail) ->
            Row(
                Modifier.fillMaxWidth().selectable(settings.approvalMode == value, enabled = actions.busy == null, role = Role.RadioButton) {
                    actions.run("mode", "Approval mode saved.") {
                        loader.set(app.api.put<Map<String, String>, AiSettings>("settings", "ai", body = mapOf("approvalMode" to value)))
                    }
                }.padding(vertical = 6.dp),
                Arrangement.spacedBy(12.dp),
            ) {
                RadioButton(settings.approvalMode == value, null)
                Column {
                    Text(title)
                    Muted(detail)
                }
            }
        }
    }
}

private fun parsePanelHost(url: String): String = Uri.parse(url).host ?: url

private val providers = listOf("anthropic" to "Claude", "openai" to "OpenAI", "gemini" to "Gemini", "custom" to "Custom")
private val keyHints = mapOf(
    "anthropic" to "From platform.claude.com, API keys.",
    "openai" to "From platform.openai.com, API keys.",
    "gemini" to "From aistudio.google.com, API keys.",
    "custom" to "Leave empty for local endpoints like Ollama.",
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun AiFormScreen(saved: AiConnection?) {
    val app = LocalApp.current
    val actions = rememberActions()
    var provider by remember { mutableStateOf(saved?.provider ?: "anthropic") }
    var baseUrl by remember { mutableStateOf(if (saved?.provider == "custom") saved.baseUrl else "") }
    var key by remember { mutableStateOf("") }
    var name by remember { mutableStateOf(saved?.name ?: "") }
    val models = remember { mutableStateListOf<String>().apply { addAll(saved?.models ?: emptyList()) } }
    var typed by remember { mutableStateOf("") }
    var available by remember { mutableStateOf<List<String>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }

    fun draft(model: String? = null): AiDraft {
        val fallback = if (provider == "custom") parsePanelHost(baseUrl.trim()) else providers.first { it.first == provider }.second
        // Text still in the box counts, so forgetting Add does not lose it.
        val extra = typed.trim().takeIf { it.isNotEmpty() && available == null && it !in models }
        return AiDraft(provider, name.trim().ifEmpty { fallback }, baseUrl.trim(), models + listOfNotNull(extra), key.trim(), saved?.id, model)
    }

    fun act(kind: String, block: suspend () -> Unit) = actions.run(kind) {
        error = null
        try {
            block()
        } catch (e: ApiException) {
            error = e.readable()
        }
    }

    val free = actions.busy == null
    Page(if (saved == null) "Add AI connection" else "Edit ${saved.name}") {
        Form("Save connection", actions.busy == "save", error, {
            act("save") {
                val draft = draft()
                if (saved == null) app.api.post<AiDraft, AiSettings>("settings", "ai", "connections", body = draft)
                else app.api.put<AiDraft, AiSettings>("settings", "ai", "connections", saved.id, body = draft)
                app.back()
                app.notify("${draft.name} saved.")
            }
        }) {
            Section("Provider")
            Choice(providers, provider, enabled = saved == null && free) {
                // Key and models belong to the provider they were entered for.
                provider = it
                key = ""
                models.clear()
                available = null
            }
            if (provider == "custom") Field("Base URL", baseUrl, { baseUrl = it; available = null }, hint = "OpenAI-compatible. Changing the address to another host clears the saved key unless you enter a new one.", placeholder = "https://openrouter.ai/api/v1", mono = true)
            Field("API key", key, { key = it }, hint = (if (saved?.hasKey == true) "Saved. Enter a new key to replace it. " else "") + keyHints[provider] + " Stored encrypted.", secret = true)
            Field("Name", name, { name = it }, placeholder = providers.first { it.first == provider }.second)
            Section("Models") {
                TextButton({ act("load") { available = app.api.post<AiDraft, AiModels>("settings", "ai", "models", body = draft()).models } }, enabled = free) {
                    Text(if (actions.busy == "load") "Loading…" else "Load list")
                }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                models.forEach { model -> InputChip(true, { models.remove(model) }, { Text("$model  ✕") }) }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Field(if (available == null) "Model ID" else "Search models", typed, { typed = it }, mono = true, modifier = Modifier.weight(1f))
                if (available == null) OutlinedButton({
                    val model = typed.trim()
                    if (model.isNotEmpty() && model !in models) models.add(model)
                    typed = ""
                }) { Text("Add") }
            }
            available?.let { list ->
                val matches = list.filter { it.contains(typed.trim(), true) && it !in models }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    matches.take(40).forEach { model -> InputChip(false, { models.add(model) }, { Text(model) }) }
                }
                if (matches.size > 40) Muted("${matches.size - 40} more. Search to narrow the list.")
            }
            OutlinedButton({
                act("test") {
                    val model = draft().models.firstOrNull() ?: throw ApiException(0, "Add a model first.")
                    app.api.post<AiDraft, Ok>("settings", "ai", "test", body = draft(model))
                    app.notify("$model answered.")
                }
            }, enabled = free) { Text(if (actions.busy == "test") "Testing…" else "Test connection") }
        }
    }
}

@Composable
fun LicensesScreen() {
    Page("Licenses") {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Text("Servup uses these open-source libraries, all under the Apache License 2.0:")
            listOf(
                "terminal-emulator and terminal-view" to "Termux, based on Terminal Emulator for Android by Jack Palevich and others",
                "Jetpack Compose, Material 3, AndroidX" to "The Android Open Source Project",
                "Kotlin, kotlinx.coroutines, kotlinx.serialization" to "JetBrains and contributors",
                "OkHttp and Okio" to "Square",
            ).forEach { (name, owner) ->
                Panel {
                    Heading(name)
                    Muted(owner)
                }
            }
            Muted("License text: apache.org/licenses/LICENSE-2.0")
        }
    }
}
