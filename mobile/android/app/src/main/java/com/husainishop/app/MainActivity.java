package com.husainishop.app;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // the app's own plugin: save PDFs to Downloads and open them
        registerPlugin(PdfFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
