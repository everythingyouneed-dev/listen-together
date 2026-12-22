package dev.everythingyouneed.listentogether;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/**
 * The app's main WebView, which runs the jam engine (WebRTC, timers). When
 * the app goes to the background, Android tells a WebView it is no longer
 * visible and Chromium then throttles the page's timers hard, which would
 * break the jam. This WebView always reports itself as visible. The
 * foreground service (JamService) keeps the process alive meanwhile.
 */
public class KeepAliveWebView extends CapacitorWebView {

    public KeepAliveWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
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
