import { exposeWorker } from 'typed-worker-rpc/core';
import type { RpcContext } from 'typed-worker-rpc/core';

export interface StreamResult {
  text: string;
  elapsedMs: number;
}

export const router = {
  /**
   * Имитация тяжёлой локальной генерации: по шагу каждые 100 мс с проверкой
   * AbortSignal — отмена из клиента мгновенно останавливает цикл.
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

  /** Zero-copy в обе стороны: буфер приходит переданным и возвращается переданным. */
  processBuffer(buffer: ArrayBuffer): ArrayBuffer {
    const floats = new Float32Array(buffer);
    for (let index = 0; index < floats.length; index += 1) {
      const value = floats[index] ?? 0;
      floats[index] = value * 2 + 1;
    }
    return buffer;
  },

  /** Проброс ошибки: имя, сообщение и стек должны доехать до клиента. */
  throwError(): never {
    throw new RangeError('Simulated worker failure');
  },
};

export type WorkerApi = typeof router;

// endpoint по умолчанию — globalThis, т.е. DedicatedWorkerGlobalScope внутри Worker.
exposeWorker(router);
