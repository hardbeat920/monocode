// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  loadVoiceEngine,
  loadVoiceLanguage,
  loadVoiceWhisperEndpoint,
  loadVoiceWhisperModel,
  saveVoiceEngine,
  saveVoiceLanguage,
  saveVoiceWhisperApiKey,
  saveVoiceWhisperEndpoint,
  saveVoiceWhisperModel,
} from "../../settings/model/settings";
import { useVoiceDictation } from "./useVoiceDictation";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(async () => () => {}),
  isTauri: vi.fn(() => true),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: mocks.isTauri,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

let container: HTMLDivElement;
let root: Root;
let latest: ReturnType<typeof useVoiceDictation>;
let draftText = "";
let caret = 0;

function Harness() {
  latest = useVoiceDictation({
    getText: () => draftText,
    getSelection: () => ({ start: caret, end: caret }),
    setText: (nextText, nextCaret) => {
      draftText = nextText;
      caret = nextCaret;
    },
  });
  return createElement("div");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  draftText = "";
  caret = 0;
  mocks.invoke.mockReset().mockResolvedValue(undefined);
  mocks.listen.mockClear();
  mocks.isTauri.mockReturnValue(true);

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => {
    root.render(createElement(Harness));
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete window.SpeechRecognition;
  delete window.webkitSpeechRecognition;
  vi.unstubAllGlobals();
});

it("inserts speech transcript at caret and restores draft on cancel", () => {
  let latestRec: {
    onresult: ((e: unknown) => void) | null;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    abort: ReturnType<typeof vi.fn>;
  } | null = null;

  class MockSpeechRecognition {
    continuous = false;
    interimResults = false;
    lang = "";
    onresult: ((e: unknown) => void) | null = null;
    onerror = null;
    onend = null;
    start = vi.fn();
    stop = vi.fn();
    abort = vi.fn();
    constructor() {
      latestRec = this;
    }
  }
  window.SpeechRecognition = MockSpeechRecognition as never;

  draftText = "Hello world";
  caret = 5;

  act(() => {
    latest.start();
  });
  expect(latestRec?.start).toHaveBeenCalledTimes(1);

  act(() => {
    latestRec!.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, length: 1, 0: { transcript: "PulseCode" } }],
    });
  });

  expect(draftText).toBe("Hello PulseCode world");
  expect(caret).toBe("Hello PulseCode".length);

  act(() => {
    latest.stop("cancel");
  });

  expect(latestRec?.abort).toHaveBeenCalledTimes(1);
  expect(draftText).toBe("Hello world");
  expect(caret).toBe(5);
});

it("persists voice engine, language, and whisper configuration", () => {
  expect(loadVoiceEngine()).toBe("auto");
  expect(loadVoiceLanguage()).toBe("en-US");
  expect(loadVoiceWhisperEndpoint()).toContain("groq.com");
  expect(loadVoiceWhisperModel()).toBe("whisper-large-v3-turbo");

  saveVoiceEngine("whisper");
  saveVoiceLanguage("hi-IN");
  saveVoiceWhisperEndpoint("http://127.0.0.1:8080/inference");
  saveVoiceWhisperModel("whisper-1");

  expect(loadVoiceEngine()).toBe("whisper");
  expect(loadVoiceLanguage()).toBe("hi-IN");
  expect(loadVoiceWhisperEndpoint()).toBe("http://127.0.0.1:8080/inference");
  expect(loadVoiceWhisperModel()).toBe("whisper-1");
});

it("records audio and invokes Whisper transcription in whisper mode", async () => {
  saveVoiceEngine("whisper");
  saveVoiceLanguage("hi-IN");
  saveVoiceWhisperApiKey("gsk_test_key");

  draftText = "Hello";
  caret = 5;

  const stopTrack = vi.fn();
  vi.stubGlobal("navigator", {
    language: "en-US",
    mediaDevices: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: stopTrack }],
      }),
    },
  });

  class FakeMediaRecorder {
    mimeType = "audio/webm";
    state = "inactive";
    private listeners = new Map<string, ((event: { data?: Blob }) => void)[]>();
    static isTypeSupported = () => true;
    addEventListener(
      type: string,
      cb: (event: { data?: Blob }) => void,
    ) {
      const list = this.listeners.get(type) ?? [];
      list.push(cb);
      this.listeners.set(type, list);
    }
    start() {
      this.state = "recording";
      for (const cb of this.listeners.get("dataavailable") ?? []) {
        cb({ data: new Blob(["abc"], { type: "audio/webm" }) });
      }
    }
    stop() {
      this.state = "inactive";
      for (const cb of this.listeners.get("stop") ?? []) {
        cb({});
      }
    }
  }
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  mocks.invoke.mockResolvedValueOnce("bhai build krdo");

  await act(async () => {
    latest.start();
    await Promise.resolve();
    await Promise.resolve();
  });

  await act(async () => {
    latest.stop("tap");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mocks.invoke).toHaveBeenCalledWith(
    "voice_dictation_transcribe_whisper",
    expect.objectContaining({
      apiKey: "gsk_test_key",
      language: "hi-IN",
      model: "whisper-large-v3-turbo",
      mimeType: "audio/webm",
    }),
  );
  expect(draftText).toBe("Hello bhai build krdo");
  expect(stopTrack).toHaveBeenCalled();
});
