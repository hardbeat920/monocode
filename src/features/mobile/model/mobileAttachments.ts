import {
  attachmentsFromFiles,
  kindFromMime,
  mimeFromName,
} from "../../sessions/model/attachments";
import type { Attachment } from "../../sessions/model/session";

/** As the phone's composer allows; bounds what one command can stage. */
const MAX_MOBILE_ATTACHMENTS = 10;
/** Combined inline base64 limit matching mobile's MAX_TOTAL_BASE64 (~18 MiB raw). */
const MAX_MOBILE_TOTAL_BASE64 = 24 * 1024 * 1024;

/** True when a phone command carries any files, before any are staged. */
export function hasMobileAttachments(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/**
 * The files a phone sent with a message: either inline `{ name, mimeType, data }`
 * in base64, or already-staged `{ name, mimeType, path, size }` resolved from
 * chunked uploads on the desktop host (so large files never enter JS memory as base64).
 */
export async function mobileAttachments(value: unknown): Promise<Attachment[]> {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MOBILE_ATTACHMENTS)
    throw new Error(`Attach up to ${MAX_MOBILE_ATTACHMENTS} files`);
  const stagedRefs: Attachment[] = [];
  const files: File[] = [];
  let totalInlineBase64 = 0;
  for (const item of value) {
    const { name, mimeType, data, path, size } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || !name.trim() || name.length > 255)
      throw new Error("An attachment is missing its name");
    if (typeof path === "string" && path.trim()) {
      const resolvedMime =
        typeof mimeType === "string" && mimeType.trim() && mimeType !== "application/octet-stream"
          ? mimeType
          : mimeFromName(name);
      stagedRefs.push({
        id: crypto.randomUUID(),
        name,
        mimeType: resolvedMime,
        kind: kindFromMime(resolvedMime),
        size: typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : 0,
        path,
      });
      continue;
    }
    if (typeof data !== "string") throw new Error(`${name} has no contents`);
    totalInlineBase64 += data.length;
    if (totalInlineBase64 > MAX_MOBILE_TOTAL_BASE64)
      throw new Error("These attachments are too large to send together. Remove some and try again.");
    const type = typeof mimeType === "string" ? mimeType : "";
    files.push(new File([decodeBase64(data, name)], name, { type }));
  }
  if (files.length === 0) return stagedRefs;
  const staged = await attachmentsFromFiles(files);
  if (staged.length !== files.length) throw new Error("Desktop could not save an attachment");
  return [...stagedRefs, ...staged];
}

function decodeBase64(data: string, name: string): Uint8Array<ArrayBuffer> {
  let binary: string;
  try {
    binary = atob(data);
  } catch {
    throw new Error(`${name} could not be read`);
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
