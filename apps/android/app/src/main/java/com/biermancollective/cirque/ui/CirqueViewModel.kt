package com.biermancollective.cirque.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.biermancollective.cirque.BuildConfig
import com.biermancollective.cirque.data.CachedEntry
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
import com.biermancollective.cirque.model.TrackRecordResponse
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
    val hasTravelFailed: Boolean = false,
    val alerts: AlertsResponse? = null,
    val alertsReceivedAtEpochMs: Long? = null,
    /** The last alerts request failed. [alerts] keeps what an earlier one found. */
    val haveAlertsFailed: Boolean = false,
    val haveObservationsFailed: Boolean = false,
    val trackRecord: TrackRecordResponse? = null,
    val hasTrackRecordFailed: Boolean = false,
    val isShowingCachedData: Boolean = false,
    /** The last refresh got no answer at all. */
    val isOffline: Boolean = false,
    /** The API answered the last refresh, but it has no current forecast. */
    val areModelsDown: Boolean = false,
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
    /** Resorts left out of [items] because they have no current forecast. */
    val unavailableSlugs: List<String> = emptyList(),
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
        apiClient = CirqueApiClient(baseUrl = BuildConfig.API_BASE_URL),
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

    private data class IndexedResortSearch(
        val nameLower: String,
        val regionLower: String,
        val slugLower: String,
        val result: SearchLocationResult,
    )

    private var indexedResortsRef: List<Resort>? = null
    private var indexedResorts: List<IndexedResortSearch> = emptyList()

    private var trackRecordJob: Job? = null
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
            showSavedMountains(generation)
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

                if (resorts != null && dashboard != null) {
                    coroutineScope {
                        launch { diskCache.saveResorts(resorts) }
                        launch { diskCache.saveDashboard(dashboard) }
                    }
                } else {
                    if (resorts != null) {
                        diskCache.saveResorts(resorts)
                    }
                    if (dashboard != null) {
                        diskCache.saveDashboard(dashboard)
                    }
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
                val (cachedResorts, cachedDashboard) = coroutineScope {
                    val resortsDeferred = async { diskCache.loadResorts() }
                    val dashboardDeferred = async { diskCache.loadDashboard() }
                    resortsDeferred.await() to dashboardDeferred.await()
                }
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

    /** Shows the mountains saved on this device, with their age, while newer ones load. */
    private suspend fun showSavedMountains(generation: Long) {
        val shown = _mountainsState.value
        if (shown.resorts.isNotEmpty() || shown.dashboard != null) return
        val (savedResorts, savedDashboard) = coroutineScope {
            val resortsDeferred = async { diskCache.loadResorts() }
            val dashboardDeferred = async { diskCache.loadDashboard() }
            resortsDeferred.await() to dashboardDeferred.await()
        }
        if (savedResorts == null || generation != mountainsGeneration) return
        _mountainsState.update {
            it.copy(
                resorts = savedResorts.data,
                dashboard = savedDashboard?.data,
                isShowingCachedData = true,
                cachedAtEpochMs = savedDashboard?.cachedAtEpochMs ?: savedResorts.cachedAtEpochMs,
            )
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
        val resorts = _mountainsState.value.resorts
        val index = if (indexedResortsRef === resorts) {
            indexedResorts
        } else {
            resorts.map { resort ->
                IndexedResortSearch(
                    nameLower = resort.name.lowercase(Locale.US),
                    regionLower = resort.region.lowercase(Locale.US),
                    slugLower = resort.slug.lowercase(Locale.US),
                    result = SearchLocationResult(
                        slug = resort.slug,
                        name = resort.name,
                        region = resort.region,
                        country = resort.country,
                        latitude = resort.latitude,
                        longitude = resort.longitude,
                        elevationM = resort.bands.summit.elevationM,
                        timezone = resort.timezone,
                        isCurated = true,
                    ),
                )
            }.also { built ->
                indexedResortsRef = resorts
                indexedResorts = built
            }
        }
        val needle = query.lowercase(Locale.US)
        val matches = ArrayList<SearchLocationResult>()
        for (entry in index) {
            if (
                entry.nameLower.contains(needle) ||
                entry.regionLower.contains(needle) ||
                entry.slugLower.contains(needle)
            ) {
                matches.add(entry.result)
            }
        }
        return matches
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
        trackRecordJob?.cancel()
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
            if (slug != null) {
                loadResortForecast(slug, generation)
            } else if (pointLocation != null) {
                loadPointForecast(pointLocation, generation)
            }
        }
    }

    /** Applies [change] unless another mountain was opened, or a newer load started, since [generation]. */
    private fun updateForecast(generation: Long, change: (ForecastUiState) -> ForecastUiState) {
        if (generation == forecastGeneration) {
            _forecastState.update(change)
        }
    }

    /** Each answer is shown when it arrives, so a slow or failed one never holds up the forecast. */
    private suspend fun loadResortForecast(slug: String, generation: Long) {
        coroutineScope {
            launch { showSavedForecast(slug, generation) }
            launch {
                val observations = fetchOrNull { apiClient.fetchObservations(slug) }
                updateForecast(generation) {
                    it.copy(
                        observations = observations ?: it.observations,
                        haveObservationsFailed = observations == null,
                    )
                }
            }
            launch {
                val alerts = fetchOrNull { apiClient.fetchAlerts(slug) }
                val receivedAt = System.currentTimeMillis()
                updateForecast(generation) {
                    // Alerts already known stay up while the service cannot be checked.
                    it.copy(
                        alerts = alerts ?: it.alerts,
                        alertsReceivedAtEpochMs = if (alerts != null) receivedAt else it.alertsReceivedAtEpochMs,
                        haveAlertsFailed = alerts == null,
                    )
                }
            }
            TravelVisibility.corridorIdForResort(slug)?.let { corridorId ->
                launch {
                    val travel = fetchOrNull { apiClient.fetchTravelCorridor(corridorId) }
                    // Road status has no age on screen, so an old one is never kept.
                    updateForecast(generation) {
                        it.copy(travelCorridor = travel, hasTravelFailed = travel == null)
                    }
                }
            }
            launch { loadTrackRecord(slug, generation) }
            launch {
                try {
                    val fresh = apiClient.fetchForecast(slug)
                    if (generation == forecastGeneration) {
                        showFreshForecast(fresh, generation)
                        diskCache.saveForecast(slug, fresh)
                        updateForecast(generation) { it.copy(isRefreshing = false) }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (t: Throwable) {
                    showForecastFailure(t, diskCache.loadForecast(slug), generation)
                }
            }
        }
        updateForecast(generation) { it.copy(isLoading = false) }
    }

    private suspend fun loadPointForecast(location: SearchLocationResult, generation: Long) {
        try {
            showFreshForecast(apiClient.fetchPointForecast(location), generation)
            updateForecast(generation) { it.copy(isLoading = false, isRefreshing = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (t: Throwable) {
            showForecastFailure(t, saved = null, generation = generation)
        }
    }

    private suspend fun <T> fetchOrNull(fetch: suspend () -> T): T? =
        try {
            fetch()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Throwable) {
            null
        }

    /** Shows the forecast saved on this device, with its age, while a newer one loads. */
    private suspend fun showSavedForecast(slug: String, generation: Long) {
        if (_forecastState.value.forecast != null) return
        val saved = diskCache.loadForecast(slug) ?: return
        updateForecast(generation) { current ->
            // The fresh forecast can arrive while the disk is read.
            if (current.forecast != null) {
                current
            } else {
                current.copy(
                    forecast = saved.data,
                    isShowingCachedData = true,
                    cachedAtEpochMs = saved.cachedAtEpochMs,
                )
            }
        }
    }

    private fun showFreshForecast(fresh: ForecastResponse, generation: Long) {
        updateForecast(generation) {
            it.copy(
                forecast = fresh,
                isShowingCachedData = false,
                cachedAtEpochMs = null,
                isOffline = false,
                areModelsDown = false,
                errorMessage = null,
            )
        }
    }

    private fun showForecastFailure(
        error: Throwable,
        saved: CachedEntry<ForecastResponse>?,
        generation: Long,
    ) {
        updateForecast(generation) { current ->
            val shown = saved?.data ?: current.forecast
            current.copy(
                isLoading = false,
                isRefreshing = false,
                forecast = shown,
                isShowingCachedData = shown != null,
                cachedAtEpochMs = if (shown != null) saved?.cachedAtEpochMs ?: current.cachedAtEpochMs else null,
                isOffline = isConnectivityFailure(error),
                areModelsDown = error is CirqueApiException && error.isDataUnavailable,
                errorMessage = if (shown != null) null else (error.message ?: "Unable to load forecast"),
            )
        }
    }

    private suspend fun loadTrackRecord(slug: String, generation: Long) {
        val record = fetchOrNull { apiClient.fetchTrackRecord(slug) }
        updateForecast(generation) {
            it.copy(trackRecord = record ?: it.trackRecord, hasTrackRecordFailed = record == null)
        }
    }

    /** Refetches only the track record, for its own Retry button. */
    fun retryTrackRecord() {
        val slug = _forecastState.value.selectedResortSlug ?: return
        val generation = forecastGeneration
        trackRecordJob?.cancel()
        _forecastState.update { it.copy(hasTrackRecordFailed = false) }
        trackRecordJob = viewModelScope.launch { loadTrackRecord(slug, generation) }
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
                    unavailableSlugs = emptyList(),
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
                val answer = apiClient.fetchCompare(requestedSlugs)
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
                        items = answer.items,
                        unavailableSlugs = answer.unavailableSlugs,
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
                val dashboard = _mountainsState.value.dashboard
                val dashboardLeaders = dashboard?.leaders.orEmpty()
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
                    // The list has to come from the same answer as the rows.
                    val unavailable = if (validCurrent.isEmpty()) {
                        dashboard?.unavailableSlugs.orEmpty()
                    } else {
                        current.unavailableSlugs
                    }
                    current.copy(
                        isLoading = false,
                        isRefreshing = false,
                        items = kept,
                        unavailableSlugs = unavailable.filter { !requestedSavedOnly || it in savedSet },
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
                unavailableSlugs = if (changed) emptyList() else current.unavailableSlugs,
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
