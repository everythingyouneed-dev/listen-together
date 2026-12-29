package dev.everythingyouneed.listentogether;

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
 * setJamActive and nowPlaying say what goes on: JamService (the foreground service) runs while there is a jam or a song.
 *
 * openManager opens the EYN App Manager, which installs new versions of this app.
 */
@CapacitorPlugin(name = "LtNative")
public class LtNativePlugin extends Plugin {

    private static final Map<String, String> HOME = Map.of("yt", "https://music.youtube.com/");
    private static final Set<String> ORIGINS = Set.of("https://music.youtube.com");
    private static final String SPOTIFY_PACKAGE = "com.spotify.music";
    /** The country domains of Google. The same list is in apps/desktop/src/hosts.ts: change them together, a test compares them. */
    private static final String GOOGLE_DOMAINS =
        "com ad ae al am as at az ba be bf bg bi bj bs bt by ca cat cd cg ch ci cl cm cn cv cz de dj dk dm dz ee es fi fm fr ge gg gl gm gr gy hn hr ht hu ie im iq is it je jo kg ki kz la li lk lt lu lv md me mg mk mn mu mv mw ne nl no nr nu pl pn ps pt ro rs ru rw sc se sh si sk sm sn so sr st td tg tl tm tn to tt vu ws "
        + "co.ao co.bw co.ck co.cr co.id co.il co.in co.jp co.ke co.kr co.ls co.ma co.mz co.nz co.th co.tz co.ug co.uk co.uz co.ve co.vi co.za co.zm co.zw "
        + "com.af com.ag com.ar com.au com.bd com.bh com.bn com.bo com.br com.bz com.co com.cu com.cy com.do com.ec com.eg com.et com.fj com.gh com.gi com.gt com.hk com.jm com.kh com.kw com.lb com.ly com.mm com.mt com.mx com.my com.na com.ng com.ni com.np com.om com.pa com.pe com.pg com.ph com.pk com.pr com.py com.qa com.sa com.sb com.sg com.sl com.sv com.tj com.tr com.tw com.ua com.uy com.vc com.vn";
    private static final String GOOGLE = "google\\.(" + GOOGLE_DOMAINS.replace(".", "\\.").replace(" ", "|") + ")$";
    /** Sites that may load inside a player (logins included). Anything else opens in the browser: there is no address bar here. */
    private static final Pattern PLAYER_HOSTS = Pattern.compile("(^|\\.)(youtube\\.com$|gstatic\\.com$|" + GOOGLE + ")");

    /**
     * Google's sign-in. It refuses a WebView that claims to be desktop Chrome
     * ("This browser or app may not be secure"), so on these pages the player
     * is what it is: an Android WebView, with its own user agent and client hints.
     */
    private static final Pattern LOGIN_HOSTS = Pattern.compile("^accounts\\." + GOOGLE);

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
                if (allowed(uri.toString())) {
                    // Into or out of Google's sign-in: switch identity, then load it again with that one.
                    if (req.isForMainFrame() && setIdentity(v, isLogin(uri.toString()))) {
                        v.loadUrl(uri.toString());
                        return true;
                    }
                    return false;
                }
                // An advertisement in a frame does not get to open other apps by itself.
                if (req.isForMainFrame() || req.hasGesture()) openExternal(uri);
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
        Uri u = Uri.parse(url);
        String host = u.getHost();
        return host != null && "https".equals(u.getScheme()) && PLAYER_HOSTS.matcher(host).find();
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
            // What a page asks for can only open what every web page can open, and gets no rights of this app along.
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            i.setComponent(null);
            i.setSelector(null);
            i.setClipData(null);
            i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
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

    // ------------------------------------------------------------ the music app of the phone (MusicApps.java)

    private MusicApps music;
    private MusicApps music() {
        if (music == null) music = new MusicApps(getContext(), (state) -> { JSObject ev = new JSObject(); if (state != null) ev.put("state", state); notifyListeners("music", ev); });
        return music;
    }

    @PluginMethod
    public void musicSetup(PluginCall call) {
        new Thread(() -> {
            JSObject res = new JSObject();
            res.put("allowed", MusicApps.allowed(getContext()));
            res.put("over", Settings.canDrawOverlays(getContext()));
            res.put("apps", MusicApps.apps(getContext()));
            call.resolve(res);
        }).start();
    }

    @PluginMethod
    public void musicUse(PluginCall call) {
        getActivity().runOnUiThread(() -> { music().use(call.getString("app")); call.resolve(); });
    }

    @PluginMethod
    public void musicPress(PluginCall call) {
        Double at = call.getDouble("positionMs", 0.0);
        getActivity().runOnUiThread(() -> { music().press(call.getString("cmd", ""), at == null ? 0 : at.longValue()); call.resolve(); });
    }

    @PluginMethod
    public void musicStart(PluginCall call) {
        String id = call.getString("id", "");
        if (!id.matches("[\\w-]{6,20}")) { call.reject("unknown song"); return; }
        getActivity().runOnUiThread(() -> {
            JSObject res = new JSObject();
            res.put("tried", music().start(call.getString("way", ""), id, call.getString("title", ""), call.getString("artist", ""), front));
            call.resolve(res);
        });
    }

    @PluginMethod
    public void musicShow(PluginCall call) {
        getActivity().runOnUiThread(() -> { music().show(); call.resolve(); });
    }

    @PluginMethod
    public void musicAsk(PluginCall call) {
        String what = call.getString("what", "");
        Uri self = Uri.parse("package:" + getContext().getPackageName());
        Intent i = switch (what) {
            case "access" -> Build.VERSION.SDK_INT >= 30
                ? new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, MusicApps.access(getContext()).flattenToString())
                : new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            case "over" -> new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, self);
            default -> new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, self);
        };
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(i);
            } catch (ActivityNotFoundException e) {
                // Not every phone has a screen for one app.
                getActivity().startActivity(new Intent("access".equals(what) ? Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS : Settings.ACTION_SETTINGS));
            }
            call.resolve();
        });
    }

    /** On the screen: only then Android always lets us open another app. */
    private boolean front;
    @Override protected void handleOnPause() { super.handleOnPause(); front = false; }

    // ------------------------------------------------------------ background

    @PluginMethod
    public void setJamActive(PluginCall call) {
        boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        String text = call.getString("text", "");
        getActivity().runOnUiThread(() -> {
            if (active) askNotificationPermission();
            JamService.jam(getContext(), active, text);
            call.resolve();
        });
    }

    /** What plays, for the player in the notifications, on the lock screen and on headphones. Without a title: nothing. */
    @PluginMethod
    public void nowPlaying(PluginCall call) {
        JSObject song = call.getObject("song", null);
        getActivity().runOnUiThread(() -> { if (song != null) askNotificationPermission(); JamService.play(getContext(), song); call.resolve(); });
    }
    /** The app is in front again: then Android always allows it. */
    @Override protected void handleOnResume() { super.handleOnResume(); front = true; if (music != null) music.again(); JamService.again(getContext()); }
    private static LtNativePlugin current;
    @Override public void load() { current = this; }
    /** A button of the player outside the app. The app asks the jam. */
    static void media(String action, long position) {
        LtNativePlugin p = current;
        if (p == null) return;
        JSObject ev = new JSObject().put("action", action);
        if (position >= 0) ev.put("positionMs", position);
        p.notifyListeners("media", ev);
    }

    private boolean asked;
    /** Once each time the app is opened: whoever said no is not asked at every song. */
    private void askNotificationPermission() {
        if (asked) return;
        asked = true;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4711);
    }

    // ------------------------------------------------------------ updates

    @PluginMethod
    public void device(PluginCall call) {
        JSObject res = new JSObject();
        res.put("sdk", Build.VERSION.SDK_INT);
        call.resolve(res);
    }

    /** Opens this app's page in the EYN App Manager. Not installed: the page to get it. */
    @PluginMethod
    public void openManager(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("eyn-apps://listen-together")).setPackage("dev.everythingyouneed.manager"));
            call.resolve();
        } catch (ActivityNotFoundException none) {
            try {
                getActivity().startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://everythingyouneed.dev/app/")));
                call.resolve();
            } catch (ActivityNotFoundException e) {
                call.reject("No browser");
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        // The app was closed for real: the jam is over.
        if (current == this) current = null;
        JamService.stop(getContext());
        if (music != null) music.use(null);
        for (PlayerWebView v : players.values()) v.destroy();
        players.clear();
        signingIn.clear();
    }
}
