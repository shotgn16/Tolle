// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "TolleLocalAi",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "TolleLocalAi", targets: ["LocalAIPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0"),
        // Google's engine – the one inside AI Edge Gallery. Keep in step with android/build.gradle.
        .package(url: "https://github.com/google-ai-edge/LiteRT-LM", exact: "0.21.0")
    ],
    targets: [
        // llama.cpp, for GGUF models. Keep in step with android/src/main/cpp/CMakeLists.txt.
        .binaryTarget(
            name: "llama",
            url: "https://github.com/ggml-org/llama.cpp/releases/download/b13759/llama-b13759-xcframework.zip",
            checksum: "625531981760ff96f48255fe2d1cddd09fa3e31e7644dd5e45cf78c41cd3d7fd"),
        .target(
            name: "TolleLlama",
            dependencies: ["llama"],
            path: "cpp",
            publicHeadersPath: "include"),
        .target(
            name: "LocalAIPlugin",
            dependencies: [
                "TolleLlama",
                .product(name: "LiteRTLM", package: "LiteRT-LM"),
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/LocalAIPlugin")
    ],
    cxxLanguageStandard: .cxx17
)
