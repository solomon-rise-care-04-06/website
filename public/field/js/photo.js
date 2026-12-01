// Photo compression on the phone (plan §3.4).
//
// A camera photo is 3–6 MB. Agents pay for every byte, and the 2 GB phone
// can't hold many full-size images in memory, so each photo is shrunk right
// after it's taken, ONE AT A TIME:
//   long edge 1600 px, JPEG quality 0.75 -> about 250–400 KB
//   still over 500 KB? re-encode at 0.6, then shrink the size until it fits
// Drawing through a canvas also throws away all EXIF data, including the GPS
// position the camera embeds (the server strips it again with sharp).
// (Python equivalent: Pillow's Image.thumbnail() + save(quality=75), without
// passing exif=.)
export const LONG_EDGE = 1600;
export const THUMB_EDGE = 320;
export const MAX_BYTES = 500 * 1024;

export async function compressPhoto(file) {
  // imageOrientation 'from-image' applies the EXIF rotation BEFORE we drop
  // the EXIF, so portrait photos don't end up sideways.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    let edge = LONG_EDGE;
    let main = await encode(bitmap, edge, 0.75);
    if (main.blob.size > MAX_BYTES) main = await encode(bitmap, edge, 0.6);
    // Very detailed scenes can still be too big; step the size down 15% at
    // a time rather than crushing the quality further.
    while (main.blob.size > MAX_BYTES && edge > 800) {
      edge = Math.round(edge * 0.85);
      main = await encode(bitmap, edge, 0.6);
    }
    const thumb = await encode(bitmap, THUMB_EDGE, 0.7);
    return {
      blob: main.blob,
      thumb: thumb.blob,
      width: main.width,
      height: main.height,
      bytes: main.blob.size,
      sha256: await sha256Hex(main.blob),
    };
  } finally {
    // Free the decoded pixels now instead of waiting for garbage collection:
    // a 12 MP bitmap is ~48 MB of RAM (plan §6: no blobs held between saves).
    bitmap.close();
  }
}

async function encode(bitmap, longEdge, quality) {
  const scale = Math.min(1, longEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);

  // OffscreenCanvas when available (no DOM needed); plain canvas otherwise.
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return { blob, width, height };
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  canvas.width = 0; // releases the canvas memory on some Android builds
  return { blob, width, height };
}

// SHA-256 of the compressed bytes: the server uses it for the
// duplicate-photo alert, and it lets the upload be checked end to end.
export async function sha256Hex(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
