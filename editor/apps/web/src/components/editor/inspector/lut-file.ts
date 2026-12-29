import type { LUTData } from "@openreel/core";

/**
 * Parse a .cube LUT file
 *
 * Parse 3D LUT data from .cube files
 */
export function parseCubeLUT(content: string): LUTData {
  const lines = content.split("\n").map((line) => line.trim());
  let size = 0;
  const data: number[] = [];

  for (const line of lines) {
    // Skip comments and empty lines
    if (line.startsWith("#") || line === "") continue;

    // Parse LUT size
    if (line.startsWith("LUT_3D_SIZE")) {
      const parts = line.split(/\s+/);
      size = parseInt(parts[1], 10);
      if (isNaN(size) || size < 2 || size > 256) {
        throw new Error(`Invalid LUT size: ${parts[1]}`);
      }
      continue;
    }

    // Skip other metadata
    if (line.startsWith("TITLE") || line.startsWith("DOMAIN_")) continue;

    // Parse RGB values
    const values = line.split(/\s+/).map(parseFloat);
    if (values.length === 3 && values.every((v) => !isNaN(v))) {
      // Convert from 0-1 to 0-255
      data.push(
        Math.round(Math.max(0, Math.min(1, values[0])) * 255),
        Math.round(Math.max(0, Math.min(1, values[1])) * 255),
        Math.round(Math.max(0, Math.min(1, values[2])) * 255),
      );
    }
  }

  if (size === 0) {
    throw new Error("LUT size not specified in file");
  }

  const expectedLength = size * size * size * 3;
  if (data.length !== expectedLength) {
    throw new Error(
      `Invalid LUT data: expected ${expectedLength} values, got ${data.length}`,
    );
  }

  return {
    data: new Uint8Array(data),
    size,
    intensity: 1,
  };
}

/**
 * Parse a .3dl LUT file
 *
 * Parse 3D LUT data from .3dl files
 */
export function parse3dlLUT(content: string): LUTData {
  const lines = content.split("\n").map((line) => line.trim());
  const data: number[] = [];
  let size = 0;

  // First line should contain the mesh size
  for (const line of lines) {
    if (line === "" || line.startsWith("#")) continue;

    // Try to parse as mesh definition (first non-comment line)
    if (size === 0) {
      const meshValues = line.split(/\s+/).map(parseFloat);
      if (meshValues.length >= 1 && !isNaN(meshValues[0])) {
        // 3dl files typically have mesh points, calculate size
        // Common sizes: 17, 33, 65
        size = Math.round(Math.cbrt(meshValues.length / 3)) || 17;
        if (meshValues.length !== 3) continue;
        // Headerless input starts with an ordinary RGB triple.
      }
    }

    // Parse RGB values (3dl uses 0-4095 range typically)
    const values = line.split(/\s+/).map(parseFloat);
    if (values.length === 3 && values.every(Number.isFinite)) data.push(...values);
  }

  // Determine size from data length
  if (size === 0 || size * size * size * 3 !== data.length) {
    const calculatedSize = Math.round(Math.cbrt(data.length / 3));
    if (calculatedSize * calculatedSize * calculatedSize * 3 === data.length) {
      size = calculatedSize;
    } else {
      throw new Error("Could not determine LUT size from data");
    }
  }

  if (data.length === 0) {
    throw new Error("No valid LUT data found in file");
  }

  // One range for every sample. Scaling each triple independently blows
  // out dark values and used to interpret the first row differently.
  const max = data.reduce((a,b) => Math.max(a,b),0);
  const scale = max > 255 ? 4095 : max > 1 ? 255 : 1;
  return {
    data: Uint8Array.from(data, value => Math.round(Math.max(0, Math.min(1, value / scale)) * 255)),
    size,
    intensity: 1,
  };
}
