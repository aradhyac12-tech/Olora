package com.heyolora.tap;

import android.app.Activity;
import android.content.pm.PackageManager;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.IsoDep;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * OLOra Tap bridge. Everything is started by the web screen the person opened, runs in short turns (at most a few seconds) and is stopped
 * when the screen closes, the app pauses or is destroyed. Nothing here talks to the network and nothing reads or writes profile data:
 * a phone only ever offers or reads one opaque one-time token.
 */
@CapacitorPlugin(name = "OloraTap")
public class OloraTapPlugin extends Plugin {
    private static final Pattern TOKEN = Pattern.compile("^[A-Za-z0-9_-]{32}$");
    private static final byte[] SELECT = {0x00, (byte) 0xA4, 0x04, 0x00, 0x07, (byte) 0xF0, 0x4F, 0x4C, 0x4F, 0x52, 0x41, 0x01, 0x00};
    private final Handler main = new Handler(Looper.getMainLooper());
    private Runnable pending;
    private boolean reading;

    private NfcAdapter adapter() { return NfcAdapter.getDefaultAdapter(getContext()); }

    @PluginMethod
    public void status(PluginCall call) {
        NfcAdapter a = adapter();
        JSObject r = new JSObject();
        r.put("supported", a != null);
        r.put("enabled", a != null && a.isEnabled());
        r.put("hce", getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION));
        call.resolve(r);
    }

    /** Answer taps with our token for `ms` milliseconds, then stop on our own. */
    @PluginMethod
    public void share(PluginCall call) {
        final String t = call.getString("token", "");
        if (!TOKEN.matcher(t).matches()) { call.reject("bad token"); return; }
        stopAll();
        final long ms = Math.max(100, Math.min(5000, call.getInt("ms", 1200)));
        OloraTapHceService.arm(t, ms);
        pending = () -> { OloraTapHceService.disarm(); JSObject r = new JSObject(); r.put("token", JSObject.NULL); call.resolve(r); };
        main.postDelayed(pending, ms);
    }

    /** Reader mode for `ms` milliseconds. Resolves with the other phone's token, or null when nothing was read. */
    @PluginMethod
    public void read(PluginCall call) {
        final NfcAdapter a = adapter(); final Activity act = getActivity();
        if (a == null || !a.isEnabled() || act == null) { call.reject("nfc unavailable"); return; }
        stopAll();
        final long ms = Math.max(100, Math.min(5000, call.getInt("ms", 1200)));
        final AtomicBoolean done = new AtomicBoolean(false);
        reading = true;
        final Runnable finish = () -> { };
        a.enableReaderMode(act, (Tag tag) -> {
            String got = null;
            IsoDep d = IsoDep.get(tag);
            if (d != null) {
                try {
                    d.connect(); d.setTimeout(1500);
                    byte[] r = d.transceive(SELECT);
                    if (r != null && r.length == 1 + 32 + 2 && r[0] == 0x01 && r[r.length - 2] == (byte) 0x90 && r[r.length - 1] == 0x00) {
                        String s = new String(Arrays.copyOfRange(r, 1, 33), StandardCharsets.US_ASCII);
                        if (TOKEN.matcher(s).matches()) got = s;
                    }
                } catch (Exception ignored) { /* a lost tap is just an empty turn */ } finally { try { d.close(); } catch (Exception ignored) { } }
            }
            if (got != null && done.compareAndSet(false, true)) {
                final String token = got;
                main.post(() -> { stopAll(); JSObject r = new JSObject(); r.put("token", token); call.resolve(r); });
            }
        }, NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK | NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS, null);
        pending = () -> { if (done.compareAndSet(false, true)) { stopAll(); JSObject r = new JSObject(); r.put("token", JSObject.NULL); call.resolve(r); } };
        main.postDelayed(pending, ms);
    }

    @PluginMethod
    public void stop(PluginCall call) { stopAll(); call.resolve(); }

    private void stopAll() {
        if (pending != null) { main.removeCallbacks(pending); pending = null; }
        OloraTapHceService.disarm();
        if (reading) {
            reading = false;
            try { NfcAdapter a = adapter(); Activity act = getActivity(); if (a != null && act != null) a.disableReaderMode(act); } catch (Exception ignored) { }
        }
    }

    @Override protected void handleOnPause() { stopAll(); super.handleOnPause(); }
    @Override protected void handleOnDestroy() { stopAll(); super.handleOnDestroy(); }
}
