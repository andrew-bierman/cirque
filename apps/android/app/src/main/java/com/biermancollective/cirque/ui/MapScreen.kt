package com.biermancollective.cirque.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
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
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.CompareResortItem
import com.biermancollective.cirque.model.Resort
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale
import kotlin.math.hypot
import kotlin.math.max

@Composable
fun MapScreen(
    resorts: List<Resort>,
    leaders: List<CompareResortItem>,
    unitSystem: UnitSystem,
    onSelectResort: (String) -> Unit,
    isLoading: Boolean = false,
    errorMessage: String? = null,
    onRetry: () -> Unit = {},
) {
    val regions = remember(resorts) {
        listOf(ALL_REGIONS) + resorts.map { it.region }.distinct().sorted()
    }
    var savedRegion by rememberSaveable { mutableStateOf(ALL_REGIONS) }
    var selectedSlug by rememberSaveable { mutableStateOf<String?>(null) }
    var scale by rememberSaveable { mutableFloatStateOf(1f) }
    // Offset has no built-in saver, so the pan is kept as two saveable floats.
    var panX by rememberSaveable { mutableFloatStateOf(0f) }
    var panY by rememberSaveable { mutableFloatStateOf(0f) }
    val panOffset = Offset(panX, panY)

    if (resorts.isEmpty()) {
        MapEmptyState(isLoading = isLoading, errorMessage = errorMessage, onRetry = onRetry)
        return
    }

    // A restored region can be missing from a refreshed catalog; fall back to all resorts.
    val selectedRegion = if (savedRegion in regions) savedRegion else ALL_REGIONS
    val filteredResorts = remember(resorts, selectedRegion) {
        if (selectedRegion == ALL_REGIONS) resorts else resorts.filter { it.region == selectedRegion }
    }
    val leaderBySlug = remember(leaders) { leaders.associateBy { it.slug } }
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
            val lonPad = max(1.0, (maxLon - minLon) * 0.15)
            val latPad = max(0.8, (maxLat - minLat) * 0.15)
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
            regions.forEach { region ->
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
            val gridColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f)
            val primaryColor = MaterialTheme.colorScheme.primary
            val selectedStrokeColor = MaterialTheme.colorScheme.onSurface
            val stormColor = Color(0xFF00B4D8)
            val moderateColor = Color(0xFF38A169)
            val quietColor = MaterialTheme.colorScheme.secondary
            val tapHitRadiusPx = with(LocalDensity.current) { 36.dp.toPx() }

            Canvas(
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(filteredResorts, bounds) {
                        detectTransformGestures { _, pan, zoom, _ ->
                            scale = (scale * zoom).coerceIn(1f, 5f)
                            panX += pan.x
                            panY += pan.y
                        }
                    }
                    .pointerInput(filteredResorts, bounds, scale, panOffset, tapHitRadiusPx) {
                        detectTapGestures { tap ->
                            val w = size.width.toFloat()
                            val h = size.height.toFloat()
                            var bestSlug: String? = null
                            var bestDist = tapHitRadiusPx
                            filteredResorts.forEach { resort ->
                                val pos = projectToCanvas(resort, bounds, w, h, scale, panOffset)
                                val d = hypot(pos.x - tap.x, pos.y - tap.y)
                                if (d < bestDist) {
                                    bestDist = d
                                    bestSlug = resort.slug
                                }
                            }
                            if (bestSlug != null) {
                                selectedSlug = bestSlug
                            }
                        }
                    },
            ) {
                val w = size.width
                val h = size.height

                // Latitude / Longitude graticule
                for (i in 1..4) {
                    val x = w * i / 5f
                    drawLine(gridColor, Offset(x, 0f), Offset(x, h), strokeWidth = 1.dp.toPx())
                    val y = h * i / 5f
                    drawLine(gridColor, Offset(0f, y), Offset(w, y), strokeWidth = 1.dp.toPx())
                }

                filteredResorts.forEach { resort ->
                    val pos = projectToCanvas(resort, bounds, w, h, scale, panOffset)
                    if (pos.x in -20f..(w + 20f) && pos.y in -20f..(h + 20f)) {
                        val leader = leaderBySlug[resort.slug]
                        val snow24h = leader?.snow24h?.p50Cm ?: 0.0
                        val pinColor = when {
                            snow24h >= 15.0 -> stormColor
                            snow24h >= 5.0 -> primaryColor
                            snow24h > 0.5 -> moderateColor
                            else -> quietColor
                        }
                        val isSelected = selectedResort?.slug == resort.slug
                        val radius = if (isSelected) 11.dp.toPx() else 7.dp.toPx()
                        drawCircle(color = pinColor, radius = radius, center = pos)
                        if (isSelected) {
                            drawCircle(
                                color = selectedStrokeColor,
                                radius = radius + 3.dp.toPx(),
                                center = pos,
                                style = Stroke(width = 2.dp.toPx()),
                            )
                        }
                    }
                }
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
            }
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
                                text = "24h ${CirqueUnits.formatSnowRange(leader.snow24h, unitSystem)} · Score ${String.format(Locale.US, "%.1f", leader.powderScore)}",
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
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

/**
 * Snow data for the map pins. The dashboard covers the whole catalog while `/v1/compare`
 * returns only featured or saved resorts, so dashboard rows win and compare rows only
 * fill in resorts the dashboard lacks.
 */
internal fun mergeMapLeaders(
    dashboardLeaders: List<CompareResortItem>,
    compareItems: List<CompareResortItem>,
): List<CompareResortItem> {
    val dashboardSlugs = dashboardLeaders.map { it.slug }.toSet()
    return dashboardLeaders + compareItems.filter { it.slug !in dashboardSlugs }
}

private const val ALL_REGIONS = "All"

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
