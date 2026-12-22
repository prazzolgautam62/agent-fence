import { describe, expect, it } from "vitest";
import { canonicalize, CanonicalizationError, MAX_DEPTH, MAX_VALUES } from "../../src/canonical-json.js";
import { sha256Hex } from "../../src/runtime.js";

describe("canonicalize: RFC 8785 test vectors", () => {
  it("formats numbers, escapes strings, and sorts keys (RFC 8785 section 3.2.2)", () => {
    const input: unknown = JSON.parse(
      '{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],' +
        '"string":"\\u20ac$\\u000F\\u000aA\'\\u0042\\u0022\\u005c\\\\\\"\\/","literals":[null,true,false]}',
    );
    expect(canonicalize(input)).toBe(
      '{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],' +
        '"string":"€$\\u000f\\nA\'B\\"\\\\\\\\\\"/"}',
    );
  });

  it("sorts keys by UTF-16 code units (RFC 8785 section 3.2.3)", () => {
    const input = {
      "\u20ac": "Euro Sign",
      "\r": "Carriage Return",
      "\ufb33": "Hebrew Letter Dalet With Dagesh",
      "1": "One",
      "\ud83d\ude00": "Emoji: Grinning Face",
      "\u0080": "Control",
      "\u00f6": "Latin Small Letter O With Diaeresis",
    };
    // Object.keys() would reorder integer-like keys, so check the text itself.
    const text = canonicalize(input);
    const positions = ["Carriage", "One", "Control", "Latin", "Euro", "Emoji", "Hebrew"].map((word) =>
      text.indexOf(word),
    );
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it.each([
    [0, "0"],
    [-0, "0"],
    [1, "1"],
    [-1.5, "-1.5"],
    [1e21, "1e+21"],
    [1e-7, "1e-7"],
    [Number.MAX_SAFE_INTEGER, "9007199254740991"],
    [5e-324, "5e-324"],
    [1.7976931348623157e308, "1.7976931348623157e+308"],
  ])("formats the number %d as %s", (value, expected) => {
    expect(canonicalize(value)).toBe(expected);
  });

  it("serializes nested plain data deterministically", () => {
    const a = { b: [1, { d: true, c: null }], a: "x" };
    const b = { a: "x", b: [1, { c: null, d: true }] };
    expect(canonicalize(a)).toBe('{"a":"x","b":[1,{"c":null,"d":true}]}');
    expect(canonicalize(a)).toBe(canonicalize(b));
  });

  it("accepts objects with a null prototype and shared (non-cyclic) references", () => {
    const shared = { x: 1 };
    const bare = Object.assign(Object.create(null) as object, { k: "v" });
    expect(canonicalize({ one: shared, two: shared, bare })).toBe('{"bare":{"k":"v"},"one":{"x":1},"two":{"x":1}}');
  });

  it("keeps a __proto__ key from JSON.parse as data", () => {
    const value: unknown = JSON.parse('{"__proto__":{"admin":true}}');
    expect(canonicalize(value)).toBe('{"__proto__":{"admin":true}}');
  });
});

describe("canonicalize: rejects values that are not plain JSON data", () => {
  const cyclic: Record<string, unknown> = {};
  cyclic["self"] = cyclic;
  const sparse = [1, , 3]; // eslint-disable-line no-sparse-arrays
  const withExtra = Object.assign([1], { extra: true });
  const withGetter = Object.defineProperty({}, "x", { get: () => 1, enumerable: true });
  const arrayGetter = Object.defineProperty([1], 0, { get: () => 1, enumerable: true });
  const holeAndExtra = Object.assign([1, , 3], { extra: 1 }); // eslint-disable-line no-sparse-arrays
  const hidden = Object.defineProperty({}, "x", { value: 1, enumerable: false });
  class Point {
    x = 1;
  }
  class List extends Array<number> {}

  it.each([
    ["undefined", undefined],
    ["undefined inside an object", { a: undefined }],
    ["a function", () => 1],
    ["a symbol", Symbol("s")],
    ["a bigint", 10n],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a Date", new Date(0)],
    ["a Map", new Map()],
    ["a Set", new Set()],
    ["a class instance", new Point()],
    ["an Array subclass", List.from([1])],
    ["a cycle", cyclic],
    ["a cycle through an array", [cyclic]],
    ["a sparse array", sparse],
    ["an array with extra properties", withExtra],
    ["a getter", withGetter],
    ["a getter on an array element", arrayGetter],
    ["a sparse array that also has an extra property", holeAndExtra],
    ["a non-enumerable property", hidden],
    ["a symbol key", { [Symbol("k")]: 1 }],
    ["a lone surrogate in a value", "\ud800"],
    ["a lone surrogate in a key", { "\udfff": 1 }],
  ])("rejects %s", (_label, value) => {
    expect(() => canonicalize(value)).toThrow(CanonicalizationError);
  });

  it(`rejects more than ${String(MAX_DEPTH)} nested arrays or objects`, () => {
    let fits: unknown = 1;
    for (let index = 0; index < MAX_DEPTH; index++) fits = [fits];
    expect(() => canonicalize(fits)).not.toThrow();
    expect(() => canonicalize({ deeper: fits })).toThrow(/nesting/);
  });

  it("names the problem for a cycle", () => {
    expect(() => canonicalize(cyclic)).toThrow(/cyclic/);
  });

  it(`accepts exactly ${String(MAX_VALUES)} values and rejects one more`, () => {
    const fits = new Array<number>(MAX_VALUES - 1).fill(0); // plus the array itself
    expect(canonicalize(fits).length).toBe(2 * (MAX_VALUES - 1) + 1);
    expect(() => canonicalize([...fits, 0])).toThrow(/more than/);
  });

  it("stops shared-reference blowups at the value budget", () => {
    let blowup: unknown = [1];
    for (let index = 0; index < 30; index++) blowup = [blowup, blowup];
    expect(() => canonicalize(blowup)).toThrow(new RegExp(`more than ${String(MAX_VALUES)}`));
  });

  it("lets errors from a hostile proxy escape so callers can fail closed", () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("trap");
        },
      },
    );
    expect(() => canonicalize(hostile)).toThrow("trap");
  });
});

describe("sha256Hex", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  ])("matches the FIPS 180-2 vector for %j", async (text, expected) => {
    expect(await sha256Hex(text)).toBe(expected);
  });

  it("hashes the UTF-8 encoding, matching node:crypto", async () => {
    const { createHash } = await import("node:crypto");
    for (const text of ["€", "\ud83d\ude00", '{"a":"x"}', "ü".repeat(1000)]) {
      expect(await sha256Hex(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    }
  });
});
