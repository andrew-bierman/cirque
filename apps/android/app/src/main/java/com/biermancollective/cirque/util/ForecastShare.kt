package com.biermancollective.cirque.util

import com.biermancollective.cirque.model.ElevationBandKey
import com.biermancollective.cirque.model.ForecastResponse

/** The text a skier sends to a friend. */
object ForecastShare {
    /**
     * "Alta forecast on Cirque: 24h 12–18 cm at mid-mountain, made Jan 5, 2:00 AM MST.
     * https://cirque.ski/forecast/alta", on one line.
     *
     * The date is always there because the text is read later than it is sent. With no
     * [forecast] it is only the name and the link. Null when [slug] has no web page.
     */
    fun text(
        slug: String,
        name: String,
        forecast: ForecastResponse?,
        band: ElevationBandKey,
        unitSystem: UnitSystem,
    ): String? {
        val url = CirqueDeepLink.webUrl(slug) ?: return null
        val title = "$name forecast on Cirque"
        if (forecast == null) return "$title: $url"

        val snow = CirqueUnits.formatSnowRange(forecast.bands.forKey(band).snow24h, unitSystem)
        val place = when (band) {
            ElevationBandKey.BASE -> "the base"
            ElevationBandKey.MID -> "mid-mountain"
            ElevationBandKey.SUMMIT -> "the summit"
        }
        val madeAt = CirqueTime.parse(forecast.provenance.generatedAt)
            ?.let { CirqueTime.withDate(it, forecast.timezone) }
            ?: "at an unknown time"
        return "$title: 24h $snow at $place, made $madeAt. $url"
    }
}
