package com.biermancollective.cirque.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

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
        val DEFAULT_SAVED_RESORTS: Set<String> = emptySet()
    }

    val savedResortSlugs: Flow<Set<String>> = dataStore.data.map { prefs ->
        prefs[SAVED_RESORTS] ?: DEFAULT_SAVED_RESORTS
    }

    val unitSystem: Flow<UnitSystem> = dataStore.data.map { prefs ->
        UnitSystem.fromKey(prefs[UNIT_SYSTEM])
    }

    val themePreference: Flow<ThemePreference> = dataStore.data.map { prefs ->
        ThemePreference.fromKey(prefs[THEME_PREFERENCE])
    }

    val seasonMode: Flow<SeasonMode> = dataStore.data.map { prefs ->
        SeasonMode.fromKey(prefs[SEASON_MODE])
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
