package com.heyolora.notify;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Shows a phone notification for an update the app has already fetched from Olora, and tells the web code whether this APK
 * carries the Firebase config that phone push (FCM, via @capacitor/push-notifications) needs. Java only, no extra libraries.
 */
@CapacitorPlugin(name = "OloraNotify", permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notifications") })
public class OloraNotifyPlugin extends Plugin {
    private static final String CHANNEL = "olora_updates";

    private boolean allowed() {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) return false;
        return NotificationManagerCompat.from(getContext()).areNotificationsEnabled();
    }

    private JSObject status() { JSObject r = new JSObject(); r.put("notifications", allowed() ? "granted" : stateName()); return r; }

    private String stateName() {
        if (Build.VERSION.SDK_INT >= 33) return getPermissionState("notifications") == PermissionState.DENIED ? "denied" : "prompt";
        return "denied"; // below Android 13 the only switch is the person's notification setting
    }

    @PluginMethod
    public void check(PluginCall call) { call.resolve(status()); }

    @PluginMethod
    public void request(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) requestPermissionForAlias("notifications", call, "afterAsk");
        else call.resolve(status());
    }

    @PermissionCallback
    private void afterAsk(PluginCall call) { call.resolve(status()); }

    @PluginMethod
    public void show(PluginCall call) {
        if (!allowed()) { call.reject("denied"); return; }
        Context c = getContext();
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Introduction updates", NotificationManager.IMPORTANCE_DEFAULT);
            c.getSystemService(NotificationManager.class).createNotificationChannel(ch);
        }
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent pi = PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        int icon = c.getApplicationInfo().icon;
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CHANNEL).setSmallIcon(icon).setContentTitle(call.getString("title", "Olora"))
            .setContentText(call.getString("body", "")).setAutoCancel(true).setContentIntent(pi).setPriority(NotificationCompat.PRIORITY_DEFAULT);
        try { NotificationManagerCompat.from(c).notify(call.getInt("id", 1), b.build()); call.resolve(); } catch (SecurityException e) { call.reject("denied"); }
    }

    /** Whether this APK was built with google-services.json. Phone push (FCM) must not register without it: Firebase would crash the app natively. */
    @PluginMethod
    public void firebase(PluginCall call) {
        Context c = getContext();
        boolean ready = c.getResources().getIdentifier("google_app_id", "string", c.getPackageName()) != 0;
        JSObject r = new JSObject(); r.put("ready", ready); call.resolve(r);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getContext().getPackageName()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
