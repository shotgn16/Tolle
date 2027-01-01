#!/usr/bin/env bash
# What .github/workflows/android-emulator.yaml runs once the emulator is up:  emulator.sh app | minimised | startup
set -e
APP=io.github.shotgn16.tolle
log() { adb logcat -d | grep -iE "tolle|freez|llama|ggml|litert|AndroidRuntime|Capacitor|ForegroundService" | tail -150; exit 1; }

NEW=mobile/android/app/build/outputs/apk/debug/app-debug.apk
if [ "$1" = startup ]; then adb install earlier.apk; else adb install $NEW; fi
adb logcat -c
adb shell dumpsys package com.google.android.webview | grep versionName || true
adb shell am start -n $APP/.MainActivity
sleep 15      # attaching to the page while it is still starting can hang
if [ "$1" = minimised ]; then
  timeout 700 node tests/device/minimised.mjs 240 || log
  exit 0
fi
if [ "$1" = startup ]; then
  timeout 1200 node tests/device/startup.mjs $NEW || log
  exit 0
fi
timeout 420 node tests/device/background.mjs "$RUNNER_TEMP/shots" || log
adb shell pm clear $APP
adb shell am start -n $APP/.MainActivity
sleep 15      # attaching to the page while it is still starting can hang
timeout 1800 node tests/device/emulator.mjs "$RUNNER_TEMP/shots" || log
