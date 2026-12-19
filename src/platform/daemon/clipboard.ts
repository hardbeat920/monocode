export async function copyText(text: string): Promise<void> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
  }
}

export async function readClipboardImage(): Promise<File> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.read) {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((t) => t.startsWith("image/"));
      if (imageType) {
        const blob = await item.getType(imageType);
        const ext = imageType.split("/")[1] ?? "png";
        return new File([blob], `clipboard.${ext}`, { type: imageType });
      }
    }
  }
  throw new Error("No image found in browser clipboard");
}
