/**
 * Pure helpers for photo capture + compression (Req 8.6). The dimension math is
 * separated from the canvas/DOM work so it is unit-testable without a browser.
 */

/** Allowed compressed output type — matches the shared media content-type allowlist. */
export const COMPRESSED_CONTENT_TYPE = 'image/jpeg';

/**
 * Scale `(width, height)` so the longest edge is at most `maxEdge`, preserving
 * aspect ratio. Images already within bounds are returned unchanged (never
 * upscaled). Dimensions are rounded to whole pixels.
 */
export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge || longest === 0) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Compress an image File/Blob to a JPEG no larger than `maxEdge` on its longest
 * side (Req 8.6: store a reasonably-sized pickup photo). Falls back to the
 * original blob when the browser canvas APIs are unavailable (e.g. tests).
 */
export async function compressImage(
  file: Blob,
  maxEdge = 1280,
  quality = 0.8,
): Promise<Blob> {
  if (
    typeof document === 'undefined' ||
    typeof createImageBitmap === 'undefined'
  ) {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = computeScaledDimensions(
      bitmap.width,
      bitmap.height,
      maxEdge,
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), COMPRESSED_CONTENT_TYPE, quality),
    );
    return blob ?? file;
  } catch {
    return file;
  }
}
