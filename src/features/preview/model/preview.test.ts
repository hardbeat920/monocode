import { describe, expect, it } from "vitest";
import {
  beginNativeOverlayOcclusion,
  isNativeOverlayOccluded,
} from "../../../shared/hooks/useNativeOverlayOcclusion";
import { elementPillLabel, formatElementPromptBlock } from "./elementContext";
import { captureToAttachment, normalizePreviewUrl } from "./preview";

describe("preview URL & element helpers", () => {
  it("normalizes localhost/https URLs and blocks non-http schemes", () => {
    expect(normalizePreviewUrl("localhost:4100")).toBe("http://localhost:4100/");
    expect(normalizePreviewUrl("127.0.0.1:3000/login")).toBe(
      "http://127.0.0.1:3000/login",
    );
    expect(normalizePreviewUrl("https://usemono.dev/docs")).toBe(
      "https://usemono.dev/docs",
    );
    expect(normalizePreviewUrl("file:///etc/passwd")).toBeNull();
    expect(normalizePreviewUrl("javascript:alert(1)")).toBeNull();
    expect(normalizePreviewUrl("   ")).toBeNull();
  });

  it("formats element pills and compact prompt blocks", () => {
    const element = {
      id: "el-1",
      url: "http://localhost:4100/",
      selector: "button.cta",
      tag: "button",
      componentName: "PrimaryButton",
      outerHtml: '<button class="cta">Save</button>',
      styles: { display: "inline-flex", color: "rgb(255, 255, 255)" },
      rect: { x: 10, y: 20, width: 120.4, height: 36.2 },
    };
    expect(elementPillLabel(element)).toBe("<PrimaryButton> (120x36)");
    const block = formatElementPromptBlock(element);
    expect(block).toContain("<ui_element ");
    expect(block).toContain('component="PrimaryButton"');
    expect(block).toContain("display: inline-flex;");
    expect(block).toContain('<button class="cta">Save</button>');
  });

  it("tracks reference-counted native overlay occlusion idempotently", () => {
    expect(isNativeOverlayOccluded()).toBe(false);
    const releaseA = beginNativeOverlayOcclusion();
    const releaseB = beginNativeOverlayOcclusion();
    expect(isNativeOverlayOccluded()).toBe(true);
    releaseA();
    releaseA();
    expect(isNativeOverlayOccluded()).toBe(true);
    releaseB();
    expect(isNativeOverlayOccluded()).toBe(false);
  });

  it("converts captures into valid image attachments", () => {
    const attachment = captureToAttachment(
      {
        path: "C:/tmp/monocode-attachments/preview-1.png",
        width: 240,
        height: 80,
        byteSize: 1024,
      },
      "button.png",
    );
    expect(attachment).toMatchObject({
      name: "button.png",
      mimeType: "image/png",
      kind: "image",
      size: 1024,
      path: "C:/tmp/monocode-attachments/preview-1.png",
    });
  });
});
