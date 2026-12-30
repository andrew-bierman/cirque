package com.biermancollective.cirque.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date

private val shortDateTimeFormatter = object : ThreadLocal<DateFormat>() {
    override fun initialValue(): DateFormat =
        DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
}

@Composable
fun OfflineCacheBanner(
    cachedAtEpochMs: Long?,
    modifier: Modifier = Modifier,
    isUpdating: Boolean = false,
) {
    val label = remember(cachedAtEpochMs, isUpdating) {
        val state = if (isUpdating) "Updating" else "Offline"
        if (cachedAtEpochMs != null) {
            val formatter = shortDateTimeFormatter.get()
                ?: DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
            "$state • Showing cached data (${formatter.format(Date(cachedAtEpochMs))})"
        } else {
            "$state • Showing cached data"
        }
    }

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.secondaryContainer,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Icon(
                imageVector = Icons.Default.CloudOff,
                contentDescription = if (isUpdating) null else "Offline cached data",
                tint = MaterialTheme.colorScheme.onSecondaryContainer,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSecondaryContainer,
            )
        }
    }
}
