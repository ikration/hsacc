package com.husainishop.app;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Saves a PDF made by the portal into the phone's Downloads folder (Download/HusainiShop) and opens
 * it in the phone's PDF viewer. Android 10 and later: the public Downloads folder through MediaStore,
 * no permission needed. Older phones: the app's own Downloads folder (still openable and shareable).
 */
@CapacitorPlugin(name = "PdfFiles")
public class PdfFilesPlugin extends Plugin {
    private static final String FOLDER = "HusainiShop";

    @PluginMethod
    public void save(PluginCall call) {
        String name = call.getString("filename");
        String data = call.getString("base64");
        if (name == null || data == null) {
            call.reject("Missing file name or data");
            return;
        }
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            Uri uri;
            String where;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                // the same name again replaces the earlier copy instead of making "file (1).pdf"
                String relative = Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER + "/";
                resolver.delete(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + "=?",
                        new String[] { name, relative });
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, "application/pdf");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, relative);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new Exception("Could not create the file in Downloads");
                try (OutputStream out = resolver.openOutputStream(uri)) {
                    if (out == null) throw new Exception("Could not write the file");
                    out.write(bytes);
                }
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, values, null, null);
                where = "Downloads/" + FOLDER;
            } else {
                File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), FOLDER);
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Could not create the folder");
                File file = new File(dir, name);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
                where = "the app's Downloads folder";
            }
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("folder", where);
            ret.put("filename", name);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not save the PDF: " + e.getMessage());
        }
    }

    @PluginMethod
    public void open(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null) {
            call.reject("Missing file");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(Uri.parse(uri), "application/pdf");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("No PDF viewer on this phone. Use Share to open it in another app.", "NO_VIEWER");
        } catch (Exception e) {
            call.reject("Could not open the PDF: " + e.getMessage());
        }
    }
}
