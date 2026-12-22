/**
 * Canonical JSON (RFC 8785, JSON Canonicalization Scheme) for plain JSON data.
 *
 * Accepts only `null`, booleans, finite numbers, well-formed strings, arrays,
 * and plain objects (prototype `Object.prototype` or `null`) whose own
 * properties are all enumerable data properties with string keys. Everything
 * else is rejected: `undefined`, functions, symbols, bigints, `NaN`,
 * `Infinity`, dates, maps, sets, class instances, getters, sparse arrays,
 * cycles, nesting deeper than {@link MAX_DEPTH}, and more than {@link MAX_VALUES}
 * values in total (shared references count each time they appear).
 *
 * Each property is read exactly once, through its descriptor, so a getter or
 * proxy cannot show one value here and another later.
 */
export const MAX_DEPTH = 64;
export const MAX_VALUES = 1_000_000;

interface State {
  readonly ancestors: Set<object>;
  values: number;
}

/** Thrown when a value is not plain JSON data. */
export class CanonicalizationError extends TypeError {
  override readonly name: string = "CanonicalizationError";
}

const LONE_SURROGATE = /\p{Surrogate}/u;

function serializeString(value: string): string {
  if (LONE_SURROGATE.test(value)) throw new CanonicalizationError("string contains a lone surrogate");
  return JSON.stringify(value);
}

function serializeArray(value: readonly unknown[], depth: number, state: State): string {
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    throw new CanonicalizationError("array subclasses are not plain JSON");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const length = (descriptors.length as PropertyDescriptor).value as number;
  if (Reflect.ownKeys(descriptors).length !== length + 1) {
    throw new CanonicalizationError("arrays must be dense and have no extra properties");
  }
  const parts: string[] = [];
  for (let index = 0; index < length; index++) {
    const descriptor = descriptors[String(index)];
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new CanonicalizationError("arrays must be dense and have no getters");
    }
    parts.push(serialize(descriptor.value, depth + 1, state));
  }
  return `[${parts.join(",")}]`;
}

function serializeObject(value: object, depth: number, state: State): string {
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new CanonicalizationError("only plain objects are JSON data");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  const names: string[] = [];
  for (const key of keys) {
    if (typeof key !== "string") throw new CanonicalizationError("symbol keys are not JSON data");
    names.push(key);
  }
  // RFC 8785 sorts by UTF-16 code units, which is the default string order.
  names.sort();
  const parts: string[] = [];
  for (const name of names) {
    const descriptor = descriptors[name];
    if (descriptor?.enumerable !== true || !("value" in descriptor)) {
      throw new CanonicalizationError("properties must be enumerable data properties");
    }
    parts.push(`${serializeString(name)}:${serialize(descriptor.value, depth + 1, state)}`);
  }
  return `{${parts.join(",")}}`;
}

function serialize(value: unknown, depth: number, state: State): string {
  state.values += 1;
  if (state.values > MAX_VALUES) throw new CanonicalizationError(`more than ${String(MAX_VALUES)} values`);
  switch (typeof value) {
    case "string":
      return serializeString(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) throw new CanonicalizationError("numbers must be finite");
      // ECMAScript number formatting is exactly what RFC 8785 requires; -0 becomes "0".
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new CanonicalizationError(`${typeof value} is not JSON data`);
  }
  if (value === null) return "null";
  if (depth >= MAX_DEPTH) throw new CanonicalizationError(`nesting deeper than ${String(MAX_DEPTH)}`);
  if (state.ancestors.has(value)) throw new CanonicalizationError("cyclic data is not JSON");
  state.ancestors.add(value);
  try {
    return Array.isArray(value)
      ? serializeArray(value as readonly unknown[], depth, state)
      : serializeObject(value, depth, state);
  } finally {
    state.ancestors.delete(value);
  }
}

/**
 * Serializes plain JSON data canonically.
 *
 * @throws CanonicalizationError (or an error from a hostile proxy) if the
 * value is not plain JSON data.
 */
export function canonicalize(value: unknown): string {
  return serialize(value, 0, { ancestors: new Set(), values: 0 });
}
