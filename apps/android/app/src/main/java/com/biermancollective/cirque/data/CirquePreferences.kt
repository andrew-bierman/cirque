package com.biermancollective.cirque.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.model.sanitizePowderAlertRules
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString
import java.io.IOException
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonArray

private val Context.cirqueDataStore: DataStore<Preferences> by preferencesDataStore(name = "cirque_prefs")

class CirquePreferences internal constructor(
    private val dataStore: DataStore<Preferences>,
) {
    constructor(context: Context) : this(context.cirqueDataStore)

    companion object {
        private val SAVED_RESORTS = stringSetPreferencesKey("saved_resort_slugs")
        private val UNIT_SYSTEM = stringPreferencesKey("unit_system")
        private val THEME_PREFERENCE = stringPreferencesKey("theme_preference")
        private val SEASON_MODE = stringPreferencesKey("season_mode")
        private val POWDER_ALERT_RULES = stringPreferencesKey("powder_alert_rules")
        val DEFAULT_SAVED_RESORTS: Set<String> = emptySet()
    }

    // A failed read (corrupt or unreadable file) falls back to defaults instead of
    // crashing the eager stateIn collectors in the ViewModel.
    private val safeData: Flow<Preferences> = dataStore.data.catch { e ->
        if (e is IOException) emit(emptyPreferences()) else throw e
    }

    val savedResortSlugs: Flow<Set<String>> = safeData.map { prefs ->
        prefs[SAVED_RESORTS] ?: DEFAULT_SAVED_RESORTS
    }.distinctUntilChanged()

    val unitSystem: Flow<UnitSystem> = safeData.map { prefs ->
        UnitSystem.fromKey(prefs[UNIT_SYSTEM])
    }.distinctUntilChanged()

    val themePreference: Flow<ThemePreference> = safeData.map { prefs ->
        ThemePreference.fromKey(prefs[THEME_PREFERENCE])
    }.distinctUntilChanged()

    val seasonMode: Flow<SeasonMode> = safeData.map { prefs ->
        SeasonMode.fromKey(prefs[SEASON_MODE])
    }.distinctUntilChanged()

    val powderAlertRules: Flow<List<PowderAlertRule>> = safeData.map { prefs ->
        prefs[POWDER_ALERT_RULES]
    }.distinctUntilChanged().map(::decodePowderAlertRules).distinctUntilChanged()

    suspend fun updatePowderAlertRules(
        transform: (List<PowderAlertRule>) -> List<PowderAlertRule>,
    ) {
        dataStore.edit { prefs ->
            val next = transform(decodePowderAlertRules(prefs[POWDER_ALERT_RULES]))
            prefs[POWDER_ALERT_RULES] = CirqueApiClient.json.encodeToString(sanitizePowderAlertRules(next))
        }
    }

    /** Keeps every valid rule and drops only corrupt or out-of-range entries, like Web. */
    private fun decodePowderAlertRules(raw: String?): List<PowderAlertRule> {
        val entries = raw?.let {
            runCatching { CirqueApiClient.json.parseToJsonElement(it).jsonArray }.getOrNull()
        } ?: return emptyList()
        return sanitizePowderAlertRules(
            entries.mapNotNull { entry ->
                runCatching {
                    CirqueApiClient.json.decodeFromJsonElement<PowderAlertRule>(entry)
                }.getOrNull()
            },
        )
    }

    suspend fun toggleSavedResort(slug: String) {
        dataStore.edit { prefs ->
            val current = prefs[SAVED_RESORTS] ?: DEFAULT_SAVED_RESORTS
            prefs[SAVED_RESORTS] = if (slug in current) current - slug else current + slug
        }
    }

    suspend fun setUnitSystem(unitSystem: UnitSystem) {
        dataStore.edit { prefs ->
            prefs[UNIT_SYSTEM] = unitSystem.key
        }
    }

    suspend fun setThemePreference(themePreference: ThemePreference) {
        dataStore.edit { prefs ->
            prefs[THEME_PREFERENCE] = themePreference.key
        }
    }

    suspend fun setSeasonMode(seasonMode: SeasonMode) {
        dataStore.edit { prefs ->
            prefs[SEASON_MODE] = seasonMode.key
        }
    }
}
