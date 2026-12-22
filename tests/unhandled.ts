import { afterEach, beforeEach } from "vitest";

/**
 * Records unhandled promise rejections during each test of the calling file,
 * so a test can assert there were none. Vitest also fails a run on them, but
 * not always attributed to a test (mutation testing relies on attribution).
 */
export function trackUnhandledRejections(): () => readonly unknown[] {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => {
    seen.push(reason);
  };
  beforeEach(() => {
    seen.length = 0;
    process.on("unhandledRejection", listener);
  });
  afterEach(() => {
    process.off("unhandledRejection", listener);
  });
  return () => [...seen];
}
