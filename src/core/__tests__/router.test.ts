import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { createWorkerClient, exposeWorker } from '../router';
import type { MessageEndpoint, RpcCallOptions, RpcContext } from '../types';

let workerSawAbort = false;

const router = {
  add(a: number, b: number): number {
    return a + b;
  },
  greet(name: string): Promise<string> {
    return Promise.resolve(`Hello, ${name}!`);
  },
  inspect(data: Uint8Array): number {
    return data.byteLength;
  },
  fail(): number {
    throw new RangeError('boom');
  },
  /** Long-running procedure that resolves as soon as its context signal aborts. */
  async waitAbort(ctx: RpcContext): Promise<void> {
    await new Promise<void>((resolve) => {
      if (ctx.signal.aborted) {
        resolve();
        return;
      }
      ctx.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    workerSawAbort = ctx.signal.aborted;
  },
};

type TestRouter = typeof router;

/* Node exposes the Web `MessageChannel` globally, so transfers behave
   exactly like in the browser (including zero-copy detach of sent buffers). */
let channel: MessageChannel;

beforeEach(() => {
  channel = new MessageChannel();
  channel.port1.start();
  channel.port2.start();
});

afterEach(() => {
  channel.port1.close();
  channel.port2.close();
});

/* --- Service Worker emulation -------------------------------------- */

interface FakeEndpointHandle {
  endpoint: MessageEndpoint;
  sent: unknown[];
  /** Feeds a message into the endpoint's listener, like an incoming postMessage. */
  dispatch(message: unknown, source?: MessageEndpoint | null): void;
}

function createFakeEndpoint(): FakeEndpointHandle {
  const sent: unknown[] = [];
  let registeredListener: ((event: MessageEvent) => void) | null = null;

  const endpoint: MessageEndpoint = {
    postMessage(message) {
      sent.push(message);
    },
    addEventListener(_type, listener) {
      registeredListener = listener;
    },
    removeEventListener(_type, listener) {
      if (registeredListener === listener) {
        registeredListener = null;
      }
    },
  };

  return {
    endpoint,
    sent,
    dispatch(message, source = null) {
      if (!registeredListener) {
        throw new Error('No message listener registered on the fake endpoint');
      }
      registeredListener({ data: message, source } as unknown as MessageEvent);
    },
  };
}

/** Даёт микротаскам дозреть: exposeWorker всегда отправляет ответ после await. */
function flushMessages(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* ------------------------------------------------------------------ *
 * Client behavior over a real MessageChannel
 * ------------------------------------------------------------------ */

describe('createWorkerClient over MessageChannel', () => {
  it('calls a synchronous worker method with typed args', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    await expect(client.add(2, 3)).resolves.toBe(5);
  });

  it('calls an asynchronous worker method', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    await expect(client.greet('World')).resolves.toBe('Hello, World!');
  });

  it('produces a correctly typed async client API', () => {
    const client = createWorkerClient<TestRouter>(channel.port1);

    expectTypeOf(client.add).parameters.toEqualTypeOf<[number, number, RpcCallOptions?]>();
    expectTypeOf(client.add(1, 2)).toEqualTypeOf<Promise<number>>();
    expectTypeOf(client.add).toBeCallableWith(1, 2, { signal: new AbortController().signal });

    expectTypeOf(client.greet('x')).toEqualTypeOf<Promise<string>>();

    // RpcContext остаётся на стороне воркера; на клиенте виден только options.
    expectTypeOf(client.waitAbort).parameters.toEqualTypeOf<[RpcCallOptions?]>();
    expectTypeOf(client.waitAbort()).toEqualTypeOf<Promise<void>>();

    expectTypeOf(client.inspect).parameters.toEqualTypeOf<[Uint8Array, RpcCallOptions?]>();

    expectTypeOf(client.dispose).toBeFunction();
  });

  it('transfers an explicit options.transfer buffer zero-copy (sender side detached)', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    const buffer = new ArrayBuffer(4);
    new Uint8Array(buffer).set([1, 2, 3, 4]);

    await expect(client.inspect(new Uint8Array(buffer), { transfer: [buffer] })).resolves.toBe(4);
    expect(buffer.byteLength).toBe(0);
  });

  it('auto-transfers buffers by default (autoTransfer: true)', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    const buffer = new ArrayBuffer(4);
    await expect(client.inspect(new Uint8Array(buffer))).resolves.toBe(4);
    expect(buffer.byteLength).toBe(0);
  });

  it('propagates worker errors preserving name and message', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    await expect(client.fail()).rejects.toMatchObject({ name: 'RangeError', message: 'boom' });
  });

  it('rejects with a descriptive error for an unknown method', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    const ghost = (client as unknown as { ghost(): Promise<number> }).ghost;
    await expect(ghost()).rejects.toThrowError(/ghost/i);
  });

  it('rejects immediately with AbortError for an already-aborted signal, without sending a message', async () => {
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);
    const postSpy = vi.spyOn(channel.port1, 'postMessage');

    const controller = new AbortController();
    controller.abort();

    const pending = client.waitAbort({ signal: controller.signal });
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('aborts a long-running call: client rejects and ctx.signal flips in the worker', async () => {
    workerSawAbort = false;
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    const controller = new AbortController();
    const pending = client.waitAbort({ signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await new Promise((resolve) => setTimeout(resolve, 20)); // даём ABORT доехать до воркера
    expect(workerSawAbort).toBe(true);
  });

  it('ignores foreign messages without the __rpc marker on both sides', async () => {
    const addSpy = vi.spyOn(router, 'add');
    exposeWorker(router, channel.port2);
    const client = createWorkerClient<TestRouter>(channel.port1);

    // посторонний трафик в воркер (вторая — такая же по форме, но без маркера)
    channel.port1.postMessage({ hello: 'world' });
    channel.port1.postMessage({ type: 'CALL', id: 'alien', method: 'add', args: [1, 1] });
    // посторонний трафик в клиент
    channel.port2.postMessage({ hello: 'from worker' });
    channel.port2.postMessage({ type: 'RESULT', id: 'alien', result: 999 });

    await expect(client.add(2, 3)).resolves.toBe(5);
    expect(addSpy).toHaveBeenCalledTimes(1);
    // Воркер всегда вызывает процедуру с внедрённым контекстом последним аргументом.
    expect(addSpy).toHaveBeenCalledWith(
      2,
      3,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it('rejects with a timeout error when the worker never responds', async () => {
    // воркер к port2 не подключён — ответа не будет
    const client = createWorkerClient<TestRouter>(channel.port1, { timeout: 50 });

    await expect(client.add(1, 2)).rejects.toThrowError(/timeout|timed out/i);
  });
});

/* ------------------------------------------------------------------ *
 * Service Worker mode: ответы уходят в event.source
 * ------------------------------------------------------------------ */

describe('exposeWorker in Service Worker mode (event.source routing)', () => {
  it('answers on event.source.postMessage when source is present', async () => {
    const swSide = createFakeEndpoint();
    const clientSide = createFakeEndpoint();

    exposeWorker(router, swSide.endpoint);
    swSide.dispatch(
      { __rpc: 'typed-worker-rpc', type: 'CALL', id: 'sw-1', method: 'add', args: [2, 3] },
      clientSide.endpoint,
    );
    await flushMessages();

    expect(clientSide.sent).toEqual([
      { __rpc: 'typed-worker-rpc', type: 'RESULT', id: 'sw-1', result: 5 },
    ]);
    // Ответ ушёл в source, а не в endpoint самого воркера.
    expect(swSide.sent).toEqual([]);
  });

  it('falls back to answering on the endpoint itself when event.source is absent', async () => {
    const swSide = createFakeEndpoint();

    exposeWorker(router, swSide.endpoint);
    swSide.dispatch({
      __rpc: 'typed-worker-rpc',
      type: 'CALL',
      id: 'sw-2',
      method: 'greet',
      args: ['SW'],
    });
    await flushMessages();

    expect(swSide.sent).toEqual([
      { __rpc: 'typed-worker-rpc', type: 'RESULT', id: 'sw-2', result: 'Hello, SW!' },
    ]);
  });
});
