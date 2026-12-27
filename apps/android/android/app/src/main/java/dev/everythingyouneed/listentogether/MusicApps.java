package dev.everythingyouneed.listentogether;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.SearchManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/**
 * Sees and presses the player of another app on this phone, the way a watch or a car does: through its media session. The
 * decisions are in apps/app/src/phone.ts. Everything here runs on the main thread, except apps().
 */
final class MusicApps {
    interface Told { void tell(JSObject state); }

    private static final String SONG = "https://music.youtube.com/watch?v=";
    private static final String CHANNEL = "ask";
    private static final int ASK_ID = 2;

    private final Context c;
    private final Told told;
    private final MediaSessionManager sessions;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String app;
    private MediaController player;
    private boolean listening;
    private final MediaSessionManager.OnActiveSessionsChangedListener changed = this::pick;
    private final MediaController.Callback callback = new MediaController.Callback() {
        @Override public void onMetadataChanged(MediaMetadata m) { soon(); }
        @Override public void onPlaybackStateChanged(PlaybackState s) { soon(); }
        @Override public void onSessionDestroyed() { drop(); soon(); }
    };
    private final Runnable push;

    MusicApps(Context c, Told told) {
        this.c = c;
        this.told = told;
        sessions = c.getSystemService(MediaSessionManager.class);
        push = () -> told.tell(state());
    }

    static ComponentName access(Context c) { return new ComponentName(c, MusicAccess.class); }
    static boolean allowed(Context c) { return NotificationManagerCompat.getEnabledListenerPackages(c).contains(c.getPackageName()); }

    // ------------------------------------------------------------ which app

    private static Intent song(String app, String id) { return new Intent(Intent.ACTION_VIEW, Uri.parse(SONG + id)).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(app).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); }

    /** Apps that open a song of YouTube Music. A browser opens every address, so that is not one. */
    static JSArray apps(Context c) {
        PackageManager pm = c.getPackageManager();
        Set<String> names = new TreeSet<>();
        for (ResolveInfo r : pm.queryIntentServices(new Intent("android.media.browse.MediaBrowserService"), 0)) names.add(r.serviceInfo.packageName);
        for (ResolveInfo r : pm.queryIntentActivities(new Intent(Intent.ACTION_VIEW, Uri.parse(SONG + "x")).addCategory(Intent.CATEGORY_BROWSABLE), PackageManager.MATCH_ALL)) names.add(r.activityInfo.packageName);
        names.remove(c.getPackageName());
        JSArray out = new JSArray();
        for (String app : names) {
            if (song(app, "x").resolveActivity(pm) == null) continue;
            if (new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/")).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(app).resolveActivity(pm) != null) continue;
            try {
                JSObject o = new JSObject();
                o.put("id", app);
                o.put("name", pm.getApplicationLabel(pm.getApplicationInfo(app, 0)).toString());
                o.put("icon", picture(pm.getApplicationIcon(app)));
                out.put(o);
            } catch (PackageManager.NameNotFoundException e) { /* just removed */ }
        }
        return out;
    }
    private static String picture(Drawable d) {
        Bitmap b = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
        d.setBounds(0, 0, 96, 96);
        d.draw(new Canvas(b));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.PNG, 100, out);
        return "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
    }

    // ------------------------------------------------------------ what plays

    void use(String name) {
        app = name;
        drop();
        if (listening) sessions.removeOnActiveSessionsChangedListener(changed);
        listening = false;
        unask();
        again();
    }
    /** Also after the access was just given: before that, Android says nothing. */
    void again() {
        if (app == null || listening || !allowed(c)) return;
        try {
            sessions.addOnActiveSessionsChangedListener(changed, access(c), main);
            listening = true;
            pick(sessions.getActiveSessions(access(c)));
        } catch (SecurityException e) {
            android.util.Log.w("MusicApps", "No access", e);
        }
    }
    private void pick(List<MediaController> all) {
        MediaController found = null;
        if (all != null) for (MediaController m : all) if (m.getPackageName().equals(app)) { found = m; break; }
        if (found != null && player != null && found.getSessionToken().equals(player.getSessionToken())) return;
        drop();
        player = found;
        if (player != null) player.registerCallback(callback, main);
        soon();
    }
    private void drop() {
        if (player != null) player.unregisterCallback(callback);
        player = null;
    }
    /** The title and the position of a new song come one after the other: tell them together. */
    private void soon() { main.removeCallbacks(push); main.postDelayed(push, 250); }

    private static String text(MediaMetadata m, String... keys) {
        for (String k : keys) { CharSequence s = m.getText(k); if (s != null && s.length() > 0) return s.toString(); }
        return "";
    }
    private JSObject state() {
        MediaMetadata m = player == null ? null : player.getMetadata();
        if (m == null) return null;
        PlaybackState s = player.getPlaybackState();
        int now = s == null ? PlaybackState.STATE_NONE : s.getState();
        boolean playing = now == PlaybackState.STATE_PLAYING, busy = now == PlaybackState.STATE_BUFFERING;
        long at = s == null ? 0 : Math.max(0, s.getPosition());
        if (playing && s.getLastPositionUpdateTime() > 0) at += (long) ((SystemClock.elapsedRealtime() - s.getLastPositionUpdateTime()) * s.getPlaybackSpeed());
        JSObject o = new JSObject();
        o.put("title", text(m, MediaMetadata.METADATA_KEY_TITLE, MediaMetadata.METADATA_KEY_DISPLAY_TITLE));
        o.put("artist", text(m, MediaMetadata.METADATA_KEY_ARTIST, MediaMetadata.METADATA_KEY_ALBUM_ARTIST, MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE));
        o.put("album", text(m, MediaMetadata.METADATA_KEY_ALBUM));
        o.put("durationMs", Math.max(0, m.getLong(MediaMetadata.METADATA_KEY_DURATION)));
        o.put("positionMs", at);
        o.put("playing", playing || busy);
        return o;
    }

    // ------------------------------------------------------------ the buttons

    void press(String what, long at) {
        if (player == null) return;
        MediaController.TransportControls t = player.getTransportControls();
        switch (what) {
            case "play" -> t.play();
            case "pause" -> t.pause();
            case "next" -> t.skipToNext();
            case "prev" -> t.skipToPrevious();
            case "seek" -> t.seekTo(at);
            default -> { }
        }
    }
    void show() {
        Intent i = app == null ? null : c.getPackageManager().getLaunchIntentForPackage(app);
        if (i != null) c.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
    private boolean can(long what) {
        PlaybackState s = player == null ? null : player.getPlaybackState();
        return s != null && (s.getActions() & what) != 0;
    }

    /** Tries to play one song. False: this way does not exist now. */
    boolean start(String way, String id, String title, String artist, boolean front) {
        if (app == null) return false;
        if (!"ask".equals(way)) unask();
        switch (way) {
            case "uri" -> {
                if (!can(PlaybackState.ACTION_PLAY_FROM_URI)) return false;
                player.getTransportControls().playFromUri(Uri.parse(SONG + id), new Bundle());
                return true;
            }
            case "search" -> {
                if (!can(PlaybackState.ACTION_PLAY_FROM_SEARCH)) return false;
                Bundle more = new Bundle();
                more.putString(MediaStore.EXTRA_MEDIA_FOCUS, "vnd.android.cursor.item/audio");
                more.putString(MediaStore.EXTRA_MEDIA_TITLE, title);
                more.putString(MediaStore.EXTRA_MEDIA_ARTIST, artist);
                more.putString(SearchManager.QUERY, title + " " + artist);
                player.getTransportControls().playFromSearch(title + " " + artist, more);
                return true;
            }
            case "open" -> {
                // From the background Android quietly does nothing, unless it is allowed.
                if (!front && !Settings.canDrawOverlays(c)) return false;
                try { c.startActivity(song(app, id)); return true; } catch (ActivityNotFoundException | SecurityException e) { return false; }
            }
            case "ask" -> { ask(id, title, artist); return true; }
            default -> { return false; }
        }
    }

    private void ask(String id, String title, String artist) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, c.getString(R.string.ask_channel), NotificationManager.IMPORTANCE_HIGH));
        PendingIntent open = PendingIntent.getActivity(c, 7, song(app, id), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        nm.notify(ASK_ID, new Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_stat_jam).setContentTitle(c.getString(R.string.ask_title))
            .setContentText(artist.isEmpty() ? title : title + " · " + artist).setContentIntent(open).setAutoCancel(true).setTimeoutAfter(5 * 60_000).setCategory(Notification.CATEGORY_TRANSPORT).build());
    }
    private void unask() { c.getSystemService(NotificationManager.class).cancel(ASK_ID); }
}
