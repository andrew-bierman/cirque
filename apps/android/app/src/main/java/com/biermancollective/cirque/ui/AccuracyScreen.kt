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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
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
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.AccuracyScorecard
import com.biermancollective.cirque.model.LiveVerificationSummary
import com.biermancollective.cirque.util.AccuracyModelSort
import com.biermancollective.cirque.util.AccuracyStats
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccuracyScreen(
    state: AccuracyUiState,
    unitSystem: UnitSystem,
    onRefresh: () -> Unit,
) {
    PullToRefreshBox(
        isRefreshing = state.isRefreshing,
        onRefresh = onRefresh,
        modifier = Modifier.fillMaxSize(),
    ) {
        if (state.isLoading && state.liveSummary == null && state.scorecard == null) {
            // Scrollable so the pull-to-refresh gesture has a nested-scroll source.
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState()),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator()
            }
        } else if (state.errorMessage != null && state.liveSummary == null && state.scorecard == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(24.dp),
                contentAlignment = Alignment.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        text = "Verification metrics unavailable",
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
        } else {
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
                    PlainEnglishAccuracyCard(scorecard = state.scorecard, unitSystem = unitSystem)
                }

                state.liveSummary?.let { live ->
                    item {
                        LiveVerificationCard(live = live, unitSystem = unitSystem)
                    }
                }

                state.scorecard?.let { scorecard ->
                    item {
                        OfflineHoldoutsCard(scorecard = scorecard, unitSystem = unitSystem)
                    }
                }
            }
        }
    }
}

@Composable
private fun PlainEnglishAccuracyCard(
    scorecard: AccuracyScorecard?,
    unitSystem: UnitSystem,
) {
    ElevatedCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "How Cirque Measures Up",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            val cirqueModel = scorecard?.models?.firstOrNull { it.category == "cirque_ml" }
                ?: scorecard?.models?.firstOrNull()
            if (cirqueModel != null) {
                val typicalError = CirqueUnits.formatSnow(cirqueModel.maeCm, unitSystem)
                Text(
                    text = "Raw weather models flatten steep peaks and assume a fixed 10:1 snow ratio. Cirque's ML ensemble calibrates against real SNOTEL and station observations, keeping typical forecast error within $typicalError across ${cirqueModel.sampleCount} verified events.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                Text(
                    text = "Cirque calibrates raw weather models against real SNOTEL and station observations so mountain snowfall totals and snow quality match what actually falls on the hill.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun LiveVerificationCard(
    live: LiveVerificationSummary,
    unitSystem: UnitSystem,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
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
                    text = "Live D1 Verification",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                AssistChip(
                    onClick = {},
                    label = { Text("${live.sampleCount} samples") },
                )
            }

            if (live.source == "empty" || live.models.isEmpty()) {
                Text(
                    text = "Live verification rows will appear as D1 collects daily SNOTEL and station matches.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                live.lastVerifiedAt?.let { verifiedAt ->
                    Text(
                        text = "Last verified: $verifiedAt",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }

                live.models.forEach { model ->
                    HorizontalDivider()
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
                            val cov = model.coverage80pct?.let { "${(it * 100).roundToInt()}% 80-cov" } ?: "—"
                            Text(
                                text = "${model.sampleCount} events • $cov • Brier ${String.format(Locale.US, "%.3f", model.brier12in)}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            Text(
                                text = "MAE ${CirqueUnits.formatSnow(model.maeCm, unitSystem)}",
                                style = MaterialTheme.typography.bodySmall,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = "CRPS ${CirqueUnits.formatSnow(model.crpsCm, unitSystem)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OfflineHoldoutsCard(
    scorecard: AccuracyScorecard,
    unitSystem: UnitSystem,
) {
    var modelSort by rememberSaveable { mutableStateOf(AccuracyModelSort.MAE) }
    val horizonBars = remember(scorecard.horizons) {
        AccuracyStats.buildHorizonBars(scorecard.horizons)
    }
    val sortedModels = remember(scorecard.models, modelSort) {
        AccuracyStats.sortModels(scorecard.models, modelSort)
    }

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Offline Holdouts vs Raw NWP",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "${scorecard.benchmarkName} • ${scorecard.evaluationPeriod}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            horizonBars.forEach { bar ->
                val horizon = bar.horizon
                HorizontalDivider()
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "${horizon.horizonHours}h Horizon",
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            text = "Cirque ${CirqueUnits.formatSnow(horizon.cirqueMaeCm, unitSystem)} vs Raw ${CirqueUnits.formatSnow(horizon.rawNwpMaeCm, unitSystem)} (${horizon.improvementPct.roundToInt()}% better)",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                    LinearProgressIndicator(
                        progress = { bar.cirqueFraction },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(5.dp)
                            .clearAndSetSemantics {},
                    )
                    LinearProgressIndicator(
                        progress = { bar.rawNwpFraction },
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f),
                        trackColor = MaterialTheme.colorScheme.surfaceVariant,
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(4.dp)
                            .clearAndSetSemantics {},
                    )
                }
            }

            if (sortedModels.isNotEmpty()) {
                HorizontalDivider()
                Text(
                    text = "Model Scorecard",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AccuracyModelSort.entries.forEach { option ->
                        FilterChip(
                            selected = modelSort == option,
                            onClick = { modelSort = option },
                            label = {
                                Text(
                                    text = option.label,
                                    style = MaterialTheme.typography.labelSmall,
                                )
                            },
                        )
                    }
                }
                sortedModels.forEach { model ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = model.displayName,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = if (model.category == "cirque_ml") FontWeight.SemiBold else FontWeight.Normal,
                            modifier = Modifier.weight(1f),
                        )
                        Text(
                            text = "MAE ${CirqueUnits.formatSnow(model.maeCm, unitSystem)} • Skill ${(model.skillScoreVsRaw * 100).roundToInt()}%",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}
