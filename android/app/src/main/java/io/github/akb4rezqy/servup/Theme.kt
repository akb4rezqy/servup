package io.github.akb4rezqy.servup

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/** The panel's colours that Material has no slot for. */
class Tones(
    val dark: Boolean,
    val ok: Color,
    val warn: Color,
    val bad: Color,
    val faint: Color,
    val track: Color,
    // Checked for colour-blind separation on this surface; keep the order.
    val chart: List<Color>,
)

private val darkTones = Tones(true, Color(0xFF3DD68C), Color(0xFFF5A623), Color(0xFFFF6369), Color(0xFF8A8A8A), Color(0xFF262626), listOf(Color(0xFF3987E5), Color(0xFF199E70), Color(0xFFC98500)))
private val lightTones = Tones(false, Color(0xFF067647), Color(0xFFAB570A), Color(0xFFC50000), Color(0xFF6E6E6E), Color(0xFFEBEBEB), listOf(Color(0xFF2A78D6), Color(0xFF1BAF7A), Color(0xFFEDA100)))

private val darkScheme = darkColorScheme(
    primary = Color(0xFFEDEDED), onPrimary = Color(0xFF0A0A0A),
    primaryContainer = Color(0xFF262626), onPrimaryContainer = Color(0xFFEDEDED),
    secondary = Color(0xFF52A8FF), onSecondary = Color(0xFF0A0A0A),
    secondaryContainer = Color(0xFF2A2A2A), onSecondaryContainer = Color(0xFFEDEDED),
    tertiary = Color(0xFF3DD68C), onTertiary = Color(0xFF0A0A0A),
    background = Color(0xFF0A0A0A), onBackground = Color(0xFFEDEDED),
    surface = Color(0xFF0A0A0A), onSurface = Color(0xFFEDEDED),
    surfaceVariant = Color(0xFF1A1A1A), onSurfaceVariant = Color(0xFFA1A1A1),
    surfaceContainerLowest = Color(0xFF0A0A0A), surfaceContainerLow = Color(0xFF111111),
    surfaceContainer = Color(0xFF111111), surfaceContainerHigh = Color(0xFF171717), surfaceContainerHighest = Color(0xFF1F1F1F),
    outline = Color(0xFF737373), outlineVariant = Color(0xFF262626),
    error = Color(0xFFFF6369), onError = Color(0xFF0A0A0A),
)
private val lightScheme = lightColorScheme(
    primary = Color(0xFF171717), onPrimary = Color.White,
    primaryContainer = Color(0xFFEBEBEB), onPrimaryContainer = Color(0xFF171717),
    secondary = Color(0xFF0761D1), onSecondary = Color.White,
    secondaryContainer = Color(0xFFEBEBEB), onSecondaryContainer = Color(0xFF171717),
    tertiary = Color(0xFF067647), onTertiary = Color.White,
    background = Color(0xFFFAFAFA), onBackground = Color(0xFF171717),
    surface = Color(0xFFFAFAFA), onSurface = Color(0xFF171717),
    surfaceVariant = Color(0xFFF2F2F2), onSurfaceVariant = Color(0xFF4D4D4D),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color.White,
    surfaceContainer = Color.White, surfaceContainerHigh = Color.White, surfaceContainerHighest = Color(0xFFF2F2F2),
    outline = Color(0xFF8F8F8F), outlineVariant = Color(0xFFE3E3E3),
    error = Color(0xFFC50000), onError = Color.White,
)

val LocalTones = staticCompositionLocalOf { darkTones }

@Composable
fun ServupTheme(dark: Boolean, content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalTones provides if (dark) darkTones else lightTones) {
        MaterialTheme(
            colorScheme = if (dark) darkScheme else lightScheme,
            shapes = Shapes(small = RoundedCornerShape(8.dp), medium = RoundedCornerShape(12.dp), large = RoundedCornerShape(16.dp)),
            content = content,
        )
    }
}
