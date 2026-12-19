package com.biermancollective.cirque.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.DailySummary
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.TravelVisibility
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ResortForecastScreen(
    state: ForecastUiState,
    isSaved: Boolean,
    unitSystem: UnitSystem,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onSelectBand: (ElevationBandKey) -> Unit,
    onToggleSave: (() -> Unit)?,
) {
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(
                            text = state.forecast?.resortName
                                ?: state.selectedPointLocation?.name
                                ?: "Mountain Forecast",
                            maxLines = 1,
                        )
                        state.forecast?.region?.let { region ->
                            Text(
                                text = region,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                            )
                        }
                    }
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
                actions = {
                    if (onToggleSave != null) {
                        IconButton(onClick = onToggleSave) {
                            Icon(
                                imageVector = if (isSaved) Icons.Filled.Star else Icons.Outlined.StarOutline,
                                contentDescription = if (isSaved) "Remove from saved" else "Save mountain",
                            )
                        }
                    }
                },
            )
        },
    ) { innerPadding ->
        PullToRefreshBox(
            isRefreshing = state.isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            when {
                state.isLoading && state.forecast == null -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                }
                state.errorMessage != null && state.forecast == null -> {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(24.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(
                                text = "Forecast unavailable",
                                style = MaterialTheme.typography.titleMedium,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = state.errorMessage,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            TextButton(onClick = onRefresh) {
                                Text("Retry")
                            }
                        }
                    }
                }
                state.forecast != null -> {
                    val forecast = state.forecast
                    val bandForecast = forecast.bands.forKey(state.selectedBand)
                    var modelsExpanded by remember { mutableStateOf(false) }

                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        if (state.isShowingCachedData) {
                            item {
                                OfflineCacheBanner(cachedAtEpochMs = state.cachedAtEpochMs)
                            }
                        }

                        item {
                            ElevationBandSelector(
                                selectedBand = state.selectedBand,
                                onSelectBand = onSelectBand,
                            )
                        }

                        item {
                            HeroSnowfallCard(
                                forecast = forecast,
                                band = bandForecast,
                                unitSystem = unitSystem,
                            )
                        }

                        state.observations?.takeIf { it.stations.isNotEmpty() }?.let { obs ->
                            item {
                                Past24hObservationsCard(
                                    observations = obs,
                                    unitSystem = unitSystem,
                                )
                            }
                        }

                        state.travelCorridor
                            ?.takeIf { TravelVisibility.hasVerifiedTravelData(it) }
                            ?.let { travel ->
                                item {
                                    TravelCorridorCard(data = travel)
                                }
                            }

                        if (bandForecast.daily.isNotEmpty()) {
                            item {
                                Text(
                                    text = "7-Day Mountain Forecast",
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                            items(
                                items = bandForecast.daily,
                                key = { it.date },
                            ) { day ->
                                DailyForecastCard(day = day, unitSystem = unitSystem)
                            }
                        }

                        item {
                            ModelsAndPhysicsCard(
                                forecast = forecast,
                                band = bandForecast,
                                unitSystem = unitSystem,
                                expanded = modelsExpanded,
                                onToggleExpand = { modelsExpanded = !modelsExpanded },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ElevationBandSelector(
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
            ) {
                Text(band.label)
            }
        }
    }
}

@Composable
private fun HeroSnowfallCard(
    forecast: ForecastResponse,
    band: BandForecast,
    unitSystem: UnitSystem,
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
        modifier = modifier,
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
private fun Past24hObservationsCard(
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
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(
                            text = "Past 24h: ${CirqueUnits.formatSnow(station.snow24hCm, unitSystem)}",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary,
                        )
                        Text(
                            text = "Base: ${CirqueUnits.formatSnow(station.snowDepthCm, unitSystem, decimals = 0)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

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
                        Icon(Icons.Default.OpenInNew, contentDescription = "Official Agency Feed")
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
private fun DailyForecastCard(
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
                text = "${day.snowQuality.label} • ${CirqueUnits.formatTemp(day.tempMinC, unitSystem)} to ${CirqueUnits.formatTemp(day.tempMaxC, unitSystem)} • Wind up to ${CirqueUnits.formatWind(day.gustMaxKph, unitSystem)}",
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
private fun ModelsAndPhysicsCard(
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
                    Text(
                        text = "Models & Physics",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "Model agreement ${forecast.briefing.modelAgreementPct.roundToInt()}% • Avg SLR ${String.format(Locale.US, "%.0f:1", band.avgSlr24h)}",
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
                        text = "Engine ${forecast.provenance.engineVersion} • ML ${forecast.provenance.mlModelVersion} • Cache: ${forecast.provenance.cacheStatus}",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}
