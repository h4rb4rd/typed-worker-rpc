/**
 * Automatic Transferable detection.
 *
 * Collects Transferable values (ArrayBuffers, MessagePorts, streams, …) hidden
 * inside structured-cloneable payloads so buffers move zero-copy instead of
 * being copied by structured clone.
 */

/**
 * Constructor shape usable with `instanceof`. Resolved lazily from globals:
 * some of them do not exist in every runtime (Node.js has no ImageBitmap or
 * OffscreenCanvas), so they are probed with `typeof` before use.
 */
type TransferableCtor = new (...args: never[]) => object;

const TRANSFERABLE_GLOBAL_NAMES = [
  'MessagePort',
  'ImageBitmap',
  'OffscreenCanvas',
  'ReadableStream',
  'WritableStream',
  'TransformStream',
] as const;

let cachedTransferableCtors: readonly TransferableCtor[] | undefined;

function getTransferableCtors(): readonly TransferableCtor[] {
  if (cachedTransferableCtors !== undefined) {
    return cachedTransferableCtors;
  }
  const globals = globalThis as unknown as Record<string, unknown>;
  const ctors: TransferableCtor[] = [];
  for (const name of TRANSFERABLE_GLOBAL_NAMES) {
    const ctor = globals[name];
    if (typeof ctor === 'function') {
      ctors.push(ctor as TransferableCtor);
    }
  }
  cachedTransferableCtors = ctors;
  return ctors;
}

function visit(value: unknown, seen: WeakSet<object>, found: Set<Transferable>): void {
  if (value === null || typeof value !== 'object') {
    return; // primitives, undefined, null and functions are not traversed
  }
  if (seen.has(value)) {
    return; // cyclic reference guard
  }
  seen.add(value);

  if (value instanceof ArrayBuffer) {
    found.add(value);
    return;
  }
  if (ArrayBuffer.isView(value)) {
    // TypedArray / DataView: move their shared buffer once (Set dedupes views).
    found.add(value.buffer as ArrayBuffer);
    return;
  }
  for (const ctor of getTransferableCtors()) {
    if (value instanceof ctor) {
      found.add(value as Transferable);
      return;
    }
  }
  if (value instanceof Map) {
    for (const [key, item] of value) {
      visit(key, seen, found);
      visit(item, seen, found);
    }
    return;
  }
  if (value instanceof Set || Array.isArray(value)) {
    for (const item of value) {
      visit(item, seen, found);
    }
    return;
  }
  for (const key of Object.keys(value)) {
    visit((value as Record<string, unknown>)[key], seen, found);
  }
}

/**
 * Recursively collects unique Transferable objects from `value`, unwrapping
 * `.buffer` from typed array views (several views over one buffer yield a
 * single entry). Primitives, plain objects, `null`/`undefined` and cyclic
 * references are ignored.
 */
export function extractTransferables(value: unknown): Transferable[] {
  const seen = new WeakSet<object>();
  const found = new Set<Transferable>();
  visit(value, seen, found);
  return [...found];
}
