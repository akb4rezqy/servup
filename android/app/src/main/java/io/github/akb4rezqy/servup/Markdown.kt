package io.github.akb4rezqy.servup

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp

sealed interface Block {
    data class Paragraph(val text: String) : Block
    data class Heading(val text: String) : Block
    data class Item(val mark: String, val depth: Int, val text: String) : Block
    data class Code(val text: String) : Block
    data class Table(val rows: List<List<String>>) : Block
}

private val item = Regex("^(\\s*)([-*+]|\\d+[.)])\\s+(.*)$")
private val heading = Regex("^#{1,6}\\s+(.*)$")
private val divider = Regex("^\\|?\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)*\\|?$")

/** The Markdown models actually write: paragraphs, headings, lists, fenced code and tables. */
fun parseMarkdown(text: String): List<Block> {
    val blocks = mutableListOf<Block>()
    val paragraph = mutableListOf<String>()
    fun flush() {
        if (paragraph.isNotEmpty()) blocks += Block.Paragraph(paragraph.joinToString("\n"))
        paragraph.clear()
    }
    val lines = text.lines()
    var at = 0
    while (at < lines.size) {
        val line = lines[at]
        val listed = item.matchEntire(line)
        val headed = heading.matchEntire(line)
        when {
            line.trimStart().startsWith("```") -> {
                flush()
                val code = mutableListOf<String>()
                at++
                // An unclosed fence runs to the end, which is what a reply looks like while it streams.
                while (at < lines.size && !lines[at].trimStart().startsWith("```")) code += lines[at++]
                blocks += Block.Code(code.joinToString("\n"))
            }
            '|' in line && at + 1 < lines.size && '|' in lines[at + 1] && divider.matches(lines[at + 1].trim()) -> {
                flush()
                val rows = mutableListOf(cells(line))
                at += 2
                while (at < lines.size && '|' in lines[at]) rows += cells(lines[at++])
                blocks += Block.Table(rows)
                continue
            }
            headed != null -> {
                flush()
                blocks += Block.Heading(headed.groupValues[1])
            }
            listed != null -> {
                flush()
                val mark = listed.groupValues[2]
                blocks += Block.Item(if (mark[0].isDigit()) mark else "•", listed.groupValues[1].length / 2, listed.groupValues[3])
            }
            line.isBlank() -> flush()
            else -> paragraph += line
        }
        at++
    }
    flush()
    return blocks
}

private fun cells(line: String) = line.trim().trim('|').split('|').map { it.trim() }

private val inline = Regex("`([^`]+)`|\\*\\*(.+?)\\*\\*|\\[([^\\]]+)]\\((https?://[^)\\s]+)\\)")

private fun styled(text: String, code: Color): AnnotatedString = buildAnnotatedString {
    var from = 0
    inline.findAll(text).forEach { match ->
        append(text.substring(from, match.range.first))
        val (mono, bold, label, link) = match.destructured
        when {
            mono.isNotEmpty() -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = code)) { append(mono) }
            bold.isNotEmpty() -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(bold) }
            // Models can be talked into hiding a link behind friendly words, so the address stays visible.
            else -> append(if (label == link) link else "$label ($link)")
        }
        from = match.range.last + 1
    }
    append(text.substring(from))
}

@Composable
fun Markdown(text: String) {
    val blocks = remember(text) { parseMarkdown(text) }
    val code = MaterialTheme.colorScheme.surfaceVariant
    SelectionContainer {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            blocks.forEach { block ->
                when (block) {
                    is Block.Paragraph -> Text(styled(block.text, code))
                    is Block.Heading -> Text(styled(block.text, code), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                    is Block.Item -> Row(Modifier.padding(start = (block.depth * 14).dp)) {
                        Text(block.mark, Modifier.width(22.dp))
                        Text(styled(block.text, code), Modifier.weight(1f))
                    }
                    is Block.Code -> CodeBlock(block.text)
                    is Block.Table -> Column(Modifier.horizontalScroll(rememberScrollState())) {
                        block.rows.forEachIndexed { index, row ->
                            Row {
                                row.forEach {
                                    Text(styled(it, code), Modifier.width(130.dp).padding(end = 10.dp, bottom = 6.dp), style = MaterialTheme.typography.bodySmall, fontWeight = if (index == 0) FontWeight.SemiBold else null)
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
fun CodeBlock(text: String) {
    val context = LocalContext.current
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, MaterialTheme.shapes.small), verticalAlignment = Alignment.Top) {
        Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(12.dp)) {
            Text(text, style = Mono, color = MaterialTheme.colorScheme.onSurface)
        }
        IconButton({ copyText(context, text) }) { Icon(Icons.Outlined.ContentCopy, "Copy code") }
    }
}
