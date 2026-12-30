package com.biermancollective.cirque

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.biermancollective.cirque.ui.CirqueApp
import com.biermancollective.cirque.util.CirqueDeepLink

class MainActivity : ComponentActivity() {
    /** The resort a link asked for, until the app has opened it. */
    private var pendingDeepLinkSlug by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // A restored screen already shows what its link opened, or where the skier went next.
        if (savedInstanceState == null) {
            pendingDeepLinkSlug = intent?.deepLinkSlug()
        }
        enableEdgeToEdge()
        setContent {
            CirqueApp(
                pendingDeepLinkSlug = pendingDeepLinkSlug,
                onDeepLinkConsumed = { pendingDeepLinkSlug = null },
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // An intent without a link must not drop one that is still waiting.
        intent.deepLinkSlug()?.let { pendingDeepLinkSlug = it }
    }
}

/** Null for a relaunch from Recents, which sends the link of the first launch again. */
internal fun Intent.deepLinkSlug(): String? =
    if (flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) null else CirqueDeepLink.parse(dataString)
