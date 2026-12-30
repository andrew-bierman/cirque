package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class BandPhaseStatus(val label: String) {
    SNOW("All snow"),
    SNOW_LINE("Near snow line"),
    MIX_RISK("Mix / rain risk"),
}

data class ElevationBandBreakdownItem(
    val bandKey: ElevationBandKey,
    val label: String,
    val elevationM: Double,
    val snow24h: SnowRange,
    val snow7d: SnowRange,
    val currentTempC: Double,
    val avgSlr24h: Double,
    val snowQuality: SnowQuality,
    val relativeSnow24hPct: Int,
    val phaseStatus: BandPhaseStatus,
)

/**
 * Derives the Base / Mid / Summit snowfall and snow-line breakdown for a forecast,
 * mirroring `deriveElevationBandBreakdown` on Web.
 */
object ElevationBandBreakdown {
    private const val SNOW_LINE_SAFE_MARGIN_M = 150.0
    private const val SNOW_LINE_BUFFER_M = -150.0
    private const val COLD_TEMP_CUTOFF_C = -1.5
    private const val MIX_TEMP_CUTOFF_C = 1.0
    private const val MIN_SIGNIFICANT_SNOW_CM = 0.1
    private const val MIN_BAR_PCT = 6

    fun classifyPhase(
        elevationM: Double,
        snowLineM: Double?,
        currentTempC: Double,
    ): BandPhaseStatus {
        if (snowLineM != null && snowLineM.isFinite()) {
            val deltaM = elevationM - snowLineM
            if (deltaM >= SNOW_LINE_SAFE_MARGIN_M || currentTempC <= COLD_TEMP_CUTOFF_C) {
                return BandPhaseStatus.SNOW
            }
            if (deltaM >= SNOW_LINE_BUFFER_M || currentTempC <= MIX_TEMP_CUTOFF_C) {
                return BandPhaseStatus.SNOW_LINE
            }
            return BandPhaseStatus.MIX_RISK
        }
        return when {
            currentTempC <= COLD_TEMP_CUTOFF_C -> BandPhaseStatus.SNOW
            currentTempC <= MIX_TEMP_CUTOFF_C -> BandPhaseStatus.SNOW_LINE
            else -> BandPhaseStatus.MIX_RISK
        }
    }

    fun activeSnowLineM(forecast: ForecastResponse): Double? =
        forecast.bands.mid.hourly.firstOrNull()?.snowLineM?.takeIf { it.isFinite() }

    fun derive(forecast: ForecastResponse): List<ElevationBandBreakdownItem> {
        val snowLineM = activeSnowLineM(forecast)
        val entries = ElevationBandKey.entries
        var maxSnow24hCm = forecast.bands.forKey(entries[0]).snow24h.p50Cm
        for (i in 1 until entries.size) {
            val snow = forecast.bands.forKey(entries[i]).snow24h.p50Cm
            if (snow > maxSnow24hCm) maxSnow24hCm = snow
        }

        return entries.map { key ->
            val bandForecast = forecast.bands.forKey(key)
            val relativePct = if (maxSnow24hCm > MIN_SIGNIFICANT_SNOW_CM) {
                val raw = ((bandForecast.snow24h.p50Cm / maxSnow24hCm) * 100.0).roundToInt()
                min(100, max(MIN_BAR_PCT, raw))
            } else {
                0
            }

            ElevationBandBreakdownItem(
                bandKey = bandForecast.band,
                label = bandForecast.band.label,
                elevationM = bandForecast.elevationM,
                snow24h = bandForecast.snow24h,
                snow7d = bandForecast.snow7d,
                currentTempC = bandForecast.currentTempC,
                avgSlr24h = bandForecast.avgSlr24h,
                snowQuality = bandForecast.snowQuality,
                relativeSnow24hPct = relativePct,
                phaseStatus = classifyPhase(
                    elevationM = bandForecast.elevationM,
                    snowLineM = snowLineM,
                    currentTempC = bandForecast.currentTempC,
                ),
            )
        }
    }
}
