export interface FloodFillParams {
  width: number;
  height: number;
  startX: number;
  startY: number;
  referenceData: Uint8ClampedArray;
  targetData: Uint8ClampedArray;
  fillRgba: [number, number, number, number];
  tolerance: number; // 0..100
  preserveAlpha?: boolean; // When Alpha Lock is ON, keep original layer alpha untouched
}

export interface FloodFillResult {
  changed: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  resultBuffer: ArrayBuffer;
}

/**
 * Iterative scanline flood fill with O(W*H) visited guard and 1px anti-alias
 * seam under-fill (destination-over) so lineart edges have no white halo.
 * Pure TypeScript (no DOM dependencies) so it runs in both Web Worker and Node tests.
 */
export function scanlineFloodFill(params: FloodFillParams): FloodFillResult {
  const { width, height, referenceData, targetData, fillRgba, tolerance, preserveAlpha = false } = params;
  const sx = Math.floor(params.startX);
  const sy = Math.floor(params.startY);

  const out = new Uint8ClampedArray(targetData.length);
  out.set(targetData);

  if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
    return { changed: false, minX: 0, minY: 0, maxX: 0, maxY: 0, resultBuffer: out.buffer };
  }

  // With Alpha Lock ON, refuse filling starting on a fully transparent pixel.
  if (preserveAlpha && targetData[(sy * width + sx) * 4 + 3] === 0) {
    return { changed: false, minX: 0, minY: 0, maxX: 0, maxY: 0, resultBuffer: out.buffer };
  }

  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const tolByte = Math.max(0, Math.min(255, Math.round((tolerance / 100) * 255)));

  const seedIdx = (sy * width + sx) * 4;
  const sr = referenceData[seedIdx];
  const sg = referenceData[seedIdx + 1];
  const sb = referenceData[seedIdx + 2];
  const sa = referenceData[seedIdx + 3];

  const [fr, fg, fb, faByte] = fillRgba;
  const fa = Math.max(0, Math.min(255, Math.round(faByte))) / 255;

  const matches = (pixelIndex: number): boolean => {
    const i = pixelIndex * 4;
    if (preserveAlpha && targetData[i + 3] === 0) return false;
    return (
      Math.abs(referenceData[i] - sr) <= tolByte &&
      Math.abs(referenceData[i + 1] - sg) <= tolByte &&
      Math.abs(referenceData[i + 2] - sb) <= tolByte &&
      Math.abs(referenceData[i + 3] - sa) <= tolByte
    );
  };

  if (!matches(sy * width + sx)) {
    return { changed: false, minX: 0, minY: 0, maxX: 0, maxY: 0, resultBuffer: out.buffer };
  }

  // Stack holds packed (y * width + x) seed coordinates for horizontal scanlines.
  const stack: number[] = [sy * width + sx];
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  while (stack.length > 0) {
    const seed = stack.pop()!;
    if (visited[seed]) continue;

    const y = Math.floor(seed / width);
    let xLeft = seed - y * width;
    let xRight = xLeft;

    // Expand left
    while (xLeft > 0 && !visited[y * width + xLeft - 1] && matches(y * width + xLeft - 1)) {
      xLeft--;
    }
    // Expand right
    while (xRight < width - 1 && !visited[y * width + xRight + 1] && matches(y * width + xRight + 1)) {
      xRight++;
    }

    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (xLeft < minX) minX = xLeft;
    if (xRight > maxX) maxX = xRight;

    let addedAbove = false;
    let addedBelow = false;

    for (let x = xLeft; x <= xRight; x++) {
      const pIdx = y * width + x;
      visited[pIdx] = 1;

      const i = pIdx * 4;
      if (preserveAlpha) {
        if (fa > 0) {
          out[i] = Math.round(fr * fa + out[i] * (1 - fa));
          out[i + 1] = Math.round(fg * fa + out[i + 1] * (1 - fa));
          out[i + 2] = Math.round(fb * fa + out[i + 2] * (1 - fa));
          // Keep original layer alpha untouched.
        }
      } else if (faByte >= 255) {
        out[i] = fr;
        out[i + 1] = fg;
        out[i + 2] = fb;
        out[i + 3] = 255;
      } else if (fa > 0) {
        // Source-over blend for translucent fill
        const dstA = out[i + 3] / 255;
        const outA = fa + dstA * (1 - fa);
        if (outA > 0) {
          out[i] = Math.round((fr * fa + out[i] * dstA * (1 - fa)) / outA);
          out[i + 1] = Math.round((fg * fa + out[i + 1] * dstA * (1 - fa)) / outA);
          out[i + 2] = Math.round((fb * fa + out[i + 2] * dstA * (1 - fa)) / outA);
          out[i + 3] = Math.round(outA * 255);
        }
      }

      if (y > 0) {
        const up = pIdx - width;
        if (!visited[up] && matches(up)) {
          if (!addedAbove) {
            stack.push(up);
            addedAbove = true;
          }
        } else {
          addedAbove = false;
        }
      }

      if (y < height - 1) {
        const down = pIdx + width;
        if (!visited[down] && matches(down)) {
          if (!addedBelow) {
            stack.push(down);
            addedBelow = true;
          }
        } else {
          addedBelow = false;
        }
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { changed: false, minX: 0, minY: 0, maxX: 0, maxY: 0, resultBuffer: out.buffer };
  }

  // 1px anti-alias seam under-fill (destination-over) around visited interior boundary.
  if (fa > 0 && !preserveAlpha) {
    const padMinX = Math.max(0, minX - 1);
    const padMaxX = Math.min(width - 1, maxX + 1);
    const padMinY = Math.max(0, minY - 1);
    const padMaxY = Math.min(height - 1, maxY + 1);

    for (let y = padMinY; y <= padMaxY; y++) {
      const rowOff = y * width;
      for (let x = padMinX; x <= padMaxX; x++) {
        const pIdx = rowOff + x;
        if (visited[pIdx]) continue;

        const hasVisitedNeighbor =
          (x > 0 && visited[pIdx - 1] === 1) ||
          (x < width - 1 && visited[pIdx + 1] === 1) ||
          (y > 0 && visited[pIdx - width] === 1) ||
          (y < height - 1 && visited[pIdx + width] === 1);

        if (!hasVisitedNeighbor) continue;

        const i = pIdx * 4;
        const dstAlphaByte = out[i + 3];
        if (dstAlphaByte >= 245) continue;

        const dstA = dstAlphaByte / 255;
        const outA = dstA + fa * (1 - dstA);
        if (outA <= 0) continue;

        out[i] = Math.round((out[i] * dstA + fr * fa * (1 - dstA)) / outA);
        out[i + 1] = Math.round((out[i + 1] * dstA + fg * fa * (1 - dstA)) / outA);
        out[i + 2] = Math.round((out[i + 2] * dstA + fb * fa * (1 - dstA)) / outA);
        out[i + 3] = Math.round(outA * 255);

        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  return {
    changed: true,
    minX,
    minY,
    maxX,
    maxY,
    resultBuffer: out.buffer,
  };
}
