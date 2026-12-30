package com.biermancollective.cirque.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.DailySummary
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.util.BandPhaseStatus
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.DailyWindHoldBadge
import com.biermancollective.cirque.util.ElevationBandBreakdown
import com.biermancollective.cirque.util.ModelSpreadAndSnowpack
import com.biermancollective.cirque.util.SnowUncertaintySummary
import com.biermancollective.cirque.util.TravelVisibility
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@Composable
internal fun ElevationBandBreakdownCard(
    forecast: ForecastResponse,
    selectedBand: ElevationBandKey,
    unitSystem: UnitSystem,
    onSelectBand: (ElevationBandKey) -> Unit,
) {
    val rows = remember(forecast) { ElevationBandBreakdown.derive(forecast) }
    val snowLineM = remember(forecast) { ElevationBandBreakdown.activeSnowLineM(forecast) }

    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("elevation_band_breakdown"),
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
                    text = "Elevation Snow Breakdown",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.semantics { heading() },
                )
                if (snowLineM != null) {
                    Text(
                        text = "Snow line ${CirqueUnits.formatElevation(snowLineM, unitSystem)}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            rows.forEach { row ->
                val isSelected = row.bandKey == selectedBand
                val elevationText = CirqueUnits.formatElevation(row.elevationM, unitSystem)
                val snow24hText = CirqueUnits.formatSnow(row.snow24h.p50Cm, unitSystem)
                val snow7dText = CirqueUnits.formatSnow(row.snow7d.p50Cm, unitSystem, decimals = 0)
                val tempText = CirqueUnits.formatTemp(row.currentTempC, unitSystem)
                val slrRounded = if (row.avgSlr24h.isFinite()) row.avgSlr24h.roundToInt() else 0
                val slrText = "$slrRounded:1 SLR"
                val phaseColor = when (row.phaseStatus) {
                    BandPhaseStatus.SNOW -> MaterialTheme.colorScheme.primary
                    BandPhaseStatus.SNOW_LINE -> MaterialTheme.colorScheme.tertiary
                    BandPhaseStatus.MIX_RISK -> MaterialTheme.colorScheme.error
                }

                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("band_breakdown_${row.bandKey.name.lowercase()}")
                        .clickable { onSelectBand(row.bandKey) }
                        .semantics(mergeDescendants = true) {
                            selected = isSelected
                            contentDescription = "${row.label} at $elevationText: " +
                                "24h $snow24hText, 7d $snow7dText, $tempText, $slrText, ${row.phaseStatus.label}"
                        },
                    shape = MaterialTheme.shapes.medium,
                    color = if (isSelected) {
                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f)
                    } else {
                        MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.4f)
                    },
                    border = if (isSelected) {
                        BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.6f))
                    } else {
                        null
                    },
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "${row.label} • $elevationText",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "$snow24hText (24h)",
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }

                        LinearProgressIndicator(
                            progress = { row.relativeSnow24hPct / 100f },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp)
                                .clearAndSetSemantics {},
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = "$tempText • $slrText • 7d $snow7dText",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = row.phaseStatus.label,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = phaseColor,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun TravelCorridorCard(data: TravelCorridorResponse) {
    val context = LocalContext.current
    val agencyUrl = remember(data) { TravelVisibility.agencyUrl(data) }
    val verifiedCheckpoints = remember(data) { TravelVisibility.verifiedCheckpoints(data) }
    Card(modifier = Modifier.fillMaxWidth()) {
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
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(
                        imageVector = Icons.Default.DirectionsCar,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                    )
                    Text(
                        text = "Ski-Access Road Status — ${data.corridor.roadway} ${data.corridor.name}",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                if (agencyUrl != null) {
                    IconButton(
                        onClick = {
                            runCatching {
                                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(agencyUrl))
                                context.startActivity(intent)
                            }
                        },
                    ) {
                        Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = "Official Agency Feed")
                    }
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                when (data.traction.status) {
                    "required" -> AssistChip(onClick = {}, label = { Text("Traction Law Required") })
                    "not_required" -> AssistChip(onClick = {}, label = { Text("No Active Traction Order") })
                }
                when (data.closure.status) {
                    "closed" -> AssistChip(onClick = {}, label = { Text("Road Closed") })
                    "directional" -> AssistChip(onClick = {}, label = { Text("Directional Hold / Closure") })
                }
            }

            if (
                data.traction.scope == "sampled_checkpoints_only" &&
                (
                    data.traction.status == "required" ||
                    data.traction.status == "not_required" ||
                    verifiedCheckpoints.isNotEmpty()
                )
            ) {
                Text(
                    text = "Sampled checkpoints only",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            if (verifiedCheckpoints.isNotEmpty()) {
                verifiedCheckpoints.forEach { checkpoint ->
                    Text(
                        text = "${checkpoint.name} (${checkpoint.direction}, MP ${String.format(Locale.US, "%.1f", checkpoint.milepost)}): ${checkpoint.code}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (data.road.status == "reported" && data.road.observations.isNotEmpty()) {
                data.road.observations.take(3).forEach { obs ->
                    Text(
                        text = "${obs.segment}: ${obs.condition}" +
                            (obs.restriction?.let { " ($it)" } ?: ""),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            if (data.alerts.status == "reported" && data.alerts.items.isNotEmpty()) {
                data.alerts.items.take(2).forEach { alert ->
                    Text(
                        text = alert.message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            Text(
                text = "Road conditions are separate from mountain snowfall forecasts.",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
internal fun DailyForecastCard(
    day: DailySummary,
    unitSystem: UnitSystem,
) {
    val windBadge = remember(day.gustMaxKph) { ModelSpreadAndSnowpack.windHoldBadge(day) }
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .semantics(mergeDescendants = true) {},
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "${day.dayName} • ${day.date}",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    if (windBadge != null) {
                        Text(
                            text = windBadge.label,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = if (windBadge == DailyWindHoldBadge.HIGH) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.tertiary
                            },
                        )
                    }
                }
                Text(
                    text = CirqueUnits.formatSnowRange(day.snow, unitSystem),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            Text(
                text = "${day.snowQuality.label} • ${day.confidencePct.roundToInt()}% conf • ${CirqueUnits.formatTemp(day.tempMinC, unitSystem)} to ${CirqueUnits.formatTemp(day.tempMaxC, unitSystem)} • Wind up to ${CirqueUnits.formatWind(day.gustMaxKph, unitSystem)}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                text = day.summary,
                style = MaterialTheme.typography.bodySmall,
            )
        }
    }
}

@Composable
internal fun ModelsAndPhysicsCard(
    forecast: ForecastResponse,
    band: BandForecast,
    unitSystem: UnitSystem,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
) {
    val spreadSummary = remember(forecast.models) {
        ModelSpreadAndSnowpack.summarizeModelSpread(forecast.models)
    }
    val headerSubtitle = remember(band.snow24h, band.avgSlr24h, forecast.briefing.modelAgreementPct) {
        val uncertainty = SnowUncertaintySummary.from(band.snow24h, forecast.briefing.modelAgreementPct)
        val slrRounded = if (band.avgSlr24h.isFinite()) band.avgSlr24h.roundToInt() else 0
        buildString {
            append(uncertainty.confidenceTier.label)
            append(" • ")
            append(forecast.briefing.modelAgreementPct.roundToInt())
            append("% agree")
            if (uncertainty.prob6InPct >= 10) {
                append(" • 6\"+ ")
                append(uncertainty.prob6InPct)
                append('%')
            }
            if (uncertainty.prob12InPct >= 10) {
                append(" • 12\"+ ")
                append(uncertainty.prob12InPct)
                append('%')
            }
            append(" • Avg SLR ")
            append(slrRounded)
            append(":1")
        }
    }
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onToggleExpand)
                    .semantics(mergeDescendants = true) {
                        stateDescription = if (expanded) "Expanded" else "Collapsed"
                    },
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Models & Physics",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = headerSubtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Icon(
                    imageVector = if (expanded) Icons.Default.ExpandLess else Icons.Default.ExpandMore,
                    contentDescription = if (expanded) "Collapse" else "Expand",
                )
            }

            AnimatedVisibility(visible = expanded) {
                Column(
                    modifier = Modifier.padding(top = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (spreadSummary != null && forecast.models.size > 1) {
                        Text(
                            text = "${spreadSummary.level.label} • 24h range ${CirqueUnits.formatSnow(spreadSummary.min24hCm, unitSystem)}–${CirqueUnits.formatSnow(spreadSummary.max24hCm, unitSystem)}",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    HorizontalDivider()
                    forecast.models.forEach { model ->
                        val barFraction = if (spreadSummary != null) {
                            (model.snow24hCm / spreadSummary.maxBar24hCm).toFloat().coerceIn(0f, 1f)
                        } else {
                            0f
                        }
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = model.displayName,
                                        style = MaterialTheme.typography.bodyMedium,
                                        fontWeight = FontWeight.Medium,
                                    )
                                    Text(
                                        text = "${model.provider} • ${String.format(Locale.US, "%.1f km", model.resolutionKm)} • ${(model.weight * 100).roundToInt()}% weight",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                                Text(
                                    text = "24h ${CirqueUnits.formatSnow(model.snow24hCm, unitSystem)} / 7d ${CirqueUnits.formatSnow(model.snow7dCm, unitSystem, decimals = 0)}",
                                    style = MaterialTheme.typography.bodySmall,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            if (spreadSummary != null && spreadSummary.max24hCm > 0.0) {
                                LinearProgressIndicator(
                                    progress = { barFraction },
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(4.dp)
                                        .clearAndSetSemantics {},
                                )
                            }
                        }
                    }

                    HorizontalDivider()
                    Text(
                        text = "Engine ${forecast.provenance.engineVersion} • ML ${forecast.provenance.mlModelVersion}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}
