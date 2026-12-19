import {
  AudioModule,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  setIsAudioActiveAsync,
  type AudioRecorder,
  type RecordingOptions,
} from "expo-audio";
import { File } from "expo-file-system";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { useWhisperBridge } from "@/features/sessions/whisperState";
import { Icon } from "@/ui/Icon";
import { showAlert } from "@/ui/alert";
import { themedStyles, useColors } from "@/ui/theme";

import {
  androidSpeechEmitter,
  androidSpeechNative,
  arrayBufferToBase64,
  canWebRecordAudio,
  createWebSpeechRecognizer,
  dictationLocale,
  formatElapsed,
  isAndroidSpeechAvailable,
  isAppleDictationAvailable,
  meterLevel,
  prepareDictation,
  transcribe,
} from "./dictation";
import type { SpeechRecognitionLike } from "./dictation.web";

const BUTTON = 36;
const HISTORY = 64;
const METER_INTERVAL = 80;
const BAR_PITCH = 5;
const BAR_WIDTH = 2;
const WAVE_HEIGHT = 24;
const APPLE_LIMIT_SECONDS = 5 * 60;
const WHISPER_LIMIT_SECONDS = 90;
/** Raw audio ceiling so base64 + JSON envelope stay safely inside the 2 MiB relay frame limit. */
const MAX_WHISPER_BYTES = 1_100_000;
const BAR_TIMING = { duration: 100, easing: Easing.out(Easing.quad) };

const APPLE_OPTIONS: RecordingOptions = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: true,
};

const WHISPER_OPTIONS: RecordingOptions = {
  ...RecordingPresets.LOW_QUALITY,
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  isMeteringEnabled: true,
};

type Phase = "preparing" | "recording" | "transcribing" | "done";
type BackendMode = "webSpeech" | "webMediaWhisper" | "apple" | "androidSpeech" | "nativeWhisper";

/**
 * The composer's bottom row while dictating: cancel, live waveform and time, and finish.
 * Supports iOS SpeechTranscriber, Web SpeechRecognition, Android native SpeechRecognizer,
 * and Desktop Whisper (`voice.transcribe`) when configured.
 */
export function DictationBar({
  onClose,
  whisperConfigured = false,
  whisperPreferred = false,
}: {
  onClose: (words: string | null) => void;
  whisperConfigured?: boolean;
  whisperPreferred?: boolean;
}) {
  const colors = useColors();
  const styles = useStyles();
  const whisper = useWhisperBridge();
  const [phase, setPhase] = useState<Phase>("preparing");
  const stage = useRef<Phase>("preparing");
  const modeRef = useRef<BackendMode | null>(null);
  const recorder = useRef<AudioRecorder | null>(null);
  const webRecognizer = useRef<SpeechRecognitionLike | null>(null);
  const webTranscript = useRef("");
  const webStartedAt = useRef(0);
  const webMediaRecorder = useRef<MediaRecorder | null>(null);
  const webMediaChunks = useRef<Blob[]>([]);
  const androidTranscript = useRef("");
  const androidStartedAt = useRef(0);
  const androidFinalResolver = useRef<((text: string) => void) | null>(null);
  const androidRmsRef = useRef(0);
  const [seconds, setSeconds] = useState(0);
  const levels = useSharedValue<number[]>(Array(HISTORY).fill(0));
  const stopped = () => stage.current === "done";
  const close = useRef(onClose);
  const commandRef = useRef(whisper.command);
  useEffect(() => {
    close.current = onClose;
    commandRef.current = whisper.command;
  });

  const fail = (title: string, reason: unknown) => {
    if (stage.current === "done") return;
    stage.current = "done";
    showAlert(title, reason instanceof Error ? reason.message : String(reason));
    close.current(null);
  };

  const transcribeViaWhisper = async (buffer: ArrayBuffer, mimeType: string) => {
    if (buffer.byteLength > MAX_WHISPER_BYTES) {
      throw new Error("Recording is too large for Whisper relay transfer. Keep clips under 90s.");
    }
    const cmd = commandRef.current;
    if (!cmd) {
      throw new Error("Desktop connection is required for Whisper transcription.");
    }
    const result = await cmd<{ text?: string }>("voice.transcribe", {
      audioBase64: arrayBufferToBase64(buffer),
      mimeType,
      language: dictationLocale(),
    });
    return (result?.text ?? "").trim();
  };

  const finish = async () => {
    if (stage.current !== "recording") return;
    const mode = modeRef.current;

    if (mode === "webSpeech" && webRecognizer.current) {
      const rec = webRecognizer.current;
      stage.current = "transcribing";
      setPhase("transcribing");
      try {
        rec.stop();
        await new Promise((resolve) => setTimeout(resolve, 120));
        const words = webTranscript.current.trim();
        if (stage.current !== "transcribing") return;
        stage.current = "done";
        if (!words) showAlert("No speech heard", "Try again a little closer to the microphone.");
        close.current(words || null);
      } catch (reason) {
        fail("Could not transcribe", reason);
      }
      return;
    }

    if (mode === "webMediaWhisper" && webMediaRecorder.current) {
      const media = webMediaRecorder.current;
      stage.current = "transcribing";
      setPhase("transcribing");
      try {
        const blob = await new Promise<Blob>((resolve) => {
          media.onstop = () => {
            resolve(new Blob(webMediaChunks.current, { type: media.mimeType || "audio/webm" }));
          };
          media.stop();
        });
        const words = await transcribeViaWhisper(
          await blob.arrayBuffer(),
          blob.type || "audio/webm",
        );
        if (stage.current !== "transcribing") return;
        stage.current = "done";
        if (!words) showAlert("No speech heard", "Try again a little closer to the microphone.");
        close.current(words || null);
      } catch (reason) {
        fail("Could not transcribe", reason);
      }
      return;
    }

    if (mode === "androidSpeech") {
      const mod = androidSpeechNative();
      stage.current = "transcribing";
      setPhase("transcribing");
      try {
        const finalText = await new Promise<string>((resolve) => {
          let settled = false;
          const done = (text: string) => {
            if (settled) return;
            settled = true;
            androidFinalResolver.current = null;
            resolve(text.trim() || androidTranscript.current.trim());
          };
          androidFinalResolver.current = done;
          setTimeout(() => done(androidTranscript.current), 1200);
          void mod?.stop().catch(() => done(androidTranscript.current));
        });
        if (stage.current !== "transcribing") return;
        stage.current = "done";
        if (!finalText) showAlert("No speech heard", "Try again a little closer to the microphone.");
        close.current(finalText || null);
      } catch (reason) {
        fail("Could not transcribe", reason);
      }
      return;
    }

    const current = recorder.current;
    if (!current) return;
    stage.current = "transcribing";
    setPhase("transcribing");
    try {
      await current.stop().catch(() => {});
      await endAudioSession();
      const uri = current.uri;
      if (!uri) throw new Error("Nothing was recorded.");
      const bytes = await new File(uri).arrayBuffer();
      const words =
        mode === "apple"
          ? await transcribe(bytes)
          : await transcribeViaWhisper(bytes, "audio/mp4");
      if (stage.current !== "transcribing") return;
      stage.current = "done";
      if (!words) showAlert("No speech heard", "Try again a little closer to the microphone.");
      close.current(words || null);
    } catch (reason) {
      fail("Could not transcribe", reason);
    }
  };

  useEffect(() => {
    if (Platform.OS === "web") {
      const rec = createWebSpeechRecognizer() as SpeechRecognitionLike | null;
      if (rec) {
        modeRef.current = "webSpeech";
        webRecognizer.current = rec;
        webTranscript.current = "";
        webStartedAt.current = Date.now();
        rec.onresult = (event) => {
          const parts: string[] = [];
          for (let i = 0; i < event.results.length; i += 1) {
            const t = event.results[i]?.[0]?.transcript?.trim();
            if (t) parts.push(t);
          }
          webTranscript.current = parts.join(" ");
        };
        rec.onerror = (event) => {
          if (event.error && event.error !== "aborted" && event.error !== "no-speech") {
            fail("Voice dictation", event.error);
          }
        };
        let cancelled = false;
        queueMicrotask(() => {
          if (cancelled || stage.current === "done") return;
          try {
            rec.start();
            stage.current = "recording";
            setPhase("recording");
          } catch (reason) {
            fail("Could not start dictation", reason);
          }
        });
        return () => {
          cancelled = true;
          stage.current = "done";
          webRecognizer.current = null;
          try {
            rec.abort();
          } catch {}
        };
      }

      if (whisperConfigured && canWebRecordAudio()) {
        modeRef.current = "webMediaWhisper";
        let activeStream: MediaStream | null = null;
        let stopTimer: ReturnType<typeof setTimeout> | undefined;
        let cancelled = false;
        void navigator.mediaDevices
          .getUserMedia({ audio: true })
          .then((stream) => {
            if (cancelled || stopped()) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            activeStream = stream;
            webMediaChunks.current = [];
            const mr = new MediaRecorder(stream);
            webMediaRecorder.current = mr;
            webStartedAt.current = Date.now();
            mr.ondataavailable = (ev) => {
              if (ev.data.size > 0) webMediaChunks.current.push(ev.data);
            };
            mr.start(250);
            stage.current = "recording";
            setPhase("recording");
            stopTimer = setTimeout(() => void finish(), WHISPER_LIMIT_SECONDS * 1000);
          })
          .catch((reason) => fail("Microphone access", reason));
        return () => {
          cancelled = true;
          clearTimeout(stopTimer);
          stage.current = "done";
          try {
            webMediaRecorder.current?.stop();
          } catch {}
          webMediaRecorder.current = null;
          activeStream?.getTracks().forEach((t) => t.stop());
        };
      }

      fail("Voice dictation", "Voice dictation is not supported in this browser.");
      return;
    }

    let created: AudioRecorder | null = null;
    const subscriptions: { remove(): void }[] = [];
    let cancelled = false;

    const start = async () => {
      const permission = await requestRecordingPermissionsAsync();
      if (cancelled || stage.current === "done") return;
      if (!permission.granted) {
        stage.current = "done";
        showAlert(
          "Microphone access",
          "PulseCode needs the microphone to take dictation.",
          permission.canAskAgain
            ? [{ text: "OK" }]
            : [
                { text: "Cancel", style: "cancel" },
                { text: "Open Settings", onPress: () => void Linking.openSettings() },
              ],
        );
        close.current(null);
        return;
      }

      if (Platform.OS === "android") {
        const osSpeechReady = !whisperPreferred && (await isAndroidSpeechAvailable());
        if (cancelled || stopped()) return;
        if (osSpeechReady) {
          const mod = androidSpeechNative();
          const emitter = androidSpeechEmitter();
          if (mod && emitter) {
            modeRef.current = "androidSpeech";
            androidTranscript.current = "";
            androidStartedAt.current = Date.now();
            androidRmsRef.current = 0;
            subscriptions.push(
              emitter.addListener("pulseSpeechPartial", (ev: { text?: string }) => {
                if (typeof ev?.text === "string") androidTranscript.current = ev.text;
              }),
              emitter.addListener("pulseSpeechFinal", (ev: { text?: string }) => {
                const text = typeof ev?.text === "string" ? ev.text : androidTranscript.current;
                if (text) androidTranscript.current = text;
                if (androidFinalResolver.current) {
                  androidFinalResolver.current(text ?? "");
                } else if (stage.current === "recording") {
                  stage.current = "done";
                  mod.cancel();
                  close.current(text?.trim() || null);
                }
              }),
              emitter.addListener("pulseSpeechRms", (ev: { rmsDb?: number }) => {
                if (typeof ev?.rmsDb === "number") {
                  // Android SpeechRecognizer reports roughly [-2..10] dB; map onto [0..1].
                  androidRmsRef.current = Math.min(1, Math.max(0, (ev.rmsDb + 2) / 12));
                }
              }),
              emitter.addListener("pulseSpeechError", () => {
                if (stage.current === "transcribing") {
                  androidFinalResolver.current?.(androidTranscript.current);
                } else if (stage.current === "recording") {
                  stage.current = "done";
                  mod.cancel();
                  close.current(androidTranscript.current.trim() || null);
                }
              }),
            );
            await mod.start(dictationLocale());
            if (cancelled || stopped()) {
              mod.cancel();
              return;
            }
            stage.current = "recording";
            setPhase("recording");
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            return;
          }
        }
        if (!whisperConfigured) {
          throw new Error(
            "Android speech recognition is unavailable and Desktop Whisper is not configured.",
          );
        }
        modeRef.current = "nativeWhisper";
      } else {
        const useApple = !whisperPreferred && isAppleDictationAvailable();
        if (useApple) {
          modeRef.current = "apple";
          await prepareDictation();
          if (cancelled || stopped()) return;
        } else if (whisperConfigured) {
          modeRef.current = "nativeWhisper";
        } else {
          throw new Error("Dictation requires iOS 26+ or Desktop Whisper.");
        }
      }

      const useWhisperPreset = modeRef.current === "nativeWhisper";
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        interruptionMode: "doNotMix",
      });
      await setIsAudioActiveAsync(true);
      // eslint-disable-next-line import/namespace
      created = new AudioModule.AudioRecorder(
        useWhisperPreset ? WHISPER_OPTIONS : APPLE_OPTIONS,
      );
      recorder.current = created;
      created.addListener("recordingStatusUpdate", (status) => {
        if (status.hasError || status.mediaServicesDidReset) {
          fail("Recording interrupted", status.error ?? "The microphone was taken away.");
        } else if (status.isFinished) {
          void finish();
        }
      });
      await created.prepareToRecordAsync();
      if (cancelled || stopped()) return;
      created.record({
        forDuration: useWhisperPreset ? WHISPER_LIMIT_SECONDS : APPLE_LIMIT_SECONDS,
      });
      stage.current = "recording";
      setPhase("recording");
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    };

    start().catch((reason) => fail("Could not start dictation", reason));

    return () => {
      cancelled = true;
      stage.current = "done";
      for (const sub of subscriptions) sub.remove();
      if (modeRef.current === "androidSpeech") {
        androidSpeechNative()?.cancel();
      }
      if (!created) return;
      const leftover = created;
      void leftover
        .stop()
        .catch(() => {})
        .then(() => {
          try {
            if (leftover.uri) new File(leftover.uri).delete();
          } catch {}
          leftover.release();
        });
      void endAudioSession();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => {
      if (modeRef.current === "webSpeech" || modeRef.current === "webMediaWhisper") {
        setSeconds(Math.floor((Date.now() - webStartedAt.current) / 1000));
        const history = levels.get();
        const activeLevel = webTranscript.current ? 0.55 : 0.22;
        levels.set([...history.slice(1), activeLevel]);
        return;
      }
      if (modeRef.current === "androidSpeech") {
        setSeconds(Math.floor((Date.now() - androidStartedAt.current) / 1000));
        const history = levels.get();
        levels.set([...history.slice(1), androidRmsRef.current]);
        return;
      }
      const status = recorder.current?.getStatus();
      if (!status) return;
      const level = meterLevel(status.metering);
      const history = levels.get();
      levels.set([...history.slice(1), level]);
      setSeconds(Math.floor(status.durationMillis / 1000));
    }, METER_INTERVAL);
    return () => clearInterval(timer);
  }, [phase, levels]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background" && stage.current !== "done") {
        stage.current = "done";
        close.current(null);
      }
    });
    return () => subscription.remove();
  }, []);

  const cancel = () => {
    if (stage.current === "done") return;
    stage.current = "done";
    close.current(null);
  };

  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Cancel dictation"
        hitSlop={4}
        onPress={cancel}
        style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
      >
        <Icon name="close" size={20} color={colors.content} />
      </Pressable>

      <View style={styles.middle}>
        {phase === "recording" ? (
          <>
            <Waveform levels={levels} />
            <Text style={styles.time}>{formatElapsed(seconds * 1000)}</Text>
          </>
        ) : (
          <Text style={styles.status} numberOfLines={1}>
            {phase === "transcribing" ? "Transcribing…" : "Starting…"}
          </Text>
        )}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Finish dictation"
        hitSlop={4}
        disabled={phase !== "recording"}
        onPress={() => void finish()}
        style={({ pressed }) => [
          styles.done,
          phase !== "recording" && styles.doneWaiting,
          pressed && styles.pressed,
        ]}
      >
        {phase === "recording" ? (
          <Icon name="check" size={18} color={colors.inverse} />
        ) : (
          <ActivityIndicator size="small" color={colors.muted} />
        )}
      </Pressable>
    </View>
  );
}

async function endAudioSession() {
  await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
  await setIsAudioActiveAsync(false).catch(() => {});
}

function Waveform({ levels }: { levels: SharedValue<number[]> }) {
  const styles = useStyles();
  const [count, setCount] = useState(0);
  const onLayout = (event: LayoutChangeEvent) =>
    setCount(Math.min(HISTORY, Math.floor(event.nativeEvent.layout.width / BAR_PITCH)));
  return (
    <View style={styles.wave} onLayout={onLayout}>
      {Array.from({ length: count }, (_, index) => (
        <Bar key={index} levels={levels} index={HISTORY - count + index} />
      ))}
    </View>
  );
}

function Bar({ levels, index }: { levels: SharedValue<number[]>; index: number }) {
  const styles = useStyles();
  const style = useAnimatedStyle(() => {
    const level = levels.get()[index] ?? 0;
    return {
      opacity: withTiming(0.3 + level * 0.7, BAR_TIMING),
      transform: [
        { scaleY: withTiming((BAR_WIDTH + level * (WAVE_HEIGHT - BAR_WIDTH)) / WAVE_HEIGHT, BAR_TIMING) },
      ],
    };
  });
  return <Animated.View style={[styles.bar, style]} />;
}

const useStyles = themedStyles((colors) => ({
  row: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  cancel: {
    width: BUTTON,
    height: BUTTON,
    alignItems: "center",
    justifyContent: "center",
  },
  middle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    height: BUTTON,
  },
  wave: {
    flex: 1,
    height: WAVE_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  bar: {
    width: BAR_WIDTH,
    height: WAVE_HEIGHT,
    borderRadius: BAR_WIDTH / 2,
    backgroundColor: colors.content,
  },
  time: {
    color: colors.muted,
    fontSize: 15,
    fontVariant: ["tabular-nums"],
  },
  status: {
    flex: 1,
    textAlign: "center",
    color: colors.muted,
    fontSize: 15,
  },
  done: {
    width: BUTTON,
    height: BUTTON,
    borderRadius: BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.inverseSurface,
  },
  doneWaiting: {
    backgroundColor: colors.fill,
  },
  pressed: {
    opacity: 0.6,
  },
}));
