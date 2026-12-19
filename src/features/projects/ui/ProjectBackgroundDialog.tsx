import { useState, type ReactNode } from "react";
import { Loader } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import {
  CHAT_BACKGROUND_OPACITY_DEFAULT,
  CHAT_BACKGROUND_OPACITY_MAX,
  CHAT_BACKGROUND_OPACITY_MIN,
  chatBackgroundSrc,
  loadChatBackgroundEmptyOpacity,
  loadChatBackgroundFraming,
  loadChatBackgroundPath,
  loadChatBackgroundSessionOpacity,
  loadChatBackgroundScope,
  loadNewThreadBackgroundEffect,
  NEW_THREAD_BACKGROUND_EFFECT_DEFAULT,
  NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS,
  NEW_THREAD_BACKGROUND_EFFECT_LABELS,
  NEW_THREAD_BACKGROUND_EFFECTS,
  type ChatBackgroundScope,
  type NewThreadBackgroundEffect,
} from "../../settings/model/appearance";
import {
  DEFAULT_BACKGROUND_FRAMING,
  normalizeBackgroundFraming,
  type BackgroundFraming,
} from "../../settings/model/backgroundFraming";
import {
  BackgroundCropPreview,
  type BackgroundPreviewMode,
} from "../../settings/ui/BackgroundCropPreview";
import {
  clearProjectChatBackground,
  pickAndSaveProjectChatBackground,
  projectChatBackgroundSrc,
} from "../model/chatBackground";
import {
  clearProjectChatBackgroundSetting,
  loadProjectChatBackgroundSettings,
  projectChatBackgroundImageRevision,
  saveProjectChatBackgroundSettings,
} from "../model/projectChatBackground";
import { useProjectBackgroundEffect } from "./useProjectBackgroundEffect";

type Props = {
  project: string;
  name: string;
  /**
   * Only the image (and its crop/framing) can change: it shows as a dimmed Haze
   * on every chat, and nothing falls back to the global background. A Mono's
   * chat is like this.
   */
  locked?: boolean;
  onClose: () => void;
};

/** What a locked background always looks like. */
const LOCKED_LOOK = {
  emptyOpacity: CHAT_BACKGROUND_OPACITY_DEFAULT,
  sessionOpacity: CHAT_BACKGROUND_OPACITY_DEFAULT,
  scope: "all",
  effect: "gradient-blur",
} as const;

export function ProjectBackgroundDialog({
  project,
  name,
  locked = false,
  onClose,
}: Props) {
  const initial = loadProjectChatBackgroundSettings(project);
  const [path, setPath] = useState(initial?.path ?? null);
  const [emptyOpacity, setEmptyOpacity] = useState(
    locked
      ? LOCKED_LOOK.emptyOpacity
      : (initial?.emptyOpacity ?? loadChatBackgroundEmptyOpacity()),
  );
  const [sessionOpacity, setSessionOpacity] = useState(
    locked
      ? LOCKED_LOOK.sessionOpacity
      : (initial?.sessionOpacity ?? loadChatBackgroundSessionOpacity()),
  );
  const [scope, setScope] = useState<ChatBackgroundScope>(
    locked ? LOCKED_LOOK.scope : (initial?.scope ?? loadChatBackgroundScope()),
  );
  const [effect, setEffect] = useState<NewThreadBackgroundEffect>(
    locked
      ? LOCKED_LOOK.effect
      : (initial?.effect ?? NEW_THREAD_BACKGROUND_EFFECT_DEFAULT),
  );
  const [framing, setFraming] = useState<BackgroundFraming>(() =>
    initial ? normalizeBackgroundFraming(initial) : DEFAULT_BACKGROUND_FRAMING,
  );
  const [previewMode, setPreviewMode] =
    useState<BackgroundPreviewMode>("empty");
  const [revision, setRevision] = useState(projectChatBackgroundImageRevision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const globalPath = loadChatBackgroundPath();
  const rawProjectSrc = path ? projectChatBackgroundSrc(path, revision) : null;
  const effectPreviewSrc = useProjectBackgroundEffect(path, effect, revision);
  const previewSrc = path
    ? (effectPreviewSrc ?? rawProjectSrc)
    : locked
      ? null
      : chatBackgroundSrc(globalPath);
  const previewEffect =
    path || locked ? effect : loadNewThreadBackgroundEffect();
  const previewFraming = path
    ? framing
    : locked
      ? DEFAULT_BACKGROUND_FRAMING
      : loadChatBackgroundFraming();

  const save = (
    nextPath: string,
    nextEmptyOpacity: number,
    nextSessionOpacity: number,
    nextScope: ChatBackgroundScope,
    nextEffect: NewThreadBackgroundEffect,
    nextFraming: BackgroundFraming,
    imageChanged = false,
  ) => {
    saveProjectChatBackgroundSettings(
      project,
      {
        path: nextPath,
        emptyOpacity: nextEmptyOpacity,
        sessionOpacity: nextSessionOpacity,
        scope: nextScope,
        effect: nextEffect,
        positionX: nextFraming.positionX,
        positionY: nextFraming.positionY,
        zoom: nextFraming.zoom,
      },
      imageChanged,
    );
    setRevision(projectChatBackgroundImageRevision());
  };

  const choose = async () => {
    setBusy(true);
    setError(null);
    try {
      const nextPath = await pickAndSaveProjectChatBackground(project);
      if (!nextPath) return;
      setFraming(DEFAULT_BACKGROUND_FRAMING);
      save(
        nextPath,
        emptyOpacity,
        sessionOpacity,
        scope,
        effect,
        DEFAULT_BACKGROUND_FRAMING,
        true,
      );
      setPath(nextPath);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeImage = async () => {
    setBusy(true);
    setError(null);
    try {
      await clearProjectChatBackground(project);
      clearProjectChatBackgroundSetting(project);
      setPath(null);
      setFraming(DEFAULT_BACKGROUND_FRAMING);
      if (!locked) {
        setEmptyOpacity(loadChatBackgroundEmptyOpacity());
        setSessionOpacity(loadChatBackgroundSessionOpacity());
        setScope(loadChatBackgroundScope());
        setEffect(NEW_THREAD_BACKGROUND_EFFECT_DEFAULT);
      }
      setRevision(projectChatBackgroundImageRevision());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const updateOpacity = (kind: "empty" | "session", percent: number) => {
    const next = Math.min(
      CHAT_BACKGROUND_OPACITY_MAX,
      Math.max(CHAT_BACKGROUND_OPACITY_MIN, percent / 100),
    );
    const nextEmptyOpacity = kind === "empty" ? next : emptyOpacity;
    const nextSessionOpacity = kind === "session" ? next : sessionOpacity;
    if (kind === "empty") setEmptyOpacity(next);
    else setSessionOpacity(next);
    setPreviewMode(kind);
    if (path) {
      save(path, nextEmptyOpacity, nextSessionOpacity, scope, effect, framing);
    }
  };

  const updateScope = (next: ChatBackgroundScope) => {
    setScope(next);
    if (path) save(path, emptyOpacity, sessionOpacity, next, effect, framing);
  };

  const updateEffect = (next: NewThreadBackgroundEffect) => {
    setEffect(next);
    if (path) save(path, emptyOpacity, sessionOpacity, scope, next, framing);
  };

  const updateFraming = (next: BackgroundFraming) => {
    const normalized = normalizeBackgroundFraming(next);
    setFraming(normalized);
    if (path) {
      save(path, emptyOpacity, sessionOpacity, scope, effect, normalized);
    }
  };

  return (
    <Modal
      title="Background Image"
      description={`Choose a background image for ${name}`}
      size="sm"
      fitViewport
      onClose={onClose}
    >
      <div className="flex flex-col gap-5 p-4">
        <div>
          <BackgroundCropPreview
            src={previewSrc}
            measureSrc={rawProjectSrc ?? previewSrc}
            effect={previewEffect}
            emptyOpacity={emptyOpacity}
            sessionOpacity={sessionOpacity}
            scope={scope}
            framing={previewFraming}
            interactive={Boolean(path)}
            previewMode={locked ? "empty" : previewMode}
            onPreviewModeChange={setPreviewMode}
            onFramingChange={updateFraming}
            busy={busy}
            heightClassName="h-52"
            showModeToggle={!locked}
          />
          <button
            type="button"
            onClick={() => void choose()}
            disabled={busy}
            className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-md border border-content/10 px-2.5 py-1.5 text-[12px] text-content/70 hover:bg-content/10 hover:text-content disabled:opacity-40"
          >
            {busy ? (
              <Loader className="size-3.5 animate-spin" aria-hidden />
            ) : null}
            {path ? "Change image" : "Choose image"}
          </button>
          <p className="mt-1.5 text-[11px] leading-relaxed text-content/45">
            {locked
              ? `Shown behind ${name}'s chat, dimmed with the Haze effect.`
              : path
                ? "This image overrides the global background for this project."
                : "This project currently follows the global Appearance setting."}
          </p>
          {error ? (
            <p className="mt-1.5 text-[12px] text-red-400">{error}</p>
          ) : null}
        </div>

        {path && !locked ? (
          <div className="border-t border-stroke pt-4">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <span className="text-[13px] font-medium text-content">
                  Background effect
                </span>
                <p className="text-[11px] text-content/45 line-clamp-1">
                  {NEW_THREAD_BACKGROUND_EFFECT_DESCRIPTIONS[effect]}
                </p>
              </div>
              <div className="w-36 shrink-0">
                <SearchableSelect
                  label="Project background effect"
                  variant="transparent"
                  value={effect}
                  options={NEW_THREAD_BACKGROUND_EFFECTS.map((option) => ({
                    value: option,
                    label: NEW_THREAD_BACKGROUND_EFFECT_LABELS[option],
                  }))}
                  onChange={(next) =>
                    updateEffect(next as NewThreadBackgroundEffect)
                  }
                  searchable={false}
                  align="end"
                />
              </div>
            </div>
          </div>
        ) : null}

        {locked ? null : (
          <>
            <ProjectBackgroundRow label="Show on">
              <div
                role="radiogroup"
                aria-label="Show project background on"
                className="grid w-44 grid-cols-2 gap-0.5 rounded-md border border-content/10 p-0.5 text-[12px]"
              >
                {[
                  { value: "empty" as const, label: "Empty only" },
                  { value: "all" as const, label: "All sessions" },
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={scope === option.value}
                    onClick={() => updateScope(option.value)}
                    className={`rounded-[5px] px-1.5 py-1 ${
                      scope === option.value
                        ? "bg-selection text-content"
                        : "text-content/50 hover:text-content"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </ProjectBackgroundRow>

            <ProjectBackgroundRow label="Empty chat visibility">
              <div className="flex w-56 items-center gap-3">
                <input
                  type="range"
                  min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
                  max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
                  value={Math.round(emptyOpacity * 100)}
                  aria-label="Project background visibility in empty chats"
                  className="sidebar-opacity-slider min-w-0 flex-1"
                  onChange={(event) =>
                    updateOpacity("empty", Number(event.target.value))
                  }
                />
                <span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-content">
                  {Math.round(emptyOpacity * 100)}%
                </span>
              </div>
            </ProjectBackgroundRow>

            <ProjectBackgroundRow label="Session visibility">
              <div className="flex w-56 items-center gap-3">
                <input
                  type="range"
                  min={Math.round(CHAT_BACKGROUND_OPACITY_MIN * 100)}
                  max={Math.round(CHAT_BACKGROUND_OPACITY_MAX * 100)}
                  value={Math.round(sessionOpacity * 100)}
                  aria-label="Project background visibility in sessions"
                  className="sidebar-opacity-slider min-w-0 flex-1"
                  onChange={(event) =>
                    updateOpacity("session", Number(event.target.value))
                  }
                />
                <span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-content">
                  {Math.round(sessionOpacity * 100)}%
                </span>
              </div>
            </ProjectBackgroundRow>
          </>
        )}

        {path ? (
          <button
            type="button"
            onClick={() => void removeImage()}
            disabled={busy}
            className="w-full rounded-md border border-content/10 px-2.5 py-1.5 text-[12px] text-red-400 hover:border-red-400/40 hover:bg-red-400/10 disabled:opacity-40"
          >
            Remove background image
          </button>
        ) : null}
      </div>
    </Modal>
  );
}

function ProjectBackgroundRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-stroke pt-4">
      <span className="text-[13px] font-medium text-content">{label}</span>
      {children}
    </div>
  );
}
