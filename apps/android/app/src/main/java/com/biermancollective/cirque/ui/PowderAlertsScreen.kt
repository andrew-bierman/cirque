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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.PowderAlertPreset
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToInt

private const val ANY_RESORT_LABEL = "Any tracked resort"
private const val SNOW_STEP_CM = 2.5
private const val SCORE_STEP = 0.5

private fun formatScore(score: Double): String = String.format(Locale.US, "%.1f", score)

private fun snapToStep(value: Float, step: Double): Double = (value / step).roundToInt() * step

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PowderAlertsScreen(
    rules: List<PowderAlertRule>,
    matches: List<CompareResortItem>,
    resorts: List<Resort>,
    hasForecasts: Boolean,
    isShowingCachedData: Boolean,
    cachedAtEpochMs: Long?,
    unitSystem: UnitSystem,
    onBack: () -> Unit,
    onAddRule: (PowderAlertRule) -> Unit,
    onToggleRule: (String) -> Unit,
    onDeleteRule: (String) -> Unit,
    onSelectResort: (String) -> Unit,
    isUpdating: Boolean = false,
    now: Long = rememberNow(),
) {
    var isAdding by rememberSaveable { mutableStateOf(false) }
    val resortNamesBySlug = remember(resorts) {
        resorts.associate { it.slug to it.name }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("Powder Alerts") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Back")
                    }
                },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .testTag("powder_alerts_screen"),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (isShowingCachedData) {
                item { OfflineCacheBanner(cachedAtEpochMs = cachedAtEpochMs, isUpdating = isUpdating) }
            }

            if (rules.isNotEmpty()) {
                if (matches.isEmpty()) {
                    item {
                        Text(
                            text = if (hasForecasts) {
                                "No forecasts meet your alerts right now."
                            } else {
                                "Forecasts are not available to check yet."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                } else {
                    items(matches, key = { "match-${it.slug}" }) { item ->
                        TriggeredAlertCard(
                            item = item,
                            oldText = RankingStatus.oldText(item, now),
                            unitSystem = unitSystem,
                            onClick = { onSelectResort(item.slug) },
                        )
                    }
                }
            }

            item {
                if (isAdding) {
                    AddPowderAlertCard(
                        resorts = resorts,
                        resortNamesBySlug = resortNamesBySlug,
                        unitSystem = unitSystem,
                        onSave = {
                            onAddRule(it)
                            isAdding = false
                        },
                        onCancel = { isAdding = false },
                    )
                } else {
                    val isAtLimit = rules.size >= PowderAlertRule.MAX_RULES
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Button(
                            onClick = { isAdding = true },
                            enabled = !isAtLimit,
                            modifier = Modifier.testTag("powder_alert_add_button"),
                        ) { Text("Add alert") }
                        if (isAtLimit) {
                            Text(
                                text = "Limit of ${PowderAlertRule.MAX_RULES} rules reached",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier
                                    .testTag("powder_alert_limit_message")
                                    .semantics { liveRegion = LiveRegionMode.Polite },
                            )
                        }
                    }
                }
            }

            if (rules.isEmpty()) {
                item {
                    Text(
                        text = "No alerts yet. Add one to flag resorts that meet your snowfall and powder score.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            items(rules, key = { "rule-${it.id}" }) { rule ->
                val name = rule.resortSlug?.let { slug ->
                    resortNamesBySlug[slug] ?: slug
                } ?: ANY_RESORT_LABEL
                PowderAlertRuleCard(
                    rule = rule,
                    name = name,
                    unitSystem = unitSystem,
                    onToggle = { onToggleRule(rule.id) },
                    onDelete = { onDeleteRule(rule.id) },
                )
            }

            item {
                Text(
                    text = "Checked against mid-mountain forecasts while Cirque is open. Saved on this device.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun TriggeredAlertCard(
    item: CompareResortItem,
    oldText: String?,
    unitSystem: UnitSystem,
    onClick: () -> Unit,
) {
    val snowText = CirqueUnits.formatSnow(item.snow24h.p50Cm, unitSystem)
    val scoreText = formatScore(item.powderScore)
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("powder_alert_match_${item.slug}")
            .clickable(onClick = onClick)
            .semantics(mergeDescendants = true) {
                contentDescription = buildString {
                    append("Triggered alert for ${item.name}: $snowText in 24 hours, powder score $scoreText")
                    if (oldText != null) append(", $oldText")
                }
            },
        colors = CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.primaryContainer,
        ),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                text = item.name,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
            )
            Text(
                text = "$snowText / 24h • Score $scoreText",
                style = MaterialTheme.typography.bodyMedium,
            )
            if (oldText != null) {
                Text(text = oldText, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun PowderAlertRuleCard(
    rule: PowderAlertRule,
    name: String,
    unitSystem: UnitSystem,
    onToggle: () -> Unit,
    onDelete: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.padding(start = 16.dp, top = 8.dp, end = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(
                modifier = Modifier
                    .weight(1f)
                    .semantics(mergeDescendants = true) {},
            ) {
                Text(text = name, style = MaterialTheme.typography.titleSmall)
                Text(
                    text = "≥ ${CirqueUnits.formatSnow(rule.minSnow24hCm, unitSystem)} / 24h • " +
                        "Score ≥ ${formatScore(rule.minPowderScore)}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Switch(
                checked = rule.isEnabled,
                onCheckedChange = { onToggle() },
                modifier = Modifier.semantics { contentDescription = "Enable alert for $name" },
            )
            IconButton(onClick = onDelete) {
                Icon(Icons.Default.Delete, contentDescription = "Delete alert for $name")
            }
        }
    }
}

@Composable
private fun AddPowderAlertCard(
    resorts: List<Resort>,
    resortNamesBySlug: Map<String, String>,
    unitSystem: UnitSystem,
    onSave: (PowderAlertRule) -> Unit,
    onCancel: () -> Unit,
) {
    var resortSlug by rememberSaveable { mutableStateOf<String?>(null) }
    var minSnowCm by rememberSaveable { mutableStateOf(PowderAlertRule.DEFAULT_MIN_SNOW_24H_CM) }
    var minScore by rememberSaveable { mutableStateOf(PowderAlertRule.DEFAULT_MIN_POWDER_SCORE) }
    var isMenuOpen by remember { mutableStateOf(false) }
    val selectedResortLabel = resortSlug?.let { resortNamesBySlug[it] } ?: ANY_RESORT_LABEL

    Card(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Storm Presets",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.semantics { heading() },
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                PowderAlertPreset.entries.forEach { preset ->
                    val isActive = preset.matches(minSnowCm, minScore)
                    val presetSummary = preset.summary(unitSystem)
                    FilterChip(
                        selected = isActive,
                        onClick = {
                            minSnowCm = preset.minSnow24hCm
                            minScore = preset.minPowderScore
                        },
                        modifier = Modifier
                            .testTag("powder_alert_preset_${preset.name.lowercase()}")
                            .semantics {
                                contentDescription = "${preset.title} preset: $presetSummary"
                            },
                        label = {
                            Column(modifier = Modifier.padding(vertical = 4.dp)) {
                                Text(
                                    text = preset.title,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                )
                                Text(
                                    text = presetSummary,
                                    style = MaterialTheme.typography.labelSmall,
                                )
                            }
                        },
                    )
                }
            }

            Box {
                OutlinedButton(
                    onClick = { isMenuOpen = true },
                    modifier = Modifier
                        .testTag("powder_alert_resort_picker")
                        .semantics { contentDescription = "Target resort: $selectedResortLabel" },
                ) {
                    Text(selectedResortLabel)
                }
                DropdownMenu(expanded = isMenuOpen, onDismissRequest = { isMenuOpen = false }) {
                    DropdownMenuItem(
                        text = { Text(ANY_RESORT_LABEL) },
                        onClick = {
                            resortSlug = null
                            isMenuOpen = false
                        },
                    )
                    resorts.forEach { resort ->
                        DropdownMenuItem(
                            text = { Text(resort.name) },
                            onClick = {
                                resortSlug = resort.slug
                                isMenuOpen = false
                            },
                        )
                    }
                }
            }

            val formattedSnow = CirqueUnits.formatSnow(minSnowCm, unitSystem)
            Text(
                text = "Minimum 24h snow: $formattedSnow",
                style = MaterialTheme.typography.bodyMedium,
            )
            Slider(
                value = minSnowCm.toFloat(),
                onValueChange = { minSnowCm = snapToStep(it, SNOW_STEP_CM) },
                valueRange = 5f..50f,
                steps = 17,
                modifier = Modifier.semantics {
                    contentDescription = "Minimum 24h snow"
                    stateDescription = formattedSnow
                },
            )

            val formattedScore = formatScore(minScore)
            Text(
                text = "Minimum powder score: $formattedScore",
                style = MaterialTheme.typography.bodyMedium,
            )
            Slider(
                value = minScore.toFloat(),
                onValueChange = { minScore = snapToStep(it, SCORE_STEP) },
                valueRange = 5f..9.5f,
                steps = 8,
                modifier = Modifier.semantics {
                    contentDescription = "Minimum powder score"
                    stateDescription = "$formattedScore out of 10"
                },
            )

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = {
                        onSave(
                            PowderAlertRule(
                                id = UUID.randomUUID().toString(),
                                resortSlug = resortSlug,
                                minSnow24hCm = minSnowCm,
                                minPowderScore = minScore,
                            ),
                        )
                    },
                ) {
                    Text("Save alert")
                }
                TextButton(onClick = onCancel) { Text("Cancel") }
            }
        }
    }
}
