package com.husainishop.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Keeps the app's screen stack clean between launches.
 *
 * 1. Portal links (More → Inventory, All reports, Cash & Bank, Expenses) used to open the browser
 *    inside the app's own Android task. Reopening the app could then bring back that portal page
 *    instead of the app's More menu. They now open in the browser's own task (FLAG_ACTIVITY_NEW_TASK).
 * 2. Tapping the app icon while the app is still alive in memory sends "freshLaunch" to the web app,
 *    which closes the More sub-pages so More starts on its main menu. Login, drafts and settings are kept.
 */
@CapacitorPlugin(name = "AppLaunch")
public class AppLaunchPlugin extends Plugin {
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        String scheme = url.getScheme();
        String host = url.getHost();
        if (scheme == null || host == null) return null;
        boolean web = scheme.equals("http") || scheme.equals("https");
        if (!web || host.equals("localhost")) return null; // the app itself: let Capacitor load it
        try {
            Intent open = new Intent(Intent.ACTION_VIEW, url);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(open);
        } catch (ActivityNotFoundException e) {
            return null;
        }
        return true;
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null && Intent.ACTION_MAIN.equals(intent.getAction()) && intent.hasCategory(Intent.CATEGORY_LAUNCHER)) {
            notifyListeners("freshLaunch", new JSObject(), true);
        }
    }
}
