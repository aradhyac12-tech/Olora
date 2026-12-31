package com.heyolora.chip;

import android.app.Activity;
import android.content.Intent;
import android.nfc.NfcAdapter;
import android.nfc.Tag;
import android.nfc.tech.IsoDep;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.security.PublicKey;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import net.sf.scuba.smartcards.CardFileInputStream;
import net.sf.scuba.smartcards.CardService;
import org.jmrtd.BACKey;
import org.jmrtd.PACEKeySpec;
import org.jmrtd.PassportService;
import org.jmrtd.lds.CardAccessFile;
import org.jmrtd.lds.PACEInfo;
import org.jmrtd.lds.SecurityInfo;
import org.jmrtd.lds.icao.DG15File;

/**
 * Reads a passport chip and hands the bytes to the page, which sends them to Olora's server. Nothing is judged, stored or logged here:
 * a phone can be changed by its owner, so only the server's check counts. The chip opens only with the number and dates printed on the document.
 * Fingerprints (data group 3) and eye pictures (data group 4) are never asked for.
 */
@CapacitorPlugin(name = "OloraChip")
public class OloraChipPlugin extends Plugin {
    private static final Pattern NUMBER = Pattern.compile("[A-Z0-9]{5,20}"), DATE = Pattern.compile("[0-9]{6}"), HEX = Pattern.compile("[0-9a-f]{16}");
    private static final int BLOCK = 223, MOST = 200_000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private PluginCall waiting;
    private boolean busy;

    private NfcAdapter adapter() { return NfcAdapter.getDefaultAdapter(getContext()); }

    @PluginMethod
    public void status(PluginCall call) {
        NfcAdapter a = adapter();
        JSObject r = new JSObject();
        r.put("state", a == null ? "missing" : a.isEnabled() ? "ready" : "off");
        call.resolve(r);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try { getActivity().startActivity(new Intent(Settings.ACTION_NFC_SETTINGS)); call.resolve(); } catch (Exception e) { call.reject("no settings"); }
    }

    /** Waits for a document. Resolves with the files, or rejects with a short code: nfc_off, wrong_key, moved, failed, stopped. After "wrong_key" and "moved" call it again. */
    @PluginMethod
    public void read(PluginCall call) {
        final String number = call.getString("number", ""), dob = call.getString("dob", ""), expiry = call.getString("expiry", ""), challenge = call.getString("challenge", "");
        if (!NUMBER.matcher(number).matches() || !DATE.matcher(dob).matches() || !DATE.matcher(expiry).matches() || !HEX.matcher(challenge).matches()) { call.reject("bad input", "wrong_key"); return; }
        final NfcAdapter a = adapter();
        final Activity act = getActivity();
        if (a == null || !a.isEnabled() || act == null) { call.reject("nfc is off", "nfc_off"); return; }
        end("stopped");
        waiting = call;
        Bundle extras = new Bundle();
        extras.putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, 1500); // the default check disturbs a long reading
        a.enableReaderMode(act, (Tag tag) -> {
            IsoDep iso = IsoDep.get(tag);
            synchronized (this) { if (iso == null || busy || waiting != call) return; busy = true; }
            try {
                final JSObject r = files(iso, new BACKey(number, dob, expiry), bytes(challenge));
                main.post(() -> { if (waiting == call) { waiting = null; off(); call.resolve(r); } });
            } catch (Exception e) {
                final String code = e instanceof WrongKey ? "wrong_key" : lost(e) ? "moved" : "failed"; // never the message: it can hold what was printed on the document
                main.post(() -> { if (waiting == call) { waiting = null; off(); call.reject(code, code); } });
            } finally {
                try { iso.close(); } catch (Exception ignored) { /* already gone */ }
                synchronized (this) { busy = false; }
            }
        }, NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK, extras);
    }

    @PluginMethod
    public void stop(PluginCall call) { end("stopped"); call.resolve(); }

    private JSObject files(IsoDep iso, BACKey key, byte[] challenge) throws Exception {
        say("found", 0);
        iso.setTimeout(10_000);
        PassportService chip = new PassportService(CardService.getInstance(iso), PassportService.NORMAL_MAX_TRANCEIVE_LENGTH, PassportService.NORMAL_MAX_TRANCEIVE_LENGTH, BLOCK, false, true);
        try {
            chip.open();
            unlock(chip, key);
            JSObject r = new JSObject();
            r.put("dg1", text(file(chip, PassportService.EF_DG1, 10, 12)));
            r.put("sod", text(file(chip, PassportService.EF_SOD, 12, 25)));
            r.put("dg2", text(file(chip, PassportService.EF_DG2, 25, 95)));
            byte[] dg14 = maybe(chip, PassportService.EF_DG14), dg15 = maybe(chip, PassportService.EF_DG15);
            if (dg14 != null) r.put("dg14", text(dg14));
            if (dg15 != null) {
                r.put("dg15", text(dg15));
                try { // the chip signs the server's one-time number, which a copy cannot do
                    PublicKey own = new DG15File(new ByteArrayInputStream(dg15)).getPublicKey();
                    byte[] answer = chip.doAA(own, null, null, challenge).getResponse();
                    if (answer != null && answer.length > 0) r.put("answer", text(answer));
                } catch (Exception e) { if (lost(e)) throw e; }
            }
            say("done", 100);
            return r;
        } finally { try { chip.close(); } catch (Exception ignored) { /* already gone */ } }
    }

    /** PACE where the chip offers it, otherwise the older BAC. Both need the values printed on the document. */
    private void unlock(PassportService chip, BACKey key) throws Exception {
        List<PACEInfo> offers = new ArrayList<>();
        try {
            for (SecurityInfo i : new CardAccessFile(new ByteArrayInputStream(file(chip, PassportService.EF_CARD_ACCESS, 0, 2))).getSecurityInfos()) if (i instanceof PACEInfo) offers.add((PACEInfo) i);
        } catch (Exception e) { if (lost(e)) throw e; /* no such file: an older chip */ }
        boolean open = false;
        for (PACEInfo p : offers) {
            try { chip.doPACE(PACEKeySpec.createMRZKey(key), p.getObjectIdentifier(), PACEInfo.toParameterSpec(p.getParameterId()), p.getParameterId()); open = true; break; }
            catch (Exception e) { if (lost(e)) throw e; }
        }
        chip.sendSelectApplet(open);
        if (!open) {
            try { chip.doBAC(key); } catch (Exception e) { if (lost(e)) throw e; throw new WrongKey(); }
        }
        say("reading", 10);
    }

    private byte[] file(PassportService chip, short id, int from, int to) throws Exception {
        CardFileInputStream in = chip.getInputStream(id, BLOCK);
        int size = in.getLength();
        if (size <= 0 || size > MOST) throw new IOException("size");
        byte[] all = new byte[size];
        DataInputStream d = new DataInputStream(in);
        for (int at = 0, shown = from; at < size; ) {
            int n = Math.min(1024, size - at);
            d.readFully(all, at, n);
            at += n;
            int now = from + (int) ((long) (to - from) * at / size);
            if (now >= shown + 5) { shown = now; say("reading", now); }
        }
        return all;
    }
    private byte[] maybe(PassportService chip, short id) throws Exception { try { return file(chip, id, 95, 95); } catch (Exception e) { if (lost(e)) throw e; return null; } }

    private void say(String state, int done) { JSObject o = new JSObject(); o.put("state", state); o.put("done", done); main.post(() -> notifyListeners("chip", o)); }
    /** The document moved away from the phone. Libraries wrap that in their own errors. */
    private static boolean lost(Throwable e) { for (int i = 0; e != null && i < 12; e = e.getCause(), i++) if (e instanceof android.nfc.TagLostException || e instanceof SecurityException || (e.getMessage() != null && e.getMessage().contains("Tag was lost"))) return true; return false; }
    private static String text(byte[] b) { return Base64.encodeToString(b, Base64.NO_WRAP); }
    private static byte[] bytes(String hex) { byte[] b = new byte[hex.length() / 2]; for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16); return b; }
    private static final class WrongKey extends Exception { }

    private void off() { try { NfcAdapter a = adapter(); Activity act = getActivity(); if (a != null && act != null) a.disableReaderMode(act); } catch (Exception ignored) { /* the screen is closing */ } }
    private void end(String code) { PluginCall c = waiting; waiting = null; if (c != null) { off(); c.reject(code, code); } }
    @Override protected void handleOnPause() { end("stopped"); super.handleOnPause(); }
    @Override protected void handleOnDestroy() { end("stopped"); super.handleOnDestroy(); }
}
