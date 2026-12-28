// Starknet felt252, uint256, short-string, and sn_keccak selector utilities.
// Zero external dependencies; pure BigInt + Keccak-256 (Ethereum/Starknet padding 0x01).

export const FELT_PRIME =
  0x800000000000011000000000000000000000000000000000000000000000001n;

export const MASK_250 = (1n << 250n) - 1n;
export const MASK_128 = (1n << 128n) - 1n;

const HEX_RE = /^0x[0-9a-fA-F]+$/;

export function isValidFelt252(value: string): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!HEX_RE.test(trimmed)) return false;
  if (trimmed.length > 66) return false;
  try {
    const n = BigInt(trimmed);
    return n >= 0n && n < FELT_PRIME;
  } catch {
    return false;
  }
}

export function parseFelt(value: string, label = "felt252"): bigint {
  const trimmed = value.trim();
  if (!isValidFelt252(trimmed)) {
    throw new Error(`Invalid ${label}: "${value}" is not a valid Starknet felt252 hex value`);
  }
  return BigInt(trimmed);
}

export function normalizeFelt(value: string): string {
  const n = parseFelt(value);
  return "0x" + n.toString(16);
}

export function padFelt64(value: string): string {
  const n = parseFelt(value);
  return "0x" + n.toString(16).padStart(64, "0");
}

export function feltEquals(a: string, b: string): boolean {
  if (!isValidFelt252(a) || !isValidFelt252(b)) return false;
  return BigInt(a.trim()) === BigInt(b.trim());
}

export function decodeShortString(hexFelt: string): string {
  const n = parseFelt(hexFelt, "shortString");
  if (n === 0n) return "";
  let hex = n.toString(16);
  if (hex.length % 2 === 1) hex = "0" + hex;
  const bytes: number[] = [];
  for (let i = 0; i < hex.length; i += 2) {
    bytes.push(parseInt(hex.slice(i, i + 2), 16));
  }
  return Buffer.from(bytes).toString("ascii");
}

export function encodeShortString(text: string): string {
  if (text.length > 31) {
    throw new Error(`Starknet short string exceeds 31 ASCII characters: "${text}"`);
  }
  let hex = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) {
      throw new Error(`Starknet short string must be ASCII: "${text}"`);
    }
    hex += code.toString(16).padStart(2, "0");
  }
  return hex.length === 0 ? "0x0" : "0x" + hex.replace(/^0+/, "");
}

export function parseUint256(lowHex: string, highHex = "0x0"): bigint {
  const low = parseFelt(lowHex, "uint256.low");
  const high = parseFelt(highHex, "uint256.high");
  if (low > MASK_128 || high > MASK_128) {
    throw new Error(`Invalid uint256 limbs: low=${lowHex}, high=${highHex}`);
  }
  return low + (high << 128n);
}

export function splitUint256(value: bigint): { low: string; high: string } {
  if (value < 0n) {
    throw new Error("uint256 cannot be negative");
  }
  const low = value & MASK_128;
  const high = value >> 128n;
  if (high > MASK_128) {
    throw new Error("Value exceeds uint256 maximum");
  }
  return {
    low: "0x" + low.toString(16),
    high: "0x" + high.toString(16)
  };
}

export function formatTokenAmount(raw: bigint, decimals: number): string {
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = abs % base;
  if (decimals === 0 || frac === 0n) {
    return `${negative ? "-" : ""}${whole.toString()}`;
  }
  const fracStr = frac.toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toString()}.${fracStr}`;
}

export function parseTokenAmount(decimalStr: string, decimals: number): bigint {
  const trimmed = decimalStr.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid decimal token amount: "${decimalStr}"`);
  }
  const [wholePart, fracPart = ""] = trimmed.split(".");
  if (fracPart.length > decimals) {
    throw new Error(
      `Amount "${decimalStr}" has more than ${decimals} fractional digits`
    );
  }
  const paddedFrac = fracPart.padEnd(decimals, "0");
  return BigInt(wholePart) * 10n ** BigInt(decimals) + BigInt(paddedFrac || "0");
}

// Pure Keccak-256 (FIPS-202 permutation with original Keccak 0x01 domain separator)
// used by Starknet sn_keccak = keccak256(ascii_name) & ((1 << 250) - 1).

const RC: readonly bigint[] = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
];

const ROTC: readonly number[] = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
  27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44
];

const PILN: readonly number[] = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
  15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1
];

const MASK_64 = (1n << 64n) - 1n;

function rotl64(x: bigint, s: number): bigint {
  return ((x << BigInt(s)) | (x >> BigInt(64 - s))) & MASK_64;
}

function keccakF1600(state: bigint[]): void {
  const bc = new Array<bigint>(5);
  for (let round = 0; round < 24; round++) {
    for (let i = 0; i < 5; i++) {
      bc[i] = state[i] ^ state[i + 5] ^ state[i + 10] ^ state[i + 15] ^ state[i + 20];
    }
    for (let i = 0; i < 5; i++) {
      const t = bc[(i + 4) % 5] ^ rotl64(bc[(i + 1) % 5], 1);
      for (let j = 0; j < 25; j += 5) {
        state[j + i] ^= t;
      }
    }
    let t = state[1];
    for (let i = 0; i < 24; i++) {
      const j = PILN[i];
      bc[0] = state[j];
      state[j] = rotl64(t, ROTC[i]);
      t = bc[0];
    }
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) bc[i] = state[j + i];
      for (let i = 0; i < 5; i++) {
        state[j + i] ^= ~bc[(i + 1) % 5] & bc[(i + 2) % 5] & MASK_64;
      }
    }
    state[0] ^= RC[round];
  }
}

export function keccak256Bytes(input: Uint8Array): Uint8Array {
  const rate = 136; // 1088 bits for Keccak-256
  const state = new Array<bigint>(25).fill(0n);

  const paddedLen = Math.ceil((input.length + 1) / rate) * rate;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] ^= 0x01;
  padded[paddedLen - 1] ^= 0x80;

  for (let offset = 0; offset < paddedLen; offset += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b = 0; b < 8; b++) {
        lane |= BigInt(padded[offset + i * 8 + b]) << BigInt(b * 8);
      }
      state[i] ^= lane;
    }
    keccakF1600(state);
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = state[i];
    for (let b = 0; b < 8; b++) {
      out[i * 8 + b] = Number((lane >> BigInt(b * 8)) & 0xffn);
    }
  }
  return out;
}

export function starknetSelectorFromName(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "__default__" || trimmed === "__l1_default__") {
    return "0x0";
  }
  const digest = keccak256Bytes(new TextEncoder().encode(trimmed));
  let value = 0n;
  for (const byte of digest) {
    value = (value << 8n) | BigInt(byte);
  }
  const masked = value & MASK_250;
  return "0x" + masked.toString(16);
}

export function resolveSelector(nameOrHex: string): string {
  const trimmed = nameOrHex.trim();
  if (isValidFelt252(trimmed)) {
    return normalizeFelt(trimmed);
  }
  if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
    throw new Error(`Invalid Starknet selector or entrypoint name: "${nameOrHex}"`);
  }
  return starknetSelectorFromName(trimmed);
}
