package io.github.shotgn16.tolle.localai;

import com.google.ai.edge.litertlm.Backend;
import com.google.ai.edge.litertlm.Contents;
import com.google.ai.edge.litertlm.Conversation;
import com.google.ai.edge.litertlm.ConversationConfig;
import com.google.ai.edge.litertlm.EngineConfig;
import com.google.ai.edge.litertlm.Message;
import com.google.ai.edge.litertlm.MessageCallback;
import com.google.ai.edge.litertlm.RepetitionPenaltyConfig;
import com.google.ai.edge.litertlm.SamplerConfig;
import com.google.ai.edge.litertlm.ThinkingConfig;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import org.json.JSONObject;

/** Google AI Edge models (.litertlm), with the same engine as the AI Edge Gallery app. */
final class LiteRtEngine implements Engine {

    private final com.google.ai.edge.litertlm.Engine engine;
    private final String backend;
    private final int contextSize;
    private volatile Conversation current;
    private volatile boolean stopped;

    /** accelerator: auto | gpu | cpu. "auto" tries the graphics chip, then falls back to the processor. */
    LiteRtEngine(String path, String cacheDir, int contextSize, int threads, String accelerator) {
        com.google.ai.edge.litertlm.Engine ready = null;
        String used = "CPU";
        RuntimeException error = null;
        if (!"cpu".equals(accelerator)) {
            try {
                ready = start(path, cacheDir, new Backend.GPU(), contextSize);
                used = "GPU";
            } catch (RuntimeException e) {
                error = e;
            }
        }
        if (ready == null && !"gpu".equals(accelerator)) {
            try {
                ready = start(path, cacheDir, new Backend.CPU(threads, null), contextSize);
            } catch (RuntimeException e) {
                // Some models are built for one fixed context size: let the model choose.
                ready = start(path, cacheDir, new Backend.CPU(threads, null), null);
            }
        }
        if (ready == null) throw error;
        engine = ready;
        backend = used;
        this.contextSize = contextSize;
    }

    private static com.google.ai.edge.litertlm.Engine start(String path, String cacheDir, Backend backend, Integer contextSize) {
        com.google.ai.edge.litertlm.Engine e = new com.google.ai.edge.litertlm.Engine(
            new EngineConfig(path, backend, null, null, contextSize, null, cacheDir)
        );
        e.initialize();
        return e;
    }

    @Override
    public Answer generate(Request r, Listener listener) throws Exception {
        stopped = false;
        StringBuilder system = new StringBuilder();
        List<Message> earlier = new ArrayList<>();
        String last = "";
        for (int i = 0; i < r.messages.length(); i++) {
            JSONObject m = r.messages.getJSONObject(i);
            String role = m.getString("role");
            String content = m.getString("content");
            if ("system".equals(role)) system.append(system.length() > 0 ? "\n\n" : "").append(content);
            else if (i == r.messages.length() - 1) last = content;
            else earlier.add("assistant".equals(role) ? Message.Companion.model(content) : Message.Companion.user(content));
        }
        ConversationConfig config = new ConversationConfig(
            system.length() > 0 ? Contents.Companion.of(system.toString()) : null,
            earlier,
            Collections.emptyList(),
            new SamplerConfig(r.topK, r.topP, r.temperature, (int) (System.nanoTime() & 0x7fffffff))
        );

        final Answer answer = new Answer();
        final Throwable[] failure = new Throwable[1];
        final CountDownLatch done = new CountDownLatch(1);
        final long started = System.currentTimeMillis();
        final long[] first = new long[1];
        Conversation conversation = engine.createConversation(config);
        current = conversation;
        try {
            conversation.sendMessageStream(
                Message.Companion.user(last),
                new MessageCallback() {
                    @Override
                    public void onMessage(Message message) {
                        if (message.getFinishReason() != null) answer.reason = message.getFinishReason();
                        String text = message.getContents().toString();
                        StringBuilder thought = new StringBuilder();
                        for (Map.Entry<String, String> c : message.getChannels().entrySet()) thought.append(c.getValue());
                        if (text.isEmpty() && thought.length() == 0) return;
                        if (first[0] == 0) first[0] = System.currentTimeMillis();
                        answer.tokens++;    // one piece of text per token
                        if (thought.length() > 0) listener.onText(thought.toString(), true);
                        if (!text.isEmpty()) listener.onText(text, false);
                    }

                    @Override
                    public void onDone() {
                        done.countDown();
                    }

                    @Override
                    public void onError(Throwable throwable) {
                        failure[0] = throwable;
                        done.countDown();
                    }
                },
                Collections.<String, Object>emptyMap(),
                new RepetitionPenaltyConfig(Math.max(1f, r.repeatPenalty)),
                null,
                null,
                r.maxTokens,
                new ThinkingConfig(r.thinking)
            );
            done.await();
        } finally {
            current = null;
            conversation.close();
        }
        if (failure[0] != null && !stopped) {
            String why = String.valueOf(failure[0].getMessage());
            if (why.toLowerCase().contains("too long") || why.toLowerCase().contains("exceed")) throw new IllegalStateException("prompt_too_long");
            throw new IllegalStateException(why);
        }
        // The engine reports "stop" for reaching maxTokens too, so count.
        boolean full = answer.tokens >= r.maxTokens - 1 || "max_tokens".equals(answer.reason);
        answer.reason = stopped ? "cancelled" : full ? "length" : "stop";
        long now = System.currentTimeMillis();
        answer.promptMs = first[0] == 0 ? now - started : first[0] - started;
        answer.writeMs = first[0] == 0 ? 0 : now - first[0];
        return answer;
    }

    @Override
    public void stop() {
        stopped = true;
        Conversation c = current;
        if (c != null) {
            try {
                c.cancelProcess();
            } catch (RuntimeException ignored) {
                // it finished in the meantime
            }
        }
    }

    @Override
    public void close() {
        engine.close();
    }

    @Override
    public String backend() {
        return backend;
    }

    @Override
    public int contextSize() {
        return contextSize;
    }
}
