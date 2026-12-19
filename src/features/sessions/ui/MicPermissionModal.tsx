import { Mic } from "../../../shared/ui/icons";
import { Modal } from "../../../shared/ui/Modal";

export type MicPermissionModalMode = "prompt" | "blocked";

export type MicPermissionModalProps = {
  mode: MicPermissionModalMode;
  onAllow: () => void;
  onDeny: () => void;
};

/** In-app PulseCode GUI prompt for microphone permission before voice dictation starts. */
export function MicPermissionModal({
  mode,
  onAllow,
  onDeny,
}: MicPermissionModalProps) {
  const blocked = mode === "blocked";

  return (
    <Modal
      onClose={onDeny}
      size="sm"
      title={blocked ? "Microphone access blocked" : "Allow microphone access"}
      description={
        blocked
          ? "System permission required"
          : "Voice dictation in PulseCode"
      }
    >
      <div className="flex flex-col gap-4 px-4 pt-3 pb-4">
        <div className="flex items-start gap-3 rounded-xl border border-content/8 bg-content/[0.03] p-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent/15 text-accent">
            <Mic size={18} strokeWidth={1.8} />
          </div>
          <div className="min-w-0 flex-1 space-y-1 text-[13px] leading-relaxed text-content/85">
            {blocked ? (
              <p>
                PulseCode could not access your microphone. Enable Microphone
                access for PulseCode in your system privacy settings, then try
                again.
              </p>
            ) : (
              <>
                <p>
                  PulseCode needs access to your microphone for live voice
                  dictation and audio waveform feedback.
                </p>
                <p className="text-[12px] text-content/50">
                  Audio is only captured while recording is active.
                </p>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onDeny}
            className="h-8 rounded-lg border border-content/12 px-3 text-[12.5px] font-medium text-content/75 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {blocked ? "Close" : "Not now"}
          </button>
          <button
            type="button"
            onClick={onAllow}
            className="h-8 rounded-lg bg-accent px-3.5 text-[12.5px] font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1"
          >
            {blocked ? "Try again" : "Allow microphone"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
