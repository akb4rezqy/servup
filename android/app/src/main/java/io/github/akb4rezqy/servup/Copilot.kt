package io.github.akb4rezqy.servup

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.util.UUID

// A model that keeps proposing checks must hand back to the person at some point.
private const val MAX_AUTO_ROUNDS = 5

private val suggestions = listOf("Why is memory usage high?", "Which services are failing, and why?", "Show the largest log files on this server")

/** The conversation about one server. The panel keeps the history; this follows it. */
@Stable
class CopilotChat(private val app: AppState, private val id: String, private val scope: CoroutineScope) {
    var state by mutableStateOf<CopilotState?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var notice by mutableStateOf<String?>(null)
        private set
    var canRetry by mutableStateOf(false)
        private set
    var working by mutableStateOf(false)
        private set
    val draft = mutableStateListOf<Segment>()
    private var turn: Job? = null

    suspend fun load() {
        try {
            state = app.api.get<CopilotState>("servers", id, "copilot")
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.readable()
        }
    }

    private fun add(message: ChatMessage) {
        state = state?.let { it.copy(messages = it.messages + message) }
    }

    /** Everything that talks to the model goes through here, one at a time. */
    private fun work(block: suspend () -> Unit) {
        if (working) return
        working = true
        notice = null
        canRetry = false
        turn = scope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                // Stopped: the panel kept the partial answer, so show exactly that.
                withContext(NonCancellable) { load() }
            } catch (e: Exception) {
                notice = e.readable()
                canRetry = true
                load()
            } finally {
                draft.clear()
                working = false
            }
        }
    }

    fun send(text: String) = work {
        add(ChatMessage(UUID.randomUUID().toString(), "user", text, at = Instant.now().toString()))
        converse(mapOf("message" to JsonPrimitive(text)))
    }

    fun retry() = work { converse(next) }

    fun stop() {
        turn?.cancel()
    }

    fun decide(proposal: Proposal, approve: Boolean) = work {
        val path = arrayOf("servers", id, "copilot", "proposals", proposal.id)
        val decision = if (approve) {
            app.api.post<JsonObject, CopilotDecision>(*path, "approve", body = JsonObject(mapOf("confirm" to JsonPrimitive(proposal.destructive))))
        } else {
            app.api.post<CopilotDecision>(*path, "reject")
        }
        state = state?.let { current ->
            current.copy(messages = current.messages.map { message ->
                message.copy(segments = message.segments.map { if (it.proposal?.id == proposal.id) it.copy(proposal = decision.proposal) else it })
            })
        }
        add(decision.message)
        converse(next)
    }

    private val next = mapOf<String, JsonElement>("continue" to JsonPrimitive(true))

    private suspend fun converse(first: Map<String, JsonElement>) {
        val selection = state?.active ?: return
        var body = first
        for (round in 0..MAX_AUTO_ROUNDS) {
            var finished = false
            var failed = false
            var ran = 0
            draft.clear()
            val choice = JsonObject(mapOf("connectionId" to JsonPrimitive(selection.connectionId), "model" to JsonPrimitive(selection.model)))
            app.api.chat(id, JsonObject(body + ("selection" to choice)).toString()).collect { event ->
                when (event.type) {
                    "delta" -> {
                        val last = draft.lastOrNull()
                        if (last?.type == "text") draft[draft.lastIndex] = last.copy(text = last.text + event.text)
                        else draft.add(Segment("text", event.text))
                    }
                    "proposal" -> draft.add(Segment("proposal", proposal = event.proposal))
                    "done" -> {
                        finished = true
                        draft.clear()
                        event.message?.let(::add)
                        event.commandMessages.forEach(::add)
                        ran = event.autoExecuted
                    }
                    "error" -> {
                        finished = true
                        failed = true
                        draft.clear()
                        event.message?.let(::add)
                        notice = event.error
                        // The panel already stored the question, so a retry continues instead of asking twice.
                        canRetry = true
                    }
                }
            }
            if (!finished) load()
            if (failed || ran == 0) return
            body = next
        }
        notice = "Stopped after $MAX_AUTO_ROUNDS automatic rounds. Send a message to continue."
    }

    fun choose(selection: AiSelection) {
        scope.launch {
            try {
                val saved = app.api.put<JsonObject, AiSettings>("settings", "ai", body = JsonObject(mapOf("active" to json.encodeToJsonElement(AiSelection.serializer(), selection))))
                state = state?.copy(active = saved.active)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notice = e.readable()
            }
        }
    }

    fun clear() {
        scope.launch {
            try {
                app.api.delete<Ok>("servers", id, "copilot")
                state = state?.copy(messages = emptyList())
                notice = null
                canRetry = false
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                notice = e.readable()
            }
        }
    }
}

@Composable
fun CopilotScreen(id: String) {
    val app = LocalApp.current
    val scope = rememberCoroutineScope()
    val chat = remember { CopilotChat(app, id, scope) }
    LaunchedEffect(chat) { chat.load() }
    var input by rememberSaveable { mutableStateOf("") }
    val state = chat.state
    Page("Copilot", serverName(id), actions = {
        if (state != null && state.messages.isNotEmpty()) IconButton({
            app.confirm = Confirm("Clear this conversation?", "The messages about this server are deleted from the panel.", "Clear") { chat.clear() }
        }, enabled = !chat.working) { Icon(Icons.Outlined.DeleteOutline, "Clear conversation") }
    }) {
        when {
            state == null && chat.error != null -> ErrorState(chat.error!!) { scope.launch { chat.load() } }
            state == null -> Box(Modifier.fillMaxSize(), Alignment.Center) { CircularProgressIndicator() }
            state.connections.isEmpty() -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Empty("Copilot is not set up yet", "Connect Claude, OpenAI, Gemini, or another provider under Settings. Then ask about this server here.")
                Button({ app.root(Screen.Settings) }) { Text("Open settings") }
            }
            else -> Column(Modifier.fillMaxSize()) {
                ModelPicker(state, enabled = !chat.working) { next ->
                    if (state.active != null && state.active.connectionId != next.connectionId && state.messages.isNotEmpty()) {
                        val name = state.connections.firstOrNull { it.id == next.connectionId }?.name ?: "the new provider"
                        app.confirm = Confirm("Switch to $name?", "Your next message sends this whole conversation, including command output, to $name.", "Switch") { chat.choose(next) }
                    } else {
                        chat.choose(next)
                    }
                }
                Messages(chat, state, Modifier.weight(1f))
                if (state.active != null) Composer(input, { input = it }, chat.working, chat::stop) {
                    val text = input.trim()
                    if (text.isNotEmpty() && !chat.working) {
                        input = ""
                        chat.send(text)
                    }
                }
            }
        }
    }
}

@Composable
private fun ModelPicker(state: CopilotState, enabled: Boolean, onChoose: (AiSelection) -> Unit) {
    val choices = state.connections.flatMap { connection -> connection.models.map { AiSelection(connection.id, it) to "${connection.name} · $it" } }
    val label = choices.firstOrNull { it.first == state.active }?.second ?: "Choose a model"
    Dropdown(label, choices.mapIndexed { index, choice -> index.toString() to choice.second }, enabled, Modifier.padding(horizontal = 16.dp)) { onChoose(choices[it.toInt()].first) }
}

@Composable
private fun Messages(chat: CopilotChat, state: CopilotState, modifier: Modifier) {
    val app = LocalApp.current
    val list = rememberLazyListState()
    val count = state.messages.size
    // Follow the answer while the end is on screen; leave people alone who scrolled up to read.
    LaunchedEffect(count, chat.draft.size, chat.draft.lastOrNull(), chat.notice) {
        val info = list.layoutInfo
        val last = info.visibleItemsInfo.lastOrNull()?.index ?: 0
        if (info.totalItemsCount == 0 || last >= info.totalItemsCount - 3) list.scrollToItem(Int.MAX_VALUE / 2)
    }
    LaunchedEffect(Unit) { list.scrollToItem(Int.MAX_VALUE / 2) }

    fun approve(proposal: Proposal) {
        if (proposal.destructive) {
            app.confirm = Confirm("Run this destructive command?", "${proposal.command}\n\n${proposal.reason}", "Run it") { chat.decide(proposal, true) }
        } else {
            chat.decide(proposal, true)
        }
    }

    LazyColumn(modifier.fillMaxWidth(), list, PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            val host = state.connections.firstOrNull { it.id == state.active?.connectionId }?.host
            if (host != null) Muted("Server context (metrics, failed services, top processes) is sent to $host with each message. Credentials never leave Servup. " + when (state.approvalMode) {
                "always-ask" -> "Every proposed command waits for your approval."
                "auto-except-destructive" -> "Read-only and state-changing commands run automatically; destructive ones still need your confirmation."
                else -> "Read-only commands run automatically; anything that changes state waits for your approval."
            })
        }
        if (count == 0 && !chat.working && state.active != null) {
            items(suggestions) { OutlinedButton({ chat.send(it) }) { Text(it) } }
        }
        items(state.messages, key = { it.id }) { message ->
            when (message.role) {
                "user" -> Box(Modifier.fillMaxWidth(), Alignment.CenterEnd) {
                    Text(message.text, Modifier.widthIn(max = 320.dp).background(MaterialTheme.colorScheme.surfaceContainerHighest, MaterialTheme.shapes.medium).padding(horizontal = 14.dp, vertical = 10.dp))
                }
                "command" -> CommandResult(message)
                else -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    val segments = message.segments.ifEmpty { listOf(Segment("text", message.text)) }
                    segments.forEach { SegmentView(it, !chat.working, ::approve) { proposal -> chat.decide(proposal, false) } }
                    message.model?.let { Muted(it) }
                }
            }
        }
        if (chat.working) item(key = "draft") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                chat.draft.forEach { SegmentView(it, false, {}, {}) }
                if (chat.draft.isEmpty()) Muted("Thinking…")
            }
        }
        chat.notice?.let { text ->
            item(key = "notice") {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Notice(text, Tone.Bad)
                    if (chat.canRetry && !chat.working) TextButton(chat::retry) { Text("Try again") }
                }
            }
        }
    }
}

@Composable
private fun SegmentView(segment: Segment, enabled: Boolean, onApprove: (Proposal) -> Unit, onReject: (Proposal) -> Unit) {
    val proposal = segment.proposal
    if (proposal == null) {
        if (segment.text.isNotBlank()) Markdown(segment.text.trim())
        return
    }
    Panel {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Proposed command", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
            if (proposal.destructive) Badge("Destructive", Tone.Bad)
        }
        CodeBlock(proposal.command)
        if (proposal.reason.isNotEmpty()) Muted(proposal.reason)
        when (proposal.state) {
            "pending" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button({ onApprove(proposal) }, enabled = enabled) { Text("Approve") }
                OutlinedButton({ onReject(proposal) }, enabled = enabled) { Text("Reject") }
            }
            "executed" -> Muted(if (proposal.autoRan) "Ran automatically" else "Approved")
            else -> Muted("Rejected")
        }
    }
}

@Composable
private fun CommandResult(message: ChatMessage) {
    var open by rememberSaveable(message.id) { mutableStateOf(false) }
    Panel({ open = !open }) {
        MonoText("$ ${message.command}", maxLines = if (open) Int.MAX_VALUE else 2, color = MaterialTheme.colorScheme.onSurface)
        Muted(when {
            message.rejected -> "Rejected, not run"
            message.exitCode == 0 -> "Finished · tap to ${if (open) "hide" else "show"} output"
            else -> "Exit code ${message.exitCode ?: "unknown"} · tap to ${if (open) "hide" else "show"} output"
        })
        if (open && message.output.isNotEmpty()) CodeBlock(message.output.trimEnd())
    }
}

@Composable
private fun Composer(value: String, onChange: (String) -> Unit, working: Boolean, onStop: () -> Unit, onSend: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp), Alignment.Bottom) {
        OutlinedTextField(value, onChange, Modifier.weight(1f), placeholder = { Text("Ask about this server") }, maxLines = 6)
        if (working) FilledIconButton(onStop, Modifier.padding(bottom = 6.dp)) { Icon(Icons.Outlined.Stop, "Stop") }
        else FilledIconButton(onSend, Modifier.padding(bottom = 6.dp), enabled = value.isNotBlank()) { Icon(Icons.AutoMirrored.Outlined.Send, "Send") }
    }
}
