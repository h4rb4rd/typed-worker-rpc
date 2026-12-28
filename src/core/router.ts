import { extractTransferables } from './transferables';
import type {
  CreateClientOptions,
  MessageEndpoint,
  RpcAbortMessage,
  RpcCallMessage,
  RpcCallOptions,
  RpcContext,
  RpcErrorMessage,
  RpcMessage,
  RpcProcedure,
  RpcProtocolMarker,
  RpcResultMessage,
  RpcRouterRecord,
  RpcWireError,
  WorkerClient,
} from './types';

const RPC_MARKER: RpcProtocolMarker = 'typed-worker-rpc';

/* ------------------------------------------------------------------ *
 * Small helpers
 * ------------------------------------------------------------------ */

let rpcIdCounter = 0;

/** `crypto.randomUUID()` with a safe counter + `Math.random` fallback. */
function generateId(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  rpcIdCounter += 1;
  return `rpc-${Date.now().toString(36)}-${rpcIdCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

function isRpcMessage(value: unknown): value is RpcMessage {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const record = value as { __rpc?: unknown; type?: unknown; id?: unknown };
  return (
    record.__rpc === RPC_MARKER &&
    (record.type === 'CALL' ||
      record.type === 'RESULT' ||
      record.type === 'ERROR' ||
      record.type === 'ABORT') &&
    typeof record.id === 'string'
  );
}

/** Last argument that looks like per-call options instead of procedure data. */
function isCallOptions(value: unknown): value is RpcCallOptions {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return 'signal' in record || 'transfer' in record;
}

function serializeError(error: unknown): RpcWireError {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { name: 'Error', message: String(error) };
}

function deserializeError(wire: RpcWireError): Error {
  const error = new Error(wire.message);
  error.name = wire.name;
  if (typeof wire.stack === 'string') {
    error.stack = wire.stack;
  }
  return error;
}

function createAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('This operation was aborted', 'AbortError');
  }
  const error = new Error('This operation was aborted');
  error.name = 'AbortError';
  return error;
}

function createTimeoutError(timeout: number): Error {
  const error = new Error(`RPC call timed out after ${timeout}ms`);
  error.name = 'TimeoutError';
  return error;
}

/** MessagePorts must be started before they deliver incoming messages. */
function startEndpoint(endpoint: MessageEndpoint): void {
  const maybePort = endpoint as { start?: () => void };
  if (typeof maybePort.start === 'function') {
    maybePort.start();
  }
}

/* ------------------------------------------------------------------ *
 * Worker side
 * ------------------------------------------------------------------ */

/**
 * Exposes `router` over `endpoint` (defaults to the current global scope,
 * e.g. `self` inside a dedicated Worker). Returns a teardown function that
 * detaches the message listener and aborts all in-flight procedures.
 *
 * Service Worker mode: each incoming CALL is answered on `event.source` when
 * present (a Service Worker talks to many clients), otherwise on the endpoint
 * itself (dedicated Worker / MessagePort mode).
 */
export function exposeWorker<TRouter extends RpcRouterRecord>(
  router: TRouter,
  endpoint: MessageEndpoint = globalThis as unknown as MessageEndpoint,
): () => void {
  const controllers = new Map<string, AbortController>();

  const handleMessage = (event: MessageEvent): void => {
    if (!isRpcMessage(event.data)) {
      return; // чужой трафик на общем endpoint'е — игнорируем
    }
    const message = event.data;

    if (message.type === 'ABORT') {
      const controller = controllers.get(message.id);
      if (controller !== undefined) {
        controllers.delete(message.id);
        controller.abort();
      }
      return;
    }

    if (message.type !== 'CALL') {
      return;
    }

    // Service Worker: отвечаем конкретному клиенту-источнику, если он известен.
    const source = event.source as MessageEndpoint | null | undefined;
    const replyTarget =
      source !== null && source !== undefined && typeof source.postMessage === 'function'
        ? source
        : endpoint;

    void (async () => {
      // hasOwnProperty вместо `router[method] !== undefined` — защита от
      // попадания в роутер методов чужих прототипов (prototype pollution).
      const hasOwnMethod = Object.prototype.hasOwnProperty.call(router, message.method);
      const procedure = hasOwnMethod ? (router as RpcRouterRecord)[message.method] : undefined;

      if (typeof procedure !== 'function') {
        const unknownMethodMessage: RpcErrorMessage = {
          __rpc: RPC_MARKER,
          type: 'ERROR',
          id: message.id,
          error: { name: 'Error', message: `Method "${message.method}" not found` },
        };
        replyTarget.postMessage(unknownMethodMessage);
        return;
      }

      const controller = new AbortController();
      controllers.set(message.id, controller);

      try {
        const result = await procedure(...message.args, {
          signal: controller.signal,
        } satisfies RpcContext);
        const resultMessage: RpcResultMessage = {
          __rpc: RPC_MARKER,
          type: 'RESULT',
          id: message.id,
          result,
        };
        replyTarget.postMessage(resultMessage, [...extractTransferables(result)]);
      } catch (error) {
        const errorMessage: RpcErrorMessage = {
          __rpc: RPC_MARKER,
          type: 'ERROR',
          id: message.id,
          error: serializeError(error),
        };
        replyTarget.postMessage(errorMessage);
      } finally {
        controllers.delete(message.id);
      }
    })();
  };

  endpoint.addEventListener('message', handleMessage);
  startEndpoint(endpoint);

  const stop = (): void => {
    endpoint.removeEventListener('message', handleMessage);
    for (const controller of controllers.values()) {
      controller.abort();
    }
    controllers.clear();
  };
  return stop;
}

/* ------------------------------------------------------------------ *
 * Client side
 * ------------------------------------------------------------------ */

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  /** Removes the abort listener and the timeout timer of the call. */
  cleanup: () => void;
}

/**
 * Creates a typed async proxy for `TRouter` over `endpoint`. Each call sends a
 * CALL message and resolves with the RESULT; worker errors, cancellation via
 * `options.signal` and timeouts (see {@link CreateClientOptions.timeout})
 * reject the client promise.
 */
export function createWorkerClient<TRouter extends RpcRouterRecord>(
  endpoint: MessageEndpoint,
  options: CreateClientOptions = {},
): WorkerClient<TRouter> {
  const { timeout, autoTransfer = true } = options;
  const pending = new Map<string, PendingEntry>();
  let disposed = false;

  const handleMessage = (event: MessageEvent): void => {
    if (!isRpcMessage(event.data)) {
      return;
    }
    const message = event.data;
    if (message.type === 'CALL' || message.type === 'ABORT') {
      return;
    }

    const entry = pending.get(message.id);
    if (entry === undefined) {
      return; // чужой или уже завершённый ответ
    }

    entry.cleanup();
    pending.delete(message.id);

    if (message.type === 'RESULT') {
      entry.resolve(message.result);
    } else {
      entry.reject(deserializeError(message.error));
    }
  };

  endpoint.addEventListener('message', handleMessage);
  startEndpoint(endpoint);

  const call = (method: string, rawArgs: unknown[]): Promise<unknown> => {
    if (disposed) {
      return Promise.reject(new Error('The RPC client has been disposed'));
    }

    let procedureArgs = rawArgs;
    let callOptions: RpcCallOptions | undefined;
    const lastArg = rawArgs[rawArgs.length - 1];
    if (rawArgs.length > 0 && isCallOptions(lastArg)) {
      callOptions = lastArg;
      procedureArgs = rawArgs.slice(0, -1);
    }

    // Уже отменено: отклоняемся мгновенно, ничего не отправляя.
    if (callOptions?.signal?.aborted === true) {
      return Promise.reject(createAbortError());
    }

    const id = generateId();
    const signal = callOptions?.signal;

    return new Promise<unknown>((resolve, reject) => {
      let abortListener: (() => void) | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = (): void => {
        if (signal !== undefined && abortListener !== null) {
          signal.removeEventListener('abort', abortListener);
        }
        abortListener = null;
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
      };

      const settleWithAbort = (error: Error): void => {
        if (!pending.has(id)) {
          return; // вызов уже завершён обычным образом
        }
        pending.delete(id);
        cleanup();
        endpoint.postMessage({ __rpc: RPC_MARKER, type: 'ABORT', id } satisfies RpcAbortMessage);
        reject(error);
      };

      pending.set(id, { resolve, reject, cleanup });

      if (signal !== undefined) {
        abortListener = () => settleWithAbort(createAbortError());
        signal.addEventListener('abort', abortListener, { once: true });
      }
      if (timeout !== undefined && timeout > 0) {
        timer = setTimeout(() => settleWithAbort(createTimeoutError(timeout)), timeout);
      }

      // Явный transfer + авто-поиск Transferable в аргументах, без дубликатов.
      const transferSet = new Set<Transferable>(callOptions?.transfer ?? []);
      if (autoTransfer) {
        for (const transferable of extractTransferables(procedureArgs)) {
          transferSet.add(transferable);
        }
      }

      const callMessage: RpcCallMessage = {
        __rpc: RPC_MARKER,
        type: 'CALL',
        id,
        method,
        args: procedureArgs,
      };
      endpoint.postMessage(callMessage, [...transferSet]);
    });
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    endpoint.removeEventListener('message', handleMessage);

    const disposedError = new Error('The RPC client has been disposed');
    for (const entry of pending.values()) {
      entry.cleanup();
      entry.reject(disposedError);
    }
    pending.clear();
  };

  // dispose объявлен собственным свойством target: он часть публичного API
  // WorkerClient, виден в Object.keys и корректно подменяется шпионами
  // (vi.spyOn(client, 'dispose')). get-ловушка обслуживает остальные методы.
  const target = { dispose } as WorkerClient<TRouter>;

  return new Proxy(target, {
    get(target, property) {
      if (typeof property === 'symbol') {
        return undefined;
      }
      // Собственные свойства имеют приоритет: так на клиенте работают
      // подмены/шпионы (например vi.spyOn(client, 'dispose')).
      if (Reflect.has(target, property)) {
        return Reflect.get(target, property);
      }
      if (property === 'then') {
        // Клиент не должен выглядеть как Thenable, иначе async-функции
        // попытаются "развернуть" его вместо того, чтобы использовать как объект.
        return undefined;
      }
      return (...callArgs: unknown[]) => call(property, callArgs);
    },
  });
}
