package io.github.akb4rezqy.servup

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material.icons.outlined.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

val Mono = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp)

enum class Tone { Neutral, Ok, Warn, Bad }

@Composable
fun Tone.color(): Color = when (this) {
    Tone.Neutral -> MaterialTheme.colorScheme.onSurfaceVariant
    Tone.Ok -> LocalTones.current.ok
    Tone.Warn -> LocalTones.current.warn
    Tone.Bad -> LocalTones.current.bad
}

/** A screen with a title bar; the back arrow shows whenever there is somewhere to go back to. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun Page(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    content: @Composable () -> Unit,
) {
    val app = LocalApp.current
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleLarge)
                        if (subtitle != null) Muted(subtitle, maxLines = 1)
                    }
                },
                navigationIcon = {
                    if (app.stack.size > 1) {
                        IconButton(onClick = onBack ?: app::back) { Icon(Icons.AutoMirrored.Outlined.ArrowBack, "Back") }
                    }
                },
                actions = actions,
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { padding ->
        Box(Modifier.fillMaxSize().padding(padding).consumeWindowInsets(padding).imePadding()) { content() }
    }
}

/** The usual page: loads something, pulls to refresh, and says plainly when that fails. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun <T : Any> LoadedList(loader: Loader<T>, header: (@Composable () -> Unit)? = null, content: LazyListScope.(T) -> Unit) {
    PullToRefreshBox(isRefreshing = loader.loading && loader.data != null, onRefresh = loader::reload, modifier = Modifier.fillMaxSize()) {
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (header != null) item(key = "header") { header() }
            val data = loader.data
            val error = loader.error
            if (data == null) {
                item(key = "state") {
                    if (error != null) ErrorState(error, loader::reload)
                    else Box(Modifier.fillMaxWidth().height(240.dp), Alignment.Center) { CircularProgressIndicator() }
                }
            } else {
                if (error != null) item(key = "stale") { Notice("Refresh failed: $error", Tone.Bad) }
                content(data)
            }
        }
    }
}

@Composable
fun ErrorState(message: String, retry: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(vertical = 48.dp, horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("Could not load this", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(6.dp))
        Text(message, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        Spacer(Modifier.height(16.dp))
        OutlinedButton(onClick = retry) { Text("Try again") }
    }
}

@Composable
fun Empty(title: String, text: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 40.dp, horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Spacer(Modifier.height(6.dp))
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}

@Composable
fun Notice(text: String, tone: Tone) {
    Text(
        text,
        Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(tone.color().copy(alpha = 0.12f)).padding(12.dp),
        color = tone.color(),
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
fun Panel(onClick: (() -> Unit)? = null, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
    val border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    val inner: @Composable ColumnScope.() -> Unit = {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp), content = content)
    }
    if (onClick != null) Card(onClick, modifier.fillMaxWidth(), colors = colors, border = border, content = inner)
    else Card(modifier.fillMaxWidth(), colors = colors, border = border, content = inner)
}

@Composable
fun Section(text: String, action: (@Composable () -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        action?.invoke()
    }
}

@Composable
fun Heading(text: String, modifier: Modifier = Modifier) =
    Text(text, modifier, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)

@Composable
fun Muted(text: String, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE) =
    Text(text, modifier, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, maxLines = maxLines, overflow = TextOverflow.Ellipsis)

@Composable
fun MonoText(text: String, modifier: Modifier = Modifier, maxLines: Int = Int.MAX_VALUE, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) =
    Text(text, modifier, color = color, style = Mono, maxLines = maxLines, overflow = TextOverflow.Ellipsis)

@Composable
fun Badge(text: String, tone: Tone) {
    Row(
        Modifier.clip(CircleShape).background(tone.color().copy(alpha = 0.13f)).padding(horizontal = 9.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(6.dp).background(tone.color(), CircleShape))
        Spacer(Modifier.width(6.dp))
        Text(text, color = tone.color(), style = MaterialTheme.typography.labelMedium, maxLines = 1)
    }
}

@Composable
fun Meter(label: String, value: Double, detail: String) {
    val tone = when {
        value >= 90 -> Tone.Bad.color()
        value >= 75 -> Tone.Warn.color()
        else -> LocalTones.current.chart[0]
    }
    Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row {
            Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(percent(value), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
        }
        Box(Modifier.fillMaxWidth().height(6.dp).clip(CircleShape).background(LocalTones.current.track)) {
            Box(Modifier.fillMaxWidth((value / 100).toFloat().coerceIn(0f, 1f)).height(6.dp).clip(CircleShape).background(tone))
        }
        Muted(detail)
    }
}

/** Label on the left, value on the right; long values wrap. */
@Composable
fun Fact(label: String, value: String, mono: Boolean = false) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodyMedium)
        Text(value, Modifier.weight(1f), textAlign = TextAlign.End, style = if (mono) Mono else MaterialTheme.typography.bodyMedium)
    }
}

class MenuItem(val label: String, val danger: Boolean = false, val enabled: Boolean = true, val run: () -> Unit)

@Composable
fun Menu(description: String, items: List<MenuItem>) {
    var open by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { open = true }) { Icon(Icons.Outlined.MoreVert, description) }
        DropdownMenu(open, { open = false }) {
            items.forEach { item ->
                DropdownMenuItem(
                    text = { Text(item.label, color = if (item.danger) MaterialTheme.colorScheme.error else Color.Unspecified) },
                    enabled = item.enabled,
                    onClick = {
                        open = false
                        item.run()
                    },
                )
            }
        }
    }
}

@Composable
fun Field(
    label: String,
    value: String,
    onChange: (String) -> Unit,
    hint: String? = null,
    placeholder: String? = null,
    secret: Boolean = false,
    number: Boolean = false,
    mono: Boolean = false,
    lines: Int = 1,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    onDone: (() -> Unit)? = null,
) {
    var visible by remember { mutableStateOf(false) }
    OutlinedTextField(
        value,
        onChange,
        modifier.fillMaxWidth(),
        enabled = enabled,
        label = { Text(label) },
        placeholder = placeholder?.let { { Text(it) } },
        supportingText = hint?.let { { Text(it) } },
        singleLine = lines == 1,
        minLines = lines,
        maxLines = if (lines == 1) 1 else maxOf(lines, 10),
        textStyle = if (mono) Mono.copy(fontSize = 14.sp, lineHeight = 20.sp) else MaterialTheme.typography.bodyLarge,
        visualTransformation = if (secret && !visible) PasswordVisualTransformation() else VisualTransformation.None,
        trailingIcon = if (secret) {
            {
                IconButton(onClick = { visible = !visible }) {
                    Icon(if (visible) Icons.Outlined.VisibilityOff else Icons.Outlined.Visibility, if (visible) "Hide" else "Show")
                }
            }
        } else null,
        keyboardOptions = KeyboardOptions(
            capitalization = KeyboardCapitalization.None,
            autoCorrectEnabled = if (mono || secret) false else null,
            keyboardType = when {
                secret -> KeyboardType.Password
                number -> KeyboardType.Number
                else -> KeyboardType.Text
            },
            imeAction = if (onDone != null) ImeAction.Done else ImeAction.Default,
        ),
        keyboardActions = KeyboardActions(onDone = { onDone?.invoke() }),
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Choice(options: List<Pair<String, String>>, selected: String, enabled: Boolean = true, onSelect: (String) -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        options.forEach { (value, label) ->
            FilterChip(value == selected, { onSelect(value) }, { Text(label) }, enabled = enabled)
        }
    }
}

@Composable
fun Dropdown(text: String, options: List<Pair<String, String>>, enabled: Boolean = true, modifier: Modifier = Modifier, onSelect: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        OutlinedButton(onClick = { open = true }, enabled = enabled, contentPadding = PaddingValues(start = 14.dp, end = 6.dp)) {
            Text(text, Modifier.weight(1f, fill = false), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Outlined.ArrowDropDown, null)
        }
        DropdownMenu(open, { open = false }) {
            options.forEach { (value, label) ->
                DropdownMenuItem(text = { Text(label) }, onClick = {
                    open = false
                    onSelect(value)
                })
            }
        }
    }
}

@Composable
fun Toggle(title: String, detail: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clickable(enabled, role = Role.Switch) { onChange(!checked) }.padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title)
            if (detail != null) Muted(detail)
        }
        Switch(checked, onChange, enabled = enabled)
    }
}

/** A form: fields in a scrolling column with one main button at the end. */
@Composable
fun Form(submit: String, busy: Boolean, error: String?, onSubmit: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        content()
        if (error != null) Notice(error, Tone.Bad)
        Button(onSubmit, Modifier.fillMaxWidth(), enabled = !busy) { Text(if (busy) "Working…" else submit) }
        Spacer(Modifier.height(24.dp))
    }
}

@Composable
fun ConfirmHost() {
    val app = LocalApp.current
    val request = app.confirm ?: return
    AlertDialog(
        onDismissRequest = { app.confirm = null },
        title = { Text(request.title) },
        text = { Column(Modifier.verticalScroll(rememberScrollState())) { Text(request.body) } },
        confirmButton = {
            Button(
                onClick = {
                    app.confirm = null
                    request.run()
                },
                colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error, contentColor = MaterialTheme.colorScheme.onError),
            ) { Text(request.action) }
        },
        dismissButton = { TextButton({ app.confirm = null }) { Text("Cancel") } },
    )
}

/** Selectable log lines that follow the end until someone scrolls up. */
@Composable
fun LogOutput(lines: List<String>, empty: String, modifier: Modifier = Modifier) {
    val list = rememberLazyListState()
    val atEnd by remember {
        derivedStateOf {
            val info = list.layoutInfo
            (info.visibleItemsInfo.lastOrNull()?.index ?: 0) >= info.totalItemsCount - 2
        }
    }
    var follow by remember { mutableStateOf(true) }
    LaunchedEffect(list.isScrollInProgress) { if (!list.isScrollInProgress) follow = atEnd }
    LaunchedEffect(lines.size, lines.lastOrNull()) {
        if (follow && lines.isNotEmpty()) list.scrollToItem(lines.lastIndex)
    }
    Box(modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainerLowest)) {
        if (lines.isEmpty()) {
            Muted(empty, Modifier.padding(16.dp))
        } else {
            SelectionContainer {
                LazyColumn(Modifier.fillMaxSize(), list, contentPadding = PaddingValues(12.dp)) {
                    items(lines) { MonoText(it, Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.onSurface) }
                }
            }
        }
    }
}

fun copyText(context: Context, text: String, secret: Boolean = false) {
    val clip = ClipData.newPlainText("Servup", text)
    if (secret && Build.VERSION.SDK_INT >= 33) {
        // Keeps the text out of the clipboard preview.
        clip.description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
    }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
}
