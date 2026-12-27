package dev.everythingyouneed.listentogether;

import android.service.notification.NotificationListenerService;

/** Only here because Android ties the players of other apps to "notification access". It reads nothing: see the filter in the manifest. */
public class MusicAccess extends NotificationListenerService { }
