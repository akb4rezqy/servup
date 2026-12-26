package io.github.akb4rezqy.servup

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs

class Series(val label: String, val color: Color, val value: (HistoryPoint) -> Double?)

@Composable
fun MonitoringScreen(id: String) {
    val app = LocalApp.current
    var range by rememberSaveable { mutableStateOf("1h") }
    val loader = rememberLoader("history:$id:$range") {
        app.api.get<MetricsHistory>("servers", id, "metrics", "history", query = mapOf("range" to range))
    }
    val colors = LocalTones.current.chart
    Page("Monitoring", serverName(id)) {
        LoadedList(loader, header = {
            Choice(listOf("1h", "6h", "24h", "7d", "30d").map { it to it }, range) { range = it }
        }) { history ->
            item {
                Panel {
                    Fact("Uptime", history.uptimePercent?.let { "%.2f%%".format(Locale.US, it) } ?: "—")
                    Summary("CPU", history.summary.cpu)
                    Summary("Memory", history.summary.memory)
                    Summary("Disk", history.summary.disk)
                }
            }
            if (history.downtime.isNotEmpty()) item {
                Panel {
                    Heading("Downtime")
                    history.downtime.takeLast(8).forEach { Muted("${dateTime(it.from)} · ${span(it.from, it.to)}") }
                    if (history.downtime.size > 8) Muted("and ${history.downtime.size - 8} earlier in this range")
                }
            }
            if (history.points.isEmpty()) {
                item { Empty("No samples yet", "Servup samples this server while the panel is running. Check back in a few minutes.") }
            } else {
                item {
                    LineChart("CPU, memory and disk", history, range, 100.0, ::percent, listOf(
                        Series("CPU", colors[0]) { it.cpu },
                        Series("Memory", colors[1]) { it.memory },
                        Series("Disk", colors[2]) { it.disk },
                    ))
                }
                item { LineChart("Load average", history, range, null, { "%.1f".format(Locale.US, it) }, listOf(Series("Load", colors[0]) { it.load })) }
                item {
                    LineChart("Network", history, range, null, { "${bytes(it)}/s" }, listOf(
                        Series("Received", colors[0]) { it.rxRate },
                        Series("Sent", colors[1]) { it.txRate },
                    ))
                }
            }
        }
    }
}

@Composable
private fun Summary(label: String, summary: MetricSummary?) =
    Fact(label, if (summary == null) "no samples" else "avg ${percent(summary.avg)} · min ${percent(summary.min)} · max ${percent(summary.max)}")

private fun tick(at: Long, range: String): String {
    val pattern = when (range) {
        "30d" -> "d MMM"
        "7d" -> "EEE HH:mm"
        else -> "HH:mm"
    }
    return DateTimeFormatter.ofPattern(pattern).format(Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()))
}

/**
 * One axis, 2 dp lines. The line breaks where the server was offline or sampling stopped, and
 * downtime is shaded. Dragging sideways reads one moment; otherwise the legend shows the latest values.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LineChart(title: String, history: MetricsHistory, range: String, max: Double?, format: (Double) -> String, series: List<Series>) {
    val points = remember(history) { history.points.mapNotNull { point -> instant(point.at)?.let { it.toEpochMilli() to point } } }
    val from = remember(history) { instant(history.from)?.toEpochMilli() ?: points.firstOrNull()?.first ?: 0L }
    val to = remember(history) { maxOf(instant(history.to)?.toEpochMilli() ?: 0L, from + 1) }
    val top = remember(history) { max ?: niceCeiling((points.flatMap { p -> series.mapNotNull { it.value(p.second) } }.maxOrNull() ?: 0.0) * 1.1) }
    // The polling interval varies with the range, so the gap limit follows the data.
    val gap = remember(history) {
        val steps = points.zipWithNext { a, b -> b.first - a.first }.sorted()
        if (steps.size < 2) Long.MAX_VALUE else (steps[steps.size / 2] * 3.5).toLong()
    }
    var picked by remember(history) { mutableStateOf<Int?>(null) }
    val shown = picked?.let { points.getOrNull(it) }
    val latest = points.lastOrNull { it.second.online }

    val measurer = rememberTextMeasurer()
    val axis = MaterialTheme.typography.labelSmall.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)
    val grid = MaterialTheme.colorScheme.outlineVariant
    val ink = MaterialTheme.colorScheme.onSurfaceVariant
    val surface = MaterialTheme.colorScheme.surfaceContainerLow
    val down = LocalTones.current.bad.copy(alpha = 0.12f)

    Panel {
        Heading(title)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            series.forEach { one ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Box(Modifier.size(8.dp).background(one.color, CircleShape))
                    Text(one.label, style = MaterialTheme.typography.labelMedium, color = ink)
                    Text((shown ?: latest)?.second?.let(one.value)?.let(format) ?: "—", style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
                }
            }
        }
        Muted(if (shown != null) dateTime(shown.second.at) else "Latest · drag on the chart to read a moment")
        Canvas(
            Modifier.fillMaxWidth().height(180.dp)
                .semantics { contentDescription = "$title chart, " + series.joinToString { "${it.label} ${latest?.second?.let(it.value)?.let(format) ?: "unknown"}" } }
                .pointerInput(history) {
                    fun pick(x: Float) {
                        val left = 52.dp.toPx()
                        val at = from + ((x - left) / (size.width - left - 8.dp.toPx()) * (to - from)).toLong()
                        picked = points.indices.minByOrNull { abs(points[it].first - at) }
                    }
                    // Only sideways drags belong to the chart; vertical ones still scroll the page.
                    awaitEachGesture {
                        val first = awaitFirstDown(requireUnconsumed = false)
                        val drag = awaitHorizontalTouchSlopOrCancellation(first.id) { change, _ -> change.consume() }
                        if (drag != null) {
                            pick(drag.position.x)
                            horizontalDrag(drag.id) {
                                pick(it.position.x)
                                it.consume()
                            }
                        }
                        picked = null
                    }
                },
        ) {
            val left = 52.dp.toPx()
            val right = size.width - 8.dp.toPx()
            val upper = 8.dp.toPx()
            val lower = size.height - 22.dp.toPx()
            fun x(at: Long) = left + (right - left) * ((at - from).toFloat() / (to - from))
            fun y(value: Double) = lower - (lower - upper) * (value / top).toFloat().coerceIn(0f, 1f)

            history.downtime.forEach {
                val start = x(maxOf(instant(it.from)?.toEpochMilli() ?: return@forEach, from))
                val end = x(minOf(instant(it.to)?.toEpochMilli() ?: return@forEach, to))
                drawRect(down, Offset(start, upper), Size(maxOf(end - start, 1.dp.toPx()), lower - upper))
            }
            for (step in 0..4) {
                val value = top * step / 4
                drawLine(grid, Offset(left, y(value)), Offset(right, y(value)), 1f)
                val text = measurer.measure(format(value), axis, maxLines = 1)
                drawText(text, topLeft = Offset((left - 6.dp.toPx() - text.size.width).coerceAtLeast(0f), y(value) - text.size.height / 2f))
            }
            for (step in 0..2) {
                val at = from + (to - from) * step / 2
                val text = measurer.measure(tick(at, range), axis, maxLines = 1)
                drawText(text, topLeft = Offset((x(at) - text.size.width / 2f).coerceIn(left, right - text.size.width), lower + 5.dp.toPx()))
            }
            series.forEach { one ->
                val path = Path()
                var previous: Long? = null
                points.forEach { (at, point) ->
                    val value = if (point.online) one.value(point) else null
                    if (value == null) {
                        previous = null
                    } else {
                        val last = previous
                        if (last != null && at - last <= gap) path.lineTo(x(at), y(value)) else path.moveTo(x(at), y(value))
                        previous = at
                    }
                }
                drawPath(path, one.color, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
            if (shown != null) {
                drawLine(ink, Offset(x(shown.first), upper), Offset(x(shown.first), lower), 1.dp.toPx())
                series.forEach { one ->
                    one.value(shown.second)?.let {
                        drawCircle(surface, 6.dp.toPx(), Offset(x(shown.first), y(it)))
                        drawCircle(one.color, 4.dp.toPx(), Offset(x(shown.first), y(it)))
                    }
                }
            }
        }
    }
}
