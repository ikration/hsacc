package com.husainishop.app;

import android.os.Bundle;
import android.webkit.WebSettings;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    // The phone's font size still makes text bigger, but only up to this much, so a large
    // system font doesn't make names wrap and figures crowd each screen.
    private static final int MAX_TEXT_ZOOM = 112;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // the app's own plugin: save PDFs to Downloads and open them
        registerPlugin(PdfFilesPlugin.class);
        // share invoices, receipts and statements on WhatsApp as JPEG or PDF
        registerPlugin(WhatsAppPlugin.class);
        // portal links in their own task, and "freshLaunch" when the app icon is tapped again
        registerPlugin(AppLaunchPlugin.class);
        super.onCreate(savedInstanceState);
        capTextZoom();
    }

    @Override
    public void onResume() {
        super.onResume();
        // the font size can be changed in Settings while the app is in the background
        capTextZoom();
    }

    private void capTextZoom() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebSettings s = getBridge().getWebView().getSettings();
        float scale = getResources().getConfiguration().fontScale;
        int zoom = Math.round(scale * 100);
        s.setTextZoom(Math.min(zoom, MAX_TEXT_ZOOM));
    }
}
