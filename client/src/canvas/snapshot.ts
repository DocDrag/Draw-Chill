export interface EncodedLayerImage {
  mime: 0 | 1; // 0 = image/webp, 1 = image/png
  bytes: Uint8Array;
}

/**
 * Encodes a canvas layer to raw binary WebP (with automatic PNG fallback).
 * Never uses base64 to save ~33% bandwidth.
 */
export async function encodeCanvasImage(canvas: HTMLCanvasElement): Promise<EncodedLayerImage> {
  const tryBlob = (type: string, quality?: number): Promise<Blob | null> =>
    new Promise((resolve) => {
      try {
        canvas.toBlob((b) => resolve(b), type, quality);
      } catch {
        resolve(null);
      }
    });

  let blob = await tryBlob('image/webp', 0.86);
  let mime: 0 | 1 = 0;

  if (!blob || blob.type !== 'image/webp') {
    blob = await tryBlob('image/png');
    mime = 1;
  }

  if (!blob) {
    throw new Error('Failed to encode layer canvas');
  }

  const buf = await blob.arrayBuffer();
  return { mime, bytes: new Uint8Array(buf) };
}

/**
 * Decodes binary WebP/PNG bytes off the main thread using createImageBitmap when available.
 */
export async function decodeImageBytes(
  mime: 0 | 1,
  bytes: Uint8Array
): Promise<ImageBitmap | HTMLImageElement> {
  const type = mime === 0 ? 'image/webp' : 'image/png';
  // Copy into a fresh ArrayBuffer-backed Uint8Array for strict TS 5.7+ BlobPart typing.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type });

  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob);
    } catch {
      // Fall through to HTMLImageElement fallback.
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export function releaseDecodedImage(img: ImageBitmap | HTMLImageElement): void {
  if (typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap) {
    img.close();
  }
}
