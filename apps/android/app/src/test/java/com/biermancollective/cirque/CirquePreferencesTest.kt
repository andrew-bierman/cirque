package com.biermancollective.cirque

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.mutablePreferencesOf
import androidx.datastore.preferences.core.stringPreferencesKey
import com.biermancollective.cirque.data.CirquePreferences
import com.biermancollective.cirque.model.PowderAlertRule
import com.biermancollective.cirque.model.SeasonMode
import com.biermancollective.cirque.util.ThemePreference
import com.biermancollective.cirque.util.UnitSystem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.IOException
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

            preferences.setSeasonMode(SeasonMode.WINTER)
            assertEquals(SeasonMode.WINTER, preferences.seasonMode.first())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun persistsPowderAlertRulesAndRecoversFromCorruptJson(): Unit = runBlocking {
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(
                scope = storeScope,
                produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
            )
            val preferences = CirquePreferences(dataStore)
            assertEquals(emptyList<PowderAlertRule>(), preferences.powderAlertRules.first())

            val anyResort = PowderAlertRule(id = "any")
            val alta = PowderAlertRule(
                id = "alta-rule",
                resortSlug = "alta",
                minSnow24hCm = 22.5,
                minPowderScore = 9.0,
                isEnabled = false,
            )
            preferences.updatePowderAlertRules { it + anyResort + alta }
            assertEquals(listOf(anyResort, alta), CirquePreferences(dataStore).powderAlertRules.first())

            dataStore.edit { it[stringPreferencesKey("powder_alert_rules")] = "{corrupt" }
            assertEquals(emptyList<PowderAlertRule>(), preferences.powderAlertRules.first())

            preferences.updatePowderAlertRules { it + alta }
            assertEquals(listOf(alta), preferences.powderAlertRules.first())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun unknownStoredKeysFallBackToDefaults(): Unit = runBlocking {
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(
                scope = storeScope,
                produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
            )
            val preferences = CirquePreferences(dataStore)
            // Start from non-default values so the fallback is distinguishable from "still set".
            preferences.setUnitSystem(UnitSystem.METRIC)
            preferences.setThemePreference(ThemePreference.DARK)
            preferences.setSeasonMode(SeasonMode.SUMMER)
            assertEquals(UnitSystem.METRIC, preferences.unitSystem.first())
            assertEquals(ThemePreference.DARK, preferences.themePreference.first())
            assertEquals(SeasonMode.SUMMER, preferences.seasonMode.first())

            // Values a newer or older build might have written under the same keys.
            dataStore.edit {
                it[stringPreferencesKey("unit_system")] = "kelvin"
                it[stringPreferencesKey("theme_preference")] = "sepia"
                it[stringPreferencesKey("season_mode")] = "autumn"
            }

            assertEquals(UnitSystem.IMPERIAL, preferences.unitSystem.first())
            assertEquals(ThemePreference.SYSTEM, preferences.themePreference.first())
            assertEquals(SeasonMode.WINTER, preferences.seasonMode.first())

            // Keys are matched exactly: the enum name is not the stored key.
            dataStore.edit { it[stringPreferencesKey("unit_system")] = "METRIC" }
            assertEquals(UnitSystem.IMPERIAL, preferences.unitSystem.first())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun secondInstanceOnTheSameDataStoreSeesSavedState(): Unit = runBlocking {
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(
                scope = storeScope,
                produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
            )
            val writer = CirquePreferences(dataStore)
            writer.toggleSavedResort("alta")
            writer.toggleSavedResort("snowbird")
            writer.setUnitSystem(UnitSystem.METRIC)

            val reader = CirquePreferences(dataStore)
            assertEquals(setOf("alta", "snowbird"), reader.savedResortSlugs.first())
            assertEquals(UnitSystem.METRIC, reader.unitSystem.first())

            reader.toggleSavedResort("alta")
            assertEquals(setOf("snowbird"), writer.savedResortSlugs.first())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun keepsValidPowderAlertRulesWhenSomeEntriesAreCorruptOrOutOfRange(): Unit = runBlocking {
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(
                scope = storeScope,
                produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
            )
            val preferences = CirquePreferences(dataStore)
            val raw = """
                [
                  {"id":"ok","resortSlug":"alta","minSnow24hCm":20.0,"minPowderScore":8.0,"isEnabled":true},
                  {"id":"wrong-type","minSnow24hCm":"lots"},
                  "not-an-object",
                  {"id":"too-deep","minSnow24hCm":250.0},
                  {"id":"bad-score","minPowderScore":10.5},
                  {"id":"negative","minSnow24hCm":-1.0},
                  {"id":"${"x".repeat(65)}"},
                  {"id":"unknown-slug","resortSlug":"not-a-resort"}
                ]
            """.trimIndent()
            dataStore.edit { it[stringPreferencesKey("powder_alert_rules")] = raw }

            val kept = preferences.powderAlertRules.first()
            assertEquals(listOf("ok", "too-deep", "unknown-slug"), kept.map { it.id })
            assertEquals(PowderAlertRule.MAX_SNOW_CM, kept.first { it.id == "too-deep" }.minSnow24hCm, 0.0)

            val added = PowderAlertRule(id = "new")
            preferences.updatePowderAlertRules { it + added }
            assertEquals(listOf("ok", "too-deep", "unknown-slug", "new"), preferences.powderAlertRules.first().map { it.id })
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun capsPowderAlertRulesAtTheContractLimit(): Unit = runBlocking {
        val storeScope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val dataStore = PreferenceDataStoreFactory.create(
                scope = storeScope,
                produceFile = { File(tempDir, "prefs_${UUID.randomUUID()}.preferences_pb") },
            )
            val preferences = CirquePreferences(dataStore)
            preferences.updatePowderAlertRules {
                (0 until PowderAlertRule.MAX_RULES + 3).map { PowderAlertRule(id = "r$it") }
            }
            val kept = preferences.powderAlertRules.first()
            assertEquals(PowderAlertRule.MAX_RULES, kept.size)
            assertEquals("r0", kept.first().id)
        } finally {
            storeScope.cancel()
        }
    }

    private fun dataStoreReading(source: Flow<Preferences>): DataStore<Preferences> =
        object : DataStore<Preferences> {
            override val data: Flow<Preferences> = source

            override suspend fun updateData(
                transform: suspend (t: Preferences) -> Preferences,
            ): Preferences = throw UnsupportedOperationException("read-only test store")
        }

    @Test
    fun readIOExceptionFallsBackToDefaultsInsteadOfThrowing(): Unit = runBlocking {
        val preferences = CirquePreferences(dataStoreReading(flow<Preferences> { throw IOException("disk read failed") }))

        assertEquals(emptySet<String>(), preferences.savedResortSlugs.first())
        assertEquals(UnitSystem.IMPERIAL, preferences.unitSystem.first())
        assertEquals(ThemePreference.SYSTEM, preferences.themePreference.first())
        assertEquals(SeasonMode.WINTER, preferences.seasonMode.first())
        assertEquals(emptyList<PowderAlertRule>(), preferences.powderAlertRules.first())
    }

    @Test
    fun readIOExceptionAfterAValueEmitsThatValueThenDefaults(): Unit = runBlocking {
        val stored = mutablePreferencesOf().apply { this[stringPreferencesKey("unit_system")] = "metric" }
        val preferences = CirquePreferences(
            dataStoreReading(
                flow<Preferences> {
                    emit(stored)
                    throw IOException("disk read failed")
                },
            ),
        )

        assertEquals(listOf(UnitSystem.METRIC, UnitSystem.IMPERIAL), preferences.unitSystem.toList())
    }

    @Test
    fun unrelatedPreferenceUpdatesDoNotReEmitPowderAlertRules(): Unit = runBlocking {
        val rawRules = """[{"id":"rule-1","resortSlug":"alta","minSnow24hCm":15.0,"minPowderScore":7.0,"isEnabled":true}]"""
        val first = mutablePreferencesOf().apply {
            this[stringPreferencesKey("unit_system")] = "imperial"
            this[stringPreferencesKey("powder_alert_rules")] = rawRules
        }
        val second = mutablePreferencesOf().apply {
            this[stringPreferencesKey("unit_system")] = "metric"
            this[stringPreferencesKey("powder_alert_rules")] = rawRules
        }
        val preferences = CirquePreferences(
            dataStoreReading(
                flow<Preferences> {
                    emit(first)
                    emit(second)
                },
            ),
        )

        val emissions = preferences.powderAlertRules.toList()
        assertEquals(1, emissions.size)
        assertEquals(listOf("rule-1"), emissions.single().map { it.id })
    }

    @Test
    fun nonIOReadFailuresStillPropagate(): Unit = runBlocking {
        val preferences = CirquePreferences(
            dataStoreReading(flow<Preferences> { throw IllegalStateException("programming error") }),
        )

        try {
            preferences.unitSystem.first()
            fail("Expected the IllegalStateException to propagate")
        } catch (e: IllegalStateException) {
            assertEquals("programming error", e.message)
        }
    }
}
