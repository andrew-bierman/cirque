package com.biermancollective.cirque.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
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
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.TrackRecordDay
import com.biermancollective.cirque.model.TrackRecordResponse
import com.biermancollective.cirque.model.TrackRecordTruth
import com.biermancollective.cirque.util.CalendarDay
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.TrackRecordDayAnalysis
import com.biermancollective.cirque.util.TrackRecordOutcome
import com.biermancollective.cirque.util.TrackRecordStats
import com.biermancollective.cirque.util.TrackRecordSummary
import com.biermancollective.cirque.util.UnitSystem

/** Keeps a trace of snow from filling the whole width in a dry spell. */
private const val MIN_SCALE_CM = 5.0

/** The whole day in one sentence, for TalkBack. */
internal fun trackRecordDaySummary(day: TrackRecordDay, truth: TrackRecordTruth, unit: UnitSystem): String {
    fun snow(cm: Double) = CirqueUnits.formatSnow(cm, unit)
    return "${CalendarDay.label(day.date)}. Forecast ${snow(day.p10Cm)} to ${snow(day.p90Cm)}, " +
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
    val summary = remember(record.days) { TrackRecordStats.summarize(record.days) }
    val analysisByDate = remember(summary) {
        summary?.days?.associateBy { it.day.date }.orEmpty()
    }
    var selectedDate by rememberSaveable(record.resortSlug) { mutableStateOf<String?>(null) }
    val inspected = if (selectedDate == null) null else analysisByDate[selectedDate]

    Text(
        text = record.headline,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
    )
    if (summary != null) {
        TrackRecordSummaryRow(summary = summary, unitSystem = unitSystem)
    }
    if (record.days.isNotEmpty()) {
        val rangeColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.35f)
        val expectedColor = MaterialTheme.colorScheme.primary
        val observedColor = MaterialTheme.colorScheme.onSurface
        val scaleCm = remember(record.days) {
            record.days.maxOf { maxOf(it.p90Cm, it.observedCm, MIN_SCALE_CM) }
        }
        val daySummaries = remember(record.days, record.truth, unitSystem) {
            record.days.map { trackRecordDaySummary(it, record.truth, unitSystem) }
        }
        val legendDiamondPath = remember { Path() }

        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            LegendItem("Forecast range") { drawRange(rangeColor, 0f, size.width) }
            LegendItem("Expected") { drawCircle(expectedColor, 3.dp.toPx()) }
            LegendItem(record.truth.observedLabel) { drawDiamond(observedColor, center.x, legendDiamondPath) }
        }
        record.days.forEachIndexed { index, day ->
            val isSelected = day.date == inspected?.day?.date
            val daySummary = daySummaries[index]
            val rowDiamondPath = remember(day.date) { Path() }
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { selectedDate = if (isSelected) null else day.date }
                    .clearAndSetSemantics {
                        contentDescription = daySummary
                        selected = isSelected
                    },
                shape = MaterialTheme.shapes.small,
                color = if (isSelected) {
                    MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
                } else {
                    Color.Transparent
                },
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = CalendarDay.label(day.date),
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
                        drawDiamond(observedColor, x(day.observedCm), rowDiamondPath)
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
        if (inspected != null) {
            TrackRecordDayInspector(
                analysis = inspected,
                truth = record.truth,
                unitSystem = unitSystem,
            )
        }
    }
    Note(record.truthNote)
}

@Composable
private fun TrackRecordSummaryRow(
    summary: TrackRecordSummary,
    unitSystem: UnitSystem,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("track_record_summary_row"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        SummaryStatChip(
            label = "In Range",
            value = "${summary.hitRatePct}% (${summary.inRangeDays}/${summary.totalDays})",
            modifier = Modifier.weight(1f),
        )
        SummaryStatChip(
            label = "Avg Miss",
            value = CirqueUnits.formatSnow(summary.maeCm, unitSystem),
            modifier = Modifier.weight(1f),
        )
        SummaryStatChip(
            label = "Bias",
            value = summary.bias.label,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun SummaryStatChip(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.small,
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
    ) {
        Column(modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp)) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
private fun TrackRecordDayInspector(
    analysis: TrackRecordDayAnalysis,
    truth: TrackRecordTruth,
    unitSystem: UnitSystem,
) {
    val day = analysis.day
    val outcomeColor = when (analysis.outcome) {
        TrackRecordOutcome.IN_RANGE -> MaterialTheme.colorScheme.primary
        TrackRecordOutcome.ABOVE_RANGE -> MaterialTheme.colorScheme.tertiary
        TrackRecordOutcome.BELOW_RANGE -> MaterialTheme.colorScheme.error
    }
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("track_record_day_inspector"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = CalendarDay.label(day.date),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = analysis.outcome.label,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = outcomeColor,
                )
            }
            Text(
                text = "Forecast ${CirqueUnits.formatSnow(day.p10Cm, unitSystem)}–${CirqueUnits.formatSnow(day.p90Cm, unitSystem)} (p50 ${CirqueUnits.formatSnow(day.p50Cm, unitSystem)})",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = "${truth.observedLabel}: ${CirqueUnits.formatSnow(day.observedCm, unitSystem)} (${TrackRecordStats.formatSignedDelta(analysis.deltaCm, unitSystem)} vs p50)",
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Medium,
            )
        }
    }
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

private fun DrawScope.drawDiamond(color: Color, x: Float, path: Path) {
    val radius = 5.dp.toPx()
    path.reset()
    path.moveTo(x, center.y - radius)
    path.lineTo(x + radius, center.y)
    path.lineTo(x, center.y + radius)
    path.lineTo(x - radius, center.y)
    path.close()
    drawPath(path = path, color = color)
}
