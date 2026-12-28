// A small C interface over llama.cpp, shared by the Android and iPhone apps.
// One model, one conversation at a time – all Tolle needs.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct tolle_llama tolle_llama;

typedef struct {
    int32_t max_tokens;
    int32_t top_k;
    float top_p;
    float temperature;
    float repeat_penalty;
    uint32_t seed;            // 0 = random
} tolle_llama_params;

typedef struct {
    int32_t prompt_tokens;
    int32_t reused_tokens;    // prompt tokens kept from the previous request (faster follow-ups)
    int32_t tokens;
    double prompt_ms;
    double generate_ms;
} tolle_llama_stats;

enum {
    TOLLE_STOP = 0,           // the model finished
    TOLLE_LENGTH = 1,         // reached max_tokens, or the context is full
    TOLLE_CANCELLED = 2,
    TOLLE_ERROR = -1,
    TOLLE_PROMPT_TOO_LONG = -2,
};

// Called with complete UTF-8 text as it is written. Return false to stop.
typedef bool (*tolle_llama_text)(const char * text, int32_t length, void * user);

// backend_dir: folder holding ggml's CPU libraries (Android); NULL elsewhere.
void tolle_llama_init(const char * backend_dir);

// gpu_layers: 0 = CPU only, negative = everything the GPU can take. Returns NULL and fills `error` on failure.
tolle_llama * tolle_llama_load(const char * path, int32_t n_ctx, int32_t n_threads, int32_t gpu_layers, char * error, int32_t error_size);
void tolle_llama_free(tolle_llama * t);

int32_t tolle_llama_n_ctx(const tolle_llama * t);
// key: "template", "bos", "eos", "description". Never NULL; valid until the model is freed.
const char * tolle_llama_info(const tolle_llama * t, const char * key);

// `prompt` is the finished prompt text (the app applies the chat template). Blocks until done.
int32_t tolle_llama_generate(tolle_llama * t, const char * prompt, const tolle_llama_params * params,
                             tolle_llama_text on_text, void * user, tolle_llama_stats * stats);

// Both are safe from any thread while tolle_llama_generate is running.
void tolle_llama_stop(tolle_llama * t);
void tolle_llama_pause(tolle_llama * t, bool paused);   // iPhones forbid GPU work in the background

#ifdef __cplusplus
}
#endif
