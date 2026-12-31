package com.heyolora.tap;

import android.nfc.cardemulation.HostApduService;
import android.os.Bundle;
import android.os.SystemClock;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * OLOra Tap card emulation. Protocol v1 (docs/OLORA_TAP.md):
 *   reader -> SELECT:  00 A4 04 00 07 F0 4F 4C 4F 52 41 01 [00]
 *   phone  -> 0x01 || token (32 ASCII bytes, base64url) || 90 00        while armed
 *   phone  -> 6985 (conditions not satisfied)                           when not armed or expired
 *   any other command -> 6D00
 * The token is a one-time, two-minute lookup key issued by the OLOra API. It holds no profile data. The service answers ONLY while the person has
 * the Tap screen open and sharing: {@link #arm} sets a short deadline (milliseconds) and every APDU re-checks it, so emulation can never stay on by accident.
 */
public class OloraTapHceService extends HostApduService {
    static final byte[] AID = {(byte) 0xF0, 0x4F, 0x4C, 0x4F, 0x52, 0x41, 0x01};
    static final byte VERSION = 0x01;
    private static final byte[] SW_OK = {(byte) 0x90, 0x00};
    private static final byte[] SW_NOT_READY = {0x69, (byte) 0x85};
    private static final byte[] SW_INS = {0x6D, 0x00};

    private static volatile byte[] token = null;
    private static volatile long deadline = 0L; // SystemClock.elapsedRealtime()

    /** Starts answering for at most `ms` milliseconds (capped at 5 s per call; the web layer re-arms in short turns). */
    static void arm(String t, long ms) {
        token = t.getBytes(StandardCharsets.US_ASCII);
        deadline = SystemClock.elapsedRealtime() + Math.max(100L, Math.min(5000L, ms));
    }

    static void disarm() { token = null; deadline = 0L; }

    @Override
    public byte[] processCommandApdu(byte[] apdu, Bundle extras) {
        final byte[] t = token;
        if (apdu == null || apdu.length < 5 + AID.length || apdu[0] != 0x00 || apdu[1] != (byte) 0xA4 || apdu[2] != 0x04) return SW_INS;
        if (apdu[4] != AID.length || !Arrays.equals(Arrays.copyOfRange(apdu, 5, 5 + AID.length), AID)) return SW_INS;
        if (t == null || SystemClock.elapsedRealtime() > deadline) { disarm(); return SW_NOT_READY; }
        final byte[] out = new byte[1 + t.length + 2];
        out[0] = VERSION;
        System.arraycopy(t, 0, out, 1, t.length);
        out[out.length - 2] = SW_OK[0];
        out[out.length - 1] = SW_OK[1];
        return out;
    }

    @Override
    public void onDeactivated(int reason) { /* nothing is kept per connection; the deadline ends sharing */ }
}
