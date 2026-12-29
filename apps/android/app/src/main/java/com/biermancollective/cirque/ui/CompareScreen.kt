package com.biermancollective.cirque.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CompareScreen(
    state: CompareUiState,
    savedSlugs: Set<String>,
    unitSystem: UnitSystem,
    onRefresh: () -> Unit,
    onSelectSort: (CompareSort) -> Unit,
    onToggleSavedOnly: (Boolean) -> Unit,
    onSelectResort: (String) -> Unit,
    /** Names for the resorts the API lists only by slug. */
    resortNames: Map<String, String> = emptyMap(),
    now: Long = rememberNow(),
) {
    val sortedItems = remember(state.items, state.sortBy) {
        sortCompareItems(state.items, state.sortBy)
    }

    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = onRefresh,
        modifier = Modifier
            .fillMaxSize()
            .testTag("compare_screen"),
    ) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        FilterChip(
                            selected = !state.savedOnly,
                            onClick = { onToggleSavedOnly(false) },
                            label = { Text("All Featured") },
                            modifier = Modifier.semantics { contentDescription = "Show all featured resorts" },
                        )
                        FilterChip(
                            selected = state.savedOnly,
                            onClick = { onToggleSavedOnly(true) },
                            label = { Text("Saved (${savedSlugs.size})") },
                            modifier = Modifier.semantics { contentDescription = "Show saved resorts only, ${savedSlugs.size} saved" },
                        )
                    }

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CompareSort.entries.forEach { sort ->
                            FilterChip(
                                selected = state.sortBy == sort,
                                onClick = { onSelectSort(sort) },
                                label = { Text(sort.label) },
                                modifier = Modifier.semantics { contentDescription = "Sort by ${sort.label}" },
                            )
                        }
                    }
                }
            }

            if (state.isLoading && sortedItems.isEmpty()) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 32.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator()
                    }
                }
            } else if (state.errorMessage != null && sortedItems.isEmpty()) {
                item {
                    Card(
                        modifier = Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer,
                        ),
                    ) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                text = state.errorMessage,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                            )
                            Button(onClick = onRefresh) {
                                Text("Retry")
                            }
                        }
                    }
                }
            } else if (sortedItems.isEmpty()) {
                item {
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier.padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = if (state.savedOnly) {
                                    "No saved resorts to compare"
                                } else {
                                    "No resorts available"
                                },
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = if (state.savedOnly) {
                                    "Bookmark resorts in Mountains to compare your personal lineup side-by-side."
                                } else {
                                    "Pull down to refresh resort comparison metrics."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            } else {
                RankingStatus.ageText(sortedItems, now)?.let { ageText ->
                    item {
                        Text(
                            text = ageText,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                items(sortedItems, key = { it.slug }) { item ->
                    CompareResortCard(
                        item = item,
                        oldText = RankingStatus.oldText(item, now),
                        unitSystem = unitSystem,
                        onClick = { onSelectResort(item.slug) },
                    )
                }
            }

            if (!state.isLoading && state.unavailableSlugs.isNotEmpty()) {
                item {
                    val names = state.unavailableSlugs.map { resortNames[it] ?: it }.sorted()
                    Text(
                        text = "No current forecast: ${names.joinToString(", ")}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/** Stable sorts: resorts that tie keep the order the API returned them in. */
internal fun sortCompareItems(
    items: List<CompareResortItem>,
    sort: CompareSort,
): List<CompareResortItem> = when (sort) {
    CompareSort.SNOW_24H -> items.sortedByDescending { it.snow24h.p50Cm }
    CompareSort.SNOW_48H -> items.sortedByDescending { it.snow48h.p50Cm }
    CompareSort.SNOW_7D -> items.sortedByDescending { it.snow7d.p50Cm }
    CompareSort.POWDER_SCORE -> items.sortedByDescending { it.powderScore }
    CompareSort.TEMPERATURE -> items.sortedBy { it.currentTempC }
}

@Composable
private fun CompareResortCard(
    item: CompareResortItem,
    oldText: String?,
    unitSystem: UnitSystem,
    onClick: () -> Unit,
) {
    val scoreText = String.format(Locale.US, "%.1f", item.powderScore)
    val snow24hText = CirqueUnits.formatSnowRange(item.snow24h, unitSystem)
    val snow7dText = CirqueUnits.formatSnowRange(item.snow7d, unitSystem)
    val tempText = CirqueUnits.formatTemp(item.currentTempC, unitSystem)
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .semantics(mergeDescendants = true) {
                contentDescription = "${item.name}, ${item.region}, powder score $scoreText, " +
                    "24h $snow24hText, 7d $snow7dText, temp $tempText"
            },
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
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = item.name,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "${item.region} · Mid ${CirqueUnits.formatElevation(item.midElevationM, unitSystem)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (oldText != null) {
                        Text(
                            text = oldText,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Text(
                        text = String.format(Locale.US, "%.1f", item.powderScore),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Bold,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                CompareMetricCell("24h", CirqueUnits.formatSnowRange(item.snow24h, unitSystem))
                CompareMetricCell("48h", CirqueUnits.formatSnowRange(item.snow48h, unitSystem))
                CompareMetricCell("7d", CirqueUnits.formatSnowRange(item.snow7d, unitSystem))
                CompareMetricCell("Temp", CirqueUnits.formatTemp(item.currentTempC, unitSystem))
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "${item.snowQuality.label} · SLR ${String.format(Locale.US, "%.0f", item.avgSlr24h)}:1",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    text = "Wind: ${item.windHoldRisk.replaceFirstChar { it.uppercase() }} · ${item.confidencePct.roundToInt()}% conf",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun CompareMetricCell(label: String, value: String) {
    Column {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.SemiBold,
        )
    }
}
