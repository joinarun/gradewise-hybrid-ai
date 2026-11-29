plugins {
    id("com.android.application")
}

val webBundle = rootProject.layout.projectDirectory.dir("../../dist-mobile")
val verifyWebBundle by tasks.registering {
    doLast {
        check(webBundle.file("index.html").asFile.isFile) {
            "The mobile web bundle is missing. Run npm run build:mobile from the repository root."
        }
    }
}

val bundleWebAssets by tasks.registering(Sync::class) {
    dependsOn(verifyWebBundle)
    from(webBundle) { into("web") }
    into(layout.buildDirectory.dir("generated/webAssets"))
}

android {
    namespace = "app.gradewise.hybrid"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.gradewise.hybrid"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets["main"].assets.srcDir(bundleWebAssets.map { it.destinationDir })
}

tasks.named("preBuild") { dependsOn(bundleWebAssets) }

dependencies {
    implementation("androidx.activity:activity:1.11.0")
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
}
