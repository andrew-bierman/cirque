package com.biermancollective.cirque.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.StarOutline
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.DashboardResponse
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SearchLocationResult
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.MountainsFilter
import com.biermancollective.cirque.util.MountainsSort
import com.biermancollective.cirque.util.UnitSystem
import com.biermancollective.cirque.util.countActiveStorms
import com.biermancollective.cirque.util.filterAndPartitionResorts
import com.biermancollective.cirque.util.filterChipLabel
import com.biermancollective.cirque.util.formatPowderBadge
import com.biermancollective.cirque.util.topStormLeaders
import com.biermancollective.cirque.util.windHoldLabel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MountainsScreen(
    state: MountainsUiState,
    savedSlugs: Set<String>,
    unitSystem: UnitSystem,
    onSearchQueryChange: (String) -> Unit,
    onClearSearch: () -> Unit,
    onRefresh: () -> Unit,
    onToggleSave: (String) -> Unit,
    onSelectResort: (String) -> Unit,
    onSelectSearchResult: (SearchLocationResult) -> Unit,
    now: Long = rememberNow(),
) {
    var selectedFilter by rememberSaveable { mutableStateOf(MountainsFilter.ALL) }
    var selectedSort by rememberSaveable { mutableStateOf(MountainsSort.CATALOG) }
    val unavailableSlugs = remember(state.dashboard?.unavailableSlugs) {
        state.dashboard?.unavailableSlugs.orEmpty().toSet()
    }
    val leadersBySlug = remember(state.dashboard?.leaders) {
        state.dashboard?.leaders?.associateBy { it.slug }.orEmpty()
    }
    val activeStormCount = remember(state.resorts, leadersBySlug) {
        countActiveStorms(state.resorts, leadersBySlug)
    }
    val partitioned = remember(state.resorts, savedSlugs, selectedFilter, selectedSort, leadersBySlug) {
        filterAndPartitionResorts(state.resorts, savedSlugs, selectedFilter, leadersBySlug, selectedSort)
    }
    val savedResorts = partitioned.saved
    val otherResorts = partitioned.other

    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = onRefresh,
        modifier = Modifier.fillMaxSize(),
    ) {
        if (state.isLoading && state.resorts.isEmpty()) {
            // Scrollable so the pull-to-refresh gesture has a nested-scroll source.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState()),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator()
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                item {
                    OutlinedTextField(
                        value = state.searchQuery,
                        onValueChange = onSearchQueryChange,
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { contentDescription = "Search ski resorts or mountain peaks" },
                        singleLine = true,
                        placeholder = { Text("Search any ski resort or mountain peak") },
                        leadingIcon = { Icon(Icons.Default.Search, contentDescription = null) },
                        trailingIcon = {
                            if (state.searchQuery.isNotEmpty()) {
                                IconButton(onClick = onClearSearch) {
                                    Icon(Icons.Default.Close, contentDescription = "Clear search")
                                }
                            }
                        },
                    )
                }

                if (state.searchQuery.isNotBlank()) {
                    item {
                        if (state.isSearching) {
                            LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                        } else {
                            Text(
                                text = "Search Results",
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.semantics { heading() },
                            )
                        }
                    }

                    if (!state.isSearching && state.searchError != null) {
                        item {
                            Card(
                                modifier = Modifier.fillMaxWidth(),
                                colors = if (state.searchResults.isEmpty()) {
                                    CardDefaults.cardColors(
                                        containerColor = MaterialTheme.colorScheme.errorContainer,
                                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                                    )
                                } else {
                                    CardDefaults.cardColors(
                                        containerColor = MaterialTheme.colorScheme.secondaryContainer,
                                        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
                                    )
                                },
                            ) {
                                Column(
                                    modifier = Modifier.padding(
                                        start = 12.dp,
                                        top = 12.dp,
                                        end = 12.dp,
                                        bottom = 4.dp,
                                    ),
                                ) {
                                    Text(
                                        text = state.searchError,
                                        style = MaterialTheme.typography.bodySmall,
                                    )
                                    TextButton(onClick = { onSearchQueryChange(state.searchQuery) }) {
                                        Text("Retry")
                                    }
                                }
                            }
                        }
                    }

                    if (!state.isSearching && state.searchResults.isEmpty() && state.searchError == null) {
                        item {
                            Text(
                                text = "No matching mountains found for \"${state.searchQuery.trim()}\".",
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else if (state.searchResults.isNotEmpty()) {
                        itemsIndexed(
                            items = state.searchResults,
                            key = { index, item ->
                                "search-$index-${item.slug ?: "pt"}-${item.latitude}-${item.longitude}"
                            },
                        ) { _, result ->
                            SearchResultRow(
                                result = result,
                                unitSystem = unitSystem,
                                onClick = { onSelectSearchResult(result) },
                            )
                        }
                    }
                } else {
                    if (state.errorMessage != null && state.resorts.isEmpty()) {
                        item {
                            Card(modifier = Modifier.fillMaxWidth()) {
                                Column(modifier = Modifier.padding(16.dp)) {
                                    Text(
                                        text = "Could not load mountains",
                                        style = MaterialTheme.typography.titleMedium,
                                    )
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = state.errorMessage,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Spacer(modifier = Modifier.height(8.dp))
                                    TextButton(onClick = onRefresh) {
                                        Text("Retry")
                                    }
                                }
                            }
                        }
                    }

                    if (state.isShowingCachedData) {
                        item {
                            OfflineCacheBanner(
                                cachedAtEpochMs = state.cachedAtEpochMs,
                                isUpdating = state.isLoading || state.isRefreshing,
                            )
                        }
                    }

                    state.dashboard?.let { dashboard ->
                        item {
                            DashboardSummaryCard(
                                dashboard = dashboard,
                                ageText = RankingStatus.ageText(dashboard.leaders, now),
                                unitSystem = unitSystem,
                            )
                        }
                    }

                    if (savedResorts.isNotEmpty()) {
                        item {
                            Text(
                                text = "Saved Mountains",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.semantics { heading() },
                            )
                        }
                        items(items = savedResorts, key = { "saved-${it.slug}" }) { resort ->
                            ResortRowCard(
                                resort = resort,
                                compareItem = leadersBySlug[resort.slug],
                                oldText = leadersBySlug[resort.slug]?.let { RankingStatus.oldText(it, now) },
                                hasNoForecast = resort.slug in unavailableSlugs,
                                isSaved = true,
                                unitSystem = unitSystem,
                                onToggleSave = { onToggleSave(resort.slug) },
                                onClick = { onSelectResort(resort.slug) },
                            )
                        }
                    }

                    state.dashboard?.let { dashboard ->
                        val topLeaders = topStormLeaders(dashboard.leaders, limit = 3)
                        if (topLeaders.isNotEmpty()) {
                            item(key = "mountains-storm-leaders") {
                                TopStormLeadersRow(
                                    leaders = topLeaders,
                                    unitSystem = unitSystem,
                                    onSelectResort = onSelectResort,
                                )
                            }
                        }
                    }

                    if (state.resorts.size > 1) {
                        item(key = "mountains-filters") {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                MountainsFilter.entries.forEach { filter ->
                                    if (filter == MountainsFilter.STORMS && state.dashboard == null) {
                                        return@forEach
                                    }
                                    FilterChip(
                                        selected = selectedFilter == filter,
                                        onClick = { selectedFilter = filter },
                                        label = { Text(filterChipLabel(filter, activeStormCount)) },
                                    )
                                }
                            }
                        }

                        if (state.dashboard != null) {
                            item(key = "mountains-sort") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .horizontalScroll(rememberScrollState()),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = "Sort",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    MountainsSort.entries.forEach { sort ->
                                        FilterChip(
                                            selected = selectedSort == sort,
                                            onClick = { selectedSort = sort },
                                            label = { Text(sort.label) },
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (
                        selectedFilter != MountainsFilter.ALL &&
                        savedResorts.isEmpty() &&
                        otherResorts.isEmpty()
                    ) {
                        item(key = "mountains-filter-empty") {
                            Card(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier.padding(16.dp),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = "No resorts match ${selectedFilter.label}",
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                    TextButton(onClick = { selectedFilter = MountainsFilter.ALL }) {
                                        Text("Show All Resorts")
                                    }
                                }
                            }
                        }
                    }

                    if (otherResorts.isNotEmpty()) {
                        item {
                            Text(
                                text = if (selectedFilter == MountainsFilter.ALL) {
                                    "All Tracked Resorts"
                                } else {
                                    "${selectedFilter.label} Resorts"
                                },
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .padding(top = 4.dp)
                                    .semantics { heading() },
                            )
                        }
                        items(items = otherResorts, key = { it.slug }) { resort ->
                            ResortRowCard(
                                resort = resort,
                                compareItem = leadersBySlug[resort.slug],
                                oldText = leadersBySlug[resort.slug]?.let { RankingStatus.oldText(it, now) },
                                hasNoForecast = resort.slug in unavailableSlugs,
                                isSaved = false,
                                unitSystem = unitSystem,
                                onToggleSave = { onToggleSave(resort.slug) },
                                onClick = { onSelectResort(resort.slug) },
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DashboardSummaryCard(
    dashboard: DashboardResponse,
    ageText: String?,
    unitSystem: UnitSystem,
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "ACTIVE STORM TRACKER",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
            )
            Text(
                text = dashboard.summaryHeadline,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            if (ageText != null) {
                Text(
                    text = ageText,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SummaryStatChip(
                    label = "Active Storms",
                    value = "${dashboard.activeStormCount}",
                    modifier = Modifier.weight(1f),
                )
                SummaryStatChip(
                    label = "Peak 7d",
                    value = CirqueUnits.formatSnow(dashboard.maxSnow7dCm, unitSystem, decimals = 0),
                    modifier = Modifier.weight(1f),
                )
                SummaryStatChip(
                    label = "Tracked",
                    value = "${dashboard.totalResortsTracked}",
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun TopStormLeadersRow(
    leaders: List<CompareResortItem>,
    unitSystem: UnitSystem,
    onSelectResort: (String) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = "TOP 7D STORM LEADERS",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            leaders.forEachIndexed { index, leader ->
                AssistChip(
                    onClick = { onSelectResort(leader.slug) },
                    label = {
                        Text(
                            text = "#${index + 1} ${leader.name} · ${
                                CirqueUnits.formatSnow(
                                    leader.snow7d.p50Cm,
                                    unitSystem,
                                    decimals = 0,
                                )
                            }",
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                )
            }
        }
    }
}

@Composable
private fun SummaryStatChip(
    label: String,
    value: String,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier.semantics(mergeDescendants = true) {},
        shape = MaterialTheme.shapes.medium,
        tonalElevation = 2.dp,
    ) {
        Column(modifier = Modifier.padding(10.dp)) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
        }
    }
}

@Composable
private fun ResortRowCard(
    resort: Resort,
    compareItem: CompareResortItem?,
    oldText: String?,
    hasNoForecast: Boolean,
    isSaved: Boolean,
    unitSystem: UnitSystem,
    onToggleSave: () -> Unit,
    onClick: () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .semantics(mergeDescendants = true) {},
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .semantics(mergeDescendants = true) {},
            ) {
                Text(
                    text = resort.name,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "${resort.region} • Summit ${CirqueUnits.formatElevation(resort.bands.summit.elevationM, unitSystem)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (compareItem != null) {
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = "24h: ${CirqueUnits.formatSnowRange(compareItem.snow24h, unitSystem)} • 7d: ${CirqueUnits.formatSnowRange(compareItem.snow7d, unitSystem)}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    val riskText = windHoldLabel(compareItem.windHoldRisk)
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = formatPowderBadge(compareItem),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.secondary,
                        )
                        if (riskText != null) {
                            Text(
                                text = "• $riskText",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (compareItem.windHoldRisk.equals("high", ignoreCase = true)) {
                                    MaterialTheme.colorScheme.error
                                } else {
                                    MaterialTheme.colorScheme.tertiary
                                },
                            )
                        }
                    }
                }
                val note = oldText ?: "No current forecast".takeIf { compareItem == null && hasNoForecast }
                if (note != null) {
                    Text(
                        text = note,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            IconButton(onClick = onToggleSave) {
                Icon(
                    imageVector = if (isSaved) Icons.Filled.Star else Icons.Outlined.StarOutline,
                    contentDescription = if (isSaved) "Remove ${resort.name} from saved" else "Save ${resort.name}",
                    tint = if (isSaved) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun SearchResultRow(
    result: SearchLocationResult,
    unitSystem: UnitSystem,
    onClick: () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .semantics(mergeDescendants = true) {},
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .semantics(mergeDescendants = true) {},
            ) {
                Text(
                    text = result.name,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "${result.region}, ${result.country} • ${CirqueUnits.formatElevation(result.elevationM, unitSystem)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (result.isCurated) {
                AssistChip(
                    onClick = onClick,
                    label = { Text("Resort") },
                )
            }
        }
    }
}
