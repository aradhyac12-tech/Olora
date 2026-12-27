package com.heyolora.gallery;

import android.content.ContentResolver;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Opens the Android Photo Picker and gives the web code the one photo that was tapped. No gallery permission exists or is asked for, no file is written, and no list of photos is ever seen.
 * The photo's own bytes go on unchanged, because the server decides what kind of file it is. Only a photo that is too large to send is made smaller here first.
 */
@CapacitorPlugin(name = "OloraGallery")
public class OloraGalleryPlugin extends Plugin {
    private static final int MAX_BYTES = 7_900_000, LONG_SIDE = 3200, OLD_LONG_SIDE = 4000;
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private ActivityResultLauncher<PickVisualMediaRequest> picker;
    private PluginCall waiting;

    @Override
    public void load() {
        picker = bridge.registerForActivityResult(new ActivityResultContracts.PickVisualMedia(), this::picked);
    }

    @PluginMethod
    public void pick(PluginCall call) {
        synchronized (this) {
            if (waiting != null) waiting.reject("cancelled", "cancelled"); // a second tap replaces the first
            waiting = call;
        }
        getActivity().runOnUiThread(() -> {
            try {
                picker.launch(new PickVisualMediaRequest.Builder().setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build());
            } catch (RuntimeException e) {
                PluginCall c = take();
                if (c != null) c.reject("unavailable", "unavailable");
            }
        });
    }

    /** Olora's own page in the phone's settings, for someone who said no to the camera and changed their mind. An app that has this method also declares the camera. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null)));
            call.resolve();
        } catch (RuntimeException e) { call.reject("no settings"); }
    }

    private synchronized PluginCall take() { PluginCall c = waiting; waiting = null; return c; }

    private void picked(Uri uri) {
        PluginCall call = take();
        if (call == null) return; // the app was closed in between: nothing is sent
        if (uri == null) { call.reject("cancelled", "cancelled"); return; }
        work.execute(() -> {
            try {
                byte[] data = read(uri);
                boolean smaller = data == null || heavy(data);
                if (smaller) {
                    data = Build.VERSION.SDK_INT >= 28 ? shrink(uri) : shrinkOld(uri); // also photos with more pixels than the server opens
                }
                JSObject r = new JSObject();
                r.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
                r.put("smaller", smaller);
                call.resolve(r);
            } catch (IOException | RuntimeException | OutOfMemoryError e) {
                call.reject("unreadable", "unreadable"); // never the message: it can hold a file name
            }
        });
    }

    /** The file as it is, or null when it is larger than the server accepts. */
    private byte[] read(Uri uri) throws IOException {
        ContentResolver c = getContext().getContentResolver();
        try (InputStream in = c.openInputStream(uri)) {
            if (in == null) throw new IOException("closed");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] part = new byte[65536];
            for (int n; (n = in.read(part)) > 0; ) {
                if (out.size() + n > MAX_BYTES) return null;
                out.write(part, 0, n);
            }
            return out.toByteArray();
        }
    }

    /** More pixels than the server opens. JPEG can be read in strips there; the other kinds need the whole photo in memory. */
    private static boolean heavy(byte[] data) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, o);
        return o.outMimeType != null && (long) o.outWidth * o.outHeight > ("image/jpeg".equals(o.outMimeType) ? 60_000_000L : 16_000_000L);
    }

    /** Android opens it smaller from the start and turns it upright. */
    @RequiresApi(28)
    private byte[] shrink(Uri uri) throws IOException {
        Bitmap b = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContext().getContentResolver(), uri), (d, info, src) -> {
            int w = info.getSize().getWidth(), h = info.getSize().getHeight();
            double k = Math.min(1.0, (double) LONG_SIDE / Math.max(w, h));
            d.setTargetSize(Math.max(1, (int) Math.round(w * k)), Math.max(1, (int) Math.round(h * k)));
            d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
        });
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            b.compress(Bitmap.CompressFormat.JPEG, 92, out);
            return out.toByteArray();
        } finally { b.recycle(); }
    }

    /** Android 7 and 8 have no ImageDecoder. The photo is opened at a half, a quarter and so on, never in full, and turned upright here because the older opener does not do that. */
    private byte[] shrinkOld(Uri uri) throws IOException {
        ContentResolver c = getContext().getContentResolver();
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        try (InputStream in = c.openInputStream(uri)) { BitmapFactory.decodeStream(in, null, o); }
        if (o.outWidth <= 0 || o.outHeight <= 0) throw new IOException("unknown");
        int turn = 0;
        if ("image/jpeg".equals(o.outMimeType)) try (InputStream in = c.openInputStream(uri)) {
            if (in != null) turn = degrees(new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL));
        } catch (IOException e) { turn = 0; } // no such note in the file
        int sample = 1;
        while (Math.max(o.outWidth, o.outHeight) / sample > OLD_LONG_SIDE) sample *= 2;
        for (int tries = 0; ; tries++, sample *= 2) {
            Bitmap b = null;
            try {
                BitmapFactory.Options small = new BitmapFactory.Options();
                small.inSampleSize = sample;
                try (InputStream in = c.openInputStream(uri)) { b = BitmapFactory.decodeStream(in, null, small); }
                if (b == null) throw new IOException("unreadable");
                if (turn != 0) {
                    Matrix m = new Matrix();
                    m.postRotate(turn);
                    Bitmap up = Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, false);
                    if (up != b) { b.recycle(); b = up; }
                }
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                b.compress(Bitmap.CompressFormat.JPEG, 92, out);
                if (out.size() <= MAX_BYTES || tries >= 2) return out.toByteArray();
            } catch (OutOfMemoryError e) {
                if (tries >= 2) throw e; // a phone with little memory gets a smaller copy instead of an error
            } finally { if (b != null) b.recycle(); }
        }
    }

    private static int degrees(int orientation) {
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90: return 90;
            case ExifInterface.ORIENTATION_ROTATE_180: return 180;
            case ExifInterface.ORIENTATION_ROTATE_270: return 270;
            default: return 0;
        }
    }

    @Override
    protected void handleOnDestroy() { work.shutdown(); }
}
