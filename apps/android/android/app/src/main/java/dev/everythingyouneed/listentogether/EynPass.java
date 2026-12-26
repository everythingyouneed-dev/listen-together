package dev.everythingyouneed.listentogether;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Talks to the EYN Pass app. Copied from client/android in the eyn-pass repo: change it there. */
@CapacitorPlugin(name = "EynPass")
public class EynPass extends Plugin {
    private static final String PASS = "dev.everythingyouneed.pass";
    private static final Uri AT = Uri.parse("content://" + PASS);
    /** The signature of the real EYN Pass. An app that only has the name gets nothing. */
    private static final String CERT = "f44cd83364cd45a6d631ff7f3d3ca10373e03ee4296a6f5cdf73573628b5c7fb";
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private interface Job { void run() throws Exception; }

    private void run(PluginCall call, Job job) {
        work.execute(() -> { try { job.run(); } catch (Exception e) { call.reject(e.getMessage() == null ? e.toString() : e.getMessage()); } });
    }
    @Override protected void handleOnDestroy() { work.shutdown(); }

    @SuppressWarnings("deprecation")
    private static String cert(Context c, String pkg) {
        try {
            Signature[] s;
            if (Build.VERSION.SDK_INT >= 28) {
                PackageInfo i = c.getPackageManager().getPackageInfo(pkg, PackageManager.GET_SIGNING_CERTIFICATES);
                if (i.signingInfo == null || i.signingInfo.hasMultipleSigners()) return "";
                s = i.signingInfo.getApkContentsSigners();
            } else s = c.getPackageManager().getPackageInfo(pkg, PackageManager.GET_SIGNATURES).signatures;
            if (s == null || s.length != 1) return "";
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(s[0].toByteArray())) hex.append(String.format("%02x", b));
            return hex.toString();
        } catch (Exception e) { return ""; }
    }
    private boolean real() { return real(getContext()); }
    private static boolean real(Context c) {
        String cert = cert(c, PASS);
        return !cert.isEmpty() && (cert.equals(CERT) || cert.equals(cert(c, c.getPackageName())));
    }
    /** Where the Pass says that it changed a file for this app, for a ContentObserver. */
    static Uri changes(Context c) { return Uri.withAppendedPath(AT, "app/" + c.getPackageName()); }
    /** Also without a screen, such as in a service. */
    static String read(Context c, String key) throws IOException {
        if (!real(c)) throw new IOException("EYN Pass is not on this phone");
        try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(c.getContentResolver().openFileDescriptor(Uri.withAppendedPath(AT, "save/" + key), "r")); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[65_536];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (java.io.FileNotFoundException e) { throw new IOException("Your Pass has no save of this app"); }
    }
    /** Which kinds of Health Connect the Pass gives this app, such as "sleep". Empty with an older Pass, or when the person did not turn it on. */
    static java.util.List<String> health(Context c) {
        try {
            Bundle b = real(c) ? c.getContentResolver().call(AT, "status", null, null) : null; String s = b == null ? null : b.getString("health");
            return s == null || s.isEmpty() ? java.util.Collections.emptyList() : java.util.Arrays.asList(s.split(" "));
        } catch (RuntimeException e) { return java.util.Collections.emptyList(); }
    }
    /** What Health Connect knows, through the Pass, as JSON. `what`: "read" or "beats". A month at most. Never on the main thread. */
    static String health(Context c, String what, long from, long to) throws IOException {
        if (!real(c)) throw new IOException("EYN Pass is not on this phone");
        Bundle x = new Bundle(); x.putLong("from", from); x.putLong("to", to); Bundle b;
        try { b = c.getContentResolver().call(AT, "health", what, x); } catch (RuntimeException e) { throw new IOException(e.getMessage(), e); }
        if (b == null || b.getString("text") == null) throw new IOException(b == null || b.getString("error") == null ? "EYN Pass does not answer" : b.getString("error"));
        return b.getString("text");
    }
    private Bundle ask(String method, String arg, Bundle extras) throws IOException {
        if (!real()) throw new IOException("EYN Pass is not on this phone");
        Bundle b = getContext().getContentResolver().call(AT, method, arg, extras);
        if (b == null) throw new IOException("EYN Pass does not answer");
        if (b.getString("error") != null) throw new IOException(b.getString("error"));
        return b;
    }

    @PluginMethod
    public void status(PluginCall call) {
        run(call, () -> {
            JSObject out = new JSObject().put("installed", real()).put("connected", false);
            if (real()) {
                Bundle b = ask("status", null, null);
                for (String k : new String[] {"connected", "profile", "stats", "save", "restore", "invites"}) out.put(k, b.getBoolean(k));
                out.put("me", b.getString("me", ""));
            }
            call.resolve(out);
        });
    }

    @PluginMethod
    public void connect(PluginCall call) {
        if (!real()) { call.reject("EYN Pass is not on this phone"); return; }
        try { startActivityForResult(call, new Intent(PASS + ".CONNECT").setPackage(PASS).putExtra("request", call.getString("request", "{}")), "connected"); } catch (ActivityNotFoundException e) { call.reject("Update EYN Pass first"); }
    }
    @ActivityCallback
    private void connected(PluginCall call, ActivityResult r) {
        String s = r.getResultCode() == Activity.RESULT_OK && r.getData() != null ? r.getData().getStringExtra("result") : null;
        call.resolve(new JSObject().put("result", s == null ? "" : s));
    }

    @PluginMethod
    public void save(PluginCall call) {
        run(call, () -> {
            if (!real()) throw new IOException("EYN Pass is not on this phone");
            byte[] b = call.getString("text", "").getBytes(StandardCharsets.UTF_8);
            String key = call.getString("key", "main");
            try (OutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(getContext().getContentResolver().openFileDescriptor(Uri.withAppendedPath(AT, "save/" + key), "w"))) { out.write(b); }
            Bundle x = new Bundle();
            x.putString("label", call.getString("label", ""));
            x.putLong("size", b.length);
            ask("commit", key, x);
            call.resolve();
        });
    }
    @PluginMethod
    public void load(PluginCall call) {
        run(call, () -> call.resolve(new JSObject().put("text", read(getContext(), call.getString("key", "main")))));
    }
    @PluginMethod
    public void stats(PluginCall call) {
        run(call, () -> { Bundle x = new Bundle(); x.putString("stats", call.getString("stats", "[]")); ask("stats", null, x); call.resolve(); });
    }
    /** We just met other people. The Pass looks if friends are there. An older one does not know this, and that is fine. */
    @PluginMethod
    public void near(PluginCall call) {
        run(call, () -> { try { ask("near", null, null); } catch (IOException | SecurityException e) { /* not connected, or old */ } call.resolve(); });
    }

    /** Opens the Pass, or the place to get it. */
    @PluginMethod
    public void open(PluginCall call) {
        Intent i = real() ? getContext().getPackageManager().getLaunchIntentForPackage(PASS) : null;
        for (Intent x : new Intent[] {i, new Intent(Intent.ACTION_VIEW, Uri.parse("eyn-apps://pass")).setPackage("dev.everythingyouneed.manager"), new Intent(Intent.ACTION_VIEW, Uri.parse("https://everythingyouneed.dev/pass/"))}) {
            if (x == null) continue;
            try { getActivity().startActivity(x); call.resolve(); return; } catch (ActivityNotFoundException e) { /* the next one */ }
        }
        call.reject("No browser");
    }
}
