cmake_minimum_required(VERSION 3.22)
project(tolle_llama C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# The same llama.cpp version as the iPhone app (see Package.swift).
set(LLAMA_CPP_TAG b13759)
set(LLAMA_CPP_COMMIT fb64e154a6a6a0615c3520a5c24559a80794fd2d)

if(ANDROID_ABI STREQUAL "arm64-v8a" OR ANDROID_ABI STREQUAL "x86_64")
    set(BUILD_SHARED_LIBS ON CACHE BOOL "" FORCE)
    foreach(off LLAMA_BUILD_COMMON LLAMA_BUILD_TESTS LLAMA_BUILD_TOOLS LLAMA_BUILD_EXAMPLES LLAMA_BUILD_SERVER LLAMA_BUILD_APP
                GGML_NATIVE GGML_OPENMP GGML_LLAMAFILE)
        set(${off} OFF CACHE BOOL "" FORCE)
    endforeach()
    # One library per processor generation; ggml picks the fastest one the phone supports.
    set(GGML_BACKEND_DL ON CACHE BOOL "" FORCE)
    set(GGML_CPU_ALL_VARIANTS ON CACHE BOOL "" FORCE)

    include(FetchContent)
    FetchContent_Declare(llama_cpp GIT_REPOSITORY https://github.com/ggml-org/llama.cpp.git
        GIT_TAG ${LLAMA_CPP_COMMIT} GIT_PROGRESS ON)
    FetchContent_MakeAvailable(llama_cpp)

    add_library(tolle_llama SHARED jni.cpp ../../../../cpp/tolle_llama.cpp)
    target_link_libraries(tolle_llama llama ggml ggml-base log)
else()
    # 32-bit phones can't hold these models, but Tolle itself should still install on them.
    add_library(tolle_llama SHARED unsupported.cpp)
endif()
target_include_directories(tolle_llama PRIVATE ../../../../cpp/include)
target_link_options(tolle_llama PRIVATE -Wl,-z,max-page-size=16384)
