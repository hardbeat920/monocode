import remend from "remend";
import { parseMarkdownIntoBlocks } from "streamdown";

export function isFenceBlock(content: string): boolean {
  return /^ {0,3}(?:`{3,}|~{3,})/.test(content);
}

/**
 * Repair incomplete prose after splitting it into blocks. Remend scans back
 * through the source for each emphasis/link marker; running it over a large
 * Markdown fence can become quadratic, even though its contents are literal.
 * The Markdown parser already accepts open fences, so leave those untouched.
 */
export function parseStreamingMarkdown(text: string): string[] {
  return parseMarkdownIntoBlocks(text).flatMap((block) => {
    if (isFenceBlock(block)) return [block];
    // Newer Streamdown keeps paragraph-separating newlines on the preceding
    // block. Repair the prose without them, then keep the separator as its own
    // block so the rendered block layout stays the same.
    const trailing = /\s+$/.exec(block)?.[0] ?? "";
    const body = trailing ? block.slice(0, -trailing.length) : block;
    if (!body) return [block];
    return trailing ? [remend(body), trailing] : [remend(body)];
  });
}
