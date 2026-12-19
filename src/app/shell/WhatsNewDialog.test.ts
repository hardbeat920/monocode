import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WhatsNewBody } from "./WhatsNewDialog";

describe("WhatsNewBody", () => {
  it("renders the version notes without the changelog heading", () => {
    const markup = renderToStaticMarkup(
      createElement(WhatsNewBody, { version: "0.1.8" }),
    );

    // The structured comparison renders the notes, never the raw heading.
    expect(markup).toContain("Answer Approvals From Your Phone");
    expect(markup).toContain("What&#x27;s new in PulseCode 0.1.8");
    expect(markup).not.toContain("## [0.1.8]");
  });

  it("renders PulseCode 0.1.1+ previous vs current comparison split into Major and Minor changes", () => {
    const markup = renderToStaticMarkup(
      createElement(WhatsNewBody, {
        version: "0.1.3",
        previousVersion: "0.1.1",
      }),
    );

    expect(markup).toContain("v0.1.1");
    expect(markup).toContain("v0.1.3");
    expect(markup).toContain("Major changes");
    expect(markup).toContain("Minor changes &amp; fixes");
    expect(markup).toContain("Across 2 releases");
    expect(markup).not.toContain("scripts/bump-version.mjs");
    expect(markup).not.toContain(".githooks/pre-push");
  });

  it("does not render workspace file-type icon badges inside release note items", () => {
    const markup = renderToStaticMarkup(
      createElement(WhatsNewBody, {
        version: "0.1.6",
        previousVersion: "0.1.5",
      }),
    );

    expect(markup).toContain("PulseCode Mobile Branding");
    expect(markup).not.toContain("website/src/lib/site.ts");
    expect(markup).not.toContain('role="link"');
  });
});
