package com.heyolora.installer;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Downloads the newest Olora app file over https and hands it to Android's installer.
 * Android always shows its own "Update" confirmation, and only accepts a file signed with the same key as the installed app,
 * so nothing here can replace Olora with someone else's app. Java only, no extra libraries.
 */
@CapacitorPlugin(name = "OloraInstaller")
public class OloraInstallerPlugin extends Plugin {
    private static final long MAX_BYTES = 300L * 1024 * 1024;
    private volatile boolean busy = false;

    @PluginMethod
    public void install(final PluginCall call) {
        final String address = call.getString("url", "");
        final long expected = call.getLong("size", 0L);
        if (address == null || !address.startsWith("https://")) { call.reject("A secure address is required."); return; }
        final Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !ctx.getPackageManager().canRequestPackageInstalls()) {
            // The person must allow Olora to install apps once; send them to that setting and ask them to try again.
            Intent s = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
            s.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(s);
            call.reject("Install permission is needed.");
            return;
        }
        if (busy) { call.reject("Already downloading."); return; }
        busy = true;
        new Thread(new Runnable() { public void run() {
            HttpURLConnection c = null;
            File out = null;
            try {
                File dir = new File(ctx.getCacheDir(), "apk");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("Cannot prepare storage.");
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) f.delete();
                out = new File(dir, "olora-update.apk");
                c = (HttpURLConnection) new URL(address).openConnection();
                c.setConnectTimeout(20000); c.setReadTimeout(30000); c.setInstanceFollowRedirects(true);
                if (c.getResponseCode() != 200) throw new Exception("Download failed.");
                if (!"https".equals(c.getURL().getProtocol())) throw new Exception("Insecure redirect.");
                long total = 0;
                try (InputStream in = c.getInputStream(); FileOutputStream os = new FileOutputStream(out)) {
                    byte[] buf = new byte[65536]; int n;
                    while ((n = in.read(buf)) > 0) { total += n; if (total > MAX_BYTES) throw new Exception("File too large."); os.write(buf, 0, n); }
                }
                if (total < 1000000 || (expected > 0 && total != expected)) throw new Exception("The downloaded file is incomplete.");
                Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".oloraapk", out);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                JSObject r = new JSObject(); r.put("opened", true);
                call.resolve(r);
            } catch (Exception e) {
                if (out != null) out.delete();
                call.reject(e.getMessage() == null ? "Download failed." : e.getMessage());
            } finally {
                if (c != null) c.disconnect();
                busy = false;
            }
        } }).start();
    }
}
