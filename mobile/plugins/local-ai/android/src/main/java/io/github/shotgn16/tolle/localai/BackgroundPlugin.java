package io.github.shotgn16.tolle.localai;

import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets downloads and AI tasks carry on while Tolle is minimised. The app side is web/core/background.js. */
@CapacitorPlugin(name = "TolleBackground")
public class BackgroundPlugin extends Plugin {

    private final Handler clock = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        if (Build.VERSION.SDK_INT >= 26) {
            // Keep the page's own process alive when it isn't on the screen.
            getActivity().runOnUiThread(() -> getBridge().getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false));
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        Intent i = new Intent(getContext(), BackgroundService.class).putExtra("text", call.getString("text", ""));
        try {
            ContextCompat.startForegroundService(getContext(), i);
            call.resolve();
        } catch (RuntimeException e) {
            // Android 12 and later refuse this unless Tolle is on the screen.
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), BackgroundService.class));
        call.resolve();
    }

    /** A web page's own timers are slowed down in the background; this one isn't. */
    @PluginMethod
    public void sleep(PluginCall call) {
        clock.postDelayed(call::resolve, Math.max(0, call.getInt("ms", 0)));
    }

    @Override
    protected void handleOnDestroy() {
        clock.removeCallbacksAndMessages(null);
        getContext().stopService(new Intent(getContext(), BackgroundService.class));
    }
}
