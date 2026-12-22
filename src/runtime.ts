// Web-standard globals available in Node.js, Bun, Deno, browsers, and edge
// runtimes. Typed here so the library does not depend on DOM or Node types.
interface RuntimeGlobals {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
  structuredClone<T>(value: T): T;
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
