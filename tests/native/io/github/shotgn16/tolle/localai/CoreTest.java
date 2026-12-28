package io.github.shotgn16.tolle.localai;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/** Runs the same Java bridge and C++ core as the Android app, on this computer. See tests/native/run.sh. */
public final class CoreTest {

    static int failures = 0;

    static void ok(boolean good, String what) {
        System.out.println((good ? "  ✓ " : "  ✗ ") + what);
        if (!good) failures++;
    }

    static boolean valid(byte[] utf8) {
        try {
            StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(utf8));
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public static void main(String[] args) throws Exception {
        System.load(args[0]);
        Llama.init(Llama.utf8(""));
        try {
            Llama.load(Llama.utf8(args[2]), 512, 2, 0);
            ok(false, "a damaged file is refused");
        } catch (IllegalStateException e) {
            ok(e.getMessage().contains("couldn't be opened"), "a damaged file is refused: " + e.getMessage());
        }
        long h = Llama.load(Llama.utf8(args[1]), 512, 2, 0);
        ok(Llama.contextSize(h) == 512, "loads with the context size asked for");
        ok(Llama.info(h, "template").contains("im_start"), "reads the chat template");

        String prompt = "<|im_start|>user\nWhat does John 3:16 say? 🙏 Ἐν ἀρχῇ ἦν ὁ λόγος<|im_end|>\n<|im_start|>assistant\n";
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        boolean[] whole = { true };
        int[] a = Llama.generate(h, Llama.utf8(prompt), 60, 40, 0.95f, 0.8f, 1.1f, 7, (b) -> {
            whole[0] &= valid(b);
            all.write(b, 0, b.length);
            return true;
        });
        ok(a[0] == Llama.LENGTH && a[3] == 60, "stops at the length asked for (" + a[3] + " tokens)");
        ok(all.size() > 0, "text arrives while it writes (" + all.size() + " bytes)");
        // Random weights can pick stray half-characters; ordinary text must always arrive whole.
        System.out.println("    pieces were valid UTF-8: " + whole[0]);

        int[] b = Llama.generate(h, Llama.utf8(prompt + "Amen<|im_end|>\n<|im_start|>user\nThanks"), 5, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> true);
        ok(b[2] >= a[1] - 2, "a follow-up reuses the earlier conversation (" + b[2] + " of " + b[1] + " tokens)");
        int[] b2 = Llama.generate(h, Llama.utf8("A completely different question"), 5, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> true);
        ok(b2[2] <= 1 && b2[3] == 5, "a new conversation starts clean");

        StringBuilder one = new StringBuilder();
        StringBuilder two = new StringBuilder();
        Llama.generate(h, Llama.utf8(prompt), 20, 1, 1f, 0f, 1f, 0, (x) -> { one.append(new String(x, StandardCharsets.UTF_8)); return true; });
        Llama.generate(h, Llama.utf8(prompt), 20, 1, 1f, 0f, 1f, 0, (x) -> { two.append(new String(x, StandardCharsets.UTF_8)); return true; });
        ok(one.length() > 0 && one.toString().equals(two.toString()), "reusing the conversation doesn't change the answer");

        int[] c = Llama.generate(h, Llama.utf8("word ".repeat(2000)), 5, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> true);
        ok(c[0] == Llama.PROMPT_TOO_LONG, "a request that is too long is reported, not cut");
        int[] d = Llama.generate(h, Llama.utf8("word ".repeat(400)), 4000, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> true);
        ok(d[0] == Llama.LENGTH && d[1] + d[3] <= 513, "stops cleanly when the context is full (" + d[1] + " + " + d[3] + ")");
        int[] e = Llama.generate(h, Llama.utf8(prompt), 400, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> false);
        ok(e[0] == Llama.CANCELLED && e[3] <= 4, "stops when the screen asks it to");
        Thread t = new Thread(() -> { try { Thread.sleep(60); } catch (InterruptedException i) { /* */ } Llama.stop(h); });
        t.start();
        int[] f = Llama.generate(h, Llama.utf8(prompt), 100000, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> { try { Thread.sleep(5); } catch (InterruptedException i) { /* */ } return true; });
        t.join();
        ok(f[0] == Llama.CANCELLED, "stops from another thread");
        int[] g = Llama.generate(h, Llama.utf8(prompt), 5, 40, 0.95f, 0.8f, 1.1f, 7, (x) -> true);
        ok(g[3] == 5, "works again after being stopped");
        Llama.free(h);
        System.out.println(failures == 0 ? "All native checks passed" : failures + " check(s) failed");
        System.exit(failures == 0 ? 0 : 1);
    }
}
