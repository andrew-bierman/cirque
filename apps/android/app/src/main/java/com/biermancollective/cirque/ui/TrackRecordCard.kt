package com.biermancollective.cirque.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.TrackRecordDay
import com.biermancollective.cirque.model.TrackRecordResponse
import com.biermancollective.cirque.model.TrackRecordTruth
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.time.DateTimeException
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Keeps a trace of snow from filling the whole width in a dry spell. */
private const val MIN_SCALE_CM = 5.0

private val dayFormat = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)

private fun shortDate(date: String): String = try {
    LocalDate.parse(date).format(dayFormat)
} catch (_: DateTimeException) {
    date
}

/** The whole day in one sentence, for TalkBack. */
internal fun trackRecordDaySummary(day: TrackRecordDay, truth: TrackRecordTruth, unit: UnitSystem): String {
    fun snow(cm: Double) = CirqueUnits.formatSnow(cm, unit)
    return "${shortDate(day.date)}. Forecast ${snow(day.p10Cm)} to ${snow(day.p90Cm)}, " +
        "expected ${snow(day.p50Cm)}. ${truth.observedLabel} ${snow(day.observedCm)}, " +
        "${if (day.isInRange) "in" else "outside"} the forecast range."
}

/** Recent 24-hour forecasts for one mountain beside the snow that then fell. */
@Composable
internal fun TrackRecordCard(
    record: TrackRecordResponse?,
    hasFailed: Boolean,
    unitSystem: UnitSystem,
    onRetry: () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("track_record_card"),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Forecast Track Record",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
            when {
                record != null -> TrackRecordContent(record, unitSystem)
                hasFailed -> {
                    Note("Past forecasts could not be loaded.")
                    TextButton(
                        onClick = onRetry,
                        modifier = Modifier.testTag("track_record_retry"),
                    ) {
                        Text("Retry")
                    }
                }
                else -> Note("Loading past forecasts…")
            }
        }
    }
}

@Composable
private fun Note(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun TrackRecordContent(record: TrackRecordResponse, unitSystem: UnitSystem) {
    Text(
        text = record.headline,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
    )
    if (record.days.isNotEmpty()) {
        val rangeColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)
        val expectedColor = MaterialTheme.colorScheme.primary
        val observedColor = MaterialTheme.colorScheme.onSurface
        val scaleCm = record.days.maxOf { maxOf(it.p90Cm, it.observedCm, MIN_SCALE_CM) }

        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            LegendItem("Forecast range") { drawRange(rangeColor, 0f, size.width) }
            LegendItem("Expected") { drawCircle(expectedColor, 3.dp.toPx()) }
            LegendItem(record.truth.observedLabel) { drawDiamond(observedColor, center.x) }
        }
        record.days.forEach { day ->
            val summary = trackRecordDaySummary(day, record.truth, unitSystem)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clearAndSetSemantics { contentDescription = summary },
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text(
                    text = shortDate(day.date),
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.widthIn(min = 80.dp),
                )
                Canvas(
                    modifier = Modifier
                        .weight(1f)
                        .height(12.dp),
                ) {
                    fun x(cm: Double) = (cm / scaleCm).toFloat() * size.width
                    drawRange(rangeColor, x(day.p10Cm), x(day.p90Cm))
                    drawCircle(expectedColor, 3.dp.toPx(), Offset(x(day.p50Cm), center.y))
                    drawDiamond(observedColor, x(day.observedCm))
                }
                Text(
                    text = CirqueUnits.formatSnow(day.observedCm, unitSystem),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.End,
                    modifier = Modifier.widthIn(min = 52.dp),
                )
            }
        }
    }
    Note(record.truthNote)
}

@Composable
private fun LegendItem(label: String, draw: DrawScope.() -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Canvas(modifier = Modifier.size(12.dp), onDraw = draw)
        Text(text = label, style = MaterialTheme.typography.labelSmall)
    }
}

private fun DrawScope.drawRange(color: Color, from: Float, to: Float) {
    val thickness = 6.dp.toPx()
    drawRoundRect(
        color = color,
        topLeft = Offset(from, center.y - thickness / 2),
        size = Size(to - from, thickness),
        cornerRadius = CornerRadius(thickness / 2),
    )
}

private fun DrawScope.drawDiamond(color: Color, x: Float) {
    val radius = 5.dp.toPx()
    drawPath(
        path = Path().apply {
            moveTo(x, center.y - radius)
            lineTo(x + radius, center.y)
            lineTo(x, center.y + radius)
            lineTo(x - radius, center.y)
            close()
        },
        color = color,
    )
}
