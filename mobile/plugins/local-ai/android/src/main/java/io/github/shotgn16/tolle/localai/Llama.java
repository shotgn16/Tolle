package io.github.shotgn16.tolle.localai;

import java.nio.charset.StandardCharsets;

/** llama.cpp, for GGUF models. Calls block, so use them from a worker thread. */
final class Llama {

    interface Listener {
        /** Text as it is written (UTF-8). Return false to stop. */
        boolean onText(byte[] utf8);
    }

    static final int STOP = 0;
    static final int LENGTH = 1;
    static final int CANCELLED = 2;
    static final int PROMPT_TOO_LONG = -2;

    private Llama() {}

    static byte[] utf8(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    static String info(long handle, String key) {
        return new String(info(handle, utf8(key)), StandardCharsets.UTF_8);
    }

    static native void init(byte[] backendDir);

    static native long load(byte[] path, int contextSize, int threads, int gpuLayers);

    static native void free(long handle);

    static native int contextSize(long handle);

    static native void stop(long handle);

    private static native byte[] info(long handle, byte[] key);

    /** Returns {code, prompt tokens, reused tokens, tokens written, prompt ms, writing ms}. */
    static native int[] generate(
        long handle,
        byte[] prompt,
        int maxTokens,
        int topK,
        float topP,
        float temperature,
        float repeatPenalty,
        int seed,
        Listener listener
    );
}
