// Java ↔ tolle_llama. Text crosses as UTF-8 bytes: JNI's own string type can't hold emoji.
#include <jni.h>
#include <string>
#include "tolle_llama.h"

#define FN(name) Java_io_github_shotgn16_tolle_localai_Llama_##name

static std::string text(JNIEnv * env, jbyteArray a) {
    const jsize n = env->GetArrayLength(a);
    std::string s(n, '\0');
    env->GetByteArrayRegion(a, 0, n, reinterpret_cast<jbyte *>(&s[0]));
    return s;
}
static jbyteArray bytes(JNIEnv * env, const char * s, jsize n) {
    jbyteArray a = env->NewByteArray(n);
    if (a) env->SetByteArrayRegion(a, 0, n, reinterpret_cast<const jbyte *>(s));
    return a;
}

struct Sink { JNIEnv * env; jobject listener; jmethodID method; };

extern "C" {

JNIEXPORT void JNICALL FN(init)(JNIEnv * env, jclass, jbyteArray dir) { tolle_llama_init(text(env, dir).c_str()); }

JNIEXPORT jlong JNICALL FN(load)(JNIEnv * env, jclass, jbyteArray path, jint ctx, jint threads, jint gpu) {
    char error[256] = {0};
    tolle_llama * t = tolle_llama_load(text(env, path).c_str(), ctx, threads, gpu, error, sizeof(error));
    if (!t) env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), error);
    return reinterpret_cast<jlong>(t);
}

JNIEXPORT void JNICALL FN(free)(JNIEnv *, jclass, jlong h) { tolle_llama_free(reinterpret_cast<tolle_llama *>(h)); }
JNIEXPORT jint JNICALL FN(contextSize)(JNIEnv *, jclass, jlong h) { return tolle_llama_n_ctx(reinterpret_cast<tolle_llama *>(h)); }
JNIEXPORT void JNICALL FN(stop)(JNIEnv *, jclass, jlong h) { tolle_llama_stop(reinterpret_cast<tolle_llama *>(h)); }

JNIEXPORT jbyteArray JNICALL FN(info)(JNIEnv * env, jclass, jlong h, jbyteArray key) {
    const std::string s = tolle_llama_info(reinterpret_cast<tolle_llama *>(h), text(env, key).c_str());
    return bytes(env, s.data(), (jsize) s.size());
}

// Returns {result code, prompt tokens, reused tokens, tokens written, prompt ms, writing ms}.
JNIEXPORT jintArray JNICALL FN(generate)(JNIEnv * env, jclass, jlong h, jbyteArray prompt, jint max_tokens, jint top_k,
                                         jfloat top_p, jfloat temperature, jfloat penalty, jint seed, jobject listener) {
    Sink sink{env, listener, env->GetMethodID(env->GetObjectClass(listener), "onText", "([B)Z")};
    tolle_llama_params p{max_tokens, top_k, top_p, temperature, penalty, (uint32_t) seed};
    tolle_llama_stats st{};
    const int32_t code = tolle_llama_generate(reinterpret_cast<tolle_llama *>(h), text(env, prompt).c_str(), &p,
        [](const char * s, int32_t n, void * user) -> bool {
            auto * k = static_cast<Sink *>(user);
            jbyteArray a = bytes(k->env, s, n);
            if (!a) return false;
            const bool more = k->env->CallBooleanMethod(k->listener, k->method, a);
            k->env->DeleteLocalRef(a);
            return more && !k->env->ExceptionCheck();
        }, &sink, &st);
    if (env->ExceptionCheck()) return nullptr;
    const jint out[6] = {code, st.prompt_tokens, st.reused_tokens, st.tokens, (jint) st.prompt_ms, (jint) st.generate_ms};
    jintArray a = env->NewIntArray(6);
    if (a) env->SetIntArrayRegion(a, 0, 6, out);
    return a;
}

}  // extern "C"
