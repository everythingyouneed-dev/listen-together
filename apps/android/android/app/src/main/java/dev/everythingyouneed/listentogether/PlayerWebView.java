package dev.everythingyouneed.listentogether;

import android.annotation.SuppressLint;
import android.content.Context;
import android.view.View;
import android.webkit.WebView;

/**
 * A music player (music.youtube.com or open.spotify.com). It must keep
 * playing while hidden behind the jam screen or while the app is in the
 * background, so like KeepAliveWebView it never tells the page it is hidden.
 */
@SuppressLint("ViewConstructor")
public class PlayerWebView extends WebView {

    public final String kind;

    public PlayerWebView(Context context, String kind) {
        super(context);
        this.kind = kind;
    }

    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        super.onWindowVisibilityChanged(View.VISIBLE);
    }

    @Override
    protected void onVisibilityChanged(View changedView, int visibility) {
        super.onVisibilityChanged(changedView, View.VISIBLE);
    }
}
