import { NativeEventEmitter, NativeModules, Platform } from "react-native";

type AppleTranscription =
  typeof import("@react-native-ai/apple").AppleTranscription;

type PulseSpeechNative = {
  isAvailable(): Promise<boolean>;
  start(locale: string | null): Promise<void>;
  stop(): Promise<void>;
  cancel(): void;
};

type NativeEventEmitterModule = {
  addListener(eventType: string): void;
  removeListeners(count: number): void;
};

let transcription: AppleTranscription | null | undefined;
let androidAvailabilityCache: boolean | null = null;

/** Apple's on-device SpeechTranscriber (iOS 26+). */
export function appleTranscriber(): AppleTranscription | null {
  if (transcription === undefined) {
    try {
      transcription =
        Platform.OS === "ios"
          ? (
              // eslint-disable-next-line @typescript-eslint/no-require-imports
              require("@react-native-ai/apple") as typeof import("@react-native-ai/apple")
            ).AppleTranscription
          : null;
    } catch {
      transcription = null;
    }
  }
  return transcription;
}

export function androidSpeechNative(): PulseSpeechNative | null {
  if (Platform.OS !== "android") return null;
  const mod = NativeModules?.PulseSpeech as PulseSpeechNative | undefined;
  return mod ?? null;
}

export function androidSpeechEmitter(): NativeEventEmitter | null {
  const mod = androidSpeechNative();
  if (!mod) return null;
  return new NativeEventEmitter(mod as unknown as NativeEventEmitterModule);
}

export async function isAndroidSpeechAvailable(): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  const mod = androidSpeechNative();
  if (!mod) return false;
  try {
    const ok = await mod.isAvailable();
    androidAvailabilityCache = ok;
    return ok;
  } catch {
    return false;
  }
}

export const dictationLocale = () =>
  Intl.DateTimeFormat().resolvedOptions().locale;

type WebSpeechCtor = new () => {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<{ 0?: { transcript?: string } }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

function webSpeechConstructor(): WebSpeechCtor | null {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: WebSpeechCtor;
    webkitSpeechRecognition?: WebSpeechCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function canWebRecordAudio(): boolean {
  return (
    Platform.OS === "web" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function" &&
    typeof MediaRecorder !== "undefined"
  );
}

/** Whether Apple on-device dictation is available right now (iOS 26+). */
export function isAppleDictationAvailable(): boolean {
  try {
    return appleTranscriber()?.isAvailable(dictationLocale()) ?? false;
  } catch {
    return false;
  }
}

export type DictationCapabilityOptions = {
  whisperConfigured?: boolean;
};

/** Whether this device can dictate using native OS speech or Desktop Whisper fallback. */
export function canDictate(options?: DictationCapabilityOptions): boolean {
  const whisperConfigured = Boolean(options?.whisperConfigured);
  if (Platform.OS === "web") {
    return (
      webSpeechConstructor() !== null ||
      (whisperConfigured && canWebRecordAudio())
    );
  }
  if (Platform.OS === "android") {
    const native = androidSpeechNative();
    if (native && androidAvailabilityCache !== false) return true;
    return whisperConfigured;
  }
  return isAppleDictationAvailable() || whisperConfigured;
}

export function createWebSpeechRecognizer() {
  const Ctor = webSpeechConstructor();
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = dictationLocale();
  return rec;
}

/** Fetches iOS speech assets if they aren't on the phone yet. */
export async function prepareDictation() {
  const native = appleTranscriber();
  if (!native) throw new Error("Dictation isn't available on this device.");
  await native.prepare(dictationLocale());
}

/** Transcribes audio locally on iOS 26+ via AppleTranscription. */
export async function transcribe(audio: ArrayBuffer) {
  const native = appleTranscriber();
  if (!native) throw new Error("Dictation isn't available on this device.");
  const result = await native.transcribe(audio, dictationLocale());
  return result.segments
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .join(" ");
}

/** Base64 encoder chunked cleanly for RPC transport inside relay frames. */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof globalThis.btoa === "function") {
    return globalThis.btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}

/** Below this the microphone hears only the room. */
const FLOOR_DB = -60;
const FLOOR_AMPLITUDE = 10 ** (FLOOR_DB / 20);

export function meterLevel(db: number | undefined) {
  if (db === undefined || !Number.isFinite(db) || db <= FLOOR_DB) return 0;
  if (db >= 0) return 1;
  const amplitude = 10 ** (db / 20);
  return Math.sqrt((amplitude - FLOOR_AMPLITUDE) / (1 - FLOOR_AMPLITUDE));
}

export function formatElapsed(millis: number) {
  const seconds = Math.floor(millis / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function insertDictation(
  text: string,
  words: string,
  selection: { start: number; end: number },
) {
  const start = Math.min(selection.start, text.length);
  const end = Math.min(Math.max(selection.end, start), text.length);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const spaceBefore = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const spaceAfter = after.length > 0 && !/^\s/.test(after) ? " " : "";
  const updated = `${before}${spaceBefore}${words}${spaceAfter}${after}`;
  const cursor = start + spaceBefore.length + words.length;
  return { text: updated, cursor };
}
