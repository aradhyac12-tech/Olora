package com.heyolora.health;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * Two sources, because each knows something the other does not: our own note of a Java crash (with the place in the code), written in the
 * moment it happens, and Android's list of why the app ended (also native crashes, "not responding" and too little memory; Android 11 and later).
 * Only reads and keeps notes in the app's private storage. Sending is decided in web/health.js.
 */
@CapacitorPlugin(name = "OloraHealth")
public class OloraHealthPlugin extends Plugin {
    private static final String NOTE = "olora_crash.txt", PREFS = "olora_health", LAST = "last";
    private static final int MAX_TRACE = 4000;
    private static boolean watching = false;

    @Override
    public void load() {
        if (watching) return;
        watching = true;
        final Context app = getContext().getApplicationContext();
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((thread, error) -> {
            try (FileOutputStream out = new FileOutputStream(new File(app.getFilesDir(), NOTE))) {
                StringWriter w = new StringWriter();
                error.printStackTrace(new PrintWriter(w));
                out.write((System.currentTimeMillis() + "\n" + cut(w.toString())).getBytes(StandardCharsets.UTF_8));
            } catch (Throwable ignored) { /* the crash itself goes on as Android wants it */ }
            if (before != null) before.uncaughtException(thread, error);
        });
    }

    /** What happened since this was last asked. Each event is given once. */
    @PluginMethod
    public void last(PluginCall call) {
        Context c = getContext();
        JSArray exits = new JSArray();
        long noted = 0;
        File note = new File(c.getFilesDir(), NOTE);
        try {
            if (note.exists()) {
                String text = read(new FileInputStream(note), null);
                int line = text.indexOf('\n');
                noted = Long.parseLong(text.substring(0, line));
                String trace = text.substring(line + 1);
                int end = trace.indexOf('\n');
                exits.put(entry("crash", noted, end < 0 ? trace : trace.substring(0, end), trace));
            }
        } catch (Exception ignored) { /* half written: Android's own list still has the crash */ }
        note.delete();
        if (Build.VERSION.SDK_INT >= 30) {
            try { fromAndroid(c, exits, noted); } catch (Exception ignored) { /* some phones refuse the list */ }
        }
        JSObject r = new JSObject();
        r.put("exits", exits);
        call.resolve(r);
    }

    @androidx.annotation.RequiresApi(30)
    private void fromAndroid(Context c, JSArray exits, long noted) {
        SharedPreferences p = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        long since = Math.max(p.getLong(LAST, 0), System.currentTimeMillis() - 7L * 86400000L), newest = since;
        List<ApplicationExitInfo> all = c.getSystemService(ActivityManager.class).getHistoricalProcessExitReasons(null, 0, 10);
        for (ApplicationExitInfo x : all) {
            if (x.getTimestamp() <= since) continue;
            newest = Math.max(newest, x.getTimestamp());
            String kind;
            switch (x.getReason()) {
                case ApplicationExitInfo.REASON_CRASH: kind = "crash"; break;
                case ApplicationExitInfo.REASON_CRASH_NATIVE: kind = "native"; break;
                case ApplicationExitInfo.REASON_ANR: kind = "stuck"; break;
                case ApplicationExitInfo.REASON_INITIALIZATION_FAILURE: kind = "start"; break;
                case ApplicationExitInfo.REASON_LOW_MEMORY: // ordinary while the app is in the background
                    if (x.getImportance() > ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE) continue;
                    kind = "memory"; break;
                default: continue; // closed by the person, by an update, or by Android in the ordinary way
            }
            if (kind.equals("crash") && Math.abs(x.getTimestamp() - noted) < 30000) continue; // our own note says more
            String trace = "";
            if (kind.equals("stuck")) {
                try (InputStream in = x.getTraceInputStream()) { if (in != null) trace = read(in, "\"main\""); } catch (Exception ignored) { /* no trace kept */ }
            }
            exits.put(entry(kind, x.getTimestamp(), x.getDescription() == null ? "" : x.getDescription(), trace));
        }
        p.edit().putLong(LAST, newest).apply();
    }

    private static JSObject entry(String kind, long at, String text, String trace) {
        JSObject o = new JSObject();
        o.put("kind", kind);
        o.put("at", at);
        o.put("text", text.length() > 300 ? text.substring(0, 300) : text);
        o.put("trace", trace);
        return o;
    }

    private static String cut(String s) { return s.length() > MAX_TRACE ? s.substring(0, MAX_TRACE) : s; }

    /** At most MAX_TRACE characters, from the line that starts with `from` (null: from the beginning). */
    private static String read(InputStream in, String from) throws java.io.IOException {
        StringBuilder b = new StringBuilder();
        try (BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            boolean on = from == null;
            for (String l = r.readLine(); l != null && b.length() < MAX_TRACE; l = r.readLine()) {
                if (!on && l.startsWith(from)) on = true;
                else if (on && from != null && l.isEmpty()) break; // the main thread ends here
                if (on) b.append(l).append('\n');
            }
        }
        return cut(b.toString());
    }
}
