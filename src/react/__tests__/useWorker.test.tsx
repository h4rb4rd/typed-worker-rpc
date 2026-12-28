// @vitest-environment jsdom
import { MessageChannel } from 'node:worker_threads';

import { act, cleanup, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { exposeWorker } from '../../core/index.js';
import type { RpcContext, WorkerClient } from '../../core/index.js';
import { useWorker } from '../useWorker';

const router = {
  add(a: number, b: number): number {
    return a + b;
  },
  greet(name: string): Promise<string> {
    return Promise.resolve(`Hello, ${name}!`);
  },
  async waitAbort(ctx: RpcContext): Promise<void> {
    await new Promise<void>((resolve) => {
      if (ctx.signal.aborted) {
        resolve();
        return;
      }
      ctx.signal.addEventListener('abort', () => resolve(), { once: true });
    });
  },
};

type TestRouter = typeof router;

/** Минимальный структурный порт: DOM- и Node-типы MessagePort взаимно несовместимы. */
interface RawPort {
  postMessage(message: unknown, transfer?: unknown[]): void;
  addEventListener(type: string, listener: unknown): void;
  removeEventListener(type: string, listener: unknown): void;
}

/** Worker-подобная обёртка над MessageChannel: с terminate() как у настоящего Worker. */
class FakeWorker {
  readonly terminate = vi.fn((): void => {});

  private readonly port: RawPort;

  constructor() {
    const channel = new MessageChannel();
    exposeWorker(router, channel.port2);
    this.port = channel.port1;
  }

  postMessage(message: unknown, transfer?: Transferable[]): void {
    this.port.postMessage(message, transfer);
  }

  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void {
    this.port.addEventListener(type, listener);
  }

  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void {
    this.port.removeEventListener(type, listener);
  }
}

afterEach(() => {
  cleanup();
});

describe('useWorker', () => {
  it('calls worker methods through result.current', async () => {
    const factory = vi.fn((): FakeWorker => new FakeWorker());
    const { result } = renderHook(() => useWorker<TestRouter>(factory));

    const client = result.current;
    expect(client).not.toBeNull();
    expect(factory).toHaveBeenCalledTimes(1);

    let sum: number | undefined;
    await act(async () => {
      sum = await client!.add(2, 3);
    });
    expect(sum).toBe(5);

    let greeting: string | undefined;
    await act(async () => {
      greeting = await client!.greet('World');
    });
    expect(greeting).toBe('Hello, World!');
  });

  it('does not call the factory again on re-render; the client reference is stable', () => {
    const factory = vi.fn((): FakeWorker => new FakeWorker());
    const { result, rerender } = renderHook(() => useWorker<TestRouter>(factory));

    const first = result.current;
    rerender();
    rerender();

    expect(result.current).toBe(first);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it('disposes the client and terminates the factory-created worker on unmount', () => {
    const worker = new FakeWorker();
    const factory = vi.fn((): FakeWorker => worker);
    const { result, unmount } = renderHook(() => useWorker<TestRouter>(factory));

    const disposeSpy = vi.spyOn(result.current!, 'dispose');
    unmount();

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('does not terminate the worker when terminateOnUnmount: false', () => {
    const worker = new FakeWorker();
    const factory = vi.fn((): FakeWorker => worker);
    const { result, unmount } = renderHook(() =>
      useWorker<TestRouter>(factory, { terminateOnUnmount: false }),
    );

    const disposeSpy = vi.spyOn(result.current!, 'dispose');
    unmount();

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(worker.terminate).not.toHaveBeenCalled();
  });

  it('does not terminate an externally provided endpoint on unmount', () => {
    const endpointWorker = new FakeWorker();
    const { result, unmount } = renderHook(() => useWorker<TestRouter>(endpointWorker));

    const disposeSpy = vi.spyOn(result.current!, 'dispose');
    unmount();

    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(endpointWorker.terminate).not.toHaveBeenCalled();
  });

  it('keeps RPC working inside React.StrictMode (double mount)', async () => {
    const factory = vi.fn((): FakeWorker => new FakeWorker());
    const { result } = renderHook(() => useWorker<TestRouter>(factory), {
      wrapper: ({ children }) => <StrictMode>{children}</StrictMode>,
    });

    const client = result.current;
    expect(client).not.toBeNull();
    expect(factory.mock.calls.length).toBeGreaterThanOrEqual(1);

    let greeting: string | undefined;
    await act(async () => {
      greeting = await client!.greet('StrictMode');
    });
    expect(greeting).toBe('Hello, StrictMode!');
  });

  it('returns null when the endpoint is null or undefined', () => {
    const { result } = renderHook(() => useWorker<TestRouter>(null));
    expect(result.current).toBeNull();

    const { result: result2 } = renderHook(() => useWorker<TestRouter>(undefined));
    expect(result2.current).toBeNull();
  });

  it('creates the client when a deferred endpoint appears (null → endpoint)', async () => {
    const endpointWorker = new FakeWorker();
    const { result, rerender } = renderHook<
      WorkerClient<TestRouter> | null,
      { ep: FakeWorker | null }
    >(
      ({ ep }) => useWorker<TestRouter>(ep),
      { initialProps: { ep: null } },
    );

    expect(result.current).toBeNull();

    rerender({ ep: endpointWorker });

    const client = result.current;
    expect(client).not.toBeNull();

    let greeting: string | undefined;
    await act(async () => {
      greeting = await client!.greet('Deferred');
    });
    expect(greeting).toBe('Hello, Deferred!');
    // Внешний endpoint хук не терминирует.
    expect(endpointWorker.terminate).not.toHaveBeenCalled();
  });
});
