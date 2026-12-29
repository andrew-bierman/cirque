package com.biermancollective.cirque.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.HourlyHighlights
import com.biermancollective.cirque.model.HourlyPoint
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@Composable
internal fun HourlyForecastSection(
    band: BandForecast,
    unitSystem: UnitSystem,
) {
    val points = remember(band.hourly) { band.hourly.take(24) }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("hourly_forecast_section"),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "Hourly Snow & Temp (Next 24h)",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )

            band.hourlyHighlights?.let { highlights ->
                HourlyHighlightsRow(highlights = highlights, unitSystem = unitSystem)
            }

            if (points.size >= 2) {
                HourlySnowTempChart(points = points, unitSystem = unitSystem)
            }

            if (points.isNotEmpty()) {
                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    // Index in the key: a DST fall-back repeats a local hour, and duplicate keys crash.
                    itemsIndexed(points, key = { index, hour -> "$index-${hour.time}" }) { _, hour ->
                        HourlyStripCard(hour = hour, unitSystem = unitSystem)
                    }
                }
            }
        }
    }
}

@Composable
private fun HourlyHighlightsRow(
    highlights: HourlyHighlights,
    unitSystem: UnitSystem,
) {
    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        highlights.peakSnowHour?.let { peak ->
            item {
                HighlightPill(
                    title = "Peak Snow",
                    value = CirqueUnits.formatSnow(peak.snowfallCm, unitSystem),
                    detail = CirqueUnits.formatShortHour(peak.time),
                )
            }
        }
        highlights.peakGustHour?.let { gust ->
            item {
                HighlightPill(
                    title = "Peak Gust",
                    value = CirqueUnits.formatWind(gust.windGustKph, unitSystem),
                    detail = CirqueUnits.formatShortHour(gust.time),
                )
            }
        }
        item {
            HighlightPill(
                title = "Temp Range",
                value = "${CirqueUnits.formatTemp(highlights.minTempC, unitSystem)}–${CirqueUnits.formatTemp(highlights.maxTempC, unitSystem)}",
                detail = "24h band",
            )
        }
        item {
            HighlightPill(
                title = "72h Total",
                value = CirqueUnits.formatSnow(highlights.total72hSnowCm, unitSystem),
                detail = "7d ${CirqueUnits.formatSnow(highlights.total7dSnowCm, unitSystem)}",
            )
        }
    }
}

@Composable
private fun HighlightPill(
    title: String,
    value: String,
    detail: String,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = detail,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun HourlySnowTempChart(
    points: List<HourlyPoint>,
    unitSystem: UnitSystem,
) {
    val barColor = MaterialTheme.colorScheme.primary
    val tempColor = MaterialTheme.colorScheme.tertiary
    val gridColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)
    val tempPath = remember { Path() }
    val bounds = remember(points) {
        var maxSnow = 1.0
        var minTemp = Double.POSITIVE_INFINITY
        var maxTemp = Double.NEGATIVE_INFINITY
        for (pt in points) {
            if (pt.snowfallCm > maxSnow) maxSnow = pt.snowfallCm
            if (pt.tempC < minTemp) minTemp = pt.tempC
            if (pt.tempC > maxTemp) maxTemp = pt.tempC
        }
        Triple(maxSnow, minTemp, maxTemp)
    }
    val (maxSnow, minTemp, maxTemp) = bounds
    val tempSpan = (maxTemp - minTemp).coerceAtLeast(1.0)

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(110.dp),
        ) {
            val w = size.width
            val h = size.height

            drawLine(gridColor, Offset(0f, h * 0.5f), Offset(w, h * 0.5f), strokeWidth = 1.dp.toPx())

            val stepX = w / points.size.toFloat()
            val barW = (stepX * 0.55f).coerceAtLeast(2.dp.toPx())
            tempPath.reset()

            points.forEachIndexed { idx, pt ->
                val xCenter = idx * stepX + stepX * 0.5f
                val snowFrac = (pt.snowfallCm / maxSnow).toFloat().coerceIn(0f, 1f)
                val barH = snowFrac * (h * 0.78f)
                if (barH > 0.5f) {
                    drawRoundRect(
                        color = barColor.copy(alpha = 0.75f),
                        topLeft = Offset(xCenter - barW / 2f, h - barH),
                        size = Size(barW, barH),
                        cornerRadius = CornerRadius(2.dp.toPx(), 2.dp.toPx()),
                    )
                }

                val tempNorm = ((pt.tempC - minTemp) / tempSpan).toFloat().coerceIn(0f, 1f)
                val yTemp = h * 0.85f - tempNorm * (h * 0.70f)
                if (idx == 0) {
                    tempPath.moveTo(xCenter, yTemp)
                } else {
                    tempPath.lineTo(xCenter, yTemp)
                }
            }

            drawPath(
                path = tempPath,
                color = tempColor,
                style = Stroke(width = 2.dp.toPx()),
            )
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = "Bars: Snowfall (${CirqueUnits.snowUnitLabel(unitSystem)}/hr)",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = "Line: Temp (${CirqueUnits.formatTemp(minTemp, unitSystem)}..${CirqueUnits.formatTemp(maxTemp, unitSystem)})",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.tertiary,
            )
        }
    }
}

@Composable
private fun HourlyStripCard(
    hour: HourlyPoint,
    unitSystem: UnitSystem,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
    ) {
        Column(
            modifier = Modifier
                .width(74.dp)
                .padding(horizontal = 8.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = CirqueUnits.formatShortHour(hour.time),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = CirqueUnits.formatTemp(hour.tempC, unitSystem),
                style = MaterialTheme.typography.bodySmall,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = CirqueUnits.formatSnow(hour.snowfallCm, unitSystem),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
            )
            if (hour.snowP90Cm > hour.snowP10Cm) {
                Text(
                    text = CirqueUnits.formatSnowRange(
                        com.biermancollective.cirque.model.SnowRange(
                            p10Cm = hour.snowP10Cm,
                            p50Cm = hour.snowfallCm,
                            p90Cm = hour.snowP90Cm,
                        ),
                        unitSystem,
                    ),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
            Text(
                text = CirqueUnits.formatWind(hour.windGustKph, unitSystem),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = "${hour.precipProbPct.roundToInt()}%",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
