package com.biermancollective.cirque.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.data.ForecastDiskCache
import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.AlertsResponse
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.model.ObservationsResponse
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.model.TravelCorridorResponse
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.TravelVisibility
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class MountainsUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val resorts: List<Resort> = emptyList(),
    val dashboard: DashboardResponse? = null,
    val searchQuery: String = "",
    val isSearching: Boolean = false,
    val searchResults: List<SearchLocationResult> = emptyList(),
    val isShowingCachedData: Boolean = false,
    val cachedAtEpochMs: Long? = null,
    val errorMessage: String? = null,
)

data class ForecastUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val selectedResortSlug: String? = null,
    val selectedPointLocation: SearchLocationResult? = null,
    val selectedBand: ElevationBandKey = ElevationBandKey.MID,
    val forecast: ForecastResponse? = null,
    val observations: ObservationsResponse? = null,
    val travelCorridor: TravelCorridorResponse? = null,
    val alerts: AlertsResponse? = null,
    val isShowingCachedData: Boolean = false,
    val cachedAtEpochMs: Long? = null,
    val errorMessage: String? = null,
)

enum class CompareSort(val label: String) {
    SNOW_24H("24h Snow"),
    SNOW_48H("48h Snow"),
    SNOW_7D("7d Snow"),
    POWDER_SCORE("Powder Score"),
    TEMPERATURE("Coldest"),
}

data class CompareUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val items: List<CompareResortItem> = emptyList(),
    val sortBy: CompareSort = CompareSort.SNOW_24H,
    val savedOnly: Boolean = false,
    val errorMessage: String? = null,
)

data class AccuracyUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val liveSummary: LiveVerificationSummary? = null,
    val scorecard: AccuracyScorecard? = null,
    val isShowingCachedData: Boolean = false,
    val cachedAtEpochMs: Long? = null,
    val errorMessage: String? = null,
)

class CirqueViewModel internal constructor(
    application: Application,
    private val apiClient: CirqueApiClient,
    private val preferences: CirquePreferences,
    private val diskCache: ForecastDiskCache,
    autoLoad: Boolean = true,
) : AndroidViewModel(application) {
    constructor(application: Application) : this(
        application = application,
        apiClient = CirqueApiClient(),
        preferences = CirquePreferences(application.applicationContext),
        diskCache = ForecastDiskCache(application.applicationContext),
        autoLoad = true,
    )

    val savedResortSlugs: StateFlow<Set<String>> = preferences.savedResortSlugs
        .stateIn(viewModelScope, SharingStarted.Eagerly, CirquePreferences.DEFAULT_SAVED_RESORTS)

    val unitSystem: StateFlow<UnitSystem> = preferences.unitSystem
        .stateIn(viewModelScope, SharingStarted.Eagerly, UnitSystem.IMPERIAL)

    val themePreference: StateFlow<ThemePreference> = preferences.themePreference
        .stateIn(viewModelScope, SharingStarted.Eagerly, ThemePreference.SYSTEM)

    val seasonMode: StateFlow<SeasonMode> = preferences.seasonMode
        .stateIn(viewModelScope, SharingStarted.Eagerly, SeasonMode.WINTER)

    private val _mountainsState = MutableStateFlow(MountainsUiState(isLoading = true))
    val mountainsState: StateFlow<MountainsUiState> = _mountainsState.asStateFlow()

    private val _forecastState = MutableStateFlow(ForecastUiState())
    val forecastState: StateFlow<ForecastUiState> = _forecastState.asStateFlow()

    private val _accuracyState = MutableStateFlow(AccuracyUiState(isLoading = true))
    val accuracyState: StateFlow<AccuracyUiState> = _accuracyState.asStateFlow()

    private val _compareState = MutableStateFlow(CompareUiState())
    val compareState: StateFlow<CompareUiState> = _compareState.asStateFlow()

    private var searchJob: Job? = null
    private var forecastJob: Job? = null

    init {
        if (autoLoad) {
            loadMountains(isRefresh = false)
            loadAccuracy(isRefresh = false)
        }
    }

    fun loadMountains(isRefresh: Boolean = true) {
        viewModelScope.launch {
            _mountainsState.update {
                it.copy(
                    isLoading = !isRefresh && it.resorts.isEmpty(),
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                val (resorts, dashboard) = coroutineScope {
                    val resortsDeferred = async { apiClient.fetchResorts() }
                    val dashboardDeferred = async {
                        try {
                            apiClient.fetchDashboard()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Throwable) {
                            null
                        }
                    }
                    resortsDeferred.await() to dashboardDeferred.await()
                }
                diskCache.saveResorts(resorts)
                if (dashboard != null) {
                    diskCache.saveDashboard(dashboard)
                }
                _mountainsState.update {
                    it.copy(
                        isLoading = false,
                        isRefreshing = false,
                        resorts = resorts,
                        dashboard = dashboard,
                        isShowingCachedData = false,
                        cachedAtEpochMs = null,
                        errorMessage = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                val cachedResorts = diskCache.loadResorts()
                val cachedDashboard = diskCache.loadDashboard()
                _mountainsState.update { current ->
                    val fallbackResorts = cachedResorts?.data ?: current.resorts
                    val fallbackDashboard = cachedDashboard?.data ?: current.dashboard
                    val hasCached = fallbackResorts.isNotEmpty() || fallbackDashboard != null
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        resorts = fallbackResorts,
                        dashboard = fallbackDashboard,
                        isShowingCachedData = hasCached,
                        cachedAtEpochMs = if (hasCached) {
                            cachedDashboard?.cachedAtEpochMs
                                ?: cachedResorts?.cachedAtEpochMs
                                ?: current.cachedAtEpochMs
                        } else {
                            null
                        },
                        errorMessage = if (hasCached) null else (t.message ?: "Unable to load mountains"),
                    )
                }
            }
        }
    }

    fun onSearchQueryChange(query: String) {
        _mountainsState.update { it.copy(searchQuery = query) }
        searchJob?.cancel()
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            _mountainsState.update { it.copy(isSearching = false, searchResults = emptyList()) }
            return
        }
        searchJob = viewModelScope.launch {
            delay(250)
            _mountainsState.update { it.copy(isSearching = true) }
            val results = try {
                apiClient.searchLocations(trimmed)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                emptyList()
            }
            _mountainsState.update { it.copy(isSearching = false, searchResults = results) }
        }
    }

    fun clearSearch() {
        searchJob?.cancel()
        _mountainsState.update {
            it.copy(searchQuery = "", isSearching = false, searchResults = emptyList())
        }
    }

    fun openResortForecast(slug: String) {
        forecastJob?.cancel()
        _forecastState.value = ForecastUiState(
            isLoading = true,
            selectedResortSlug = slug,
            selectedBand = ElevationBandKey.MID,
        )
        loadForecastInternal(slug = slug, pointLocation = null, isRefresh = false)
    }

    fun openPointForecast(location: SearchLocationResult) {
        val curatedSlug = location.slug?.takeIf { location.isCurated && it.isNotBlank() }
        if (curatedSlug != null) {
            openResortForecast(curatedSlug)
            return
        }
        forecastJob?.cancel()
        _forecastState.value = ForecastUiState(
            isLoading = true,
            selectedPointLocation = location,
            selectedBand = ElevationBandKey.MID,
        )
        loadForecastInternal(slug = null, pointLocation = location, isRefresh = false)
    }

    fun cancelForecastLoad() {
        forecastJob?.cancel()
        forecastJob = null
    }

    fun refreshForecast() {
        val current = _forecastState.value
        loadForecastInternal(
            slug = current.selectedResortSlug,
            pointLocation = current.selectedPointLocation,
            isRefresh = true,
        )
    }

    fun selectElevationBand(band: ElevationBandKey) {
        _forecastState.update { it.copy(selectedBand = band) }
    }

    private fun loadForecastInternal(
        slug: String?,
        pointLocation: SearchLocationResult?,
        isRefresh: Boolean,
    ) {
        forecastJob?.cancel()
        if (slug == null && pointLocation == null) {
            return
        }
        forecastJob = viewModelScope.launch {
            _forecastState.update {
                it.copy(
                    isLoading = !isRefresh && it.forecast == null,
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                if (slug != null) {
                    var forecast: ForecastResponse? = null
                    var obs: ObservationsResponse? = null
                    var travel: TravelCorridorResponse? = null
                    var alerts: AlertsResponse? = null
                    coroutineScope {
                        val forecastDeferred = async { apiClient.fetchForecast(slug) }
                        val obsDeferred = async {
                            try {
                                apiClient.fetchObservations(slug)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Throwable) {
                                null
                            }
                        }
                        val travelDeferred = async {
                            val corridorId = TravelVisibility.corridorIdForResort(slug)
                            if (corridorId == null) {
                                null
                            } else {
                                try {
                                    apiClient.fetchTravelCorridor(corridorId)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (_: Throwable) {
                                    null
                                }
                            }
                        }
                        val alertsDeferred = async {
                            try {
                                apiClient.fetchAlerts(slug)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Throwable) {
                                null
                            }
                        }
                        forecast = forecastDeferred.await()
                        obs = obsDeferred.await()
                        travel = travelDeferred.await()
                        alerts = alertsDeferred.await()
                    }
                    val loadedForecast = requireNotNull(forecast)
                    diskCache.saveForecast(slug, loadedForecast)
                    _forecastState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            forecast = loadedForecast,
                            observations = obs,
                            travelCorridor = travel,
                            alerts = alerts,
                            isShowingCachedData = false,
                            cachedAtEpochMs = null,
                            errorMessage = null,
                        )
                    }
                } else if (pointLocation != null) {
                    val forecast = apiClient.fetchPointForecast(pointLocation)
                    _forecastState.update {
                        it.copy(
                            isLoading = false,
                            isRefreshing = false,
                            forecast = forecast,
                            observations = null,
                            travelCorridor = null,
                            alerts = null,
                            isShowingCachedData = false,
                            cachedAtEpochMs = null,
                            errorMessage = null,
                        )
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                val cachedForecast = slug?.let { diskCache.loadForecast(it) }
                _forecastState.update { current ->
                    val fallbackForecast = cachedForecast?.data ?: current.forecast
                    val hasCached = fallbackForecast != null
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        forecast = fallbackForecast,
                        isShowingCachedData = hasCached,
                        cachedAtEpochMs = if (hasCached) {
                            cachedForecast?.cachedAtEpochMs ?: current.cachedAtEpochMs
                        } else {
                            null
                        },
                        errorMessage = if (hasCached) null else (t.message ?: "Unable to load forecast"),
                    )
                }
            }
        }
    }

    fun loadAccuracy(isRefresh: Boolean = true) {
        viewModelScope.launch {
            _accuracyState.update {
                it.copy(
                    isLoading = !isRefresh && it.liveSummary == null && it.scorecard == null,
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                val (live, scorecard) = coroutineScope {
                    val liveDeferred = async {
                        try {
                            apiClient.fetchLiveVerificationSummary()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Throwable) {
                            null
                        }
                    }
                    val scorecardDeferred = async {
                        try {
                            apiClient.fetchAccuracy()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Throwable) {
                            null
                        }
                    }
                    liveDeferred.await() to scorecardDeferred.await()
                }
                if (live != null) {
                    diskCache.saveLiveVerificationSummary(live)
                }
                if (live == null && scorecard == null) {
                    throw IllegalStateException("Unable to load verification metrics")
                }
                _accuracyState.update {
                    it.copy(
                        isLoading = false,
                        isRefreshing = false,
                        liveSummary = live,
                        scorecard = scorecard,
                        isShowingCachedData = false,
                        cachedAtEpochMs = null,
                        errorMessage = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                val cachedLive = diskCache.loadLiveVerificationSummary()
                _accuracyState.update { current ->
                    val fallbackLive = cachedLive?.data ?: current.liveSummary
                    val hasCached = fallbackLive != null || current.scorecard != null
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        liveSummary = fallbackLive,
                        isShowingCachedData = hasCached,
                        cachedAtEpochMs = if (hasCached) {
                            cachedLive?.cachedAtEpochMs ?: current.cachedAtEpochMs
                        } else {
                            null
                        },
                        errorMessage = if (hasCached) null else (t.message ?: "Unable to load accuracy data"),
                    )
                }
            }
        }
    }

    fun toggleSavedResort(slug: String) {
        viewModelScope.launch {
            preferences.toggleSavedResort(slug)
        }
    }

    fun setUnitSystem(unitSystem: UnitSystem) {
        viewModelScope.launch {
            preferences.setUnitSystem(unitSystem)
        }
    }

    fun setThemePreference(themePreference: ThemePreference) {
        viewModelScope.launch {
            preferences.setThemePreference(themePreference)
        }
    }

    fun loadCompare(isRefresh: Boolean = false) {
        viewModelScope.launch {
            val savedOnly = _compareState.value.savedOnly
            val slugs = if (savedOnly) savedResortSlugs.value.sorted() else null
            if (savedOnly && slugs.isNullOrEmpty()) {
                _compareState.update {
                    it.copy(
                        isLoading = false,
                        isRefreshing = false,
                        items = emptyList(),
                        errorMessage = null,
                    )
                }
                return@launch
            }
            _compareState.update {
                it.copy(
                    isLoading = !isRefresh && it.items.isEmpty(),
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                val items = apiClient.fetchCompare(slugs)
                _compareState.update {
                    it.copy(
                        isLoading = false,
                        isRefreshing = false,
                        items = items,
                        errorMessage = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                val fallback = _mountainsState.value.dashboard?.leaders.orEmpty()
                _compareState.update { current ->
                    val kept = current.items.ifEmpty { fallback }
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        items = kept,
                        errorMessage = if (kept.isEmpty()) (t.message ?: "Unable to load comparison") else null,
                    )
                }
            }
        }
    }

    fun setCompareSort(sort: CompareSort) {
        _compareState.update { it.copy(sortBy = sort) }
    }

    fun setCompareSavedOnly(savedOnly: Boolean) {
        _compareState.update { it.copy(savedOnly = savedOnly) }
        loadCompare(isRefresh = true)
    }

    fun setSeasonMode(seasonMode: SeasonMode) {
        viewModelScope.launch {
            preferences.setSeasonMode(seasonMode)
        }
    }
}
