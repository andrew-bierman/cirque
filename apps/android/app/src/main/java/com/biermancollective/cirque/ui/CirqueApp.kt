package com.biermancollective.cirque.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Analytics
import androidx.compose.material.icons.filled.CompareArrows
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Terrain
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.lifecycle.viewmodel.compose.viewModel
import com.biermancollective.cirque.ui.theme.CirqueTheme

enum class CirqueTab(val label: String, val icon: ImageVector) {
    MOUNTAINS("Mountains", Icons.Default.Terrain),
    COMPARE("Compare", Icons.Default.CompareArrows),
    MAP("Map", Icons.Default.Map),
    ACCURACY("Accuracy", Icons.Default.Analytics),
    SETTINGS("Settings", Icons.Default.Settings),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CirqueApp(viewModel: CirqueViewModel = viewModel()) {
    val unitSystem by viewModel.unitSystem.collectAsState()
    val themePreference by viewModel.themePreference.collectAsState()
    val seasonMode by viewModel.seasonMode.collectAsState()
    val savedSlugs by viewModel.savedResortSlugs.collectAsState()
    val mountainsState by viewModel.mountainsState.collectAsState()
    val forecastState by viewModel.forecastState.collectAsState()
    val compareState by viewModel.compareState.collectAsState()
    val accuracyState by viewModel.accuracyState.collectAsState()

    var selectedTab by rememberSaveable { mutableStateOf(CirqueTab.MOUNTAINS) }
    var showingForecast by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(selectedTab) {
        if (selectedTab == CirqueTab.COMPARE && compareState.items.isEmpty() && !compareState.isLoading) {
            viewModel.loadCompare(isRefresh = false)
        }
    }

    BackHandler(enabled = showingForecast) {
        viewModel.cancelForecastLoad()
        showingForecast = false
    }

    CirqueTheme(themePreference = themePreference) {
        if (showingForecast) {
            val activeSlug = forecastState.selectedResortSlug
            ResortForecastScreen(
                state = forecastState,
                isSaved = activeSlug != null && activeSlug in savedSlugs,
                unitSystem = unitSystem,
                seasonMode = seasonMode,
                onBack = {
                    viewModel.cancelForecastLoad()
                    showingForecast = false
                },
                onRefresh = { viewModel.refreshForecast() },
                onSelectBand = { viewModel.selectElevationBand(it) },
                onToggleSave = activeSlug?.let { slug -> { viewModel.toggleSavedResort(slug) } },
            )
        } else {
            Scaffold(
                topBar = {
                    TopAppBar(
                        title = { Text(selectedTab.label) },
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
                    when (selectedTab) {
                        CirqueTab.MOUNTAINS -> MountainsScreen(
                            state = mountainsState,
                            savedSlugs = savedSlugs,
                            unitSystem = unitSystem,
                            onSearchQueryChange = viewModel::onSearchQueryChange,
                            onClearSearch = viewModel::clearSearch,
                            onRefresh = { viewModel.loadMountains(isRefresh = true) },
                            onToggleSave = viewModel::toggleSavedResort,
                            onSelectResort = { slug ->
                                viewModel.openResortForecast(slug)
                                showingForecast = true
                            },
                            onSelectSearchResult = { result ->
                                viewModel.openPointForecast(result)
                                showingForecast = true
                            },
                        )

                        CirqueTab.COMPARE -> CompareScreen(
                            state = compareState,
                            savedSlugs = savedSlugs,
                            unitSystem = unitSystem,
                            onRefresh = { viewModel.loadCompare(isRefresh = true) },
                            onSelectSort = viewModel::setCompareSort,
                            onToggleSavedOnly = viewModel::setCompareSavedOnly,
                            onSelectResort = { slug ->
                                viewModel.openResortForecast(slug)
                                showingForecast = true
                            },
                        )

                        CirqueTab.MAP -> MapScreen(
                            resorts = mountainsState.resorts,
                            leaders = compareState.items.ifEmpty {
                                mountainsState.dashboard?.leaders.orEmpty()
                            },
                            unitSystem = unitSystem,
                            onSelectResort = { slug ->
                                viewModel.openResortForecast(slug)
                                showingForecast = true
                            },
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
