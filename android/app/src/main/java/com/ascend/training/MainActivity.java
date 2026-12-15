package com.ascend.training;

import android.content.res.Configuration;
import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppSettingsPlugin.class);
        super.onCreate(savedInstanceState);
        applySystemFontScale();
    }

    /**
     * UX-17: Android's system font-size setting does not reach the
     * Capacitor WebView on its own (textZoom defaults to 100), so a
     * user who set large system text saw no benefit unless they found
     * the in-app text-size setting. Mirror fontScale into textZoom,
     * clamped to [85, 200] so extreme accessibility scales cannot
     * break the layout outright. The in-app setting still multiplies
     * on top for users who want more. NEEDS-DEVICE verification:
     * set Android font size to Largest and cold-start the app.
     */
    private void applySystemFontScale() {
        try {
            Configuration config = getResources().getConfiguration();
            int zoom = Math.round(config.fontScale * 100f);
            zoom = Math.max(85, Math.min(200, zoom));
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                webView.getSettings().setTextZoom(zoom);
            }
        } catch (Exception ignored) {
            // Font scaling is an enhancement; never block launch.
        }
    }
}
