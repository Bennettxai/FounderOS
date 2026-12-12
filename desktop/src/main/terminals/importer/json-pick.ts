// The streaming JSON picker (T §3.12, S I3, T-43). It walks JSON bytes and
// materialises only the paths a spec allows. Everything else, a skipped
// subtree such as Orca's `settings`, `sshTargets`, `automations` or
// `workspaceSession`, is stepped over by bracket and quote matching on the
// raw bytes and is never decoded into a string. Object keys are compared as
// bytes, so an unknown key is never decoded either. A syntax error throws
// PickError with no text from the input (V8's SyntaxError quotes the text
// around the error, so JSON.parse is never run on a whole file). The caller
// zeroes its buffer after use.

export type Spec =
  | "string"
  | "bool"
  | "number"
  | { obj: Record<string, Spec> }
  | { arr: Spec; max?: number }
  | { map: Spec; max?: number }; // an object whose keys are kept (decoded) and values picked

export class PickError extends Error {
  constructor() {
    super("parse_error");
  }
}

export interface PickOptions {
  maxDepth?: number;
  // Test hook: called with every byte range the picker decodes.
  onDecode?: (start: number, end: number) => void;
}

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

const Q = 0x22, BS = 0x5c, LB = 0x7b, RB = 0x7d, LS = 0x5b, RS = 0x5d, COMMA = 0x2c, COLON = 0x3a;

function isWs(c: number): boolean {
  return c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
}

export function pickJson(bytes: Uint8Array, spec: Spec, opts: PickOptions = {}): unknown {
  const maxDepth = opts.maxDepth ?? 64;
  let i = 0;
  const n = bytes.length;
  const fail = (): never => {
    throw new PickError();
  };
  const ws = () => {
    while (i < n && isWs(bytes[i])) i++;
  };
  // Returns the index just past the closing quote of the string at i.
  const stringEnd = (): number => {
    if (bytes[i] !== Q) fail();
    let j = i + 1;
    while (j < n) {
      const c = bytes[j];
      if (c === BS) j += 2;
      else if (c === Q) return j + 1;
      else if (c < 0x20) fail();
      else j++;
    }
    return fail();
  };
  const decodeString = (start: number, end: number): string => {
    opts.onDecode?.(start, end);
    try {
      return JSON.parse(dec.decode(bytes.subarray(start, end))) as string;
    } catch {
      return fail();
    }
  };
  // Steps over one value without decoding anything.
  const skip = (depth: number): void => {
    if (depth > maxDepth) fail();
    ws();
    const c = bytes[i];
    if (c === Q) {
      i = stringEnd();
      return;
    }
    if (c === LB || c === LS) {
      const close = c === LB ? RB : RS;
      i++;
      ws();
      if (bytes[i] === close) {
        i++;
        return;
      }
      for (;;) {
        if (c === LB) {
          ws();
          i = stringEnd();
          ws();
          if (bytes[i] !== COLON) fail();
          i++;
        }
        skip(depth + 1);
        ws();
        if (bytes[i] === COMMA) {
          i++;
          continue;
        }
        if (bytes[i] === close) {
          i++;
          return;
        }
        fail();
      }
    }
    // A number or a literal: step to the next delimiter, then check its shape.
    const start = i;
    while (i < n && !isWs(bytes[i]) && bytes[i] !== COMMA && bytes[i] !== RB && bytes[i] !== RS) i++;
    const lit = bytes.subarray(start, i);
    if (!/^(true|false|null|-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?)$/.test(String.fromCharCode(...lit))) fail();
  };
  const scalar = (want: "bool" | "number"): unknown => {
    ws();
    const start = i;
    skip(0);
    const text = String.fromCharCode(...bytes.subarray(start, i));
    if (want === "bool") return text === "true" ? true : text === "false" ? false : undefined;
    if (text === "true" || text === "false" || text === "null") return undefined;
    return Number(text);
  };
  const value = (s: Spec, depth: number): unknown => {
    if (depth > maxDepth) fail();
    ws();
    const c = bytes[i];
    if (s === "string") {
      if (c !== Q) {
        skip(depth);
        return undefined;
      }
      const start = i;
      i = stringEnd();
      return decodeString(start, i);
    }
    if (s === "bool" || s === "number") {
      if (c === Q || c === LB || c === LS) {
        skip(depth);
        return undefined;
      }
      return scalar(s);
    }
    if ("arr" in s) {
      if (c !== LS) {
        skip(depth);
        return undefined;
      }
      const out: unknown[] = [];
      i++;
      ws();
      if (bytes[i] === RS) {
        i++;
        return out;
      }
      for (;;) {
        if (out.length < (s.max ?? 10_000)) out.push(value(s.arr, depth + 1));
        else skip(depth + 1);
        ws();
        if (bytes[i] === COMMA) {
          i++;
          continue;
        }
        if (bytes[i] === RS) {
          i++;
          return out;
        }
        fail();
      }
    }
    // obj or map
    if (c !== LB) {
      skip(depth);
      return undefined;
    }
    const isMap = "map" in s;
    const keys = isMap ? null : Object.entries(s.obj).map(([k, v]) => [enc.encode(JSON.stringify(k)), k, v] as const);
    const out: Record<string, unknown> = Object.create(null);
    let count = 0;
    i++;
    ws();
    if (bytes[i] === RB) {
      i++;
      return out;
    }
    for (;;) {
      ws();
      const ks = i;
      i = stringEnd();
      const ke = i;
      ws();
      if (bytes[i] !== COLON) fail();
      i++;
      if (isMap) {
        if (count < (s.max ?? 10_000)) {
          const key = decodeString(ks, ke);
          out[key] = value(s.map, depth + 1);
          count++;
        } else skip(depth + 1);
      } else {
        const hit = keys!.find(([raw]) => raw.length === ke - ks && raw.every((b, k) => bytes[ks + k] === b));
        if (hit) out[hit[1]] = value(hit[2], depth + 1);
        else skip(depth + 1);
      }
      ws();
      if (bytes[i] === COMMA) {
        i++;
        continue;
      }
      if (bytes[i] === RB) {
        i++;
        return out;
      }
      fail();
    }
  };
  const result = value(spec, 0);
  ws();
  if (i !== n) fail();
  return result;
}

// Zeroes a buffer the picker read (T §3.12).
export function zero(b: Uint8Array): void {
  b.fill(0);
}
