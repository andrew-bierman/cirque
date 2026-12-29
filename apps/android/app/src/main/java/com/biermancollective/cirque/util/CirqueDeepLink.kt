package com.biermancollective.cirque.util

/**
 * Links that open a resort forecast in the app: `cirque://resort/<slug>`, as on Apple, and
 * `https://cirque.ski/forecast/<slug>`, which the web app and [ForecastShare] share.
 */
object CirqueDeepLink {
    private const val MAX_LINK_LENGTH = 2_048
    private const val MAX_SLUG_LENGTH = 64

    /** The web's page for any point on the map. It needs coordinates and is not a resort. */
    private const val POINT_SLUG = "point"

    /** A scheme and host ignore case, a path does not. A query or fragment is allowed and ignored. */
    private val link = Regex(
        "(?:(?i:cirque://resort)|(?i:https://(?:www\\.)?cirque\\.ski)/forecast)/([a-z0-9-]+)/?(?:[?#].*)?",
    )

    /** The resort slug in [uri], or null when it is not a link to a resort forecast. */
    fun parse(uri: String?): String? {
        if (uri == null || uri.length > MAX_LINK_LENGTH) return null
        return link.matchEntire(uri)?.groupValues?.get(1)?.takeIf(::isValidSlug)
    }

    /** The public web page of a resort forecast. Null when [parse] would not read it back. */
    fun webUrl(slug: String): String? =
        if (isValidSlug(slug)) "https://cirque.ski/forecast/$slug" else null

    /** Resort slugs are lowercase ASCII words joined by hyphens. */
    private fun isValidSlug(slug: String): Boolean =
        slug.length <= MAX_SLUG_LENGTH &&
            slug != POINT_SLUG &&
            slug.split('-').all { word ->
                word.isNotEmpty() && word.all { it in 'a'..'z' || it in '0'..'9' }
            }
}
