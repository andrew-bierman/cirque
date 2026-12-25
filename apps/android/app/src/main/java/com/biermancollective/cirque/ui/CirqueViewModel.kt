package com.biermancollective.cirque.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.biermancollective.cirque.data.CirqueApiClient
import com.biermancollective.cirque.data.CirqueApiException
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
import com.biermancollective.cirque.model.PowderAlertRule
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
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.io.IOException
import java.util.Locale

data class MountainsUiState(
    val isLoading: Boolean = false,
    val isRefreshing: Boolean = false,
    val resorts: List<Resort> = emptyList(),
    val dashboard: DashboardResponse? = null,
    val searchQuery: String = "",
    val isSearching: Boolean = false,
    val searchResults: List<SearchLocationResult> = emptyList(),
    val searchError: String? = null,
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

    val powderAlertRules: StateFlow<List<PowderAlertRule>> = preferences.powderAlertRules
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyList())

    private val _mountainsState = MutableStateFlow(MountainsUiState(isLoading = true))
    val mountainsState: StateFlow<MountainsUiState> = _mountainsState.asStateFlow()

    private val _forecastState = MutableStateFlow(ForecastUiState())
    val forecastState: StateFlow<ForecastUiState> = _forecastState.asStateFlow()

    private val _accuracyState = MutableStateFlow(AccuracyUiState(isLoading = true))
    val accuracyState: StateFlow<AccuracyUiState> = _accuracyState.asStateFlow()

    private val _compareState = MutableStateFlow(CompareUiState())
    val compareState: StateFlow<CompareUiState> = _compareState.asStateFlow()

    private var mountainsJob: Job? = null
    private var searchJob: Job? = null
    private var forecastJob: Job? = null
    private var accuracyJob: Job? = null
    private var compareJob: Job? = null

    private var mountainsGeneration: Long = 0L
    private var searchGeneration: Long = 0L
    private var forecastGeneration: Long = 0L
    private var accuracyGeneration: Long = 0L
    private var compareGeneration: Long = 0L

    init {
        viewModelScope.launch {
            savedResortSlugs
                .drop(1)
                .collect { slugs ->
                    if (_compareState.value.savedOnly) {
                        _compareState.update { current ->
                            current.copy(items = current.items.filter { it.slug in slugs })
                        }
                        loadCompare(isRefresh = false)
                    }
                }
        }
        if (autoLoad) {
            loadMountains(isRefresh = false)
            loadAccuracy(isRefresh = false)
        }
    }

    fun loadMountains(isRefresh: Boolean = true) {
        mountainsJob?.cancel()
        val generation = ++mountainsGeneration
        mountainsJob = viewModelScope.launch {
            _mountainsState.update {
                it.copy(
                    isLoading = !isRefresh && it.resorts.isEmpty(),
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                var resortsError: Throwable? = null
                var dashboardError: Throwable? = null
                val (resorts, dashboard) = coroutineScope {
                    val resortsDeferred = async {
                        try {
                            apiClient.fetchResorts()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (t: Throwable) {
                            resortsError = t
                            null
                        }
                    }
                    val dashboardDeferred = async {
                        try {
                            apiClient.fetchDashboard()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (t: Throwable) {
                            dashboardError = t
                            null
                        }
                    }
                    resortsDeferred.await() to dashboardDeferred.await()
                }
                if (generation != mountainsGeneration) return@launch

                if (resorts == null && dashboard == null) {
                    throw resortsError ?: dashboardError ?: IllegalStateException("Unable to load mountains")
                }

                if (resorts != null) {
                    diskCache.saveResorts(resorts)
                }
                if (dashboard != null) {
                    diskCache.saveDashboard(dashboard)
                }

                val cachedResorts = if (resorts == null) diskCache.loadResorts() else null
                val cachedDashboard = if (dashboard == null) diskCache.loadDashboard() else null
                if (generation != mountainsGeneration) return@launch

                _mountainsState.update { current ->
                    val resolvedResorts = resorts ?: cachedResorts?.data ?: current.resorts
                    val resolvedDashboard = dashboard ?: cachedDashboard?.data ?: current.dashboard
                    val usedCachedResorts = resorts == null && resolvedResorts.isNotEmpty()
                    val usedCachedDashboard = dashboard == null && resolvedDashboard != null
                    val usedCached = usedCachedResorts || usedCachedDashboard
                    val cachedTimestamp = when {
                        usedCachedResorts && usedCachedDashboard ->
                            cachedResorts?.cachedAtEpochMs
                                ?: cachedDashboard?.cachedAtEpochMs
                                ?: current.cachedAtEpochMs
                        usedCachedResorts -> cachedResorts?.cachedAtEpochMs ?: current.cachedAtEpochMs
                        usedCachedDashboard -> cachedDashboard?.cachedAtEpochMs ?: current.cachedAtEpochMs
                        else -> null
                    }
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        resorts = resolvedResorts,
                        dashboard = resolvedDashboard,
                        isShowingCachedData = usedCached,
                        cachedAtEpochMs = if (usedCached) cachedTimestamp else null,
                        errorMessage = if (resolvedResorts.isEmpty() && resortsError != null) {
                            resortsError?.message ?: "Unable to load mountains"
                        } else {
                            null
                        },
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                if (generation != mountainsGeneration) return@launch
                val cachedResorts = diskCache.loadResorts()
                val cachedDashboard = diskCache.loadDashboard()
                if (generation != mountainsGeneration) return@launch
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
        searchJob?.cancel()
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            ++searchGeneration
            _mountainsState.update {
                it.copy(
                    searchQuery = query,
                    isSearching = false,
                    searchResults = emptyList(),
                    searchError = null,
                )
            }
            return
        }
        val generation = ++searchGeneration
        _mountainsState.update {
            it.copy(
                searchQuery = query,
                isSearching = true,
                searchError = null,
            )
        }
        searchJob = viewModelScope.launch {
            delay(250)
            try {
                val results = apiClient.searchLocations(trimmed)
                if (generation != searchGeneration) return@launch
                _mountainsState.update {
                    it.copy(
                        isSearching = false,
                        searchResults = results,
                        searchError = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                if (generation != searchGeneration) return@launch
                val localMatches = localResortMatches(trimmed)
                _mountainsState.update {
                    it.copy(
                        isSearching = false,
                        searchResults = localMatches,
                        searchError = if (localMatches.isEmpty()) {
                            t.message ?: "Unable to search mountains"
                        } else if (isConnectivityFailure(t)) {
                            OFFLINE_SEARCH_MESSAGE
                        } else {
                            SEARCH_UNAVAILABLE_MESSAGE
                        },
                    )
                }
            }
        }
    }

    /**
     * True only when the request never got an answer from the API. [CirqueApiException]
     * also extends [IOException] but means the API replied (HTTP error or bad payload).
     */
    private fun isConnectivityFailure(t: Throwable): Boolean =
        t is IOException && t !is CirqueApiException

    private fun localResortMatches(query: String): List<SearchLocationResult> {
        val needle = query.lowercase(Locale.US)
        return _mountainsState.value.resorts
            .filter { resort ->
                resort.name.lowercase(Locale.US).contains(needle) ||
                    resort.region.lowercase(Locale.US).contains(needle) ||
                    resort.slug.lowercase(Locale.US).contains(needle)
            }
            .map { resort ->
                SearchLocationResult(
                    slug = resort.slug,
                    name = resort.name,
                    region = resort.region,
                    country = resort.country,
                    latitude = resort.latitude,
                    longitude = resort.longitude,
                    elevationM = resort.bands.summit.elevationM,
                    timezone = resort.timezone,
                    isCurated = true,
                )
            }
    }

    fun clearSearch() {
        searchJob?.cancel()
        ++searchGeneration
        _mountainsState.update {
            it.copy(
                searchQuery = "",
                isSearching = false,
                searchResults = emptyList(),
                searchError = null,
            )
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
        ++forecastGeneration
    }

    fun refreshForecast() {
        val current = _forecastState.value
        loadForecastInternal(
            slug = current.selectedResortSlug,
            pointLocation = current.selectedPointLocation,
            isRefresh = current.forecast != null,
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
        val generation = ++forecastGeneration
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
                    if (generation != forecastGeneration) return@launch
                    val loadedForecast = requireNotNull(forecast)
                    diskCache.saveForecast(slug, loadedForecast)
                    if (generation != forecastGeneration) return@launch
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
                    if (generation != forecastGeneration) return@launch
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
                if (generation != forecastGeneration) return@launch
                val cachedForecast = slug?.let { diskCache.loadForecast(it) }
                if (generation != forecastGeneration) return@launch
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
        accuracyJob?.cancel()
        val generation = ++accuracyGeneration
        accuracyJob = viewModelScope.launch {
            _accuracyState.update {
                it.copy(
                    isLoading = !isRefresh && it.liveSummary == null && it.scorecard == null,
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                var liveError: Throwable? = null
                var scorecardError: Throwable? = null
                val (live, scorecard) = coroutineScope {
                    val liveDeferred = async {
                        try {
                            apiClient.fetchLiveVerificationSummary()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (t: Throwable) {
                            liveError = t
                            null
                        }
                    }
                    val scorecardDeferred = async {
                        try {
                            apiClient.fetchAccuracy()
                        } catch (e: CancellationException) {
                            throw e
                        } catch (t: Throwable) {
                            scorecardError = t
                            null
                        }
                    }
                    liveDeferred.await() to scorecardDeferred.await()
                }
                if (generation != accuracyGeneration) return@launch
                if (live != null) {
                    diskCache.saveLiveVerificationSummary(live)
                }
                if (live == null && scorecard == null) {
                    throw liveError ?: scorecardError ?: IllegalStateException("Unable to load verification metrics")
                }
                val cachedLive = if (live == null) diskCache.loadLiveVerificationSummary() else null
                if (generation != accuracyGeneration) return@launch
                _accuracyState.update { current ->
                    val resolvedLive = live ?: cachedLive?.data ?: current.liveSummary
                    val resolvedScorecard = scorecard ?: current.scorecard
                    val usedCachedLive = live == null && resolvedLive != null
                    val usedPriorScorecard = scorecard == null && resolvedScorecard != null
                    val usedCached = usedCachedLive || usedPriorScorecard
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        liveSummary = resolvedLive,
                        scorecard = resolvedScorecard,
                        isShowingCachedData = usedCached,
                        cachedAtEpochMs = if (usedCached) {
                            cachedLive?.cachedAtEpochMs ?: current.cachedAtEpochMs
                        } else {
                            null
                        },
                        errorMessage = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                if (generation != accuracyGeneration) return@launch
                val cachedLive = diskCache.loadLiveVerificationSummary()
                if (generation != accuracyGeneration) return@launch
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
        compareJob?.cancel()
        val generation = ++compareGeneration
        val requestedSavedOnly = _compareState.value.savedOnly
        val requestedSlugs = if (requestedSavedOnly) savedResortSlugs.value.sorted() else null
        if (requestedSavedOnly && requestedSlugs.isNullOrEmpty()) {
            _compareState.update {
                it.copy(
                    isLoading = false,
                    isRefreshing = false,
                    items = emptyList(),
                    errorMessage = null,
                )
            }
            return
        }
        compareJob = viewModelScope.launch {
            _compareState.update {
                it.copy(
                    isLoading = !isRefresh && it.items.isEmpty(),
                    isRefreshing = isRefresh,
                    errorMessage = null,
                )
            }
            try {
                val items = apiClient.fetchCompare(requestedSlugs)
                if (generation != compareGeneration || _compareState.value.savedOnly != requestedSavedOnly) {
                    return@launch
                }
                _compareState.update { current ->
                    if (generation != compareGeneration || current.savedOnly != requestedSavedOnly) {
                        return@update current
                    }
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        items = items,
                        errorMessage = null,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (t: Throwable) {
                if (generation != compareGeneration || _compareState.value.savedOnly != requestedSavedOnly) {
                    return@launch
                }
                val savedSet = requestedSlugs?.toSet().orEmpty()
                val dashboardLeaders = _mountainsState.value.dashboard?.leaders.orEmpty()
                val fallback = if (requestedSavedOnly) {
                    dashboardLeaders.filter { it.slug in savedSet }
                } else {
                    dashboardLeaders
                }
                _compareState.update { current ->
                    if (generation != compareGeneration || current.savedOnly != requestedSavedOnly) {
                        return@update current
                    }
                    val validCurrent = if (requestedSavedOnly) {
                        current.items.filter { it.slug in savedSet }
                    } else {
                        current.items
                    }
                    val kept = validCurrent.ifEmpty { fallback }
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        items = kept,
                        errorMessage = if (kept.isEmpty()) {
                            t.message ?: "Unable to load comparison"
                        } else {
                            null
                        },
                    )
                }
            }
        }
    }

    fun setCompareSort(sort: CompareSort) {
        _compareState.update { it.copy(sortBy = sort) }
    }

    fun setCompareSavedOnly(savedOnly: Boolean) {
        val changed = _compareState.value.savedOnly != savedOnly
        _compareState.update { current ->
            current.copy(
                savedOnly = savedOnly,
                items = if (changed) emptyList() else current.items,
                errorMessage = if (changed) null else current.errorMessage,
            )
        }
        loadCompare(isRefresh = !changed)
    }

    fun setSeasonMode(seasonMode: SeasonMode) {
        viewModelScope.launch {
            preferences.setSeasonMode(seasonMode)
        }
    }

    fun addPowderAlertRule(rule: PowderAlertRule) = updatePowderAlertRules { it + rule }

    fun togglePowderAlertRule(id: String) = updatePowderAlertRules { rules ->
        rules.map { if (it.id == id) it.copy(isEnabled = !it.isEnabled) else it }
    }

    fun deletePowderAlertRule(id: String) = updatePowderAlertRules { rules ->
        rules.filterNot { it.id == id }
    }

    private fun updatePowderAlertRules(
        transform: (List<PowderAlertRule>) -> List<PowderAlertRule>,
    ) {
        viewModelScope.launch {
            preferences.updatePowderAlertRules(transform)
        }
    }

    internal companion object {
        const val OFFLINE_SEARCH_MESSAGE = "Offline search • Showing matching tracked resorts"
        const val SEARCH_UNAVAILABLE_MESSAGE = "Search unavailable • Showing matching tracked resorts"
    }
}
