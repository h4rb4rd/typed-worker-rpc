import { exposeWorker } from 'typed-worker-rpc/core';
import type { RpcContext } from 'typed-worker-rpc/core';

export interface StreamResult {
  text: string;
  elapsedMs: number;
}

export const router = {
  /**
   * Simulated heavy generation: one step every 100 ms with an AbortSignal
   * check — a client cancel stops the loop immediately.
   */
  async streamTokens(prompt: string, steps: number, ctx: RpcContext): Promise<StreamResult> {
    const started = performance.now();
    let text = '';
    for (let step = 0; step < steps; step += 1) {
      if (ctx.signal.aborted) {
        throw new Error('Aborted');
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      text += `${prompt}#${step} `;
    }
    return { text: text.trim(), elapsedMs: Math.round(performance.now() - started) };
  },

  /** Zero-copy both ways: the buffer arrives transferred and returns transferred. */
  processBuffer(buffer: ArrayBuffer): ArrayBuffer {
    const floats = new Float32Array(buffer);
    for (let index = 0; index < floats.length; index += 1) {
      const value = floats[index] ?? 0;
      floats[index] = value * 2 + 1;
    }
    return buffer;
  },

  /** Error propagation: name, message and stack must reach the client. */
  throwError(): never {
    throw new RangeError('Simulated worker failure');
  },
};

export type WorkerApi = typeof router;

// The default endpoint is globalThis, i.e. DedicatedWorkerGlobalScope inside the Worker.
exposeWorker(router);
