import { describe, expect, it } from 'vitest';

import { extractTransferables } from '../transferables';

describe('extractTransferables', () => {
  it('collects a top-level ArrayBuffer', () => {
    const buffer = new ArrayBuffer(8);
    expect(extractTransferables(buffer)).toEqual([buffer]);
  });

  it('collects ArrayBuffers nested in objects and arrays', () => {
    const a = new ArrayBuffer(4);
    const b = new ArrayBuffer(8);
    const result = extractTransferables({ list: [a, { deep: b }], other: 42 });

    expect(result).toHaveLength(2);
    expect(result).toContain(a);
    expect(result).toContain(b);
  });

  it('extracts .buffer from typed array views (Uint8Array / Float32Array)', () => {
    const u8Buffer = new ArrayBuffer(4);
    const f32Buffer = new ArrayBuffer(8);
    const result = extractTransferables({
      u8: new Uint8Array(u8Buffer),
      f32: new Float32Array(f32Buffer),
    });

    expect(result).toEqual([u8Buffer, f32Buffer]);
  });

  it('deduplicates views that share the same underlying buffer', () => {
    const buffer = new ArrayBuffer(8);
    const result = extractTransferables({
      a: new Uint8Array(buffer),
      b: new Float32Array(buffer),
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toBe(buffer);
  });

  it('ignores primitives, plain objects, null and undefined', () => {
    expect(extractTransferables(null)).toEqual([]);
    expect(extractTransferables(undefined)).toEqual([]);
    expect(extractTransferables(42)).toEqual([]);
    expect(extractTransferables('str')).toEqual([]);
    expect(extractTransferables(true)).toEqual([]);
    expect(extractTransferables({ nested: { deep: { x: 1 } } })).toEqual([]);
  });

  it('does not hang on cyclic references', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    const array: unknown[] = ['x'];
    array.push(array);

    expect(extractTransferables({ cyclic, array })).toEqual([]);
  });

  it('still collects buffers from a value that contains cycles', () => {
    const buffer = new ArrayBuffer(4);
    const cyclic: Record<string, unknown> = { buffer };
    cyclic['self'] = cyclic;

    expect(extractTransferables(cyclic)).toEqual([buffer]);
  });
});
