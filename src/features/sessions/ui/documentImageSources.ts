import type { Element, Root } from "hast";

/*
 * A Markdown document's images are paths in its project, which MarkdownImage
 * resolves and keeps inside the project itself. rehype-harden would rebase
 * them as URLs first, turning `../a.png` into `/a.png` and dropping a bare
 * `a.png`, so a document holds each image's path aside while harden runs and
 * puts it back afterwards. Links are still hardened as usual.
 */

/*
 * Newer harden versions clone the tree, so a WeakMap keyed by the original
 * element would lose the held path. Keep it on the node itself as a temporary
 * property that harden preserves, and remove it when restoring.
 */
const HELD_SOURCE_PROPERTY = "dataDocumentImageSource";

/** A source harden keeps, so the image is still there to take its path back. */
const PLACEHOLDER_SRC = "/";

function eachImage(node: Root | Element, visit: (image: Element) => void) {
  for (const child of node.children) {
    if (child.type !== "element") continue;
    if (child.tagName === "img") visit(child);
    eachImage(child, visit);
  }
}

/** Runs just before harden. */
export function rehypeHoldImageSources() {
  return (tree: Root) =>
    eachImage(tree, (image) => {
      const src = image.properties.src;
      image.properties[HELD_SOURCE_PROPERTY] =
        typeof src === "string" ? src : "";
      image.properties.src = PLACEHOLDER_SRC;
    });
}

/** Runs just after harden. */
export function rehypeRestoreImageSources() {
  return (tree: Root) =>
    eachImage(tree, (image) => {
      const src = image.properties[HELD_SOURCE_PROPERTY];
      if (typeof src !== "string") return;
      delete image.properties[HELD_SOURCE_PROPERTY];
      image.properties.src = src;
    });
}
