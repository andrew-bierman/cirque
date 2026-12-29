package com.biermancollective.cirque.ui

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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.TravelVisibility
import com.biermancollective.cirque.util.UnitSystem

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
    onShare: (() -> Unit)? = null,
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
                    if (onShare != null) {
                        IconButton(onClick = onShare) {
                            Icon(Icons.Default.Share, contentDescription = "Share forecast")
                        }
                    }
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

                        item {
                            ElevationBandBreakdownCard(
                                forecast = forecast,
                                selectedBand = state.selectedBand,
                                unitSystem = unitSystem,
                                onSelectBand = onSelectBand,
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
                                    modifier = Modifier.semantics { heading() },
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
