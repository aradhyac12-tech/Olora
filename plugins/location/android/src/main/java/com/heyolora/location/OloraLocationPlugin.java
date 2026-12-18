package com.heyolora.location;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Declares the location permissions in the manifest so Capacitor's WebView can prompt for navigator.geolocation, and
 * opens this app's page in the phone's settings so a person who said no can change their mind.
 * Pure Java on purpose: @capacitor/geolocation 8.x is Kotlin 2.1 and does not compile with the builder's Kotlin 1.9.
 */
@CapacitorPlugin(name = "OloraLocation")
public class OloraLocationPlugin extends Plugin {

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open settings");
        }
    }
}
