package dev.everythingyouneed.listentogether;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * Runs while a jam is active or music plays: a foreground service (with its notification)
 * keeps the app process, the WebRTC connection and the players alive when the
 * app is in the background or the screen is off.
 */
public class JamService extends Service {

    private static final String CHANNEL = "jam";
    private static final int NOTIFICATION_ID = 1;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    /** The song that plays, with its buttons. Kept outside the service, because it can come in first. */
    private static com.getcapacitor.JSObject song;
    private NowPlaying now;
    private boolean music;
    /** The running service, if any (one process, main thread only). */
    private static JamService running;

    /** Android was asked to start it, and it is not there yet. */
    private static boolean coming;
    /** What the app wants: a jam that is on, and the line under its name. Kept, so a service that could not start yet still comes. */
    private static boolean wanted;
    private static String line = "";

    /** A jam starts, changes its line, or is over. */
    static void jam(Context ctx, boolean active, String text) {
        wanted = active;
        line = active ? text : "";
        fit(ctx);
    }
    /** The song that plays, in a jam or not. null: nothing plays. */
    static void play(Context ctx, com.getcapacitor.JSObject o) {
        song = o;
        fit(ctx);
    }
    static void stop(Context ctx) {
        song = null;
        jam(ctx, false, "");
    }
    /** The app is in front again: then Android always allows it. */
    static void again(Context ctx) { if (running == null) { coming = false; fit(ctx); } }

    /**
     * It runs while there is a jam or a song. Android does not allow starting a foreground service while the app is in the
     * background, which is exactly when the song changes most: then the next look at the app brings it back.
     */
    private static void fit(Context ctx) {
        boolean need = wanted || song != null;
        if (running != null) {
            if (need) running.refresh(); else running.end();
        } else if (need && !coming) {
            try {
                androidx.core.content.ContextCompat.startForegroundService(ctx, new Intent(ctx, JamService.class));
                coming = true;
            } catch (RuntimeException e) {
                // ForegroundServiceStartNotAllowedException (Android 12+), app in the background.
                android.util.Log.w("JamService", "Android did not start the player", e);
            }
        }
        // Not needed any more before it even came: onStartCommand sees that. Stopping it here would crash the app.
    }
    private void refresh() {
        if (now == null) now = new NowPlaying(this, this::show);
        music = now.set(song);
        // Awake for a jam and for music, not for a song that is paused.
        if (wanted || (music && now.playing())) acquireLocks(); else releaseLocks();
        show();
    }
    private void end() {
        running = null;
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void show() { getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, notification()); }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String button = intent != null ? intent.getStringExtra(NowPlaying.BUTTON) : null;
        if (button != null && running != null) { LtNativePlugin.media(button, -1); return START_NOT_STICKY; }
        coming = false;
        if (now == null) now = new NowPlaying(this, this::show);
        music = now.set(song);
        // From here on songs reach it, also when Android is slow to show it.
        running = this;
        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : 0;
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type);
        if (wanted || song != null) refresh(); else end();
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.jam_channel), NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        if (music) return now.notification(CHANNEL);
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_jam)
            .setContentTitle(getString(R.string.jam_running))
            .setContentText(!line.isEmpty() ? line : getString(R.string.app_name))
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    @SuppressWarnings("deprecation")
    private void acquireLocks() {
        if (wakeLock == null) {
            PowerManager pm = getSystemService(PowerManager.class);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ListenTogether:jam");
            wakeLock.setReferenceCounted(false);
        }
        if (!wakeLock.isHeld()) wakeLock.acquire();
        if (wifiLock == null) {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifiLock = wm.createWifiLock(mode, "ListenTogether:jam");
            wifiLock.setReferenceCounted(false);
        }
        if (!wifiLock.isHeld()) wifiLock.acquire();
    }

    private void releaseLocks() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
    }

    @Override
    public void onDestroy() {
        if (running == this) running = null;
        if (now != null) now.release();
        now = null;
        releaseLocks();
        wakeLock = null;
        wifiLock = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
