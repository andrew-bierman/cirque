package com.biermancollective.cirque.ui

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.util.CirqueUnits
import com.biermancollective.cirque.util.StormWave
import com.biermancollective.cirque.util.UnitSystem
import java.util.Locale

/** One chip per storm wave: when it starts and ends, and how much falls. Nothing without waves. */
@Composable
internal fun StormWavesRow(
    waves: List<StormWave>,
    selectedWaveId: String?,
    unitSystem: UnitSystem,
    onSelectWave: (StormWave) -> Unit,
) {
    if (waves.isEmpty()) return

    Column(
        modifier = Modifier.testTag("storm_waves"),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text(
            text = "Storm waves",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            waves.forEach { wave ->
                val name = if (waves.size > 1) "Wave ${wave.index}" else "Storm"
                val total = CirqueUnits.formatSnow(wave.totalSnowCm, unitSystem)
                val range = CirqueUnits.formatSnowRange(
                    SnowRange(p10Cm = wave.totalP10Cm, p50Cm = wave.totalSnowCm, p90Cm = wave.totalP90Cm),
                    unitSystem,
                )
                val peakRate = CirqueUnits.formatSnow(wave.peakRateCmHr, unitSystem)
                val slr = wave.avgSlr.takeIf { it > 0 }?.let { "${String.format(Locale.US, "%.0f", it)}:1 SLR" }

                FilterChip(
                    selected = wave.id == selectedWaveId,
                    onClick = { onSelectWave(wave) },
                    modifier = Modifier
                        .testTag("storm_wave_${wave.index}")
                        .semantics {
                            contentDescription = listOfNotNull(
                                "$name, ${wave.windowLabel}",
                                "$total total",
                                "p10 to p90 range $range",
                                "peak $peakRate per hour",
                                slr,
                            ).joinToString(", ")
                        },
                    label = {
                        Column(modifier = Modifier.padding(vertical = 4.dp)) {
                            Text(
                                text = "$name · ${wave.windowLabel} · $total",
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                text = listOfNotNull("Peak $peakRate/hr", slr).joinToString(" · "),
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                    },
                )
            }
        }
    }
}
