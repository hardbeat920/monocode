import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import type { VoicePillStopReason } from "../../../shared/ui/VoicePill";
import {
  loadVoiceEngine,
  loadVoiceLanguage,
  loadVoiceWhisperApiKey,
  loadVoiceWhisperEndpoint,
  loadVoiceWhisperModel,
} from "../../settings/model/settings";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type NativeVoiceEvent =
  | { type: "ready" }
  | { type: "interim"; text: string }
  | { type: "final"; text: string }
  | { type: "error"; message: string }
  | { type: "stopped" };

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

export interface UseVoiceDictationOptions {
  /** Returns the current full draft text. */
  getText: () => string;
  /** Returns the current caret/selection range in the textarea. */
  getSelection: () => { start: number; end: number };
  /** Replaces the entire draft text and places the caret at `caret`. */
  setText: (nextText: string, caret: number) => void;
  /** Invoked when dictation fails asynchronously so UI controls can exit listening state. */
  onAbort?: () => void;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  if (typeof window === "undefined") return undefined;
  return window.SpeechRecognition ?? window.webkitSpeechRecognition;
}

function joinSegments(
  prefix: string,
  spoken: string,
  suffix: string,
): {
  text: string;
  caret: number;
} {
  const trimmedSpoken = spoken.trim();
  if (!trimmedSpoken) {
    return { text: prefix + suffix, caret: prefix.length };
  }
  const needsLeadingSpace =
    prefix.length > 0 && !/\s$/.test(prefix) && !/^[,.;:!?)]/.test(trimmedSpoken);
  const needsTrailingSpace = suffix.length > 0 && !/^\s/.test(suffix);
  const head = prefix + (needsLeadingSpace ? " " : "") + trimmedSpoken;
  return {
    text: head + (needsTrailingSpace ? " " : "") + suffix,
    caret: head.length,
  };
}

export function isLocalWhisperEndpoint(endpoint: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(
    endpoint.trim(),
  );
}

export function canUseWhisperFallback(): boolean {
  const endpoint = loadVoiceWhisperEndpoint();
  const apiKey = loadVoiceWhisperApiKey();
  return Boolean(apiKey || isLocalWhisperEndpoint(endpoint));
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function useVoiceDictation({
  getText,
  getSelection,
  setText,
  onAbort,
}: UseVoiceDictationOptions) {
  const [error, setError] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const nativeUnlistenRef = useRef<UnlistenFn | null>(null);
  const nativeActiveRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const whisperOwnsStreamRef = useRef(false);
  const audioChunksRef = useRef<Blob[]>([]);
  const snapshotRef = useRef<{
    prefix: string;
    suffix: string;
    originalText: string;
    originalCaret: number;
    finalText: string;
  } | null>(null);
  const activeRef = useRef(false);
  const onAbortRef = useRef(onAbort);
  onAbortRef.current = onAbort;

  const stopWebRecognizer = useCallback((abort: boolean) => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (!rec) return;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (abort) rec.abort();
      else rec.stop();
    } catch {
      // ignore
    }
  }, []);

  const stopNativeRecognizer = useCallback(() => {
    const unlisten = nativeUnlistenRef.current;
    nativeUnlistenRef.current = null;
    if (unlisten) {
      try {
        unlisten();
      } catch {
        // ignore
      }
    }
    if (nativeActiveRef.current) {
      nativeActiveRef.current = false;
      if (isTauri()) {
        void invoke("voice_dictation_stop").catch(() => {});
      }
    }
  }, []);

  const releaseWhisperStream = useCallback(() => {
    const stream = mediaStreamRef.current;
    const owned = whisperOwnsStreamRef.current;
    mediaStreamRef.current = null;
    whisperOwnsStreamRef.current = false;
    if (stream && owned) {
      stream.getTracks().forEach((track) => track.stop());
    }
  }, []);

  const failDictation = useCallback(
    (message: string) => {
      activeRef.current = false;
      snapshotRef.current = null;
      stopWebRecognizer(true);
      stopNativeRecognizer();
      try {
        if (mediaRecorderRef.current?.state !== "inactive") {
          mediaRecorderRef.current?.stop();
        }
      } catch {
        // ignore
      }
      mediaRecorderRef.current = null;
      audioChunksRef.current = [];
      releaseWhisperStream();
      setError(message);
      onAbortRef.current?.();
    },
    [releaseWhisperStream, stopNativeRecognizer, stopWebRecognizer],
  );

  const stopWhisperRecorder = useCallback(
    async (
      cancelled: boolean,
      snap: {
        prefix: string;
        suffix: string;
        originalText: string;
        originalCaret: number;
        finalText: string;
      } | null,
    ) => {
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (!recorder) {
        releaseWhisperStream();
        return;
      }

      const stopped = new Promise<Blob | null>((resolve) => {
        const mimeType = recorder.mimeType || "audio/webm";
        const finalize = () => {
          const chunks = audioChunksRef.current;
          audioChunksRef.current = [];
          releaseWhisperStream();
          if (cancelled || chunks.length === 0) {
            resolve(null);
            return;
          }
          resolve(new Blob(chunks, { type: mimeType }));
        };
        if (recorder.state === "inactive") {
          finalize();
          return;
        }
        recorder.addEventListener("stop", finalize, { once: true });
        try {
          recorder.stop();
        } catch {
          finalize();
        }
      });

      const blob = await stopped;
      if (!blob || !snap) return;

      const endpoint = loadVoiceWhisperEndpoint();
      const apiKey = loadVoiceWhisperApiKey();
      const model = loadVoiceWhisperModel();
      const language = loadVoiceLanguage();
      if (!apiKey && !isLocalWhisperEndpoint(endpoint)) {
        setError("Add a Whisper API key in Settings → Chat → Voice dictation.");
        return;
      }

      try {
        let transcript = "";
        if (isTauri()) {
          const audioBase64 = await blobToBase64(blob);
          transcript = await invoke<string>(
            "voice_dictation_transcribe_whisper",
            {
              endpoint,
              apiKey: apiKey || null,
              model,
              language: language || null,
              audioBase64,
              mimeType: blob.type || "audio/webm",
            },
          );
        } else {
          const form = new FormData();
          form.append("file", blob, "dictation.webm");
          if (model) form.append("model", model);
          if (language && language !== "auto") {
            form.append("language", language.split(/[-_]/)[0].toLowerCase());
          }
          form.append("response_format", "json");
          const resp = await fetch(endpoint, {
            method: "POST",
            headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
            body: form,
          });
          if (!resp.ok) {
            throw new Error(`Whisper API error (${resp.status})`);
          }
          const json = (await resp.json()) as { text?: string };
          transcript = (json.text ?? "").trim();
        }

        if (transcript.trim()) {
          const next = joinSegments(snap.prefix, transcript, snap.suffix);
          setText(next.text, next.caret);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Whisper transcription failed.",
        );
      }
    },
    [releaseWhisperStream, setText],
  );

  const startWhisperRecorder = useCallback(async (sharedStream?: MediaStream | null) => {
    if (!activeRef.current) return;
    if (
      typeof MediaRecorder === "undefined" ||
      (!sharedStream &&
        (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia))
    ) {
      failDictation("Microphone audio recording is unavailable here.");
      return;
    }
    const endpoint = loadVoiceWhisperEndpoint();
    const apiKey = loadVoiceWhisperApiKey();
    if (!apiKey && !isLocalWhisperEndpoint(endpoint)) {
      failDictation("Add a Whisper API key in Settings → Chat → Voice dictation.");
      return;
    }
    try {
      const owned = !sharedStream;
      const stream =
        sharedStream ?? (await navigator.mediaDevices.getUserMedia({ audio: true }));
      if (!activeRef.current) {
        if (owned) stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      whisperOwnsStreamRef.current = owned;
      audioChunksRef.current = [];
      const mimeType =
        typeof MediaRecorder.isTypeSupported === "function" &&
        MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : undefined;
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      });
      mediaRecorderRef.current = recorder;
      recorder.start(250);
    } catch (err) {
      releaseWhisperStream();
      failDictation(
        err instanceof Error
          ? err.message
          : "Could not start microphone recording.",
      );
    }
  }, [failDictation, releaseWhisperStream]);

  const startNativeRecognizer = useCallback(
    async (lang: string, sharedStream?: MediaStream | null) => {
      if (!isTauri() || !activeRef.current) return;
      stopNativeRecognizer();
      nativeActiveRef.current = true;
      try {
        const unlisten = await listen<NativeVoiceEvent>(
          "voice-dictation:event",
          (ev) => {
            const snap = snapshotRef.current;
            if (!snap || !activeRef.current) return;
            const payload = ev.payload;
            if (!payload) return;
            if (payload.type === "interim") {
              const combined = [snap.finalText, payload.text.trim()]
                .filter(Boolean)
                .join(" ");
              const next = joinSegments(snap.prefix, combined, snap.suffix);
              setText(next.text, next.caret);
            } else if (payload.type === "final") {
              const chunk = payload.text.trim();
              if (chunk) {
                snap.finalText = [snap.finalText, chunk]
                  .filter(Boolean)
                  .join(" ");
                const next = joinSegments(
                  snap.prefix,
                  snap.finalText,
                  snap.suffix,
                );
                setText(next.text, next.caret);
              }
            } else if (payload.type === "error") {
              if (canUseWhisperFallback()) {
                stopNativeRecognizer();
                void startWhisperRecorder(sharedStream);
              } else {
                failDictation(
                  payload.message || "Native speech recognition failed.",
                );
              }
            } else if (payload.type === "stopped" && nativeActiveRef.current) {
              if (canUseWhisperFallback()) {
                stopNativeRecognizer();
                void startWhisperRecorder(sharedStream);
              } else {
                failDictation("Native speech recognition stopped unexpectedly.");
              }
            }
          },
        );
        if (!activeRef.current) {
          unlisten();
          return;
        }
        nativeUnlistenRef.current = unlisten;
        await invoke("voice_dictation_start", { lang });
      } catch (err) {
        nativeActiveRef.current = false;
        if (canUseWhisperFallback()) {
          void startWhisperRecorder(sharedStream);
        } else {
          failDictation(
            err instanceof Error
              ? err.message
              : "Could not start speech dictation.",
          );
        }
      }
    },
    [failDictation, setText, startWhisperRecorder, stopNativeRecognizer],
  );

  const start = useCallback((sharedStream?: MediaStream | null) => {
    setError(null);
    activeRef.current = true;
    const text = getText();
    const { start: selStart, end: selEnd } = getSelection();
    const safeStart = Math.max(0, Math.min(selStart, text.length));
    const safeEnd = Math.max(safeStart, Math.min(selEnd, text.length));

    snapshotRef.current = {
      prefix: text.slice(0, safeStart),
      suffix: text.slice(safeEnd),
      originalText: text,
      originalCaret: safeEnd,
      finalText: "",
    };

    const configuredLang = loadVoiceLanguage();
    const browserLang =
      typeof navigator !== "undefined" && navigator.language
        ? navigator.language
        : "en-US";
    const lang =
      configuredLang && configuredLang !== "auto"
        ? configuredLang
        : browserLang;

    if (loadVoiceEngine() === "whisper") {
      void startWhisperRecorder(sharedStream);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      if (isTauri()) {
        void startNativeRecognizer(lang, sharedStream);
      } else if (canUseWhisperFallback()) {
        void startWhisperRecorder(sharedStream);
      } else {
        failDictation("Speech recognition is not supported in this environment.");
      }
      return;
    }

    try {
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = lang;

      rec.onresult = (event) => {
        const snap = snapshotRef.current;
        if (!snap || !activeRef.current) return;
        let finalPart = "";
        let interimPart = "";
        for (let i = 0; i < event.results.length; i += 1) {
          const result = event.results[i];
          const transcript = result?.[0]?.transcript ?? "";
          if (!transcript) continue;
          if (result.isFinal) finalPart += `${transcript} `;
          else interimPart += transcript;
        }
        snap.finalText = finalPart.trim();
        const combined = [snap.finalText, interimPart.trim()]
          .filter(Boolean)
          .join(" ");
        const next = joinSegments(snap.prefix, combined, snap.suffix);
        setText(next.text, next.caret);
      };

      rec.onerror = (event) => {
        if (
          (event.error === "service-not-allowed" || event.error === "network") &&
          isTauri()
        ) {
          stopWebRecognizer(true);
          void startNativeRecognizer(lang, sharedStream);
          return;
        }
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          failDictation("Microphone permission denied.");
        } else if (event.error !== "aborted" && event.error !== "no-speech") {
          failDictation(`Voice input error: ${event.error}`);
        }
      };

      rec.onend = () => {
        recognitionRef.current = null;
      };

      recognitionRef.current = rec;
      rec.start();
    } catch {
      if (isTauri()) {
        void startNativeRecognizer(lang, sharedStream);
      } else {
        failDictation("Could not start speech recognition.");
      }
    }
  }, [failDictation, getSelection, getText, setText, startNativeRecognizer, startWhisperRecorder, stopWebRecognizer]);

  const stop = useCallback(
    (reason: VoicePillStopReason) => {
      activeRef.current = false;
      const snap = snapshotRef.current;
      snapshotRef.current = null;
      const cancelled = reason === "cancel" || reason === "escape";
      stopWebRecognizer(cancelled);
      stopNativeRecognizer();
      void stopWhisperRecorder(cancelled, snap);

      if (reason === "mic-denied") {
        setError("Microphone access denied or unavailable.");
      }

      if (cancelled && snap) {
        setText(snap.originalText, snap.originalCaret);
      }
    },
    [setText, stopNativeRecognizer, stopWebRecognizer, stopWhisperRecorder],
  );

  useEffect(() => {
    return () => {
      activeRef.current = false;
      stopWebRecognizer(true);
      stopNativeRecognizer();
      try {
        if (mediaRecorderRef.current?.state !== "inactive") {
          mediaRecorderRef.current?.stop();
        }
      } catch {
        // ignore
      }
      releaseWhisperStream();
    };
  }, [releaseWhisperStream, stopNativeRecognizer, stopWebRecognizer]);

  return {
    start,
    stop,
    error,
    clearError: useCallback(() => setError(null), []),
  };
}
