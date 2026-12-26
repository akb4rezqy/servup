package io.github.akb4rezqy.servup

import android.annotation.SuppressLint
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Typeface
import android.text.InputType
import android.util.TypedValue
import android.view.GestureDetector
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.OverScroller
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.termux.terminal.KeyHandler
import com.termux.terminal.TerminalEmulator
import com.termux.terminal.TerminalOutput
import com.termux.terminal.TerminalSession
import com.termux.terminal.TerminalSessionClient
import com.termux.terminal.TextStyle
import com.termux.view.TerminalRenderer
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/** The emulator only calls back for logging here; there is no local shell session. */
private object QuietClient : TerminalSessionClient {
    override fun onTextChanged(changedSession: TerminalSession?) = Unit
    override fun onTitleChanged(changedSession: TerminalSession?) = Unit
    override fun onSessionFinished(finishedSession: TerminalSession?) = Unit
    override fun onCopyTextToClipboard(session: TerminalSession?, text: String?) = Unit
    override fun onPasteTextFromClipboard(session: TerminalSession?) = Unit
    override fun onBell(session: TerminalSession?) = Unit
    override fun onColorsChanged(session: TerminalSession?) = Unit
    override fun onTerminalCursorStateChange(state: Boolean) = Unit
    override fun getTerminalCursorStyle(): Int = TerminalEmulator.DEFAULT_TERMINAL_CURSOR_STYLE
    override fun logError(tag: String?, message: String?) = Unit
    override fun logWarn(tag: String?, message: String?) = Unit
    override fun logInfo(tag: String?, message: String?) = Unit
    override fun logDebug(tag: String?, message: String?) = Unit
    override fun logVerbose(tag: String?, message: String?) = Unit
    override fun logStackTraceWithMessage(tag: String?, message: String?, e: Exception?) = Unit
    override fun logStackTrace(tag: String?, e: Exception?) = Unit
}

/** One SSH shell on the server, through the panel's terminal socket. Lives on the main thread. */
@Stable
class ShellSession(private val app: AppState, private val serverId: String) {
    enum class State(val label: String, val tone: Tone) {
        Connecting("Connecting", Tone.Warn), Connected("Connected", Tone.Ok), Closed("Closed", Tone.Neutral), Failed("Connection failed", Tone.Bad)
    }

    var state by mutableStateOf(State.Connecting)
        private set
    var ctrl by mutableStateOf(false)
    var alt by mutableStateOf(false)
    var emulator: TerminalEmulator? = null
        private set
    var onScreenChange: () -> Unit = {}
    private var socket: WebSocket? = null

    /** What the remote program asks the terminal to do. The server may not touch the phone's clipboard. */
    private val output = object : TerminalOutput() {
        override fun write(data: ByteArray, offset: Int, count: Int) = send(String(data, offset, count))
        override fun titleChanged(oldTitle: String?, newTitle: String?) = Unit
        override fun onCopyTextToClipboard(text: String?) = Unit
        override fun onPasteTextFromClipboard() = Unit
        override fun onBell() = Unit
        override fun onColorsChanged() = onScreenChange()
    }

    /** The view knows its size first; the shell starts with it and follows later changes. */
    fun resize(columns: Int, rows: Int) {
        val current = emulator
        if (current == null) {
            connect(columns, rows)
        } else if (current.mColumns != columns || current.mRows != rows) {
            current.resize(columns, rows)
            socket?.send(buildJsonObject {
                put("type", JsonPrimitive("resize"))
                put("cols", JsonPrimitive(columns))
                put("rows", JsonPrimitive(rows))
            }.toString())
        }
    }

    fun reconnect() {
        val last = emulator ?: return
        connect(last.mColumns, last.mRows)
    }

    private fun connect(columns: Int, rows: Int) {
        close()
        state = State.Connecting
        emulator = TerminalEmulator(output, columns, rows, 3000, QuietClient)
        onScreenChange()
        val query = mapOf("cols" to columns.toString(), "rows" to rows.toString())
        socket = app.api.socket(listOf("ws", "terminal", serverId), query, object : WebSocketListener() {
            private fun main(webSocket: WebSocket, block: () -> Unit) {
                app.scope.launch { if (socket === webSocket) block() }
            }

            override fun onOpen(webSocket: WebSocket, response: Response) = main(webSocket) { state = State.Connected }

            override fun onMessage(webSocket: WebSocket, text: String) = main(webSocket) {
                val bytes = text.toByteArray()
                emulator?.append(bytes, bytes.size)
                onScreenChange()
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                main(webSocket) { end(if (code == 1000) State.Closed else State.Failed) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (response?.code == 401) app.api.onUnauthorized()
                main(webSocket) { end(State.Failed) }
            }
        })
    }

    private fun end(next: State) {
        socket = null
        state = next
    }

    fun close() {
        socket?.close(1000, null)
        end(State.Closed)
    }

    fun send(text: String) {
        socket?.send(buildJsonObject {
            put("type", JsonPrimitive("input"))
            put("data", JsonPrimitive(text))
        }.toString())
    }

    /** Text from a keyboard, with the on-screen Ctrl and Alt applied to it once. */
    fun type(text: String) {
        var out = text.replace('\n', '\r')
        if (ctrl && out.length == 1) out = control(out[0])
        if (alt) out = "\u001b$out"
        ctrl = false
        alt = false
        send(out)
    }

    private fun control(char: Char): String = when (char.lowercaseChar()) {
        in 'a'..'z' -> (char.lowercaseChar() - 'a' + 1).toChar().toString()
        ' ', '2', '@' -> "\u0000"
        '[', '3' -> "\u001b"
        '\\', '4' -> "\u001c"
        ']', '5' -> "\u001d"
        '^', '6' -> "\u001e"
        '_', '7', '/' -> "\u001f"
        '8', '?' -> "\u007f"
        else -> char.toString()
    }

    /** Arrows, Home, Tab and so on; false when the key has no terminal code. */
    fun key(code: Int, modifiers: Int = 0): Boolean {
        val current = emulator ?: return false
        var mode = modifiers
        if (ctrl) mode = mode or KeyHandler.KEYMOD_CTRL
        if (alt) mode = mode or KeyHandler.KEYMOD_ALT
        val sequence = KeyHandler.getCode(code, mode, current.isCursorKeysApplicationMode, current.isKeypadApplicationMode) ?: return false
        ctrl = false
        alt = false
        send(sequence)
        return true
    }

    fun paste(text: String) {
        // Goes through the emulator so programs that ask for bracketed paste get it.
        emulator?.paste(text)
    }
}

/** Draws the emulator and turns touches and keys into input. */
@SuppressLint("ViewConstructor")
class TerminalSurface(context: Context, private val session: ShellSession) : View(context) {
    private var renderer = TerminalRenderer(1, Typeface.MONOSPACE)
    private var paper = 0
    private var ink = 0
    private var topRow = 0
    private var dragged = 0f
    private val scroller = OverScroller(context)
    private var flingY = 0

    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean {
            scroller.forceFinished(true)
            dragged = 0f
            return true
        }

        override fun onSingleTapUp(e: MotionEvent): Boolean {
            showKeyboard()
            performClick()
            return true
        }

        override fun onScroll(e1: MotionEvent?, e2: MotionEvent, dx: Float, dy: Float): Boolean {
            scrollPixels(dy)
            return true
        }

        override fun onFling(e1: MotionEvent?, e2: MotionEvent, vx: Float, vy: Float): Boolean {
            if (session.emulator?.isAlternateBufferActive != false) return true
            flingY = 0
            scroller.fling(0, 0, 0, -vy.toInt(), 0, 0, -100_000, 100_000)
            postInvalidateOnAnimation()
            return true
        }
    })

    init {
        isFocusable = true
        isFocusableInTouchMode = true
        contentDescription = "Terminal"
        session.onScreenChange = ::screenChanged
    }

    fun style(sizeSp: Int, paper: Int, ink: Int) {
        renderer = TerminalRenderer(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, sizeSp.toFloat(), resources.displayMetrics).toInt(), Typeface.MONOSPACE)
        this.paper = paper
        this.ink = ink
        fit()
        invalidate()
    }

    private fun fit() {
        if (width == 0 || height == 0) return
        val columns = (width / renderer.fontWidth).toInt().coerceIn(10, 500)
        val rows = (height / renderer.fontLineSpacing).coerceIn(5, 200)
        session.resize(columns, rows)
        topRow = 0
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) = fit()

    private fun screenChanged() {
        val emulator = session.emulator ?: return
        // Someone reading older output keeps their place while new lines arrive.
        if (topRow != 0) topRow = (topRow - emulator.scrollCounter).coerceIn(-emulator.screen.activeTranscriptRows, 0)
        emulator.clearScrollCounter()
        invalidate()
    }

    private fun scrollPixels(dy: Float) {
        val emulator = session.emulator ?: return
        dragged += dy
        val rows = (dragged / renderer.fontLineSpacing).toInt()
        if (rows == 0) return
        dragged -= rows * renderer.fontLineSpacing
        if (emulator.isAlternateBufferActive) {
            // Full-screen programs such as less and vim have no scrollback; move their cursor instead.
            repeat(kotlin.math.abs(rows)) { session.key(if (rows > 0) KeyEvent.KEYCODE_DPAD_DOWN else KeyEvent.KEYCODE_DPAD_UP) }
        } else {
            topRow = (topRow + rows).coerceIn(-emulator.screen.activeTranscriptRows, 0)
            invalidate()
        }
    }

    override fun computeScroll() {
        if (scroller.computeScrollOffset()) {
            scrollPixels((scroller.currY - flingY).toFloat())
            flingY = scroller.currY
            postInvalidateOnAnimation()
        }
    }

    override fun onDraw(canvas: Canvas) {
        canvas.drawColor(paper)
        val emulator = session.emulator ?: return
        // A reset by the remote side restores Termux's palette, so ours goes in on every draw.
        emulator.mColors.mCurrentColors[TextStyle.COLOR_INDEX_BACKGROUND] = paper
        emulator.mColors.mCurrentColors[TextStyle.COLOR_INDEX_FOREGROUND] = ink
        emulator.mColors.mCurrentColors[TextStyle.COLOR_INDEX_CURSOR] = ink
        renderer.render(emulator, canvas, topRow, -1, -1, -1, -1)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean = gestures.onTouchEvent(event) || super.onTouchEvent(event)

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    fun showKeyboard() {
        requestFocus()
        context.getSystemService(InputMethodManager::class.java).showSoftInput(this, 0)
    }

    private fun typed() {
        topRow = 0
        invalidate()
    }

    override fun onCheckIsTextEditor() = true

    override fun onCreateInputConnection(info: EditorInfo): InputConnection {
        // Tells keyboards not to correct, suggest or learn what is typed here.
        info.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        info.imeOptions = EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_ACTION_NONE or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        return object : BaseInputConnection(this, true) {
            private fun flush() {
                val content = editable ?: return
                if (content.isNotEmpty()) {
                    session.type(content.toString())
                    typed()
                }
                content.clear()
            }

            override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
                super.commitText(text, newCursorPosition)
                flush()
                return true
            }

            override fun finishComposingText(): Boolean {
                super.finishComposingText()
                flush()
                return true
            }

            override fun deleteSurroundingText(before: Int, after: Int): Boolean {
                repeat(before.coerceIn(0, 200)) { session.send("\u007f") }
                typed()
                return super.deleteSurroundingText(before, after)
            }
        }
    }

    override fun onKeyDown(code: Int, event: KeyEvent): Boolean {
        if (code == KeyEvent.KEYCODE_BACK || event.isSystem) return super.onKeyDown(code, event)
        var modifiers = 0
        if (event.isCtrlPressed) modifiers = modifiers or KeyHandler.KEYMOD_CTRL
        if (event.isAltPressed) modifiers = modifiers or KeyHandler.KEYMOD_ALT
        if (event.isShiftPressed) modifiers = modifiers or KeyHandler.KEYMOD_SHIFT
        if (session.key(code, modifiers)) {
            typed()
            return true
        }
        val char = event.getUnicodeChar(event.metaState and (KeyEvent.META_CTRL_MASK or KeyEvent.META_ALT_LEFT_ON or KeyEvent.META_ALT_ON).inv())
        if (char == 0 || char and android.view.KeyCharacterMap.COMBINING_ACCENT != 0) return super.onKeyDown(code, event)
        if (event.isCtrlPressed) session.ctrl = true
        if (event.isAltPressed) session.alt = true
        session.type(String(Character.toChars(char)))
        typed()
        return true
    }
}

@Composable
fun TerminalScreen(id: String) {
    val app = LocalApp.current
    val context = LocalContext.current
    val session = remember { ShellSession(app, id) }
    var size by remember { mutableIntStateOf(app.prefs.terminalSize) }
    var selecting by remember { mutableStateOf<String?>(null) }
    var surface by remember { mutableStateOf<TerminalSurface?>(null) }
    DisposableEffect(session) { onDispose { session.close() } }
    LaunchedEffect(session.state) { if (session.state == ShellSession.State.Connected) surface?.showKeyboard() }
    // Dark in both themes: programs pick their colours for a dark terminal.
    val background = 0xFF0C0C0C.toInt()
    val foreground = 0xFFEDEDED.toInt()

    fun resizeText(next: Int) {
        size = next.coerceIn(7, 24)
        app.prefs.terminalSize = size
    }

    Page("Terminal", serverName(id), actions = {
        Badge(session.state.label, session.state.tone)
        Menu("Terminal actions", listOf(
            MenuItem("Reconnect") { session.reconnect() },
            MenuItem("Paste") {
                val clip = context.getSystemService(ClipboardManager::class.java).primaryClip
                val text = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(context)?.toString()
                if (text.isNullOrEmpty()) app.notify("The clipboard is empty.") else session.paste(text)
            },
            MenuItem("Select text") { selecting = session.emulator?.screen?.transcriptText?.trimEnd() },
            MenuItem("Larger text") { resizeText(size + 1) },
            MenuItem("Smaller text") { resizeText(size - 1) },
        ))
    }) {
        Column(Modifier.fillMaxSize()) {
            AndroidView(
                factory = { TerminalSurface(it, session).also { view -> surface = view } },
                modifier = Modifier.weight(1f).fillMaxWidth(),
                update = { it.style(size, background, foreground) },
            )
            KeyRow(session)
        }
    }
    selecting?.let { text ->
        AlertDialog(
            onDismissRequest = { selecting = null },
            title = { Text("Select text") },
            text = { SelectionContainer(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState(Int.MAX_VALUE))) { MonoText(text) } },
            confirmButton = { TextButton({ copyText(context, text); selecting = null }) { Text("Copy all") } },
            dismissButton = { TextButton({ selecting = null }) { Text("Close") } },
        )
    }
}

/** Keys phone keyboards do not have. Ctrl and Alt stay down for the next key only. */
@Composable
private fun KeyRow(session: ShellSession) {
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainerLow).horizontalScroll(rememberScrollState()).padding(4.dp)) {
        Key("Esc") { session.send("\u001b") }
        Key("Tab") { session.key(KeyEvent.KEYCODE_TAB) }
        Key("Ctrl", session.ctrl) { session.ctrl = !session.ctrl }
        Key("Alt", session.alt) { session.alt = !session.alt }
        Key("^C") { session.send("\u0003") }
        Key("↑") { session.key(KeyEvent.KEYCODE_DPAD_UP) }
        Key("↓") { session.key(KeyEvent.KEYCODE_DPAD_DOWN) }
        Key("←") { session.key(KeyEvent.KEYCODE_DPAD_LEFT) }
        Key("→") { session.key(KeyEvent.KEYCODE_DPAD_RIGHT) }
        listOf("/", "-", "|", "~").forEach { symbol -> Key(symbol) { session.type(symbol) } }
        Key("Home") { session.key(KeyEvent.KEYCODE_MOVE_HOME) }
        Key("End") { session.key(KeyEvent.KEYCODE_MOVE_END) }
        Key("PgUp") { session.key(KeyEvent.KEYCODE_PAGE_UP) }
        Key("PgDn") { session.key(KeyEvent.KEYCODE_PAGE_DOWN) }
    }
}

@Composable
private fun Key(label: String, active: Boolean = false, onClick: () -> Unit) {
    val shape = MaterialTheme.shapes.small
    val color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceContainerLow
    Box(
        Modifier.widthIn(min = 46.dp).heightIn(min = 44.dp).background(color, shape).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 10.dp),
        Alignment.Center,
    ) { Text(label, color = if (active) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface) }
}
