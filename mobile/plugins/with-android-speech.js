const fs = require("node:fs");
const path = require("node:path");
const {
  withAndroidManifest,
  withDangerousMod,
  withMainApplication,
} = require("@expo/config-plugins");

const RECOGNITION_ACTION = "android.speech.RecognitionService";
const MODULE_PACKAGE = "com.pulsecode.mobile";

const SPEECH_MODULE_KT = `package ${MODULE_PACKAGE}

import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

class PulseSpeechModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val mainHandler = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null

  override fun getName(): String = "PulseSpeech"

  private fun emit(eventName: String, params: com.facebook.react.bridge.WritableMap) {
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(eventName, params)
  }

  @ReactMethod
  fun addListener(eventName: String) {}

  @ReactMethod
  fun removeListeners(count: Int) {}

  @ReactMethod
  fun isAvailable(promise: Promise) {
    mainHandler.post {
      try {
        promise.resolve(SpeechRecognizer.isRecognitionAvailable(reactContext))
      } catch (_: Throwable) {
        promise.resolve(false)
      }
    }
  }

  @ReactMethod
  fun start(locale: String?, promise: Promise) {
    mainHandler.post {
      try {
        recognizer?.destroy()
        recognizer = null
        if (!SpeechRecognizer.isRecognitionAvailable(reactContext)) {
          promise.reject("UNAVAILABLE", "Android speech recognition is not available on this device.")
          return@post
        }
        val instance = SpeechRecognizer.createSpeechRecognizer(reactContext)
        instance.setRecognitionListener(object : RecognitionListener {
          override fun onReadyForSpeech(params: Bundle?) {
            emit("pulseSpeechReady", Arguments.createMap())
          }
          override fun onBeginningOfSpeech() {}
          override fun onRmsChanged(rmsdB: Float) {
            val map = Arguments.createMap()
            map.putDouble("rmsDb", rmsdB.toDouble())
            emit("pulseSpeechRms", map)
          }
          override fun onBufferReceived(buffer: ByteArray?) {}
          override fun onEndOfSpeech() {}
          override fun onError(error: Int) {
            val map = Arguments.createMap()
            map.putInt("code", error)
            emit("pulseSpeechError", map)
          }
          override fun onResults(results: Bundle?) {
            val texts = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            val map = Arguments.createMap()
            map.putString("text", texts?.firstOrNull() ?: "")
            emit("pulseSpeechFinal", map)
          }
          override fun onPartialResults(partialResults: Bundle?) {
            val texts = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            val map = Arguments.createMap()
            map.putString("text", texts?.firstOrNull() ?: "")
            emit("pulseSpeechPartial", map)
          }
          override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
          putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
          putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
          if (!locale.isNullOrBlank()) {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, locale)
          }
        }
        recognizer = instance
        instance.startListening(intent)
        promise.resolve(null)
      } catch (err: Throwable) {
        promise.reject("START_FAILED", err.message ?: "Failed to start Android speech recognition")
      }
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    mainHandler.post {
      try {
        recognizer?.stopListening()
        promise.resolve(null)
      } catch (err: Throwable) {
        promise.reject("STOP_FAILED", err.message ?: "Failed to stop Android speech recognition")
      }
    }
  }

  @ReactMethod
  fun cancel() {
    mainHandler.post {
      try {
        recognizer?.cancel()
        recognizer?.destroy()
      } catch (_: Throwable) {}
      recognizer = null
    }
  }
}
`;

const SPEECH_PACKAGE_KT = `package ${MODULE_PACKAGE}

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PulseSpeechPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(PulseSpeechModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
`;

module.exports = function withAndroidSpeech(config) {
  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const queries = Array.isArray(manifest.queries) ? manifest.queries : [];
    const existing = queries[0] ?? {};
    const intents = Array.isArray(existing.intent) ? existing.intent : [];
    const hasRecognition = intents.some((intent) =>
      Array.isArray(intent.action) &&
      intent.action.some((a) => a.$?.["android:name"] === RECOGNITION_ACTION),
    );
    if (!hasRecognition) {
      intents.push({
        action: [{ $: { "android:name": RECOGNITION_ACTION } }],
      });
    }
    existing.intent = intents;
    queries[0] = existing;
    manifest.queries = queries;
    return mod;
  });

  config = withDangerousMod(config, [
    "android",
    (mod) => {
      const targetDir = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "src",
        "main",
        "java",
        "com",
        "pulsecode",
        "mobile",
      );
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, "PulseSpeechModule.kt"), SPEECH_MODULE_KT);
      fs.writeFileSync(path.join(targetDir, "PulseSpeechPackage.kt"), SPEECH_PACKAGE_KT);
      return mod;
    },
  ]);

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    if (!contents.includes("PulseSpeechPackage()")) {
      contents = contents.replace(
        "// add(MyReactNativePackage())",
        "// add(MyReactNativePackage())\n          add(PulseSpeechPackage())",
      );
    }
    mod.modResults.contents = contents;
    return mod;
  });

  return config;
};
