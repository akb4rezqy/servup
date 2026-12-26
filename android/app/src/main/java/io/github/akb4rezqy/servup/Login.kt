package io.github.akb4rezqy.servup

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
fun LoginScreen() {
    val app = LocalApp.current
    val scope = rememberCoroutineScope()
    var panel by remember { mutableStateOf(app.prefs.panel) }
    var password by remember { mutableStateOf("") }
    var repeat by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    // Set once the password was accepted and only the second factor is missing.
    var codeStep by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    fun submit() {
        val url = parsePanel(panel)
        error = when {
            url == null -> "Enter the panel's https:// address. http:// only works with a local IP address."
            password.isEmpty() -> "Enter a password."
            app.setupRequired && password != repeat -> "Passwords do not match."
            codeStep && code.isBlank() -> "Enter a code."
            else -> null
        }
        if (error != null || busy || url == null) return
        busy = true
        scope.launch {
            try {
                val moved = url != app.api.base
                app.api.usePanel(url)
                if (moved) {
                    app.setupRequired = app.api.get<AuthStatus>("auth", "status").setupRequired
                    if (app.setupRequired && repeat != password) {
                        error = "This panel has no password yet. Repeat the new password to set it."
                        return@launch
                    }
                }
                if (app.setupRequired) {
                    app.api.post<Map<String, String>, Ok>("auth", "setup", body = mapOf("password" to password))
                } else {
                    val body = if (codeStep) mapOf("password" to password, "code" to code.trim()) else mapOf("password" to password)
                    if (app.api.post<Map<String, String>, LoginResult>("auth", "login", body = body).twoFactorRequired) {
                        codeStep = true
                        return@launch
                    }
                }
                if (!app.api.keepsSession) {
                    error = "This panel only allows sign-in over https://. To use http://, start it without COOKIE_SECURE."
                    return@launch
                }
                app.auth = Auth.SignedIn
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e.readable()
            } finally {
                busy = false
            }
        }
    }

    BackHandler(enabled = codeStep) {
        codeStep = false
        code = ""
        error = null
    }
    Column(
        Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
        Arrangement.spacedBy(14.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), Arrangement.spacedBy(14.dp)) {
            Icon(painterResource(R.drawable.ic_logo), null, Modifier.size(32.dp), tint = MaterialTheme.colorScheme.onSurface)
            Text(
                if (app.setupRequired) "Set the admin password" else if (codeStep) "Enter your code" else "Sign in to Servup",
                style = MaterialTheme.typography.headlineSmall,
            )
            Text(
                when {
                    app.setupRequired -> "This password guards the panel and every stored server credential. There is no recovery flow, so keep it somewhere safe."
                    codeStep -> "Open your authenticator app and enter the 6-digit code. A recovery code works too."
                    else -> "Enter the address of your panel and its admin password."
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (codeStep) {
                Field("Code", code, { code = it }, mono = true, onDone = ::submit)
            } else {
                Field("Panel address", panel, { panel = it }, placeholder = "https://panel.example.com", mono = true)
                if (parsePanel(panel)?.isHttps == false) {
                    Notice("Not encrypted. Others on this network could read your password. Only use this on a network you trust.", Tone.Warn)
                }
                Field("Password", password, { password = it }, secret = true, onDone = if (app.setupRequired) null else ::submit)
                if (app.setupRequired) Field("Repeat password", repeat, { repeat = it }, secret = true, onDone = ::submit)
            }
            error?.let { Notice(it, Tone.Bad) }
            Button(::submit, Modifier.fillMaxWidth(), enabled = !busy) {
                Text(if (busy) "Checking…" else if (app.setupRequired) "Set password" else if (codeStep) "Verify" else "Sign in")
            }
            if (codeStep) TextButton({ codeStep = false; code = ""; error = null }) { Text("Back") }
        }
    }
}
