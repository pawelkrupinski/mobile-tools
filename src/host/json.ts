// Reading parsed JSON (and other values of unknown shape) without claiming a shape it was not checked for.

export type JsonObject = Readonly<Record<string, unknown>>;

export const isObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null;

/** `value[key]`, undefined when `value` holds nothing. */
export const field = (value: unknown, key: string): unknown => (isObject(value) ? value[key] : undefined);

/** `value[key]` when it is text. */
export function textField(value: unknown, key: string): string | undefined {
  const found = field(value, key);
  return typeof found === "string" ? found : undefined;
}

/** `value[key]` when it is a list, else an empty one. */
export function listField(value: unknown, key: string): readonly unknown[] {
  const found = field(value, key);
  return Array.isArray(found) ? found : [];
}

/** `value[key]`, which `what` cannot do without. */
export function requiredText(value: unknown, key: string, what: string): string {
  const found = textField(value, key);
  if (!found) throw new Error(`${what} has no ${key}`);
  return found;
}
