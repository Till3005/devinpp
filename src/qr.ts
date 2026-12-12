export interface QrMatrix { version: number; size: number; modules: boolean[][]; }

interface VersionSpec {
  dataCodewords: number;
  eccPerBlock: number;
  groups: Array<{ count: number; dataCodewords: number }>;
  alignment: number[];
}

const SPECS: Record<number, VersionSpec> = {
  1: { dataCodewords: 19, eccPerBlock: 7, groups: [{ count: 1, dataCodewords: 19 }], alignment: [] },
  2: { dataCodewords: 34, eccPerBlock: 10, groups: [{ count: 1, dataCodewords: 34 }], alignment: [6, 18] },
  3: { dataCodewords: 55, eccPerBlock: 15, groups: [{ count: 1, dataCodewords: 55 }], alignment: [6, 22] },
  4: { dataCodewords: 80, eccPerBlock: 20, groups: [{ count: 1, dataCodewords: 80 }], alignment: [6, 26] },
  5: { dataCodewords: 108, eccPerBlock: 26, groups: [{ count: 1, dataCodewords: 108 }], alignment: [6, 30] },
  6: { dataCodewords: 136, eccPerBlock: 18, groups: [{ count: 2, dataCodewords: 68 }], alignment: [6, 34] },
  7: { dataCodewords: 156, eccPerBlock: 20, groups: [{ count: 2, dataCodewords: 78 }], alignment: [6, 22, 38] },
  8: { dataCodewords: 194, eccPerBlock: 24, groups: [{ count: 2, dataCodewords: 97 }], alignment: [6, 24, 42] },
  9: { dataCodewords: 232, eccPerBlock: 30, groups: [{ count: 2, dataCodewords: 116 }], alignment: [6, 26, 46] },
  10: { dataCodewords: 274, eccPerBlock: 18, groups: [{ count: 2, dataCodewords: 68 }, { count: 2, dataCodewords: 69 }], alignment: [6, 28, 50] },
};

const EXP = new Array<number>(512).fill(0);
const LOG = new Array<number>(256).fill(0);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];

function gfMul(a: number, b: number) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree: number) {
  let ascending = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(ascending.length + 1).fill(0);
    for (let j = 0; j < ascending.length; j += 1) {
      next[j + 1] ^= ascending[j];
      next[j] ^= gfMul(ascending[j], EXP[i]);
    }
    ascending = next;
  }
  return ascending.reverse();
}

function rsRemainder(data: number[], degree: number) {
  const generator = rsGenerator(degree);
  const work = [...data, ...new Array<number>(degree).fill(0)];
  for (let i = 0; i < data.length; i += 1) {
    const factor = work[i];
    if (!factor) continue;
    for (let j = 0; j < generator.length; j += 1) work[i + j] ^= gfMul(generator[j], factor);
  }
  return work.slice(data.length);
}

function appendBits(bits: number[], value: number, length: number) {
  for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
}

function bytesToCodewords(bytes: Uint8Array, version: number) {
  const spec = SPECS[version];
  const capacityBits = spec.dataCodewords * 8;
  const bits: number[] = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) appendBits(bits, byte, 8);
  if (bits.length > capacityBits) throw new Error(`input does not fit QR version ${version}`);
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8) bits.push(0);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (const bit of bits.slice(i, i + 8)) value = (value << 1) | bit;
    codewords.push(value);
  }
  for (let pad = 0; codewords.length < spec.dataCodewords; pad += 1) codewords.push(pad % 2 === 0 ? 0xec : 0x11);
  return codewords;
}

function interleaveWithEcc(data: number[], spec: VersionSpec) {
  const blocks: Array<{ data: number[]; ecc: number[] }> = [];
  let offset = 0;
  for (const group of spec.groups) {
    for (let i = 0; i < group.count; i += 1) {
      const part = data.slice(offset, offset + group.dataCodewords);
      offset += group.dataCodewords;
      blocks.push({ data: part, ecc: rsRemainder(part, spec.eccPerBlock) });
    }
  }
  if (offset !== data.length) throw new Error('internal QR block sizing mismatch');
  const out: number[] = [];
  const maxData = Math.max(...blocks.map((block) => block.data.length));
  for (let i = 0; i < maxData; i += 1) for (const block of blocks) if (i < block.data.length) out.push(block.data[i]);
  for (let i = 0; i < spec.eccPerBlock; i += 1) for (const block of blocks) out.push(block.ecc[i]);
  return out;
}

function cloneMatrix<T>(matrix: T[][]) {
  return matrix.map((row) => [...row]);
}

function formatPositions(size: number) {
  const first: Array<[number, number]> = [];
  for (let col = 0; col <= 5; col += 1) first.push([8, col]);
  first.push([8, 7], [8, 8], [7, 8]);
  for (let row = 5; row >= 0; row -= 1) first.push([row, 8]);
  const second: Array<[number, number]> = [];
  for (let row = size - 1; row >= size - 7; row -= 1) second.push([row, 8]);
  for (let col = size - 8; col < size; col += 1) second.push([8, col]);
  return { first, second };
}

function makeBase(version: number) {
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const functions = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (row: number, col: number, value: boolean, functional = true) => {
    if (row < 0 || col < 0 || row >= size || col >= size) return;
    modules[row][col] = value;
    if (functional) functions[row][col] = true;
  };
  const finder = (top: number, left: number) => {
    for (let row = -1; row <= 7; row += 1) {
      for (let col = -1; col <= 7; col += 1) {
        const r = top + row;
        const c = left + col;
        const inside = row >= 0 && row <= 6 && col >= 0 && col <= 6;
        const dark = inside && (row === 0 || row === 6 || col === 0 || col === 6 || (row >= 2 && row <= 4 && col >= 2 && col <= 4));
        set(r, c, dark);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (const centerRow of SPECS[version].alignment) {
    for (const centerCol of SPECS[version].alignment) {
      if (functions[centerRow]?.[centerCol]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          set(centerRow + dr, centerCol + dc, dark);
        }
      }
    }
  }
  for (let i = 0; i < size; i += 1) {
    if (!functions[6][i]) set(6, i, i % 2 === 0);
    if (!functions[i][6]) set(i, 6, i % 2 === 0);
  }
  const positions = formatPositions(size);
  for (const [row, col] of [...positions.first, ...positions.second]) functions[row][col] = true;
  set(size - 8, 8, true);
  if (version >= 7) {
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      functions[b][a] = true;
      functions[a][b] = true;
    }
  }
  return { size, modules, functions };
}

function formatBits(mask: number) {
  const data = (0b01 << 3) | mask;
  let remainder = data;
  for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ (((remainder >> 9) & 1) ? 0x537 : 0);
  return ((data << 10) | (remainder & 0x3ff)) ^ 0x5412;
}

function versionBits(version: number) {
  let remainder = version;
  for (let i = 0; i < 12; i += 1) remainder = (remainder << 1) ^ (((remainder >> 11) & 1) ? 0x1f25 : 0);
  return (version << 12) | (remainder & 0xfff);
}

function maskBit(mask: number, row: number, col: number) {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: throw new Error(`invalid QR mask ${mask}`);
  }
}

function placeData(base: ReturnType<typeof makeBase>, codewords: number[], mask: number, version: number) {
  const size = base.size;
  const modules = cloneMatrix(base.modules);
  const bits: number[] = [];
  for (const codeword of codewords) appendBits(bits, codeword, 8);
  let bitIndex = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (const currentCol of [col, col - 1]) {
        if (base.functions[row][currentCol]) continue;
        let bit = bitIndex < bits.length ? bits[bitIndex] === 1 : false;
        bitIndex += 1;
        if (maskBit(mask, row, currentCol)) bit = !bit;
        modules[row][currentCol] = bit;
      }
    }
    upward = !upward;
  }
  const positions = formatPositions(size);
  const format = formatBits(mask);
  for (let i = 0; i < 15; i += 1) {
    const bit = ((format >> (14 - i)) & 1) === 1;
    modules[positions.first[i][0]][positions.first[i][1]] = bit;
    modules[positions.second[i][0]][positions.second[i][1]] = bit;
  }
  modules[size - 8][8] = true;
  if (version >= 7) {
    const bits18 = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((bits18 >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      modules[b][a] = bit;
      modules[a][b] = bit;
    }
  }
  return modules;
}

function penalty(modules: boolean[][]) {
  const size = modules.length;
  let score = 0;
  const lines = [...modules, ...Array.from({ length: size }, (_, col) => modules.map((row) => row[col]))];
  for (const line of lines) {
    let runColor = line[0];
    let runLength = 1;
    for (let i = 1; i <= line.length; i += 1) {
      if (i < line.length && line[i] === runColor) {
        runLength += 1;
      } else {
        if (runLength >= 5) score += 3 + runLength - 5;
        runColor = line[i];
        runLength = 1;
      }
    }
    for (let i = 0; i + 10 < line.length; i += 1) {
      const part = line.slice(i, i + 11).map(Number).join('');
      if (part === '10111010000' || part === '00001011101') score += 40;
    }
  }
  for (let row = 0; row + 1 < size; row += 1) {
    for (let col = 0; col + 1 < size; col += 1) {
      const color = modules[row][col];
      if (modules[row + 1][col] === color && modules[row][col + 1] === color && modules[row + 1][col + 1] === color) score += 3;
    }
  }
  const dark = modules.flat().filter(Boolean).length;
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

export function encodeQr(text: string): QrMatrix {
  if (!text) throw new Error('QR input must not be empty');
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > 271) throw new Error(`QR input is too long for versions 1-10 byte mode: ${bytes.length} bytes > 271`);
  let version = 0;
  for (let candidate = 1; candidate <= 10; candidate += 1) {
    const headerBits = 4 + (candidate <= 9 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= SPECS[candidate].dataCodewords * 8) {
      version = candidate;
      break;
    }
  }
  if (!version) throw new Error(`QR input is too long for versions 1-10 byte mode: ${bytes.length} bytes`);
  const data = bytesToCodewords(bytes, version);
  const codewords = interleaveWithEcc(data, SPECS[version]);
  const base = makeBase(version);
  let best: { modules: boolean[][]; score: number } | null = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const modules = placeData(base, codewords, mask, version);
    const score = penalty(modules);
    if (!best || score < best.score) best = { modules, score };
  }
  return { version, size: base.size, modules: best!.modules };
}

export function renderQrSvg(text: string, opts: { moduleSize?: number; quietZone?: number } = {}) {
  const qr = encodeQr(text);
  const moduleSize = Math.max(1, Math.floor(opts.moduleSize ?? 8));
  const quietZone = Math.max(0, Math.floor(opts.quietZone ?? 4));
  const count = qr.size + quietZone * 2;
  const width = count * moduleSize;
  const parts: string[] = [];
  for (let row = 0; row < qr.size; row += 1) {
    let col = 0;
    while (col < qr.size) {
      if (!qr.modules[row][col]) {
        col += 1;
        continue;
      }
      let end = col + 1;
      while (end < qr.size && qr.modules[row][end]) end += 1;
      parts.push(`M${(col + quietZone) * moduleSize} ${(row + quietZone) * moduleSize}h${(end - col) * moduleSize}v${moduleSize}h${-(end - col) * moduleSize}z`);
      col = end;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${width}" width="${width}" height="${width}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path d="${parts.join('')}" fill="#000000"/></svg>`;
}

export function renderQrTerminal(text: string, quietZone = 2): string {
  const qr = encodeQr(text);
  const quiet = Math.max(0, Math.floor(quietZone));
  const rows: boolean[][] = [];
  const light = new Array<boolean>(qr.size + quiet * 2).fill(false);
  for (let i = 0; i < quiet; i += 1) rows.push([...light]);
  for (const source of qr.modules) rows.push([...new Array<boolean>(quiet).fill(false), ...source, ...new Array<boolean>(quiet).fill(false)]);
  for (let i = 0; i < quiet; i += 1) rows.push([...light]);
  const out: string[] = [];
  for (let row = 0; row < rows.length; row += 2) {
    let line = '';
    for (let col = 0; col < rows[row].length; col += 1) {
      const upper = rows[row][col];
      const lower = row + 1 < rows.length ? rows[row + 1][col] : false;
      line += upper && lower ? '█' : upper ? '▀' : lower ? '▄' : ' ';
    }
    out.push(line);
  }
  return `${out.join('\n')}\n`;
}
