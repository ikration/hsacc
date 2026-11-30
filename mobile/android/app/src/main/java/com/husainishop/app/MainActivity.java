package com.husainishop.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // the app's own plugin: save PDFs to Downloads and open them
        registerPlugin(PdfFilesPlugin.class);
        // portal links in their own task, and "freshLaunch" when the app icon is tapped again
        registerPlugin(AppLaunchPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
