/**
 * Spec-compliant ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1–6).
 * Supports up to 106 UTF-8 bytes (42-char EVM addresses, 44-char Solana addresses, EIP-681 URIs).
 * Zero external dependencies; renders a real scannable QR matrix with 4-module quiet zone.
 */

export interface QrMatrix {
  version: number;
  size: number;
  /** Row-major boolean grid (`modules[y][x] === true` means dark module). */
  modules: boolean[][];
}

interface VersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  alignmentCenters: readonly number[];
}

// ISO/IEC 18004 Table 9 — ECC Level M (00), Versions 1–6.
const VERSION_SPECS_M: readonly VersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, alignmentCenters: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, alignmentCenters: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, alignmentCenters: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, alignmentCenters: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, alignmentCenters: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, alignmentCenters: [6, 34] },
];

// GF(256) arithmetic with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

export function computeReedSolomonEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1]!;
    }
    rem[ecCount - 1] = 0;
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMul(gen[j + 1]!, factor);
    }
  }
  return rem;
}

function encodeDataCodewords(bytes: Uint8Array, totalDataCodewords: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit character count (Versions 1–9).
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i]!, 8);
  }

  const capacityBits = totalDataCodewords * 8;
  // Terminator (up to 4 zero bits).
  const terminator = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  // Pad to byte boundary.
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(totalDataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!;
    out[byteIdx++] = b;
  }

  // Alternating pad codewords 0xEC, 0x11.
  let padToggle = false;
  while (byteIdx < totalDataCodewords) {
    out[byteIdx++] = padToggle ? 0x11 : 0xec;
    padToggle = !padToggle;
  }
  return out;
}

function interleaveBlocks(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataPerBlock = spec.dataCodewords / spec.blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.subarray(b * dataPerBlock, (b + 1) * dataPerBlock);
    dataBlocks.push(slice);
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock));
  }
  const result = new Uint8Array(spec.dataCodewords + spec.blocks * spec.ecPerBlock);
  let idx = 0;
  for (let i = 0; i < dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      result[idx++] = dataBlocks[b]![i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      result[idx++] = ecBlocks[b]![i]!;
    }
  }
  return result;
}

/** Computes 15-bit BCH(15,5) + mask 0x5412 format info for ECC Level M (`00`) and mask 0..7. */
export function computeFormatBitsM(mask: number): number {
  const data5 = mask & 0b111; // Level M indicator is 0b00
  let rem = data5 << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data5 << 10) | rem) ^ 0x5412;
}

function placeFunctionPatterns(size: number, spec: VersionSpec): {
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const modules = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const isFunction = Array.from({ length: size }, () => Array<boolean>(size).fill(false));

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r]![c] = dark;
    isFunction[r]![c] = true;
  };

  // Finder patterns (7x7) + 1-module white separator around each.
  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const onOuterBorder = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const inCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setFn(r, c, inOuter && (onOuterBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns (5x5) skipping overlaps with finder patterns.
  for (const cy of spec.alignmentCenters) {
    for (const cx of spec.alignmentCenters) {
      const overlapsFinder =
        (cy <= 8 && cx <= 8) ||
        (cy <= 8 && cx >= size - 9) ||
        (cy >= size - 9 && cx <= 8);
      if (overlapsFinder) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFn(cy + dy, cx + dx, dist !== 1);
        }
      }
    }
  }

  // Timing patterns along row 6 and col 6.
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    if (!isFunction[6]![i]) setFn(6, i, dark);
    if (!isFunction[i]![6]) setFn(i, 6, dark);
  }

  // Reserve format information strips + fixed dark module.
  for (let i = 0; i <= 8; i++) {
    if (!isFunction[8]![i]) setFn(8, i, false);
    if (!isFunction[i]![8]) setFn(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) {
    if (!isFunction[8]![i]) setFn(8, i, false);
  }
  for (let i = size - 7; i < size; i++) {
    if (!isFunction[i]![8]) setFn(i, 8, false);
  }
  setFn(4 * spec.version + 9, 8, true);

  return { modules, isFunction };
}

function placeCodewords(
  modules: boolean[][],
  isFunction: boolean[][],
  codewords: Uint8Array,
): void {
  const size = modules.length;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFunction[r]![c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byteVal = codewords[bitIdx >>> 3]!;
          dark = ((byteVal >>> (7 - (bitIdx & 7))) & 1) === 1;
        }
        modules[r]![c] = dark;
        bitIdx++;
      }
    }
    upward = !upward;
  }
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function writeFormatInfo(modules: boolean[][], mask: number): void {
  const size = modules.length;
  const fmt = computeFormatBitsM(mask);
  const bit = (pos: number) => ((fmt >>> pos) & 1) === 1;

  // Top-left horizontal: bits 14..7 at (8,0..5), (8,7), (8,8)
  const topLeftCols = [0, 1, 2, 3, 4, 5, 7, 8];
  for (let i = 0; i < 8; i++) {
    modules[8]![topLeftCols[i]!] = bit(14 - i);
  }
  // Top-left vertical: bits 6..0 at (7,8), (5..0,8)
  const topLeftRows = [7, 5, 4, 3, 2, 1, 0];
  for (let i = 0; i < 7; i++) {
    modules[topLeftRows[i]!]![8] = bit(6 - i);
  }
  // Bottom-left vertical: bits 14..8 at (size-1..size-7, 8)
  for (let i = 0; i < 7; i++) {
    modules[size - 1 - i]![8] = bit(14 - i);
  }
  // Top-right horizontal: bits 7..0 at (8, size-8..size-1)
  for (let i = 0; i < 8; i++) {
    modules[8]![size - 8 + i] = bit(7 - i);
  }
}

function penaltyScore(modules: boolean[][]): number {
  const size = modules.length;
  let penalty = 0;

  // Rule 1: 5+ consecutive same-color modules in row or col.
  for (let r = 0; r < size; r++) {
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r]![c] === modules[r]![c - 1]) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c++) {
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r]![c] === modules[r - 1]![c]) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // Rule 2: 2x2 blocks of same color.
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r]![c];
      if (v === modules[r]![c + 1] && v === modules[r + 1]![c] && v === modules[r + 1]![c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns (with 4 light modules on either side).
  const checkPattern = (line: boolean[]) => {
    for (let i = 0; i <= line.length - 11; i++) {
      const p1 =
        line[i] && !line[i + 1] && line[i + 2] && line[i + 3] && line[i + 4] && !line[i + 5] && line[i + 6] &&
        !line[i + 7] && !line[i + 8] && !line[i + 9] && !line[i + 10];
      const p2 =
        !line[i] && !line[i + 1] && !line[i + 2] && !line[i + 3] &&
        line[i + 4] && !line[i + 5] && line[i + 6] && line[i + 7] && line[i + 8] && !line[i + 9] && line[i + 10];
      if (p1 || p2) penalty += 40;
    }
  };
  for (let r = 0; r < size; r++) checkPattern(modules[r]!);
  for (let c = 0; c < size; c++) {
    const col: boolean[] = [];
    for (let r = 0; r < size; r++) col.push(modules[r]![c]!);
    checkPattern(col);
  }

  // Rule 4: Dark/light ratio balance.
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r]![c]) darkCount++;
    }
  }
  const pct = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

/**
 * Encodes a UTF-8 string into a real, scannable ISO/IEC 18004 QR Code matrix (Byte mode, ECC Level M).
 */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  // Byte mode needs 4-bit mode + 8-bit length = 2 bytes overhead (Versions 1–6).
  const spec = VERSION_SPECS_M.find((s) => bytes.length + 2 <= s.dataCodewords);
  if (!spec) {
    throw new RangeError(`QR payload too long (${bytes.length} bytes; max 106 bytes for V1-V6 ECC M)`);
  }

  const data = encodeDataCodewords(bytes, spec.dataCodewords);
  const codewords = interleaveBlocks(data, spec);
  const { modules: baseModules, isFunction } = placeFunctionPatterns(spec.size, spec);
  placeCodewords(baseModules, isFunction, codewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules: boolean[][] = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (!isFunction[r]![c] && maskCondition(mask, r, c) ? !val : val)),
    );
    writeFormatInfo(candidate, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  void bestMask;
  return {
    version: spec.version,
    size: spec.size,
    modules: bestModules,
  };
}
