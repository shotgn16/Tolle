#include "tolle_llama.h"

#if __has_include(<llama/llama.h>)
#include <llama/llama.h>          // iOS: llama.framework
#else
#include "ggml-backend.h"
#include "llama.h"
#endif

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

struct tolle_llama {
    llama_model * model = nullptr;
    llama_context * ctx = nullptr;
    const llama_vocab * vocab = nullptr;
    std::vector<llama_token> past;        // what the context currently holds
    std::atomic<bool> stop{false};
    std::atomic<bool> paused{false};
    std::string tmpl, bos, eos, description;
};

namespace {

constexpr int32_t BATCH = 512;

double ms_since(std::chrono::steady_clock::time_point t) {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count();
}

std::string piece(const llama_vocab * vocab, llama_token token) {
    if (token == LLAMA_TOKEN_NULL) return "";
    std::string s(64, '\0');
    int32_t n = llama_token_to_piece(vocab, token, s.data(), (int32_t) s.size(), 0, true);
    if (n < 0) {
        s.resize(-n);
        n = llama_token_to_piece(vocab, token, s.data(), (int32_t) s.size(), 0, true);
    }
    s.resize(std::max(n, 0));
    return s;
}

// How many bytes at the start of `s` are whole UTF-8 characters (a character can span two tokens).
size_t whole_utf8(const std::string & s) {
    size_t i = s.size();
    size_t back = 0;
    while (i > 0 && back < 4) {
        const unsigned char c = (unsigned char) s[i - 1];
        ++back;
        if ((c & 0xC0) == 0x80) { --i; continue; }                              // continuation byte
        const size_t need = c < 0x80 ? 1 : (c & 0xE0) == 0xC0 ? 2 : (c & 0xF0) == 0xE0 ? 3 : (c & 0xF8) == 0xF0 ? 4 : 1;
        return need <= back ? s.size() : i - 1;
    }
    return s.size();
}

// Waits while paused. Returns false when the request was stopped.
bool may_continue(tolle_llama * t) {
    while (t->paused && !t->stop) std::this_thread::sleep_for(std::chrono::milliseconds(50));
    return !t->stop;
}

// Runs tokens through the model; only the last one needs an answer.
int32_t decode(tolle_llama * t, const llama_token * tokens, int32_t n) {
    llama_batch_ext * batch = llama_batch_ext_init(t->ctx);
    llama_batch_ext_clear(batch);
    for (int32_t i = 0; i < n; ++i) {
        const int32_t idx = llama_batch_ext_add_token(batch, 0, tokens[i]);
        const llama_pos pos = (llama_pos) (t->past.size() + i);
        llama_batch_ext_set_pos(batch, idx, &pos);
        if (i == n - 1) llama_batch_ext_set_output_logits(batch, idx, true);
    }
    const int32_t rc = llama_process(t->ctx, LLAMA_PROCESS_TYPE_DECODE, batch);
    llama_batch_ext_free(batch);
    if (rc == 0) t->past.insert(t->past.end(), tokens, tokens + n);
    return rc;
}

void forget(tolle_llama * t) {
    llama_memory_clear(llama_get_memory(t->ctx), true);
    t->past.clear();
}

}  // namespace

void tolle_llama_init(const char * backend_dir) {
    static std::atomic<bool> done{false};
    if (done.exchange(true)) return;
    llama_log_set([](ggml_log_level level, const char * text, void *) {
        if (level >= GGML_LOG_LEVEL_WARN && level != GGML_LOG_LEVEL_CONT) fputs(text, stderr);
    }, nullptr);
#ifdef __ANDROID__
    if (backend_dir && *backend_dir) ggml_backend_load_all_from_path(backend_dir);
#else
    (void) backend_dir;
#endif
    llama_backend_init();
}

tolle_llama * tolle_llama_load(const char * path, int32_t n_ctx, int32_t n_threads, int32_t gpu_layers, char * error, int32_t error_size) {
    auto fail = [&](const char * msg) -> tolle_llama * {
        if (error && error_size > 0) snprintf(error, error_size, "%s", msg);
        return nullptr;
    };
    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = gpu_layers;
    llama_model * model = llama_model_load_from_file(path, mp);
    if (!model) return fail("This model file couldn't be opened. It may be damaged, or a kind this version of Tolle doesn't know yet.");
    if (llama_model_has_encoder(model) || !llama_model_has_decoder(model)) {
        llama_model_free(model);
        return fail("This isn't a chat model, so Tolle can't use it.");
    }

    const int32_t trained = llama_model_n_ctx_train(model);
    llama_context_params cp = llama_context_default_params();
    cp.n_ctx = (uint32_t) (trained > 0 ? std::min(n_ctx, trained) : n_ctx);
    cp.n_batch = BATCH;
    cp.n_ubatch = BATCH;
    cp.n_threads = n_threads;
    cp.n_threads_batch = n_threads;
    llama_context * ctx = llama_init_from_model(model, cp);
    if (!ctx) {
        llama_model_free(model);
        return fail("There isn't enough memory for this model. Close other apps, choose a smaller context size, or use a smaller model.");
    }

    auto * t = new tolle_llama();
    t->model = model;
    t->ctx = ctx;
    t->vocab = llama_model_get_vocab(model);
    if (const char * tmpl = llama_model_chat_template(model, nullptr)) t->tmpl = tmpl;
    t->bos = piece(t->vocab, llama_vocab_bos(t->vocab));
    t->eos = piece(t->vocab, llama_vocab_eos(t->vocab));
    char desc[256] = {0};
    llama_model_desc(model, desc, sizeof(desc));
    t->description = desc;
    return t;
}

void tolle_llama_free(tolle_llama * t) {
    if (!t) return;
    llama_free(t->ctx);
    llama_model_free(t->model);
    delete t;
}

int32_t tolle_llama_n_ctx(const tolle_llama * t) { return (int32_t) llama_n_ctx(t->ctx); }

const char * tolle_llama_info(const tolle_llama * t, const char * key) {
    const std::string k = key;
    if (k == "template") return t->tmpl.c_str();
    if (k == "bos") return t->bos.c_str();
    if (k == "eos") return t->eos.c_str();
    if (k == "description") return t->description.c_str();
    return "";
}

void tolle_llama_stop(tolle_llama * t) { t->stop = true; }
void tolle_llama_pause(tolle_llama * t, bool paused) { t->paused = paused; }

int32_t tolle_llama_generate(tolle_llama * t, const char * prompt, const tolle_llama_params * p,
                             tolle_llama_text on_text, void * user, tolle_llama_stats * stats) {
    t->stop = false;
    tolle_llama_stats st = {};
    const auto finish = [&](int32_t code) { if (stats) *stats = st; return code; };
    const int32_t n_ctx = (int32_t) llama_n_ctx(t->ctx);

    // Text → tokens.
    const int32_t len = (int32_t) strlen(prompt);
    int32_t n = -llama_tokenize(t->vocab, prompt, len, nullptr, 0, true, true);
    if (n <= 0) return finish(TOLLE_ERROR);
    std::vector<llama_token> tokens(n);
    if (llama_tokenize(t->vocab, prompt, len, tokens.data(), n, true, true) < 0) return finish(TOLLE_ERROR);
    // The chat template may already have written the start token.
    const llama_token bos = llama_vocab_bos(t->vocab);
    if (tokens.size() > 1 && tokens[0] == bos && tokens[1] == bos) tokens.erase(tokens.begin());
    n = (int32_t) tokens.size();
    st.prompt_tokens = n;
    if (n > n_ctx - 64) return finish(TOLLE_PROMPT_TOO_LONG);

    // Keep the part of the last request that is the same (a chat only grows at the end).
    size_t same = 0;
    while (same < t->past.size() && same + 1 < tokens.size() && t->past[same] == tokens[same]) ++same;
    if (same < t->past.size()) {
        if (same > 0 && llama_memory_seq_rm(llama_get_memory(t->ctx), 0, (llama_pos) same, -1)) t->past.resize(same);
        else { forget(t); same = 0; }
    }
    st.reused_tokens = (int32_t) same;

    auto t0 = std::chrono::steady_clock::now();
    for (int32_t i = (int32_t) same; i < n; i += BATCH) {
        if (!may_continue(t)) return finish(TOLLE_CANCELLED);
        if (decode(t, tokens.data() + i, std::min(BATCH, n - i)) != 0) { forget(t); return finish(TOLLE_ERROR); }
    }
    st.prompt_ms = ms_since(t0);

    llama_sampler * chain = llama_sampler_chain_init(llama_sampler_chain_default_params());
    if (p->temperature <= 0) {
        llama_sampler_chain_add(chain, llama_sampler_init_greedy());
    } else {
        llama_sampler_chain_add(chain, llama_sampler_init_top_k(p->top_k > 0 ? p->top_k : 40));
        if (p->repeat_penalty > 1.0f) {
            llama_sampler_chain_add(chain, llama_sampler_init_penalties(llama_vocab_n_tokens(t->vocab), 256, p->repeat_penalty, 0.0f, 0.0f));
        }
        llama_sampler_chain_add(chain, llama_sampler_init_top_p(p->top_p > 0 ? p->top_p : 0.95f, 1));
        llama_sampler_chain_add(chain, llama_sampler_init_min_p(0.05f, 1));
        llama_sampler_chain_add(chain, llama_sampler_init_temp(p->temperature));
        llama_sampler_chain_add(chain, llama_sampler_init_dist(p->seed ? p->seed : LLAMA_DEFAULT_SEED));
    }

    t0 = std::chrono::steady_clock::now();
    std::string pending;
    int32_t code = TOLLE_LENGTH;
    const int32_t limit = p->max_tokens > 0 ? p->max_tokens : n_ctx;
    while (st.tokens < limit && (int32_t) t->past.size() < n_ctx) {
        if (!may_continue(t)) { code = TOLLE_CANCELLED; break; }
        const llama_token tok = llama_sampler_sample(chain, t->ctx, -1);
        if (llama_vocab_is_eog(t->vocab, tok)) { code = TOLLE_STOP; break; }
        ++st.tokens;
        pending += piece(t->vocab, tok);
        const size_t whole = whole_utf8(pending);
        if (whole > 0) {
            if (on_text && !on_text(pending.data(), (int32_t) whole, user)) { code = TOLLE_CANCELLED; break; }
            pending.erase(0, whole);
        }
        if (decode(t, &tok, 1) != 0) { forget(t); code = TOLLE_ERROR; break; }
    }
    st.generate_ms = ms_since(t0);
    llama_sampler_free(chain);
    return finish(code);
}
