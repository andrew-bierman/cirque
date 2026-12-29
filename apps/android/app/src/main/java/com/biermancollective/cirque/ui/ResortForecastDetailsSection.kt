package com.biermancollective.cirque.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.DailySummary
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.SnowUncertaintySummary
import com.biermancollective.cirque.util.TravelVisibility
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@Composable
fun TravelCorridorCard(data: TravelCorridorResponse) {
    val context = LocalContext.current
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
                val agencyUrl = TravelVisibility.agencyUrl(data)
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

            val verifiedCheckpoints = TravelVisibility.verifiedCheckpoints(data)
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
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${day.dayName} • ${day.date}",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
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
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(16.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onToggleExpand),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    val uncertainty = SnowUncertaintySummary.from(band.snow24h, forecast.briefing.modelAgreementPct)
                    val probSuffix = buildList {
                        if (uncertainty.prob6InPct >= 10) add("6\"+ ${uncertainty.prob6InPct}%")
                        if (uncertainty.prob12InPct >= 10) add("12\"+ ${uncertainty.prob12InPct}%")
                    }.joinToString(" • ")
                    Text(
                        text = "Models & Physics",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = buildString {
                            append("${uncertainty.confidenceTier.label} • ${forecast.briefing.modelAgreementPct.roundToInt()}% agree")
                            if (probSuffix.isNotEmpty()) append(" • $probSuffix")
                            append(" • Avg SLR ${String.format(Locale.US, "%.0f:1", band.avgSlr24h)}")
                        },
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
                    HorizontalDivider()
                    forecast.models.forEach { model ->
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
