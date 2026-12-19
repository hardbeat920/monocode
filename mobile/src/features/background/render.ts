import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { decode } from "jpeg-js";
import { Dimensions } from "react-native";

import { ditherPixels, encodePng, fadeOut } from "./dither";
import {
  DEFAULT_FRAMING,
  framingKey,
  sourceCropRect,
  type BackgroundFraming,
} from "./framing";

/**
 * The tallest a rendered background is kept. The dither is drawn per pixel in
 * JS, so this bounds its cost; it is about the screen's height in points times
 * two, enough that its dots stay fine on the phone.
 */
const MAX_HEIGHT = 1600;

/** Cap stored uncropped originals at 2048px on their longest edge (matching desktop). */
const MAX_IMPORT_EDGE = 2048;

/** Where picked photos are kept at full aspect so they can be re-framed anytime. */
export const BACKGROUNDS = new Directory(Paths.document, "backgrounds");
/** Their dithered renders, which can be redrawn whenever framing changes or they go missing. */
const RENDERS = new Directory(Paths.cache, "background-dither");

function ensure(directory: Directory) {
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
}

/**
 * Preserves the picked photo's full aspect ratio, scaling down only if larger
 * than MAX_IMPORT_EDGE, and saves it as a JPEG at `destination`.
 */
export async function prepareImage(uri: string, destination: File) {
  const image = await ImageManipulator.manipulate(uri).renderAsync();
  const context = ImageManipulator.manipulate(image);
  if (image.width > MAX_IMPORT_EDGE || image.height > MAX_IMPORT_EDGE) {
    if (image.width >= image.height) context.resize({ width: MAX_IMPORT_EDGE });
    else context.resize({ height: MAX_IMPORT_EDGE });
  }
  const prepared = await (
    await context.renderAsync()
  ).saveAsync({
    format: SaveFormat.JPEG,
    compress: 0.9,
  });
  ensure(destination.parentDirectory);
  if (destination.exists) destination.delete();
  new File(prepared.uri).move(destination);
}

/** A render's file. Named for framing, dither, and fade so re-framing or dither updates produce a fresh render. */
const renderFile = (key: string, framing: BackgroundFraming) =>
  new File(RENDERS, `${key}.${framingKey(framing)}.bayer2.clear.png`);

/**
 * Crops the stored photo at `uri` using `framing` to match the phone screen's
 * shape, dithers it, and bakes the fade-out alpha into a cached PNG file URI.
 */
export async function renderDither(
  uri: string,
  key: string,
  framing: BackgroundFraming = DEFAULT_FRAMING,
) {
  ensure(RENDERS);
  const output = renderFile(key, framing);
  if (output.exists) return output.uri;

  const screen = Dimensions.get("screen");
  const aspect = screen.width / screen.height;
  const image = await ImageManipulator.manipulate(uri).renderAsync();
  const crop = sourceCropRect(image.width, image.height, aspect, framing);
  const context = ImageManipulator.manipulate(image).crop(crop);
  if (crop.height > MAX_HEIGHT) context.resize({ height: MAX_HEIGHT });
  const cropped = await (
    await context.renderAsync()
  ).saveAsync({
    format: SaveFormat.JPEG,
    compress: 0.92,
  });

  const tempFile = new File(cropped.uri);
  let jpeg: Uint8Array;
  try {
    jpeg = await tempFile.bytes();
  } finally {
    if (tempFile.exists) tempFile.delete();
  }

  const { width, height, data } = decode(jpeg, { useTArray: true, formatAsRGBA: true });
  const pixels = fadeOut({ width, height, pixels: ditherPixels({ width, height, pixels: data }) });
  forgetRenders(key);
  output.create({ overwrite: true });
  output.write(encodePng(width, height, pixels));
  return output.uri;
}

/** Forgets every render of `key`, as its image changed, was re-framed, or was removed. */
export function forgetRenders(key: string) {
  if (!RENDERS.exists) return;
  for (const render of RENDERS.list())
    if (render instanceof File && render.name.startsWith(`${key}.`)) render.delete();
}
