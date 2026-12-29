package com.biermancollective.cirque.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Canvas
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.DirectionsCar
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Warning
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.AlertSeverity
import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.HourlyHighlights
import com.biermancollective.cirque.model.HourlyPoint
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.SummerMetrics
import com.biermancollective.cirque.model.WeatherAlert
import com.biermancollective.cirque.model.DailySummary
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.SnowUncertaintySummary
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
    seasonMode: SeasonMode = SeasonMode.WINTER,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onSelectBand: (ElevationBandKey) -> Unit,
    onToggleSave: (() -> Unit)?,
    onRetryTrackRecord: () -> Unit = {},
    now: Long = rememberNow(),
) {
    val status = state.forecastStatus(now)
    val activeAlerts = state.activeAlerts(now)
    val alertsMessage = state.alertsMessage(now)
    val observations = state.observations?.keepingRecentReadings(now)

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
                (state.isLoading || state.isRefreshing) && state.forecast == null -> {
                    // Scrollable so the pull-to-refresh gesture has a nested-scroll source.
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .testTag("forecast_loading"),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator()
                    }
                }
                state.errorMessage != null && state.forecast == null -> {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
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
                    var modelsExpanded by rememberSaveable { mutableStateOf(false) }

                    LazyColumn(
                        modifier = Modifier.fillMaxSize(),
                        contentPadding = PaddingValues(16.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                    ) {
                        status?.warning?.let { warning ->
                            item {
                                ForecastStatusBanner(
                                    text = "$warning ${status.madeLabel}",
                                    // Slow extras can still be loading after the forecast itself has arrived.
                                    onRetry = onRefresh.takeUnless {
                                        state.isRefreshing || (state.isLoading && state.isShowingCachedData)
                                    },
                                )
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
                                madeLabel = status?.takeIf { it.warning == null }?.madeLabel,
                            )
                        }

                        if (activeAlerts.isNotEmpty()) {
                            item {
                                WeatherAlertsPanel(resortSlug = forecast.resortSlug, alerts = activeAlerts)
                            }
                        }
                        if (alertsMessage != null) {
                            item {
                                Text(
                                    text = alertsMessage,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.testTag("alerts_status"),
                                )
                            }
                        }

                        // The API always sends summerMetrics, so only the user's season
                        // setting decides whether the summer card shows.
                        if (seasonMode == SeasonMode.SUMMER) {
                            item {
                                SummerConditionsCard(
                                    band = bandForecast,
                                    unitSystem = unitSystem,
                                )
                            }
                        }

                        if (bandForecast.hourly.isNotEmpty() || bandForecast.hourlyHighlights != null) {
                            item {
                                HourlyForecastSection(
                                    band = bandForecast,
                                    unitSystem = unitSystem,
                                )
                            }
                        }

                        observations?.takeIf {
                            it.stations.isNotEmpty() || it.unavailableStations.isNotEmpty()
                        }?.let { obs ->
                            item {
                                Past24hObservationsCard(
                                    observations = obs,
                                    unitSystem = unitSystem,
                                )
                            }
                        }

                        if (observations == null && state.haveObservationsFailed) {
                            item {
                                Text(
                                    text = "Station readings could not be loaded.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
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
                        if (state.hasTravelFailed) {
                            item {
                                Text(
                                    text = "Road status could not be checked.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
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

                        if (state.selectedPointLocation == null) {
                            item {
                                TrackRecordCard(
                                    record = state.trackRecord,
                                    hasFailed = state.hasTrackRecordFailed,
                                    unitSystem = unitSystem,
                                    onRetry = onRetryTrackRecord,
                                )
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
                else -> {
                    val hasTarget = state.selectedResortSlug != null || state.selectedPointLocation != null
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(24.dp)
                            .testTag("forecast_empty_fallback"),
                        contentAlignment = Alignment.Center,
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(
                                text = if (hasTarget) "Forecast not loaded" else "No forecast selected",
                                style = MaterialTheme.typography.titleMedium,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            Text(
                                text = if (hasTarget) {
                                    "Pull down or tap retry to reload this mountain forecast."
                                } else {
                                    "Return to Mountains to select a resort or peak."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            if (hasTarget) {
                                TextButton(onClick = onRefresh) {
                                    Text("Retry")
                                }
                            }
                            TextButton(onClick = onBack) {
                                Text("Back to Mountains")
                            }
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
private fun ForecastStatusBanner(text: String, onRetry: (() -> Unit)?) {
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("forecast_status"),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
    ) {
        Row(
            modifier = Modifier.padding(start = 12.dp, top = 4.dp, end = 4.dp, bottom = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = text,
                style = MaterialTheme.typography.labelMedium,
                modifier = Modifier
                    .weight(1f)
                    .padding(vertical = 6.dp),
            )
            if (onRetry != null) {
                TextButton(onClick = onRetry) {
                    Text("Retry")
                }
            }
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
                val snow24h = station.takeUnless { it.isMissing(StationReading.SNOW_24H) }
                    ?.let { CirqueUnits.formatSnow(it.snow24hCm, unitSystem) }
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

@Composable
private fun WeatherAlertsPanel(resortSlug: String, alerts: List<WeatherAlert>) {
    var expanded by rememberSaveable(resortSlug) { mutableStateOf(false) }
    val topAlert = alerts.minByOrNull { it.severity.ordinal }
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
                    alerts.forEach { alert ->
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
private fun SummerConditionsCard(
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
                val next24 = band.hourly.take(24)
                val precipMm = next24.sumOf { it.precipMm }
                val peakGust = next24.maxOfOrNull { it.windGustKph } ?: band.currentWindKph
                Text(
                    text = "Alpine temp ${CirqueUnits.formatTemp(band.currentTempC, unitSystem)} · 24h precip ${CirqueUnits.formatPrecip(precipMm, unitSystem)} · Peak gust ${CirqueUnits.formatWind(peakGust, unitSystem)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun HourlyForecastSection(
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

    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Canvas(
            modifier = Modifier
                .fillMaxWidth()
                .height(110.dp),
        ) {
            val w = size.width
            val h = size.height
            val maxSnow = points.maxOf { it.snowfallCm }.coerceAtLeast(1.0)
            val minTemp = points.minOf { it.tempC }
            val maxTemp = points.maxOf { it.tempC }
            val tempSpan = (maxTemp - minTemp).coerceAtLeast(1.0)

            drawLine(gridColor, Offset(0f, h * 0.5f), Offset(w, h * 0.5f), strokeWidth = 1.dp.toPx())

            val stepX = w / points.size.toFloat()
            val barW = (stepX * 0.55f).coerceAtLeast(2.dp.toPx())
            val tempPath = Path()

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
                text = "Line: Temp (${CirqueUnits.formatTemp(points.minOf { it.tempC }, unitSystem)}..${CirqueUnits.formatTemp(points.maxOf { it.tempC }, unitSystem)})",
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
