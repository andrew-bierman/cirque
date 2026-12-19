package com.biermancollective.cirque

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.UUID

class CirquePreferencesTest {
    private lateinit var tempDir: File

    @Before
    fun setUp() {
        tempDir = Files.createTempDirectory("cirque-prefs-test").toFile()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun defaultSavedResortsIsEmptyWithoutInvalidStoweSlug() {
        assertTrue(CirquePreferences.DEFAULT_SAVED_RESORTS.isEmpty())
        assertFalse("stowe" in CirquePreferences.DEFAULT_SAVED_RESORTS)
    }

    @Test
    fun persistsEmptyDefaultFavoritesAndPreferenceMutations(): Unit = runBlocking {
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(
                scope = storeScope,
                produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
            )
            val preferences = CirquePreferences(dataStore)

            assertEquals(emptySet<String>(), preferences.savedResortSlugs.first())
            assertEquals(UnitSystem.IMPERIAL, preferences.unitSystem.first())
            assertEquals(ThemePreference.SYSTEM, preferences.themePreference.first())
            assertEquals(SeasonMode.WINTER, preferences.seasonMode.first())

            preferences.toggleSavedResort("alta")
            preferences.toggleSavedResort("jackson-hole")
            assertEquals(setOf("alta", "jackson-hole"), preferences.savedResortSlugs.first())

            preferences.toggleSavedResort("alta")
            assertEquals(setOf("jackson-hole"), preferences.savedResortSlugs.first())

            preferences.setUnitSystem(UnitSystem.METRIC)
            assertEquals(UnitSystem.METRIC, preferences.unitSystem.first())

            preferences.setThemePreference(ThemePreference.DARK)
            assertEquals(ThemePreference.DARK, preferences.themePreference.first())

            preferences.setSeasonMode(SeasonMode.SUMMER)
            assertEquals(SeasonMode.SUMMER, preferences.seasonMode.first())

            assertEquals(SeasonMode.WINTER, SeasonMode.fromKey("unknown"))
            assertEquals(UnitSystem.IMPERIAL, UnitSystem.fromKey("unknown"))
            assertEquals(ThemePreference.SYSTEM, ThemePreference.fromKey("unknown"))
        } finally {
            storeScope.cancel()
        }
    }
}
