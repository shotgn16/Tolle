package io.github.shotgn16.tolle.localai;

import org.json.JSONArray;

/** A loaded model. Calls block, so they are made from LocalAIPlugin's worker thread. */
interface Engine {

    final class Request {
        String prompt;          // finished prompt text (GGUF models)
        JSONArray messages;     // [{role, content}] (LiteRT-LM applies the model's own template)
        boolean thinking;
        int maxTokens;
        int topK;
        float topP;
        float temperature;
        float repeatPenalty;
    }

    final class Answer {
        String reason;          // stop | length | cancelled
        int tokens;
        int promptTokens;
        long promptMs;
        long writeMs;
    }

    interface Listener {
        void onText(String text, boolean thinking);
    }

    Answer generate(Request request, Listener listener) throws Exception;

    /** Safe to call from another thread while generate is running. */
    void stop();

    void close();

    /** Shown to the user: "GPU" or "CPU". */
    String backend();

    int contextSize();
}
