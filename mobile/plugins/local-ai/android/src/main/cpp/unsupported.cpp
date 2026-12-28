// Built for 32-bit phones only, so the app installs there. LocalAIPlugin never loads it.
extern "C" int tolle_llama_supported() { return 0; }
