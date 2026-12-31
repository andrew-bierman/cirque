package com.biermancollective.cirque.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.AlertSeverity
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.SummerMetrics
import com.biermancollective.cirque.model.WeatherAlert
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.ModelSpreadAndSnowpack
import com.biermancollective.cirque.util.SnowUncertaintySummary
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@Composable
internal fun ElevationBandSelector(
    selectedBand: ElevationBandKey,
    onSelectBand: (ElevationBandKey) -> Unit,
) {
    val bands = ElevationBandKey.entries
    SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
        bands.forEachIndexed { index, band ->
            SegmentedButton(
                selected = selectedBand == band,
                onClick = { onSelectBand(band) },
                shape = SegmentedButtonDefaults.itemShape(index = index, count = bands.size),
                modifier = Modifier.semantics { contentDescription = "${band.label} elevation band" },
            ) {
                Text(band.label)
            }
        }
    }
}

@Composable
internal fun HeroSnowfallCard(
    forecast: ForecastResponse,
    band: BandForecast,
    unitSystem: UnitSystem,
    madeLabel: String?,
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${band.band.label} • ${CirqueUnits.formatElevation(band.elevationM, unitSystem)}",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                )
                AssistChip(
                    onClick = {},
                    label = { Text(band.snowQuality.label) },
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = "Likely 24h Snowfall",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = CirqueUnits.formatSnowRange(band.snow24h, unitSystem),
                    style = MaterialTheme.typography.displaySmall,
                    fontWeight = FontWeight.Bold,
                )
                Text(
                    text = "Most likely: ${CirqueUnits.formatSnow(band.snow24h.p50Cm, unitSystem)} (p10–p90 spread)",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (madeLabel != null) {
                    Text(
                        text = madeLabel,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.testTag("forecast_made_at"),
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MetricTile(
                    label = "48h Range",
                    value = CirqueUnits.formatSnowRange(band.snow48h, unitSystem),
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = "7-Day Range",
                    value = CirqueUnits.formatSnowRange(band.snow7d, unitSystem),
                    modifier = Modifier.weight(1f),
                )
                MetricTile(
                    label = "Temp / Wind",
                    value = "${CirqueUnits.formatTemp(band.currentTempC, unitSystem)} • ${CirqueUnits.formatWind(band.currentWindKph, unitSystem)}",
                    modifier = Modifier.weight(1f),
                )
            }

            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = "Powder score ${String.format(Locale.US, "%.1f", band.powderScore)} / 10",
                    style = MaterialTheme.typography.titleSmall,
                )
                band.powderScoreBreakdown?.let {
                    Text(
                        text = it.summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            HorizontalDivider()

            Text(
                text = forecast.briefing.headline,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "${forecast.briefing.snowQualityNote} Best window: ${forecast.briefing.bestWindow}.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun MetricTile(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.semantics(mergeDescendants = true) {},
        shape = MaterialTheme.shapes.medium,
        tonalElevation = 2.dp,
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

@Composable
internal fun Past24hObservationsCard(
    observations: ObservationsResponse,
    unitSystem: UnitSystem,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Past 24h Observed Snow",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
            observations.stations.take(3).forEach { station ->
                val snow24h = station.takeUnless { it.isMissing(StationReading.SNOW_24H) }
                    ?.let { CirqueUnits.formatSnow(it.snow24hCm, unitSystem) }
                val insight = remember(station) { ModelSpreadAndSnowpack.deriveSnowpackInsight(station) }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "${station.stationName} (${station.network})",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            text = CirqueUnits.formatElevation(station.elevationM, unitSystem),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (insight.densityPct != null && insight.densityClass != null) {
                            Text(
                                text = "${insight.densityPct}% SWE density • ${insight.densityClass.label}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(
                            text = "Past 24h: ${snow24h ?: UNKNOWN_VALUE}",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary,
                            // A dash would be read out as punctuation, or not at all.
                            modifier = Modifier.semantics {
                                if (snow24h == null) contentDescription = "Past 24h: not reported"
                            },
                        )
                        Text(
                            text = "Base: ${CirqueUnits.formatSnow(station.snowDepthCm, unitSystem, decimals = 0)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            if (observations.unavailableStations.isNotEmpty()) {
                val names = observations.unavailableStations.joinToString(", ") { it.stationName }
                Text(
                    text = "No recent reading from $names.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
internal fun WeatherAlertsPanel(resortSlug: String, alerts: List<WeatherAlert>) {
    var expanded by rememberSaveable(resortSlug) { mutableStateOf(false) }
    val sortedAlerts = remember(alerts) { alerts.sortedBy { it.severity.ordinal } }
    val topAlert = sortedAlerts.firstOrNull()
    val topSeverity = topAlert?.severity ?: AlertSeverity.UNKNOWN
    val containerColor = when (topSeverity) {
        AlertSeverity.EXTREME, AlertSeverity.SEVERE -> MaterialTheme.colorScheme.errorContainer
        AlertSeverity.MODERATE -> MaterialTheme.colorScheme.tertiaryContainer
        AlertSeverity.MINOR, AlertSeverity.UNKNOWN -> MaterialTheme.colorScheme.secondaryContainer
    }
    val contentColor = when (topSeverity) {
        AlertSeverity.EXTREME, AlertSeverity.SEVERE -> MaterialTheme.colorScheme.onErrorContainer
        AlertSeverity.MODERATE -> MaterialTheme.colorScheme.onTertiaryContainer
        AlertSeverity.MINOR, AlertSeverity.UNKNOWN -> MaterialTheme.colorScheme.onSecondaryContainer
    }

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("weather_alerts_panel")
            .clickable { expanded = !expanded },
        colors = androidx.compose.material3.CardDefaults.cardColors(
            containerColor = containerColor,
            contentColor = contentColor,
        ),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Default.Warning, contentDescription = "Weather Alert")
                    Column {
                        Text(
                            text = "${alerts.size} Active Weather Alert${if (alerts.size == 1) "" else "s"}",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                        )
                        topAlert?.let { alert ->
                            Text(
                                text = alert.event,
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) "Collapse alerts" else "Expand alerts",
                )
            }

            AnimatedVisibility(visible = expanded) {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    sortedAlerts.forEach { alert ->
                        HorizontalDivider(color = contentColor.copy(alpha = 0.25f))
                        AlertItemRow(alert = alert)
                    }
                }
            }
        }
    }
}

@Composable
private fun AlertItemRow(alert: WeatherAlert) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = alert.event,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = alert.severity.label,
                style = MaterialTheme.typography.labelSmall,
            )
        }
        Text(
            text = alert.headline,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
        )
        Text(
            text = alert.description.take(280),
            style = MaterialTheme.typography.bodySmall,
        )
        Text(
            text = "Source: ${alert.source} · Expires ${alert.expiresAt.take(16).replace("T", " ")}",
            style = MaterialTheme.typography.labelSmall,
        )
    }
}

@Composable
internal fun SummerConditionsCard(
    band: BandForecast,
    unitSystem: UnitSystem,
) {
    val metrics: SummerMetrics? = band.summerMetrics
    ElevatedCard(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("summer_conditions_card"),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Summer Alpine & Trail Mode",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                if (metrics != null) {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.tertiaryContainer,
                    ) {
                        Text(
                            text = "Trail ${String.format(Locale.US, "%.1f", metrics.trailScore)}/10",
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onTertiaryContainer,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }
            }

            if (metrics != null) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column {
                        Text("Trail Condition", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(metrics.trailCondition.label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    }
                    Column {
                        Text("Lightning Risk", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(metrics.lightningRisk.label, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    }
                    Column {
                        Text("24h Precip", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(CirqueUnits.formatPrecip(metrics.precip24hMm, unitSystem), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    }
                }
                Text(
                    text = "Convective window: ${metrics.convectiveWindow} · Peak gust ${CirqueUnits.formatWind(metrics.peakGust24hKph, unitSystem)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                val (precipMm, peakGust) = remember(band.hourly, band.currentWindKph) {
                    var sumPrecip = 0.0
                    var maxGust = band.currentWindKph
                    val limit = minOf(24, band.hourly.size)
                    for (i in 0 until limit) {
                        val pt = band.hourly[i]
                        sumPrecip += pt.precipMm
                        if (i == 0 || pt.windGustKph > maxGust) {
                            maxGust = pt.windGustKph
                        }
                    }
                    sumPrecip to maxGust
                }
                Text(
                    text = "Alpine temp ${CirqueUnits.formatTemp(band.currentTempC, unitSystem)} · 24h precip ${CirqueUnits.formatPrecip(precipMm, unitSystem)} · Peak gust ${CirqueUnits.formatWind(peakGust, unitSystem)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
