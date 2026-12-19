import type { CSSProperties } from "react";

/** Shared image-only treatment for the chat pane and both background previews. */
export function GradientBlurBackground({
  className = "",
  style,
  previewMode,
}: {
  className?: string;
  style?: CSSProperties;
  previewMode?: "empty" | "session";
}) {
  return (
    <div
      aria-hidden
      data-preview-mode={previewMode}
      className={`gradient-blur-background ${className}`}
      style={style}
    >
      <span className="gradient-blur-background-soft" />
      <span className="gradient-blur-background-strong" />
    </div>
  );
}
