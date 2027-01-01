package io.github.shotgn16.tolle.localai;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.RandomAccessFile;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Download, keep and run AI models on this phone. The app side is web/core/local-models.js. */
@CapacitorPlugin(name = "LocalAI")
public class LocalAIPlugin extends Plugin {

    private ModelStore store;
    private SharedPreferences prefs;
    private final ExecutorService ai = Executors.newSingleThreadExecutor();      // one model, one request at a time
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private volatile Engine engine;
    private volatile String loaded = "";
    private volatile String loadedId = "";
    private final Handler clock = new Handler(Looper.getMainLooper());
    private volatile boolean away;
    private volatile boolean busy;
    private volatile long lastUsed;

    /**
     * A model takes gigabytes of memory. Android closes the apps that use the most when you leave them, and Tolle then has
     * to start all over when you come back. So let go of the model when you leave, unless it is writing: it's loaded
     * again for the next answer. This can't wait long, because Android freezes an app some ten seconds after you leave it.
     */
    private final Runnable letGo = new Runnable() {
        @Override
        public void run() {
            if (!away || engine == null) return;
            if (!busy && SystemClock.elapsedRealtime() - lastUsed >= IDLE) {
                ai.execute(() -> {
                    if (away && SystemClock.elapsedRealtime() - lastUsed >= IDLE) unloadNow();
                });
            } else {
                clock.postDelayed(this, IDLE);
            }
        }
    };

    private static final long IDLE = 5000;

    @Override
    protected void handleOnStop() {
        away = true;
        clock.removeCallbacks(letGo);
        clock.postDelayed(letGo, IDLE);
    }

    @Override
    protected void handleOnStart() {
        away = false;
        clock.removeCallbacks(letGo);
    }

    @Override
    public void load() {
        store = new ModelStore(getContext());
        prefs = getContext().getSharedPreferences("tolle_local_ai", Context.MODE_PRIVATE);   // never backed up, see data_extraction_rules.xml
    }

    private static boolean is64Bit() {
        return android.os.Process.is64Bit();
    }

    // ------------------------------------------------------------ about this phone

    @PluginMethod
    public void info(PluginCall call) {
        ActivityManager am = (ActivityManager) getContext().getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mem = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mem);
        call.resolve(new JSObject()
            .put("platform", "android")
            .put("memory", Build.VERSION.SDK_INT >= 34 ? mem.advertisedMem : mem.totalMem)
            .put("free", store.freeSpace())
            .put("gguf", is64Bit())
            .put("litertlm", is64Bit() && Build.VERSION.SDK_INT >= 26)
            .put("threads", threads())
            .put("token", !prefs.getString("token", "").isEmpty()));
    }

    /** The number of fast processor cores: using the slow ones too makes answers slower, not faster. */
    private static int threads() {
        int cores = Runtime.getRuntime().availableProcessors();
        long[] speed = new long[cores];
        long slowest = Long.MAX_VALUE;
        for (int i = 0; i < cores; i++) {
            try (RandomAccessFile f = new RandomAccessFile("/sys/devices/system/cpu/cpu" + i + "/cpufreq/cpuinfo_max_freq", "r")) {
                speed[i] = Long.parseLong(f.readLine().trim());
                slowest = Math.min(slowest, speed[i]);
            } catch (Exception e) {
                return Math.max(2, Math.min(6, cores / 2));
            }
        }
        int fast = 0;
        for (long s : speed) if (s > slowest) fast++;
        return fast == 0 ? Math.max(2, Math.min(6, cores)) : Math.max(2, Math.min(6, fast));
    }

    @PluginMethod
    public void setToken(PluginCall call) {
        prefs.edit().putString("token", call.getString("token", "").trim()).apply();
        call.resolve();
    }

    // ------------------------------------------------------------ models on this phone

    @PluginMethod
    public void list(PluginCall call) {
        files.execute(() -> {
            JSArray out = new JSArray();
            for (JSONObject m : store.list()) out.put(m);
            call.resolve(new JSObject().put("models", out).put("free", store.freeSpace()));
        });
    }

    @PluginMethod
    public void download(PluginCall call) {
        files.execute(() -> {
            try {
                JSONObject m = new JSONObject(call.getObject("model").toString());
                store.download(m, prefs.getString("token", ""), call.getBoolean("wifiOnly", true));
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        Engine e = engine;
        if (e != null && loadedId.equals(id)) e.stop();
        ai.execute(() -> {
            try {
                if (loadedId.equals(id)) unloadNow();
                store.remove(id);
                call.resolve();
            } catch (Exception ex) {
                call.reject(ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void importModel(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        startActivityForResult(call, i, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
        if (uri == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        files.execute(() -> {
            try {
                String name = "";
                long size = 0;
                try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
                    if (c != null && c.moveToFirst()) {
                        int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        int s = c.getColumnIndex(OpenableColumns.SIZE);
                        if (n >= 0) name = c.getString(n);
                        if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
                    }
                }
                String id = name.replaceAll("[^A-Za-z0-9._-]+", "-").replaceAll("^[^A-Za-z0-9]+", "").replaceAll("(?i)\\.gguf$", ".gguf").replaceAll("(?i)\\.litertlm$", ".litertlm");
                store.importFile(uri, id, name.replaceAll("(?i)\\.(gguf|litertlm)$", ""), size);
                call.resolve(new JSObject().put("id", id));
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    // ------------------------------------------------------------ run a model

    @PluginMethod
    public void loadModel(PluginCall call) {
        ai.execute(() -> {
            lastUsed = SystemClock.elapsedRealtime();
            String id = call.getString("id", "");
            int context = call.getInt("contextSize", 4096);
            int threads = call.getInt("threads", 0) > 0 ? call.getInt("threads", 0) : threads();
            String accelerator = call.getString("accelerator", "auto");
            String key = id + "|" + context + "|" + threads + "|" + accelerator;
            try {
                if (!key.equals(loaded) || engine == null) {
                    unloadNow();
                    if (!store.ready(id)) throw new IllegalStateException("This model isn't on this device. Open Settings → AI → AI models to download it.");
                    File f = store.file(id);
                    if (id.endsWith(".gguf")) {
                        engine = new LlamaEngine(getContext().getApplicationInfo().nativeLibraryDir, f.getPath(), context, threads);
                    } else {
                        File cache = new File(getContext().getCacheDir(), "litertlm");
                        cache.mkdirs();
                        engine = new LiteRtEngine(f.getPath(), cache.getPath(), context, threads, accelerator);
                    }
                    loaded = key;
                    loadedId = id;
                }
                JSObject out = new JSObject().put("backend", engine.backend()).put("contextSize", engine.contextSize());
                if (engine instanceof LlamaEngine) {
                    for (String k : new String[] { "template", "bos", "eos", "description" }) out.put(k, ((LlamaEngine) engine).info(k));
                }
                lastUsed = SystemClock.elapsedRealtime();
                if (away) {                      // started for a task while Tolle is minimised
                    clock.removeCallbacks(letGo);
                    clock.postDelayed(letGo, IDLE);
                }
                call.resolve(out);
            } catch (Exception | LinkageError e) {
                engine = null;
                loaded = "";
                loadedId = "";
                call.reject(e.getMessage() == null ? "This model couldn't be started." : e.getMessage());
            }
        });
    }

    @PluginMethod
    public void generate(PluginCall call) {
        ai.execute(() -> {
            Engine e = engine;
            if (e == null) {
                call.reject("No model is loaded.");
                return;
            }
            busy = true;
            keepAwake(true);
            try {
                Engine.Request r = new Engine.Request();
                r.prompt = call.getString("prompt", "");
                r.messages = call.getArray("messages", new JSArray());
                r.thinking = call.getBoolean("thinking", false);
                r.maxTokens = call.getInt("maxTokens", 1024);
                r.topK = call.getInt("topK", 40);
                r.topP = call.getFloat("topP", 0.95f);
                r.temperature = call.getFloat("temperature", 0.6f);
                r.repeatPenalty = call.getFloat("repeatPenalty", 1.1f);
                Writer w = new Writer(call.getInt("request", 0));
                Engine.Answer a = e.generate(r, w);
                w.flush();
                call.resolve(new JSObject()
                    .put("text", w.text.toString()).put("thinking", w.thinking.toString()).put("reason", a.reason)
                    .put("tokens", a.tokens).put("promptTokens", a.promptTokens).put("promptMs", a.promptMs).put("writeMs", a.writeMs));
            } catch (Exception | LinkageError ex) {
                call.reject(ex.getMessage() == null ? "The model stopped unexpectedly." : ex.getMessage());
            } finally {
                keepAwake(false);
                busy = false;
                lastUsed = SystemClock.elapsedRealtime();
            }
        });
    }

    /** Collects the answer and sends it to the screen a few times a second (not per word, which is slow). */
    private final class Writer implements Engine.Listener {

        final StringBuilder text = new StringBuilder();
        final StringBuilder thinking = new StringBuilder();
        private final int request;
        private int sentText = 0;
        private int sentThinking = 0;
        private long last = 0;

        Writer(int request) {
            this.request = request;
        }

        @Override
        public synchronized void onText(String s, boolean thought) {
            (thought ? thinking : text).append(s);
            if (System.currentTimeMillis() - last > 150) flush();
        }

        synchronized void flush() {
            last = System.currentTimeMillis();
            notifyListeners("text", new JSObject().put("request", request)
                .put("text", text.substring(sentText)).put("thinking", thinking.substring(sentThinking)));
            sentText = text.length();
            sentThinking = thinking.length();
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Engine e = engine;
        if (e != null) e.stop();
        call.resolve();
    }

    @PluginMethod
    public void unload(PluginCall call) {
        ai.execute(() -> {
            unloadNow();
            call.resolve();
        });
    }

    private void unloadNow() {
        Engine e = engine;
        engine = null;
        loaded = "";
        loadedId = "";
        if (e != null) e.close();
    }

    private void keepAwake(boolean on) {
        Activity a = getActivity();
        if (a == null) return;
        a.runOnUiThread(() -> {
            if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
    }

    @Override
    protected void handleOnDestroy() {
        clock.removeCallbacksAndMessages(null);
        Engine e = engine;
        if (e != null) e.stop();
        ai.execute(this::unloadNow);
    }
}
