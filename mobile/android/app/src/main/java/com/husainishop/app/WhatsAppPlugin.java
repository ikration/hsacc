package com.husainishop.app;

import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.util.ArrayList;

/**
 * Shares the portal's documents on WhatsApp as JPEG pictures (one per page, made on the phone from the
 * PDF) or as the PDF itself. WhatsApp and WhatsApp Business are opened directly when installed; with a
 * party's number their chat is opened, and WhatsApp shows its contact list if it has no chat with them.
 */
@CapacitorPlugin(name = "WhatsApp")
public class WhatsAppPlugin extends Plugin {
    private static final String PERSONAL = "com.whatsapp";
    private static final String BUSINESS = "com.whatsapp.w4b";
    private static final int MAX_PAGES = 30;
    private static final int SHORT_SIDE = 1600; // pixels: small text stays readable when zoomed
    private static final long KEEP_MS = 24L * 60 * 60 * 1000;

    private File folder() throws Exception {
        File dir = new File(getContext().getCacheDir(), "share");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("Could not create the folder");
        return dir;
    }

    private boolean installed(String pkg) {
        try {
            getContext().getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /** Which WhatsApp apps are on this phone. */
    @PluginMethod
    public void apps(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("personal", installed(PERSONAL));
        ret.put("business", installed(BUSINESS));
        call.resolve(ret);
    }

    /** Writes the PDF (base64) to share, or its pages as JPEG pictures; returns the file names. */
    @PluginMethod
    public void prepare(PluginCall call) {
        String name = call.getString("filename");
        String data = call.getString("base64");
        boolean jpeg = "jpeg".equals(call.getString("format"));
        if (name == null || data == null) {
            call.reject("Missing file name or data");
            return;
        }
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        try {
            File dir = folder();
            File[] old = dir.listFiles();
            if (old != null) {
                for (File f : old) {
                    if (System.currentTimeMillis() - f.lastModified() > KEEP_MS) f.delete();
                }
            }
            File pdf = new File(dir, name);
            try (FileOutputStream out = new FileOutputStream(pdf)) {
                out.write(Base64.decode(data, Base64.DEFAULT));
            }
            JSArray files = new JSArray();
            if (jpeg) {
                for (String page : toJpegs(pdf, dir, name.replaceAll("(?i)\\.pdf$", ""))) files.put(page);
            } else {
                files.put(name);
            }
            JSObject ret = new JSObject();
            ret.put("files", files);
            call.resolve(ret);
        } catch (OutOfMemoryError e) {
            call.reject("Not enough memory to make the picture. Send it as PDF.");
        } catch (Exception e) {
            call.reject(e.getMessage() != null ? e.getMessage() : "Could not make the file.");
        }
    }

    private ArrayList<String> toJpegs(File pdf, File dir, String base) throws Exception {
        ArrayList<String> names = new ArrayList<>();
        try (ParcelFileDescriptor fd = ParcelFileDescriptor.open(pdf, ParcelFileDescriptor.MODE_READ_ONLY);
             PdfRenderer renderer = new PdfRenderer(fd)) {
            int pages = renderer.getPageCount();
            if (pages > MAX_PAGES) throw new Exception("This has " + pages + " pages, too many for pictures. Send it as PDF.");
            for (int i = 0; i < pages; i++) {
                Bitmap bitmap;
                try (PdfRenderer.Page page = renderer.openPage(i)) {
                    float scale = (float) SHORT_SIDE / Math.min(page.getWidth(), page.getHeight());
                    bitmap = Bitmap.createBitmap(Math.round(page.getWidth() * scale), Math.round(page.getHeight() * scale), Bitmap.Config.ARGB_8888);
                    bitmap.eraseColor(Color.WHITE); // a PDF page has no background of its own
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                }
                String name = pages > 1 ? base + "-" + (i + 1) + ".jpg" : base + ".jpg";
                try (FileOutputStream out = new FileOutputStream(new File(dir, name))) {
                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 92, out)) throw new Exception("Could not make the picture. Send it as PDF.");
                } finally {
                    bitmap.recycle();
                }
                names.add(name);
            }
        }
        return names;
    }

    /**
     * Sends prepared files. app: "personal" or "business" opens that WhatsApp, "any" shows the phone's
     * share menu. phone (digits with country code, optional): the chat to open.
     */
    @PluginMethod
    public void share(PluginCall call) {
        JSArray files = call.getArray("files");
        String app = call.getString("app", "any");
        String phone = call.getString("phone");
        if (files == null || files.length() == 0) {
            call.reject("Nothing to share");
            return;
        }
        try {
            File dir = folder();
            ArrayList<Uri> uris = new ArrayList<>();
            boolean jpeg = false;
            for (int i = 0; i < files.length(); i++) {
                // only the name: nothing outside the share folder can be sent
                File file = new File(dir, new File(files.getString(i)).getName());
                if (!file.exists()) throw new Exception("The file is no longer there. Please try again.");
                jpeg = file.getName().endsWith(".jpg");
                uris.add(FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file));
            }
            Intent intent = new Intent(uris.size() > 1 ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND);
            intent.setType(jpeg ? "image/jpeg" : "application/pdf");
            if (uris.size() > 1) intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            else intent.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            ClipData clip = ClipData.newRawUri(null, uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            intent.setClipData(clip);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if ("any".equals(app)) {
                getActivity().startActivity(Intent.createChooser(intent, "Share"));
            } else {
                intent.setPackage("business".equals(app) ? BUSINESS : PERSONAL);
                if (phone != null && phone.matches("\\d{6,18}")) intent.putExtra("jid", phone + "@s.whatsapp.net");
                getActivity().startActivity(intent);
            }
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("WhatsApp is not installed on this phone.", "NO_WHATSAPP");
        } catch (Exception e) {
            call.reject("Could not share: " + e.getMessage());
        }
    }
}
