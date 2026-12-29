package com.biermancollective.cirque

import com.biermancollective.cirque.model.BandForecast
import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastBands
import com.biermancollective.cirque.model.ForecastResponse
import com.biermancollective.cirque.model.HourlyPoint
import com.biermancollective.cirque.model.Provenance
import com.biermancollective.cirque.model.SnowQuality
import com.biermancollective.cirque.model.SnowRange
import com.biermancollective.cirque.model.StormBriefing
import com.biermancollective.cirque.util.BandPhaseStatus
import com.biermancollective.cirque.util.ElevationBandBreakdown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ElevationBandBreakdownTest {
    private fun band(
        key: ElevationBandKey,
        elevationM: Double,
        snow24hCm: Double,
        tempC: Double,
        hourly: List<HourlyPoint> = emptyList(),
    ) = BandForecast(
        band = key,
        elevationM = elevationM,
        elevationFt = elevationM * 3.28084,
        snowOvernightCm = snow24hCm * 0.4,
        snow24h = SnowRange(snow24hCm * 0.7, snow24hCm, snow24hCm * 1.3),
        snow48h = SnowRange(snow24hCm, snow24hCm * 1.5, snow24hCm * 2.0),
        snow7d = SnowRange(snow24hCm * 1.5, snow24hCm * 2.5, snow24hCm * 3.5),
        currentTempC = tempC,
        currentWindKph = 20.0,
        avgSlr24h = 14.0,
        snowQuality = SnowQuality.DRY_POWDER,
        powderScore = 8.0,
        hourly = hourly,
    )

    private fun hourlyPoint(snowLineM: Double) = HourlyPoint(
        time = "2026-12-29T12:00:00Z",
        tempC = -4.0,
        apparentTempC = -9.0,
        precipMm = 2.0,
        snowfallCm = 2.5,
        snowP10Cm = 1.5,
        snowP90Cm = 3.5,
        slr = 14.0,
        windKph = 18.0,
        windGustKph = 28.0,
        windDirDeg = 270.0,
        freezingLevelM = snowLineM + 200.0,
        snowLineM = snowLineM,
        precipProbPct = 80.0,
        cloudCoverPct = 90.0,
        visibilityM = 3000.0,
    )

    private fun forecast(
        baseSnowCm: Double,
        midSnowCm: Double,
        summitSnowCm: Double,
        snowLineM: Double? = 2400.0,
    ) = ForecastResponse(
        resortSlug = "alta",
        resortName = "Alta",
        region = "Utah",
        timezone = "America/Denver",
        briefing = StormBriefing(
            headline = "Deep storm",
            powderDayAlert = true,
            bestWindow = "Morning",
            snowQualityNote = "Blower",
            windHoldRisk = "low",
            modelAgreementPct = 88.0,
        ),
        bands = ForecastBands(
            base = band(ElevationBandKey.BASE, 2100.0, baseSnowCm, tempC = 2.5),
            mid = band(
                ElevationBandKey.MID,
                2500.0,
                midSnowCm,
                tempC = -0.5,
                hourly = listOfNotNull(snowLineM?.let { hourlyPoint(it) }),
            ),
            summit = band(ElevationBandKey.SUMMIT, 3100.0, summitSnowCm, tempC = -6.0),
        ),
        provenance = Provenance(
            generatedAt = "2026-12-29T12:00:00Z",
            engineVersion = "1.0.0",
            mlModelVersion = "1.0.0",
            cacheStatus = "live",
        ),
    )

    @Test
    fun classifiesPhaseFromSnowLineAndTemperature() {
        assertEquals(BandPhaseStatus.SNOW, ElevationBandBreakdown.classifyPhase(2600.0, 2400.0, 0.5))
        assertEquals(BandPhaseStatus.SNOW, ElevationBandBreakdown.classifyPhase(2200.0, 2400.0, -2.0))
        assertEquals(BandPhaseStatus.SNOW_LINE, ElevationBandBreakdown.classifyPhase(2400.0, 2400.0, 0.5))
        assertEquals(BandPhaseStatus.MIX_RISK, ElevationBandBreakdown.classifyPhase(2100.0, 2400.0, 2.5))
        assertEquals(BandPhaseStatus.MIX_RISK, ElevationBandBreakdown.classifyPhase(2100.0, null, 2.0))
        assertEquals(BandPhaseStatus.SNOW, ElevationBandBreakdown.classifyPhase(2100.0, null, -2.0))
    }

    @Test
    fun derivesOrderedBandsWithRelativeWidthsAndSnowLine() {
        val sample = forecast(baseSnowCm = 1.0, midSnowCm = 20.0, summitSnowCm = 40.0, snowLineM = 2400.0)
        assertEquals(2400.0, ElevationBandBreakdown.activeSnowLineM(sample))

        val rows = ElevationBandBreakdown.derive(sample)
        assertEquals(listOf(ElevationBandKey.BASE, ElevationBandKey.MID, ElevationBandKey.SUMMIT), rows.map { it.bandKey })
        assertEquals(listOf(6, 50, 100), rows.map { it.relativeSnow24hPct })
        assertEquals(
            listOf(BandPhaseStatus.MIX_RISK, BandPhaseStatus.SNOW_LINE, BandPhaseStatus.SNOW),
            rows.map { it.phaseStatus },
        )
    }

    @Test
    fun zeroSnowYieldsZeroRelativePercentagesAndNullSnowLineWhenHourlyEmpty() {
        val dry = forecast(baseSnowCm = 0.0, midSnowCm = 0.0, summitSnowCm = 0.0, snowLineM = null)
        assertNull(ElevationBandBreakdown.activeSnowLineM(dry))
        assertEquals(listOf(0, 0, 0), ElevationBandBreakdown.derive(dry).map { it.relativeSnow24hPct })
    }
}
