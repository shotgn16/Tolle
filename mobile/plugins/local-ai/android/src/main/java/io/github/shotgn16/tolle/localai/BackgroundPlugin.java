package io.github.shotgn16.tolle.localai;

import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Lets downloads and AI tasks carry on while Tolle is minimised. The app side is web/core/background.js. */
@CapacitorPlugin(name = "TolleBackground")
public class BackgroundPlugin extends Plugin {

    private final Handler clock = new Handler(Looper.getMainLooper());

    private boolean away;

    /**
     * Android's web engine slows a page's timers, and can freeze the page, ten seconds after it leaves the screen.
     * While there is work to finish, tell it the page is still showing. Android tells it otherwise now and then, so
     * this repeats. The app itself goes by the "screen" event, see onScreen() in background.js.
     */
    private final Runnable keepAwake = new Runnable() {
        @Override
        public void run() {
            if (!away || !BackgroundService.active()) return;
            getBridge().getWebView().dispatchWindowVisibilityChanged(View.VISIBLE);
            clock.postDelayed(this, 3000);
        }
    };

    private void tellScreen(boolean on) {
        JSObject o = new JSObject();
        o.put("on", on);
        notifyListeners("screen", o);
    }

    @Override
    protected void handleOnStop() {
        away = true;
        tellScreen(false);
        clock.removeCallbacks(keepAwake);
        clock.postDelayed(keepAwake, 300);
    }

    @Override
    protected void handleOnStart() {
        away = false;
        clock.removeCallbacks(keepAwake);
        tellScreen(true);
    }

    @Override
    public void load() {
        if (Build.VERSION.SDK_INT >= 26) {
            // Keep the page's own process alive when it isn't on the screen.
            getActivity().runOnUiThread(() -> getBridge().getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false));
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        String text = call.getString("text", "");
        if (BackgroundService.say(text)) {
            call.resolve();
            return;
        }
        Intent i = new Intent(getContext(), BackgroundService.class).putExtra("text", text);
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
        BackgroundService.end(getContext());
        clock.post(() -> {
            clock.removeCallbacks(keepAwake);
            if (away) getBridge().getWebView().dispatchWindowVisibilityChanged(View.GONE);      // the page can rest now
        });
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
        BackgroundService.end(getContext());
    }
}
