import type { Attachment } from "../../sessions/model/session";

export type UiElementRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type UiElementContext = {
  id: string;
  url: string;
  selector: string;
  tag: string;
  componentName?: string;
  outerHtml: string;
  styles: Record<string, string>;
  rect: UiElementRect;
  screenshot?: Attachment;
};

export function elementPillLabel(element: UiElementContext): string {
  const base = element.componentName
    ? `<${element.componentName}>`
    : element.selector || `<${element.tag}>`;
  const dims = `${Math.round(element.rect.width)}x${Math.round(element.rect.height)}`;
  return `${base} (${dims})`;
}

export function formatElementPromptBlock(element: UiElementContext): string {
  const attrs = [
    `url=${JSON.stringify(element.url)}`,
    `selector=${JSON.stringify(element.selector)}`,
    ...(element.componentName
      ? [`component=${JSON.stringify(element.componentName)}`]
      : []),
    `size="${Math.round(element.rect.width)}x${Math.round(element.rect.height)}"`,
  ];
  const styleLines = Object.entries(element.styles)
    .slice(0, 16)
    .map(([key, value]) => `  ${key}: ${value};`)
    .join("\n");
  const lines = [`<ui_element ${attrs.join(" ")}>`];
  if (styleLines) {
    lines.push("styles:", styleLines);
  }
  if (element.outerHtml.trim()) {
    lines.push("html:", element.outerHtml.trim());
  }
  lines.push("</ui_element>");
  return lines.join("\n");
}
