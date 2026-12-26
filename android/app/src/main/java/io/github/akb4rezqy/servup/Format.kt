package io.github.akb4rezqy.servup

import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToInt

fun bytes(value: Double?): String {
    if (value == null || !value.isFinite() || value < 0) return "—"
    val units = listOf("B", "KiB", "MiB", "GiB", "TiB")
    var size = value
    var unit = 0
    while (size >= 1024 && unit < units.lastIndex) {
        size /= 1024
        unit++
    }
    return if (size >= 100 || unit == 0) "${size.roundToInt()} ${units[unit]}" else String.format(Locale.US, "%.1f %s", size, units[unit])
}

fun percent(value: Double?): String = when {
    value == null || !value.isFinite() -> "—"
    value == 0.0 || value >= 10 -> "${value.roundToInt()}%"
    else -> String.format(Locale.US, "%.1f%%", value)
}

fun percentOf(used: Double, total: Double): Double = if (total <= 0) 0.0 else (used / total * 100).coerceIn(0.0, 100.0)

fun uptime(seconds: Double): String {
    val minutes = (seconds / 60).toLong()
    val days = minutes / 1440
    val hours = minutes % 1440 / 60
    return when {
        days > 0 -> "${days}d ${hours}h"
        hours > 0 -> "${hours}h ${minutes % 60}m"
        else -> "${minutes}m"
    }
}

fun instant(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()

private val dateTime = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)

fun dateTime(iso: String): String = instant(iso)?.atZone(ZoneId.systemDefault())?.format(dateTime) ?: iso

fun span(from: String, to: String): String {
    val start = instant(from) ?: return ""
    val end = instant(to) ?: return ""
    val seconds = Duration.between(start, end).seconds
    return if (seconds < 60) "${seconds}s" else uptime(seconds.toDouble())
}

/** The smallest 1, 2 or 5 times a power of ten at or above [value], so chart axes end on round numbers. */
fun niceCeiling(value: Double): Double {
    if (value <= 0) return 1.0
    val power = 10.0.pow(floor(log10(value)))
    return listOf(1, 2, 5, 10).first { value <= it * power * (1 + 1e-9) } * power
}

/** The same slug the panel's form suggests. */
fun slugify(name: String): String =
    name.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(50).trimEnd('-')
