plugins {
    id("com.android.test")
    id("org.jetbrains.kotlin.android")
}

// Drives the shrunk app from its own process, so R8 cannot remove anything the tests need.
android {
    namespace = "com.biermancollective.cirque.e2e"
    compileSdk = 35

    defaultConfig {
        minSdk = 26
        targetSdk = 35
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    targetProjectPath = ":app"
    experimentalProperties["android.experimental.self-instrumenting"] = true

    buildTypes {
        create("e2e") {
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    sourceSets["main"].assets.srcDir("../../../packages/contracts/fixtures")

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

androidComponents {
    beforeVariants { it.enable = it.buildType == "e2e" }
}

dependencies {
    implementation("junit:junit:4.13.2")
    implementation("androidx.test:core-ktx:1.6.1")
    implementation("androidx.test:runner:1.6.2")
    implementation("androidx.test.ext:junit:1.2.1")
    implementation("androidx.test.uiautomator:uiautomator:2.3.0")
    implementation("com.squareup.okhttp3:mockwebserver:4.12.0")
}
