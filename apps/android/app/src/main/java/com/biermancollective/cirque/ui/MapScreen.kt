package com.biermancollective.cirque.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Map
import androidx.compose.material.icons.filled.RestartAlt
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.newestForecast
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

enum class MapSnowWindow(
    val label: String,
    val legendTitle: String,
    val spokenWindow: String,
    val stormCm: Double,
    val moderateCm: Double,
) {
    H24("24h", "24h snow", "24 hours", STORM_CM, MODERATE_CM),
    H48("48h", "48h snow", "48 hours", 25.0, 10.0),
    D7("7d", "7d snow", "7 days", 45.0, 15.0),
    ;

    fun snowRange(item: CompareResortItem): SnowRange = when (this) {
        H24 -> item.snow24h
        H48 -> item.snow48h
        D7 -> item.snow7d
    }
}

@Composable
fun MapScreen(
    resorts: List<Resort>,
    leaders: List<CompareResortItem>,
    unitSystem: UnitSystem,
    onSelectResort: (String) -> Unit,
    isLoading: Boolean = false,
    errorMessage: String? = null,
    onRetry: () -> Unit = {},
    /** False until a ranking has loaded, when a resort without a row may still have a forecast. */
    hasRanking: Boolean = true,
    now: Long = rememberNow(),
) {
    val regions = remember(resorts) {
        listOf(ALL_REGIONS) + resorts.map { it.region }.distinct().sorted()
    }
    var savedRegion by rememberSaveable { mutableStateOf(ALL_REGIONS) }
    var stormsOnly by rememberSaveable { mutableStateOf(false) }
    var snowWindow by rememberSaveable { mutableStateOf(MapSnowWindow.H24) }
    var selectedSlug by rememberSaveable { mutableStateOf<String?>(null) }
    var scale by rememberSaveable { mutableFloatStateOf(1f) }
    // Offset has no built-in saver, so the pan is kept as two saveable floats.
    var panX by rememberSaveable { mutableFloatStateOf(0f) }
    var panY by rememberSaveable { mutableFloatStateOf(0f) }
    val panOffset = Offset(panX, panY)
    var isShowingList by rememberSaveable { mutableStateOf(false) }

    if (resorts.isEmpty()) {
        MapEmptyState(isLoading = isLoading, errorMessage = errorMessage, onRetry = onRetry)
        return
    }

    // A restored region can be missing from a refreshed catalog; fall back to all resorts.
    val selectedRegion = if (savedRegion in regions) savedRegion else ALL_REGIONS
    val leaderBySlug = remember(leaders) { leaders.associateBy { it.slug } }
    val activeStormCount = remember(resorts, leaderBySlug, snowWindow) {
        countActiveMapStorms(resorts, leaderBySlug, snowWindow)
    }
    val effectiveStormsOnly = stormsOnly && activeStormCount > 0
    val filteredResorts = remember(resorts, selectedRegion, effectiveStormsOnly, leaderBySlug, snowWindow) {
        filterMapResorts(
            resorts = resorts,
            selectedRegion = selectedRegion,
            stormsOnly = effectiveStormsOnly,
            leaderBySlug = leaderBySlug,
            snowWindow = snowWindow,
        )
    }
    val missingText = if (hasRanking) "No current forecast" else "Forecast not loaded"
    val selectedResort = remember(filteredResorts, selectedSlug) {
        filteredResorts.firstOrNull { it.slug == selectedSlug } ?: filteredResorts.firstOrNull()
    }

    val bounds = remember(filteredResorts) {
        if (filteredResorts.isEmpty()) {
            GeoBounds(-125.0, -70.0, 35.0, 52.0)
        } else {
            val minLon = filteredResorts.minOf { it.longitude }
            val maxLon = filteredResorts.maxOf { it.longitude }
            val minLat = filteredResorts.minOf { it.latitude }
            val maxLat = filteredResorts.maxOf { it.latitude }
            // Neighbouring resorts are a few hundredths of a degree apart, so a region fills the map.
            val lonPad = max(0.05, (maxLon - minLon) * 0.15)
            val latPad = max(0.05, (maxLat - minLat) * 0.15)
            GeoBounds(
                minLon = minLon - lonPad,
                maxLon = maxLon + lonPad,
                minLat = minLat - latPad,
                maxLat = maxLat + latPad,
            )
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .testTag("map_screen"),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 16.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FilterChip(
                selected = selectedRegion == ALL_REGIONS && !effectiveStormsOnly,
                onClick = {
                    savedRegion = ALL_REGIONS
                    stormsOnly = false
                    scale = 1f
                    panX = 0f
                    panY = 0f
                },
                label = { Text(ALL_REGIONS) },
            )
            if (activeStormCount > 0) {
                FilterChip(
                    selected = effectiveStormsOnly,
                    onClick = {
                        stormsOnly = !stormsOnly
                        scale = 1f
                        panX = 0f
                        panY = 0f
                    },
                    modifier = Modifier.testTag("map_storms_filter_chip"),
                    label = { Text("Storms ($activeStormCount)") },
                )
            }
            MapSnowWindow.entries.forEach { window ->
                FilterChip(
                    selected = snowWindow == window,
                    onClick = { snowWindow = window },
                    modifier = Modifier
                        .testTag("map_window_${window.label}")
                        .semantics { contentDescription = "Show ${window.spokenWindow} snowfall on map" },
                    label = { Text(window.label) },
                )
            }
            regions.drop(1).forEach { region ->
                FilterChip(
                    selected = selectedRegion == region,
                    onClick = {
                        savedRegion = region
                        scale = 1f
                        panX = 0f
                        panY = 0f
                    },
                    label = { Text(region) },
                )
            }
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 16.dp)
                .background(
                    color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                    shape = MaterialTheme.shapes.large,
                ),
        ) {
            if (effectiveStormsOnly && filteredResorts.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(
                            text = if (selectedRegion == ALL_REGIONS) {
                                "No active storms right now"
                            } else {
                                "No active storms in $selectedRegion"
                            },
                            style = MaterialTheme.typography.titleSmall,
                        )
                        Spacer(modifier = Modifier.height(8.dp))
                        TextButton(onClick = { stormsOnly = false }) {
                            Text("Show all resorts")
                        }
                    }
                }
            } else if (isShowingList) {
                ResortList(
                    resorts = filteredResorts,
                    leaderBySlug = leaderBySlug,
                    snowWindow = snowWindow,
                    unitSystem = unitSystem,
                    missingText = missingText,
                    now = now,
                    onSelectResort = onSelectResort,
                )
            } else {
                ResortPins(
                    resorts = filteredResorts,
                    leaderBySlug = leaderBySlug,
                    selectedSlug = selectedResort?.slug,
                    snowWindow = snowWindow,
                    unitSystem = unitSystem,
                    missingText = missingText,
                    now = now,
                    bounds = bounds,
                    scale = scale,
                    pan = panOffset,
                    onTransform = { pan, zoom ->
                        scale = (scale * zoom).coerceIn(1f, 5f)
                        panX += pan.x
                        panY += pan.y
                    },
                    onSelectPin = { selectedSlug = it },
                )
            }

            Row(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surface.copy(alpha = 0.85f),
                ) {
                    Text(
                        text = "${filteredResorts.size} resorts",
                        style = MaterialTheme.typography.labelSmall,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
                IconButton(
                    onClick = {
                        scale = 1f
                        panX = 0f
                        panY = 0f
                    },
                ) {
                    Icon(Icons.Default.RestartAlt, contentDescription = "Reset map zoom")
                }
                IconButton(onClick = { isShowingList = !isShowingList }) {
                    Icon(
                        imageVector = if (isShowingList) Icons.Default.Map else Icons.AutoMirrored.Filled.List,
                        contentDescription = if (isShowingList) "Show map" else "Show resorts as a list",
                    )
                }
            }
        }

        if (!isShowingList) {
            MapLegend(snowWindow = snowWindow, unitSystem = unitSystem)
        }

        if (selectedResort != null) {
            val leader = leaderBySlug[selectedResort.slug]
            Card(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                ),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .padding(end = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = selectedResort.name,
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "${selectedResort.region} · Summit ${
                                CirqueUnits.formatElevation(
                                    selectedResort.bands.summit.elevationM,
                                    unitSystem,
                                )
                            }",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (leader != null) {
                            Text(
                                text = "${snowWindow.label} ${CirqueUnits.formatSnowRange(snowWindow.snowRange(leader), unitSystem)} · Score ${String.format(Locale.US, "%.1f", leader.powderScore)}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                            RankingStatus.oldText(leader, now)?.let { oldText ->
                                Text(
                                    text = oldText,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        } else {
                            Text(
                                text = missingText,
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                    Button(onClick = { onSelectResort(selectedResort.slug) }) {
                        Text("Forecast")
                    }
                }
            }
        }
    }
}

/** "Alta Ski Area, 5–10\" of snow in 24 hours", with the age of an old forecast, or why there is none. */
private fun mapPinLabel(
    resort: Resort,
    leader: CompareResortItem?,
    snowWindow: MapSnowWindow,
    unitSystem: UnitSystem,
    missingText: String,
    now: Long,
): String {
    if (leader == null) return "${resort.name}, ${missingText.replaceFirstChar { it.lowercase() }}"
    val snow = "${CirqueUnits.formatSnowRange(snowWindow.snowRange(leader), unitSystem)} of snow in ${snowWindow.spokenWindow}"
    return listOfNotNull(resort.name, snow, RankingStatus.oldText(leader, now)).joinToString(", ")
}

/** Colors for snowfall over the active map window. A resort without a forecast has none and is drawn as a ring. */
@Composable
private fun pinColor(snowCm: Double, snowWindow: MapSnowWindow = MapSnowWindow.H24): Color = when {
    snowCm >= snowWindow.stormCm -> Color(0xFF00B4D8)
    snowCm >= snowWindow.moderateCm -> MaterialTheme.colorScheme.primary
    snowCm > TRACE_CM -> Color(0xFF38A169)
    else -> MaterialTheme.colorScheme.secondary
}

@Composable
private fun ResortPins(
    resorts: List<Resort>,
    leaderBySlug: Map<String, CompareResortItem>,
    selectedSlug: String?,
    snowWindow: MapSnowWindow,
    unitSystem: UnitSystem,
    missingText: String,
    now: Long,
    bounds: GeoBounds,
    scale: Float,
    pan: Offset,
    onTransform: (pan: Offset, zoom: Float) -> Unit,
    onSelectPin: (String) -> Unit,
) {
    val gridColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)
    val tapHitRadiusPx = with(LocalDensity.current) { 36.dp.toPx() }
    val currentOnTransform by rememberUpdatedState(onTransform)
    val currentOnSelectPin by rememberUpdatedState(onSelectPin)
    val currentScale by rememberUpdatedState(scale)
    val currentPan by rememberUpdatedState(pan)
    val pinLabelsBySlug = remember(resorts, leaderBySlug, snowWindow, unitSystem, missingText, now) {
        resorts.associate { resort ->
            resort.slug to mapPinLabel(resort, leaderBySlug[resort.slug], snowWindow, unitSystem, missingText, now)
        }
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .clipToBounds()
            .pointerInput(resorts, bounds) {
                detectTransformGestures { _, panChange, zoom, _ -> currentOnTransform(panChange, zoom) }
            }
            .pointerInput(resorts, bounds, tapHitRadiusPx) {
                detectTapGestures { tap ->
                    // Pins can overlap, so a touch picks the nearest one, not the one drawn last.
                    var nearestSlug: String? = null
                    var nearestDistance = tapHitRadiusPx
                    val w = size.width.toFloat()
                    val h = size.height.toFloat()
                    val latestScale = currentScale
                    val latestPan = currentPan
                    for (resort in resorts) {
                        val pin = projectToCanvas(resort, bounds, w, h, latestScale, latestPan)
                        val distance = hypot(pin.x - tap.x, pin.y - tap.y)
                        if (distance < nearestDistance) {
                            nearestDistance = distance
                            nearestSlug = resort.slug
                        }
                    }
                    nearestSlug?.let(currentOnSelectPin)
                }
            },
    ) {
        val width = constraints.maxWidth.toFloat()
        val height = constraints.maxHeight.toFloat()

        Canvas(modifier = Modifier.fillMaxSize()) {
            // Latitude / Longitude graticule
            for (i in 1..4) {
                val x = size.width * i / 5f
                drawLine(gridColor, Offset(x, 0f), Offset(x, size.height), strokeWidth = 1.dp.toPx())
                val y = size.height * i / 5f
                drawLine(gridColor, Offset(0f, y), Offset(size.width, y), strokeWidth = 1.dp.toPx())
            }
        }

        resorts.forEach { resort ->
            val position = projectToCanvas(resort, bounds, width, height, scale, pan)
            // A pin off the map has no node, so screen readers and the Tab key only meet visible ones.
            if (position.x in 0f..width && position.y in 0f..height) {
                key(resort.slug) {
                    val leader = leaderBySlug[resort.slug]
                    ResortPin(
                        label = pinLabelsBySlug[resort.slug] ?: resort.name,
                        slug = resort.slug,
                        snowCm = leader?.let { snowWindow.snowRange(it).p50Cm },
                        snowWindow = snowWindow,
                        isSelected = resort.slug == selectedSlug,
                        position = position,
                        onSelect = { onSelectPin(resort.slug) },
                    )
                }
            }
        }
    }
}

/** One pin with a 48 dp target for TalkBack, switches and keyboards. Touches go to the map around it. */
@Composable
private fun ResortPin(
    label: String,
    slug: String,
    snowCm: Double?,
    snowWindow: MapSnowWindow,
    isSelected: Boolean,
    position: Offset,
    onSelect: () -> Unit,
) {
    val fill = snowCm?.let { pinColor(it, snowWindow) }
    val ringColor = MaterialTheme.colorScheme.outline
    val selectedColor = MaterialTheme.colorScheme.onSurface
    val focusColor = MaterialTheme.colorScheme.primary
    var isFocused by remember { mutableStateOf(false) }

    Canvas(
        modifier = Modifier
            .offset {
                val half = PIN_TARGET.toPx() / 2
                IntOffset((position.x - half).roundToInt(), (position.y - half).roundToInt())
            }
            .size(PIN_TARGET)
            .testTag("map_pin_$slug")
            .semantics {
                contentDescription = label
                role = Role.Button
                selected = isSelected
                onClick(label = "Select") {
                    onSelect()
                    true
                }
            }
            .onFocusChanged { isFocused = it.isFocused }
            .onKeyEvent { event ->
                val isActivation = event.key == Key.Enter || event.key == Key.NumPadEnter ||
                    event.key == Key.DirectionCenter || event.key == Key.Spacebar
                if (isActivation && event.type == KeyEventType.KeyUp) onSelect()
                isActivation
            }
            .focusable(),
    ) {
        val radius = if (isSelected) 11.dp.toPx() else 7.dp.toPx()
        if (fill != null) {
            drawCircle(color = fill, radius = radius)
        } else {
            drawCircle(color = ringColor, radius = radius, style = Stroke(width = 2.dp.toPx()))
        }
        if (isSelected) {
            drawCircle(color = selectedColor, radius = radius + 3.dp.toPx(), style = Stroke(width = 2.dp.toPx()))
        }
        if (isFocused) {
            drawCircle(color = focusColor, radius = 20.dp.toPx(), style = Stroke(width = 3.dp.toPx()))
        }
    }
}

@Composable
private fun MapLegend(snowWindow: MapSnowWindow, unitSystem: UnitSystem) {
    val ringColor = MaterialTheme.colorScheme.outline
    val entries = listOf(
        "${CirqueUnits.formatSnow(snowWindow.stormCm, unitSystem, decimals = 0)}+" to pinColor(snowWindow.stormCm, snowWindow),
        "${CirqueUnits.formatSnow(snowWindow.moderateCm, unitSystem, decimals = 0)}+" to pinColor(snowWindow.moderateCm, snowWindow),
        "Less" to pinColor(TRACE_CM * 2, snowWindow),
        "No snow" to pinColor(0.0, snowWindow),
        "No forecast" to null,
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = snowWindow.legendTitle, style = MaterialTheme.typography.labelSmall)
        entries.forEach { (label, color) ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Canvas(modifier = Modifier.size(10.dp)) {
                    if (color != null) {
                        drawCircle(color)
                    } else {
                        val stroke = 2.dp.toPx()
                        drawCircle(ringColor, radius = (size.minDimension - stroke) / 2, style = Stroke(stroke))
                    }
                }
                Text(text = label, style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}

/** The same resorts as the map, for anyone who would rather not hunt for pins. */
@Composable
private fun ResortList(
    resorts: List<Resort>,
    leaderBySlug: Map<String, CompareResortItem>,
    snowWindow: MapSnowWindow,
    unitSystem: UnitSystem,
    missingText: String,
    now: Long,
    onSelectResort: (String) -> Unit,
) {
    val sortedResorts = remember(resorts) { resorts.sortedBy { it.name } }
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .testTag("map_resort_list"),
        // Clear of the buttons in the top corner.
        contentPadding = PaddingValues(top = 56.dp, bottom = 8.dp),
    ) {
        items(sortedResorts, key = { it.slug }) { resort ->
            val leader = leaderBySlug[resort.slug]
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onSelectResort(resort.slug) }
                    .heightIn(min = 48.dp)
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = resort.name,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = leader?.let {
                        listOfNotNull(
                            "${snowWindow.label} ${CirqueUnits.formatSnowRange(snowWindow.snowRange(it), unitSystem)}",
                            RankingStatus.oldText(it, now),
                        ).joinToString(" · ")
                    } ?: missingText,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun MapEmptyState(
    isLoading: Boolean,
    errorMessage: String?,
    onRetry: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp)
            .testTag("map_screen"),
        contentAlignment = Alignment.Center,
    ) {
        if (isLoading) {
            CircularProgressIndicator()
        } else {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                    text = if (errorMessage != null) "Could not load mountains" else "No resorts available",
                    style = MaterialTheme.typography.titleMedium,
                )
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    text = errorMessage ?: "Tap retry to reload the resort map.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(modifier = Modifier.height(12.dp))
                TextButton(onClick = onRetry) {
                    Text("Retry")
                }
            }
        }
    }
}

internal fun filterMapResorts(
    resorts: List<Resort>,
    selectedRegion: String,
    stormsOnly: Boolean,
    leaderBySlug: Map<String, CompareResortItem>,
    snowWindow: MapSnowWindow = MapSnowWindow.H24,
): List<Resort> = resorts.filter { resort ->
    val matchesRegion = selectedRegion == ALL_REGIONS || resort.region == selectedRegion
    val matchesStorm = !stormsOnly ||
        (leaderBySlug[resort.slug]?.let { snowWindow.snowRange(it).p50Cm } ?: 0.0) >= snowWindow.stormCm
    matchesRegion && matchesStorm
}

internal fun countActiveMapStorms(
    resorts: List<Resort>,
    leaderBySlug: Map<String, CompareResortItem>,
    snowWindow: MapSnowWindow = MapSnowWindow.H24,
): Int = resorts.count { resort ->
    (leaderBySlug[resort.slug]?.let { snowWindow.snowRange(it).p50Cm } ?: 0.0) >= snowWindow.stormCm
}

/**
 * Snow data for the map pins. The dashboard covers the whole catalog while `/v1/compare`
 * returns only featured or saved resorts. For a resort in both, the newer forecast wins,
 * and the dashboard row when neither is newer.
 */
internal fun mergeMapLeaders(
    dashboardLeaders: List<CompareResortItem>,
    compareItems: List<CompareResortItem>,
): List<CompareResortItem> {
    val merged = LinkedHashMap<String, CompareResortItem>(dashboardLeaders.size + compareItems.size)
    for (item in dashboardLeaders) {
        val existing = merged[item.slug]
        merged[item.slug] = if (existing == null) item else newestForecast(listOf(existing, item))
    }
    for (item in compareItems) {
        val existing = merged[item.slug]
        merged[item.slug] = if (existing == null) item else newestForecast(listOf(existing, item))
    }
    return merged.values.toList()
}

private const val ALL_REGIONS = "All"
private const val STORM_CM = 15.0
private const val MODERATE_CM = 5.0
private const val TRACE_CM = 0.5
private val PIN_TARGET = 48.dp

private data class GeoBounds(
    val minLon: Double,
    val maxLon: Double,
    val minLat: Double,
    val maxLat: Double,
)

private fun projectToCanvas(
    resort: Resort,
    bounds: GeoBounds,
    width: Float,
    height: Float,
    scale: Float,
    pan: Offset,
): Offset {
    val lonSpan = max(0.01, bounds.maxLon - bounds.minLon)
    val latSpan = max(0.01, bounds.maxLat - bounds.minLat)
    val normX = ((resort.longitude - bounds.minLon) / lonSpan).toFloat()
    val normY = (1.0 - (resort.latitude - bounds.minLat) / latSpan).toFloat()
    val cx = width / 2f
    val cy = height / 2f
    val baseX = normX * width
    val baseY = normY * height
    return Offset(
        x = (baseX - cx) * scale + cx + pan.x,
        y = (baseY - cy) * scale + cy + pan.y,
    )
}
