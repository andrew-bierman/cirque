plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.biermancollective.cirque"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.biermancollective.cirque"
        minSdk = 26
        targetSdk = 35
        versionCode = 1038010
        versionName = "1.38.10"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "API_BASE_URL", "\"https://api.cirque.ski/v1\"")
    }

    val releaseStoreFile = System.getenv("CIRQUE_UPLOAD_STORE_FILE")
    val releaseStorePassword = System.getenv("CIRQUE_UPLOAD_STORE_PASSWORD")
    val releaseKeyAlias = System.getenv("CIRQUE_UPLOAD_KEY_ALIAS")
    val releaseKeyPassword = System.getenv("CIRQUE_UPLOAD_KEY_PASSWORD")
    val hasReleaseSigning = !releaseStoreFile.isNullOrBlank() &&
        !releaseStorePassword.isNullOrBlank() &&
        !releaseKeyAlias.isNullOrBlank() &&
        !releaseKeyPassword.isNullOrBlank()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        // The release build as shipped, shrunk by R8, but pointed at the stub API of the :e2e tests.
        create("e2e") {
            initWith(getByName("release"))
            matchingFallbacks += "release"
            signingConfig = signingConfigs.getByName("debug")
            buildConfigField("String", "API_BASE_URL", "\"http://127.0.0.1:8099/v1\"")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests {
            isReturnDefaultValues = true
            isIncludeAndroidResources = true
        }
    }
}

// Robolectric downloads its android-all jar at test time via MavenArtifactFetcher
// (no retries), which flakes in CI. Resolve it through Gradle instead (cached,
// with normal retries) and run Robolectric offline against that directory.
val robolectricVersion = "4.14.1"

val robolectricAndroidAll: Configuration by configurations.creating {
    isCanBeResolved = true
    isCanBeConsumed = false
}

val syncRobolectricAndroidAll by tasks.registering(Sync::class) {
    from(robolectricAndroidAll)
    into(layout.buildDirectory.dir("robolectric-android-all"))
}

// Passes the jar directory as a declared (relocatable) input of each Test task.
class RobolectricOfflineArgs(
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) val jarDir: FileCollection,
) : CommandLineArgumentProvider {
    override fun asArguments(): Iterable<String> = listOf(
        "-Drobolectric.offline=true",
        "-Drobolectric.dependency.dir=${jarDir.singleFile.absolutePath}",
    )
}

tasks.withType<Test>().configureEach {
    // Output files of the Sync task: carries the task dependency implicitly.
    jvmArgumentProviders.add(RobolectricOfflineArgs(files(syncRobolectricAndroidAll)))
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)
    testImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")

    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    implementation("androidx.datastore:datastore-preferences:1.1.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    testImplementation("org.robolectric:robolectric:$robolectricVersion")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("androidx.test:core-ktx:1.6.1")
    // Robolectric's own SDK 35 (targetSdk) artifact. Re-check against DefaultSdkProvider
    // whenever robolectricVersion or targetSdk changes; offline mode fails loudly on a mismatch.
    // A future @Config(sdk = [N]) needs one more robolectricAndroidAll(...) line for that SDK.
    robolectricAndroidAll("org.robolectric:android-all-instrumented:15-robolectric-12650502-i7")
}
