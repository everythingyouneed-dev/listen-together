package io.github.klaasvm.listentogether;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.webkit.UserAgentMetadata;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Native side of apps/app/src/native/android.ts.
 *
 * Player: YouTube Music runs in a PlayerWebView, laid over the app where the
 * app asks (setLayout). It loads the desktop site with a desktop Chrome user
 * agent: that is the site the page bridge is written for, it keeps playing in
 * the background, and Google's login accepts it. dist/player.js (sent by the
 * app) runs at document start in that site only, and talks back through the
 * `LTNative` WebMessage listener.
 *
 * Spotify plays in the Spotify app (openSpotify starts it); the app controls
 * it through the Spotify Web API.
 *
 * setJamActive starts or stops JamService (the foreground service).
 *
 * installUpdate downloads the APK of a newer GitHub Release and opens
 * Android's installer with it. Android only installs it over this app when it
 * is signed with the same key.
 */
@CapacitorPlugin(name = "LtNative")
public class LtNativePlugin extends Plugin {

    private static final Map<String, String> HOME = Map.of("yt", "https://music.youtube.com/");
    private static final Set<String> ORIGINS = Set.of("https://music.youtube.com");
    private static final String SPOTIFY_PACKAGE = "com.spotify.music";
    /** Sites that may load inside a player (logins included). Anything else opens in the browser. */
    private static final Pattern PLAYER_HOSTS = Pattern.compile(
        "(^|\\.)(youtube\\.com|google\\.[a-z.]+|gstatic\\.com)$"
    );

    /**
     * Google's sign-in. It refuses a WebView that claims to be desktop Chrome
     * ("This browser or app may not be secure"), so on these pages the player
     * is what it is: an Android WebView, with its own user agent and client hints.
     */
    private static final Pattern LOGIN_HOSTS = Pattern.compile("^accounts\\.google\\.[a-z.]+$");

    private final Map<String, PlayerWebView> players = new LinkedHashMap<>();
    /** Players that show Google's sign-in right now (with the WebView's own identity). */
    private final Set<WebView> signingIn = new HashSet<>();
    /** The WebView's own client hints, from before we replaced them. */
    private UserAgentMetadata webViewHints;
    private final Map<String, String> scripts = new HashMap<>();
    private FrameLayout container;
    private String shown;

    // ------------------------------------------------------------ players

    @PluginMethod
    public void openPlayer(PluginCall call) {
        String kind = call.getString("kind");
        String url = call.getString("url");
        String script = call.getString("script", "");
        if (!HOME.containsKey(kind)) {
            call.reject("unknown player " + kind);
            return;
        }
        getActivity().runOnUiThread(() -> {
            boolean isNew = !players.containsKey(kind);
            PlayerWebView view = isNew ? createPlayer(kind, script) : players.get(kind);
            String target = url != null && allowed(url) ? url : isNew ? HOME.get(kind) : null;
            if (target != null) {
                setIdentity(view, isLogin(target));
                view.loadUrl(target);
            }
            emit(kind, "opened", null, null);
            call.resolve();
        });
    }

    @PluginMethod
    public void openPlayers(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject res = new JSObject();
            res.put("kinds", new JSArray(players.keySet()));
            call.resolve(res);
        });
    }

    @PluginMethod
    public void send(PluginCall call) {
        String kind = call.getString("kind");
        String message = call.getString("message", "null");
        getActivity().runOnUiThread(() -> {
            PlayerWebView view = players.get(kind);
            if (view != null) view.evaluateJavascript("window.postMessage(" + message + ", location.origin)", null);
            call.resolve();
        });
    }

    @PluginMethod
    public void setLayout(PluginCall call) {
        String kind = call.getString("kind");
        JSObject rect = call.getObject("rect");
        getActivity().runOnUiThread(() -> {
            shown = kind;
            if (container == null) {
                call.resolve();
                return;
            }
            if (kind == null || rect == null || !players.containsKey(kind)) {
                container.setVisibility(View.INVISIBLE);
            } else {
                WebView main = getBridge().getWebView();
                float density = main.getResources().getDisplayMetrics().density;
                int[] mainLoc = new int[2];
                int[] rootLoc = new int[2];
                main.getLocationInWindow(mainLoc);
                ((View) container.getParent()).getLocationInWindow(rootLoc);
                FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) container.getLayoutParams();
                lp.width = Math.round((float) rect.optDouble("width") * density);
                lp.height = Math.round((float) rect.optDouble("height") * density);
                lp.leftMargin = mainLoc[0] - rootLoc[0] + Math.round((float) rect.optDouble("x") * density);
                lp.topMargin = mainLoc[1] - rootLoc[1] + Math.round((float) rect.optDouble("y") * density);
                container.setLayoutParams(lp);
                for (PlayerWebView v : players.values()) v.setVisibility(v.kind.equals(kind) ? View.VISIBLE : View.INVISIBLE);
                container.setVisibility(View.VISIBLE);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void back(PluginCall call) {
        String kind = call.getString("kind");
        getActivity().runOnUiThread(() -> {
            PlayerWebView view = players.get(kind);
            boolean handled = view != null && view.canGoBack();
            if (handled) view.goBack();
            JSObject res = new JSObject();
            res.put("handled", handled);
            call.resolve(res);
        });
    }

    private void ensureContainer() {
        if (container != null) return;
        Activity activity = getActivity();
        container = new FrameLayout(activity);
        container.setBackgroundColor(Color.parseColor("#0e0f13"));
        container.setVisibility(View.INVISIBLE);
        ViewGroup root = activity.findViewById(android.R.id.content);
        root.addView(container, new FrameLayout.LayoutParams(1, 1));
    }

    @SuppressLint("SetJavaScriptEnabled")
    private PlayerWebView createPlayer(String kind, String script) {
        ensureContainer();
        Activity activity = getActivity();
        PlayerWebView view = new PlayerWebView(activity, kind);
        // White like a browser: pages without a background of their own expect it.
        view.setBackgroundColor(Color.WHITE);

        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setUserAgentString(desktopUserAgent());
        // The desktop site on a phone: lay it out at desktop width, zoomed out, and let the user zoom.
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setSupportMultipleWindows(false);
        if (webViewHints == null && WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) {
            webViewHints = WebSettingsCompat.getUserAgentMetadata(s);
        }
        desktopClientHints(s);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true);

        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(view, "LTNative", ORIGINS, (v, message, origin, isMainFrame, reply) -> {
                if (isMainFrame && message.getData() != null) emit(kind, "message", message.getData(), null);
            });
        }
        boolean atStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT);
        if (atStart) WebViewCompat.addDocumentStartJavaScript(view, script, ORIGINS);
        else scripts.put(kind, script);

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                Uri uri = req.getUrl();
                String scheme = uri.getScheme();
                if (("https".equals(scheme) || "http".equals(scheme)) && allowed(uri.toString())) {
                    // Into or out of Google's sign-in: switch identity, then load it again with that one.
                    if (req.isForMainFrame() && setIdentity(v, isLogin(uri.toString()))) {
                        v.loadUrl(uri.toString());
                        return true;
                    }
                    return false;
                }
                openExternal(uri);
                return true;
            }

            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap favicon) {
                // Old WebViews without document-start scripts: run it as early as we can.
                String code = scripts.get(kind);
                if (code != null && isPlayerOrigin(url)) v.evaluateJavascript(code, null);
            }

            @Override
            public void onPageFinished(WebView v, String url) {
                emit(kind, "loaded", null, url);
            }

            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                // The page crashed or was killed: start this player again.
                players.remove(kind);
                container.removeView(v);
                signingIn.remove(v);
                v.destroy();
                PlayerWebView fresh = createPlayer(kind, script);
                setIdentity(fresh, false);
                fresh.loadUrl(HOME.get(kind));
                return true;
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                request.deny(); // camera, microphone, DRM: the player needs none of them
            }
        });

        container.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view.setVisibility(kind.equals(shown) ? View.VISIBLE : View.INVISIBLE);
        players.put(kind, view);
        return view;
    }

    private static boolean allowed(String url) {
        String host = Uri.parse(url).getHost();
        return host != null && PLAYER_HOSTS.matcher(host).find();
    }

    private static boolean isLogin(String url) {
        String host = Uri.parse(url).getHost();
        return host != null && LOGIN_HOSTS.matcher(host).find();
    }

    /** Desktop Chrome (the YouTube Music site) or the WebView itself (Google's sign-in). True when it changed. */
    private boolean setIdentity(WebView v, boolean login) {
        if (signingIn.contains(v) == login) return false;
        WebSettings s = v.getSettings();
        if (login) {
            signingIn.add(v);
            s.setUserAgentString(null); // the WebView's default
            if (webViewHints != null) WebSettingsCompat.setUserAgentMetadata(s, webViewHints);
        } else {
            signingIn.remove(v);
            s.setUserAgentString(desktopUserAgent());
            desktopClientHints(s);
        }
        return true;
    }

    private static boolean isPlayerOrigin(String url) {
        Uri u = Uri.parse(url);
        return ORIGINS.contains(u.getScheme() + "://" + u.getHost());
    }

    private void openExternal(Uri uri) {
        try {
            Intent i = "intent".equals(uri.getScheme())
                ? Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
                : new Intent(Intent.ACTION_VIEW, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(i);
        } catch (Exception ignored) {
            // no app for it
        }
    }

    private String chromeMajor() {
        Matcher m = Pattern.compile("Chrome/(\\d+)").matcher(WebSettings.getDefaultUserAgent(getContext()));
        return m.find() ? m.group(1) : "140";
    }

    private String desktopUserAgent() {
        return "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/" + chromeMajor() + ".0.0.0 Safari/537.36";
    }

    /** User-agent client hints that match the desktop user agent (by default they say "Android WebView", mobile). */
    private void desktopClientHints(WebSettings s) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.USER_AGENT_METADATA)) return;
        String major = chromeMajor();
        String full = major + ".0.0.0";
        List<UserAgentMetadata.BrandVersion> brands = List.of(
            new UserAgentMetadata.BrandVersion.Builder().setBrand("Chromium").setMajorVersion(major).setFullVersion(full).build(),
            new UserAgentMetadata.BrandVersion.Builder().setBrand("Google Chrome").setMajorVersion(major).setFullVersion(full).build(),
            new UserAgentMetadata.BrandVersion.Builder().setBrand("Not)A;Brand").setMajorVersion("99").setFullVersion("99.0.0.0").build()
        );
        UserAgentMetadata meta = new UserAgentMetadata.Builder()
            .setBrandVersionList(brands)
            .setFullVersion(full)
            .setPlatform("Linux")
            .setPlatformVersion("")
            .setArchitecture("x86")
            .setModel("")
            .setMobile(false)
            .setBitness(64)
            .setWow64(false)
            .build();
        WebSettingsCompat.setUserAgentMetadata(s, meta);
    }

    private void emit(String kind, String type, String data, String url) {
        JSObject ev = new JSObject();
        ev.put("kind", kind);
        ev.put("type", type);
        if (data != null) ev.put("data", data);
        if (url != null) ev.put("url", url);
        notifyListeners("player", ev);
    }

    // ------------------------------------------------------------ spotify

    /** Starts the Spotify app (at a track when given), or its Play Store page when it is not installed. */
    @PluginMethod
    public void openSpotify(PluginCall call) {
        String trackId = call.getString("trackId");
        String uri = trackId != null && trackId.matches("[A-Za-z0-9]{22}") ? "spotify:track:" + trackId : "spotify:";
        getActivity().runOnUiThread(() -> {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(uri)).setPackage(SPOTIFY_PACKAGE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                getActivity().startActivity(i);
            } catch (ActivityNotFoundException e) {
                Intent launch = getContext().getPackageManager().getLaunchIntentForPackage(SPOTIFY_PACKAGE);
                if (launch != null) getActivity().startActivity(launch);
                else openExternal(Uri.parse("https://play.google.com/store/apps/details?id=" + SPOTIFY_PACKAGE));
            }
            call.resolve();
        });
    }

    // ------------------------------------------------------------ background

    @PluginMethod
    public void setJamActive(PluginCall call) {
        boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        String text = call.getString("text", "");
        getActivity().runOnUiThread(() -> {
            if (active) {
                askNotificationPermission();
                JamService.start(getContext(), text);
            } else {
                JamService.stop(getContext());
            }
            call.resolve();
        });
    }

    private void askNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4711);
    }

    // ------------------------------------------------------------ updates

    private static final String RELEASE_DOWNLOADS = "https://github.com/klaasvm/listen-together/releases/download/";

    @PluginMethod
    public void installUpdate(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !url.startsWith(RELEASE_DOWNLOADS) || !url.endsWith(".apk")) {
            call.reject("Not a Listen Together release");
            return;
        }
        Activity activity = getActivity();
        // Android 8+: the user allows installing apps from this app once ("Install unknown apps").
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.getPackageManager().canRequestPackageInstalls()) {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
            JSObject res = new JSObject();
            res.put("status", "permission");
            call.resolve(res);
            return;
        }
        new Thread(() -> {
            try {
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no cache dir");
                File apk = new File(dir, "update.apk");
                download(url, apk);
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".updates", apk);
                Intent install = new Intent(Intent.ACTION_VIEW);
                install.setDataAndType(uri, "application/vnd.android.package-archive");
                install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.runOnUiThread(() -> {
                    try {
                        activity.startActivity(install);
                        JSObject res = new JSObject();
                        res.put("status", "installing");
                        call.resolve(res);
                    } catch (ActivityNotFoundException e) {
                        call.reject("No installer");
                    }
                });
            } catch (Exception e) {
                call.reject("Update download failed: " + e.getMessage());
            }
        }).start();
    }

    /** Downloads `url` to `out`, following GitHub's redirect to its download host, and reports progress. */
    private void download(String url, File out) throws IOException {
        HttpURLConnection conn = null;
        for (int hops = 0; ; hops++) {
            if (hops > 5) throw new IOException("too many redirects");
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(30000);
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String location = conn.getHeaderField("Location");
                conn.disconnect();
                if (location == null || !location.startsWith("https://")) throw new IOException("bad redirect");
                url = location;
                continue;
            }
            if (code != 200) {
                conn.disconnect();
                throw new IOException("HTTP " + code);
            }
            break;
        }
        long total = conn.getContentLengthLong();
        long done = 0;
        long lastReport = 0;
        try (InputStream in = conn.getInputStream(); OutputStream os = new FileOutputStream(out)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                os.write(buf, 0, n);
                done += n;
                long now = System.currentTimeMillis();
                if (total > 0 && now - lastReport > 250) {
                    lastReport = now;
                    JSObject p = new JSObject();
                    p.put("progress", (double) done / total);
                    notifyListeners("updateProgress", p);
                }
            }
        } finally {
            conn.disconnect();
        }
    }

    @Override
    protected void handleOnDestroy() {
        // The app was closed for real: the jam is over.
        JamService.stop(getContext());
        for (PlayerWebView v : players.values()) v.destroy();
        players.clear();
        signingIn.clear();
    }
}
