package com.biermancollective.cirque.ui

import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.CompareArrows
import androidx.compose.material.icons.filled.Analytics
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Terrain
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.evaluatePowderAlerts
import com.biermancollective.cirque.model.mergeAlertResorts
import com.biermancollective.cirque.ui.theme.CirqueTheme
import com.biermancollective.cirque.util.ForecastShare
import kotlinx.serialization.encodeToString

enum class CirqueTab(val label: String, val icon: ImageVector) {
    MOUNTAINS("Mountains", Icons.Default.Terrain),
    COMPARE("Compare", Icons.AutoMirrored.Filled.CompareArrows),
    MAP("Map", Icons.Default.Map),
    ACCURACY("Accuracy", Icons.Default.Analytics),
    SETTINGS("Settings", Icons.Default.Settings),
}

@Composable
fun CirqueApp(
    viewModel: CirqueViewModel = viewModel(),
    pendingDeepLinkSlug: String? = null,
    onDeepLinkConsumed: () -> Unit = {},
) {
    CirqueApp(
        viewModel = viewModel,
        initialShowingForecast = false,
        initialForecastSlug = null,
        initialPointForecastJson = null,
        pendingDeepLinkSlug = pendingDeepLinkSlug,
        onDeepLinkConsumed = onDeepLinkConsumed,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CirqueApp(
    viewModel: CirqueViewModel,
    initialShowingForecast: Boolean,
    initialForecastSlug: String?,
    initialPointForecastJson: String?,
    pendingDeepLinkSlug: String? = null,
    onDeepLinkConsumed: () -> Unit = {},
) {
    val context = LocalContext.current
    val unitSystem by viewModel.unitSystem.collectAsState()
    val themePreference by viewModel.themePreference.collectAsState()
    val seasonMode by viewModel.seasonMode.collectAsState()
    val savedSlugs by viewModel.savedResortSlugs.collectAsState()
    val mountainsState by viewModel.mountainsState.collectAsState()
    val forecastState by viewModel.forecastState.collectAsState()
    val compareState by viewModel.compareState.collectAsState()
    val accuracyState by viewModel.accuracyState.collectAsState()
    val powderAlertRules by viewModel.powderAlertRules.collectAsState()
    val dashboardLeaders = mountainsState.dashboard?.leaders.orEmpty()
    val trackedForecasts = remember(dashboardLeaders, compareState.items) {
        mergeAlertResorts(dashboardLeaders, compareState.items)
    }
    val powderAlertMatches = remember(trackedForecasts, powderAlertRules) {
        evaluatePowderAlerts(trackedForecasts, powderAlertRules)
    }
    val mapLeaders = remember(dashboardLeaders, compareState.items) {
        mergeMapLeaders(dashboardLeaders, compareState.items)
    }
    val resortNames = remember(mountainsState.resorts) {
        mountainsState.resorts.associate { it.slug to it.name }
    }
    // Keeps each tab's scroll position and screen-local state while another tab,
    // a forecast or the alerts screen is on top.
    val tabStateHolder = rememberSaveableStateHolder()

    var selectedTab by rememberSaveable { mutableStateOf(CirqueTab.MOUNTAINS) }
    var showingForecast by rememberSaveable { mutableStateOf(initialShowingForecast) }
    var showingAlerts by rememberSaveable { mutableStateOf(false) }
    var activeForecastSlug by rememberSaveable { mutableStateOf(initialForecastSlug) }
    var activePointForecastJson by rememberSaveable { mutableStateOf(initialPointForecastJson) }

    fun openResort(slug: String) {
        activeForecastSlug = slug
        activePointForecastJson = null
        viewModel.openResortForecast(slug)
        showingForecast = true
    }

    fun openPoint(result: SearchLocationResult) {
        val curatedSlug = result.slug?.takeIf { result.isCurated && it.isNotBlank() }
        if (curatedSlug != null) {
            openResort(curatedSlug)
        } else {
            activeForecastSlug = null
            activePointForecastJson = runCatching {
                CirqueApiClient.json.encodeToString(result)
            }.getOrNull()
            viewModel.openPointForecast(result)
            showingForecast = true
        }
    }

    fun closeForecast() {
        viewModel.cancelForecastLoad()
        showingForecast = false
        activeForecastSlug = null
        activePointForecastJson = null
    }

    LaunchedEffect(selectedTab) {
        if (selectedTab == CirqueTab.COMPARE && compareState.items.isEmpty() && !compareState.isLoading) {
            viewModel.loadCompare(isRefresh = false)
        }
    }

    LaunchedEffect(showingForecast, activeForecastSlug, activePointForecastJson) {
        if (
            showingForecast &&
            forecastState.forecast == null &&
            !forecastState.isLoading &&
            !forecastState.isRefreshing &&
            forecastState.errorMessage == null
        ) {
            val savedSlug = activeForecastSlug
            val savedPoint = activePointForecastJson?.let { raw ->
                runCatching {
                    CirqueApiClient.json.decodeFromString<SearchLocationResult>(raw)
                }.getOrNull()
            }
            when {
                savedSlug != null -> viewModel.openResortForecast(savedSlug)
                savedPoint != null -> viewModel.openPointForecast(savedPoint)
                else -> {
                    activePointForecastJson = null
                    showingForecast = false
                }
            }
        }
    }

    // After the restore effect above, so a new link wins over a forecast restored with the screen.
    LaunchedEffect(pendingDeepLinkSlug) {
        if (pendingDeepLinkSlug != null) {
            openResort(pendingDeepLinkSlug)
            showingAlerts = false
            onDeepLinkConsumed()
        }
    }

    BackHandler(enabled = showingForecast) {
        closeForecast()
    }

    BackHandler(enabled = showingAlerts && !showingForecast) {
        showingAlerts = false
    }

    CirqueTheme(themePreference = themePreference) {
        if (showingForecast) {
            val activeSlug = forecastState.selectedResortSlug ?: activeForecastSlug
            // Null for a point on the map, and for a slug that no known resort has.
            val shareText = activeSlug?.let { slug ->
                val name = forecastState.forecast?.resortName ?: resortNames[slug]
                name?.let {
                    ForecastShare.text(
                        slug = slug,
                        name = it,
                        forecast = forecastState.forecast,
                        band = forecastState.selectedBand,
                        unitSystem = unitSystem,
                    )
                }
            }
            ResortForecastScreen(
                state = forecastState,
                isSaved = activeSlug != null && activeSlug in savedSlugs,
                unitSystem = unitSystem,
                seasonMode = seasonMode,
                onBack = ::closeForecast,
                onRefresh = { viewModel.refreshForecast() },
                onSelectBand = { viewModel.selectElevationBand(it) },
                onToggleSave = activeSlug?.let { slug -> { viewModel.toggleSavedResort(slug) } },
                onRetryTrackRecord = viewModel::retryTrackRecord,
                onShare = shareText?.let { text -> { context.openShareSheet(text) } },
            )
        } else if (showingAlerts) {
            PowderAlertsScreen(
                rules = powderAlertRules,
                matches = powderAlertMatches,
                resorts = mountainsState.resorts,
                hasForecasts = trackedForecasts.isNotEmpty(),
                isShowingCachedData = mountainsState.isShowingCachedData,
                cachedAtEpochMs = mountainsState.cachedAtEpochMs,
                unitSystem = unitSystem,
                onBack = { showingAlerts = false },
                onAddRule = viewModel::addPowderAlertRule,
                onToggleRule = viewModel::togglePowderAlertRule,
                onDeleteRule = viewModel::deletePowderAlertRule,
                onSelectResort = ::openResort,
                isUpdating = mountainsState.isLoading || mountainsState.isRefreshing,
            )
        } else {
            Scaffold(
                topBar = {
                    TopAppBar(
                        title = { Text(selectedTab.label) },
                        actions = {
                            IconButton(onClick = { showingAlerts = true }) {
                                BadgedBox(
                                    badge = {
                                        if (powderAlertMatches.isNotEmpty()) {
                                            Badge { Text(powderAlertMatches.size.toString()) }
                                        }
                                    },
                                ) {
                                    Icon(
                                        Icons.Default.Notifications,
                                        contentDescription = "Powder alerts",
                                    )
                                }
                            }
                        },
                    )
                },
                bottomBar = {
                    NavigationBar {
                        CirqueTab.entries.forEach { tab ->
                            NavigationBarItem(
                                selected = selectedTab == tab,
                                onClick = { selectedTab = tab },
                                icon = { Icon(tab.icon, contentDescription = tab.label) },
                                label = { Text(tab.label) },
                            )
                        }
                    }
                },
            ) { innerPadding ->
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                ) {
                    tabStateHolder.SaveableStateProvider(selectedTab.name) {
                        when (selectedTab) {
                            CirqueTab.MOUNTAINS -> MountainsScreen(
                                state = mountainsState,
                                savedSlugs = savedSlugs,
                                unitSystem = unitSystem,
                                onSearchQueryChange = viewModel::onSearchQueryChange,
                                onClearSearch = viewModel::clearSearch,
                                onRefresh = { viewModel.loadMountains(isRefresh = true) },
                                onToggleSave = viewModel::toggleSavedResort,
                                onSelectResort = ::openResort,
                                onSelectSearchResult = ::openPoint,
                            )

                            CirqueTab.COMPARE -> CompareScreen(
                                state = compareState,
                                savedSlugs = savedSlugs,
                                unitSystem = unitSystem,
                                onRefresh = { viewModel.loadCompare(isRefresh = true) },
                                onSelectSort = viewModel::setCompareSort,
                                onToggleSavedOnly = viewModel::setCompareSavedOnly,
                                onSelectResort = ::openResort,
                                resortNames = resortNames,
                            )

                            CirqueTab.MAP -> MapScreen(
                                resorts = mountainsState.resorts,
                                leaders = mapLeaders,
                                unitSystem = unitSystem,
                                onSelectResort = ::openResort,
                                isLoading = mountainsState.isLoading || mountainsState.isRefreshing,
                                errorMessage = mountainsState.errorMessage,
                                onRetry = { viewModel.loadMountains(isRefresh = true) },
                                hasRanking = mountainsState.dashboard != null,
                            )

                            CirqueTab.ACCURACY -> AccuracyScreen(
                                state = accuracyState,
                                unitSystem = unitSystem,
                                onRefresh = { viewModel.loadAccuracy(isRefresh = true) },
                            )

                            CirqueTab.SETTINGS -> SettingsScreen(
                                unitSystem = unitSystem,
                                themePreference = themePreference,
                                seasonMode = seasonMode,
                                onSelectUnitSystem = viewModel::setUnitSystem,
                                onSelectThemePreference = viewModel::setThemePreference,
                                onSelectSeasonMode = viewModel::setSeasonMode,
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun Context.openShareSheet(text: String) {
    val send = Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_TEXT, text)
    startActivity(Intent.createChooser(send, null))
}
