package com.heyolora.touch;

import android.os.Build;
import android.view.HapticFeedbackConstants;
import android.view.View;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Plays Android's own haptic effects. The phone maker tunes these for the motor in each device, so they feel crisp
 * where a timed vibration buzzes. performHapticFeedback needs no permission and follows the person's system setting.
 */
@CapacitorPlugin(name = "OloraTouch")
public class OloraTouchPlugin extends Plugin {

    @PluginMethod
    public void play(PluginCall call) {
        final String kind = call.getString("kind", "tick");
        final View view = getBridge().getWebView();
        view.post(() -> {
            JSObject result = new JSObject();
            result.put("played", view.performHapticFeedback(effect(kind)));
            call.resolve(result);
        });
    }

    /** Each kind has the newest suitable effect, and an older one that every supported phone has. */
    private static int effect(String kind) {
        switch (kind) {
            case "detent": // many in a row while the orb turns: the lightest there is
                if (Build.VERSION.SDK_INT >= 34) return HapticFeedbackConstants.SEGMENT_FREQUENT_TICK;
                return HapticFeedbackConstants.CLOCK_TICK;
            case "grab": // a finger takes hold of something that moves
                if (Build.VERSION.SDK_INT >= 30) return HapticFeedbackConstants.GESTURE_START;
                return HapticFeedbackConstants.CLOCK_TICK;
            case "threshold": // pulled far enough: letting go now will do it
                if (Build.VERSION.SDK_INT >= 34) return HapticFeedbackConstants.GESTURE_THRESHOLD_ACTIVATE;
                return HapticFeedbackConstants.CONTEXT_CLICK;
            case "thresholdOff": // and back again
                if (Build.VERSION.SDK_INT >= 34) return HapticFeedbackConstants.GESTURE_THRESHOLD_DEACTIVATE;
                return HapticFeedbackConstants.CLOCK_TICK;
            case "select":
                if (Build.VERSION.SDK_INT >= 34) return HapticFeedbackConstants.SEGMENT_TICK;
                return HapticFeedbackConstants.CONTEXT_CLICK;
            case "toggleOn":
                if (Build.VERSION.SDK_INT >= 34) return HapticFeedbackConstants.TOGGLE_ON;
                return HapticFeedbackConstants.CONTEXT_CLICK;
            case "toggleOff":
                if (Build.VERSION.SDK_INT >= 34) return HapticFeedbackConstants.TOGGLE_OFF;
                return HapticFeedbackConstants.CLOCK_TICK;
            case "impact":
                return HapticFeedbackConstants.VIRTUAL_KEY;
            case "success":
                if (Build.VERSION.SDK_INT >= 30) return HapticFeedbackConstants.CONFIRM;
                return HapticFeedbackConstants.CONTEXT_CLICK;
            case "warning":
                if (Build.VERSION.SDK_INT >= 30) return HapticFeedbackConstants.REJECT;
                return HapticFeedbackConstants.LONG_PRESS;
            default:
                return HapticFeedbackConstants.CLOCK_TICK;
        }
    }
}
