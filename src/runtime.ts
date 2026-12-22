// Web-standard globals available in Node.js, Bun, Deno, browsers, and edge
// runtimes. Typed here so the library does not depend on DOM or Node types.
interface RuntimeGlobals {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  structuredClone<T>(value: T): T;
  crypto: {
    randomUUID(): string;
    subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> };
  };
  TextEncoder: new () => { encode(text: string): Uint8Array };
}

const runtime = globalThis as unknown as RuntimeGlobals;

/** Runs `callback` after `milliseconds`. Returns a function that cancels it. */
export function startTimer(milliseconds: number, callback: () => void): () => void {
  const handle = runtime.setTimeout(callback, milliseconds);
  return () => {
    runtime.clearTimeout(handle);
  };
}

/** Deep-copies structured-cloneable data. Throws for functions, proxies, and similar values. */
export function cloneData<T>(value: T): T {
  return runtime.structuredClone(value);
}

/** A random RFC 9562 version 4 UUID. */
export function randomId(): string {
  return runtime.crypto.randomUUID();
}

/** Lowercase hex SHA-256 of the UTF-8 encoding of `text`. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await runtime.crypto.subtle.digest("SHA-256", new runtime.TextEncoder().encode(text));
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
