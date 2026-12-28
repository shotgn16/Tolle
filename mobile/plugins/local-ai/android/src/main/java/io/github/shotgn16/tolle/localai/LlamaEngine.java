package io.github.shotgn16.tolle.localai;

import java.nio.charset.StandardCharsets;

/** GGUF models (the kind PocketPal uses), with llama.cpp on the processor. */
final class LlamaEngine implements Engine {

    private static boolean loaded = false;
    private final long handle;
    private boolean closed = false;

    LlamaEngine(String libraryDir, String path, int contextSize, int threads) {
        synchronized (LlamaEngine.class) {
            if (!loaded) {
                System.loadLibrary("tolle_llama");
                Llama.init(Llama.utf8(libraryDir));
                loaded = true;
            }
        }
        handle = Llama.load(Llama.utf8(path), contextSize, threads, 0);
    }

    String info(String key) {
        return Llama.info(handle, key);
    }

    @Override
    public Answer generate(Request r, Listener listener) {
        int[] out = Llama.generate(
            handle, Llama.utf8(r.prompt), r.maxTokens, r.topK, r.topP, r.temperature, r.repeatPenalty, 0,
            (utf8) -> {
                listener.onText(new String(utf8, StandardCharsets.UTF_8), false);
                return true;
            }
        );
        if (out[0] == Llama.PROMPT_TOO_LONG) throw new IllegalStateException("prompt_too_long");
        if (out[0] < 0) throw new IllegalStateException("The model stopped working on this request. Try again, or choose a smaller model.");
        Answer a = new Answer();
        a.reason = out[0] == Llama.STOP ? "stop" : out[0] == Llama.LENGTH ? "length" : "cancelled";
        a.promptTokens = out[1];
        a.tokens = out[3];
        a.promptMs = out[4];
        a.writeMs = out[5];
        return a;
    }

    @Override
    public synchronized void stop() {
        if (!closed) Llama.stop(handle);
    }

    @Override
    public synchronized void close() {
        closed = true;
        Llama.free(handle);
    }

    @Override
    public String backend() {
        return "CPU";
    }

    @Override
    public int contextSize() {
        return Llama.contextSize(handle);
    }
}
