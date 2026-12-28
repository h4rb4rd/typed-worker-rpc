import { useEffect, useRef } from 'react';
import type { DependencyList } from 'react';

import { createWorkerClient } from '../core/index.js';
import type {
  CreateClientOptions,
  MessageEndpoint,
  RpcRouterRecord,
  WorkerClient,
} from '../core/index.js';

const EMPTY_DEPS: DependencyList = [];

/**
 * Lazily creates the Worker (or any other MessageEndpoint) on first use —
 * not on every render of the component.
 */
export type WorkerFactory = () => Worker | MessageEndpoint;

export interface UseWorkerOptions extends CreateClientOptions {
  /**
   * Terminate the worker when the component unmounts.
   * Default: `true` for a factory-created worker (the hook owns its
   * lifecycle), `false` for an externally provided endpoint.
   */
  terminateOnUnmount?: boolean;
  /** Extra dependencies that trigger worker/client re-creation. Default: `[]`. */
  deps?: DependencyList;
}

interface LiveHandle<TRouter extends RpcRouterRecord> {
  client: WorkerClient<TRouter>;
  endpoint: Worker | MessageEndpoint;
  terminateWorker: (() => void) | null;
  disposed: boolean;
}

interface BuildKey {
  endpoint: Worker | MessageEndpoint | null;
  deps: DependencyList;
}

function areDepsEqual(a: DependencyList, b: DependencyList): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let index = 0; index < a.length; index += 1) {
    if (!Object.is(a[index], b[index])) {
      return false;
    }
  }
  return true;
}

/**
 * Typed React binding for a worker RPC endpoint.
 *
 * Первый аргумент — либо фабрика `() => Worker | MessageEndpoint` (ленивое
 * создание: воркер не плодится на каждый ререндер), либо готовый экземпляр
 * `Worker | MessageEndpoint | null | undefined` (отложенная инициализация,
 * например пока `navigator.serviceWorker.controller` ещё `null` — в этом
 * случае возвращается `null`).
 *
 * Хук возвращает стабильный объект: клиент создаётся уже на первом рендере,
 * ререндеры не пересоздают воркер и не меняют ссылку. При размонтировании
 * клиент освобождается (`dispose()`), а созданный хуком воркер —
 * терминируется (см. {@link UseWorkerOptions.terminateOnUnmount}).
 *
 * В StrictMode (dev) React выполняет эффект, его cleanup и снова эффект;
 * cleanup освобождает воркер через `dispose()`, повторный запуск эффекта
 * корректно пересоздаёт воркер и клиент — вызовы RPC продолжают работать.
 */
export function useWorker<TRouter extends RpcRouterRecord>(
  factoryOrEndpoint: WorkerFactory | Worker | MessageEndpoint | null | undefined,
  options: UseWorkerOptions = {},
): WorkerClient<TRouter> | null {
  const { timeout, autoTransfer, terminateOnUnmount, deps = EMPTY_DEPS } = options;

  const isFactory = typeof factoryOrEndpoint === 'function';
  const endpoint = isFactory ? null : (factoryOrEndpoint ?? null);
  const shouldTerminate = terminateOnUnmount ?? isFactory;

  const facadeRef = useRef<WorkerClient<TRouter> | null>(null);
  const liveRef = useRef<LiveHandle<TRouter> | null>(null);
  const buildKeyRef = useRef<BuildKey | null>(null);
  // Свежие опции без попадания объекта options в зависимости эффекта.
  const latestRef = useRef({ timeout, autoTransfer, shouldTerminate });
  latestRef.current = { timeout, autoTransfer, shouldTerminate };

  const disposeLive = (): void => {
    const handle = liveRef.current;
    if (handle === null) {
      return;
    }
    if (!handle.disposed) {
      // Освобождаем через фасад: подмены/шпионы на результате хука срабатывают.
      if (facadeRef.current !== null) {
        facadeRef.current.dispose();
      } else {
        handle.client.dispose();
      }
      if (latestRef.current.shouldTerminate && handle.terminateWorker !== null) {
        handle.terminateWorker();
      }
      handle.disposed = true;
    }
    liveRef.current = null;
    buildKeyRef.current = null;
  };

  const buildLive = (): void => {
    disposeLive();

    let resolved: Worker | MessageEndpoint | null = null;
    let terminateWorker: (() => void) | null = null;

    if (isFactory) {
      const created = (factoryOrEndpoint as WorkerFactory)();
      if (created != null) {
        resolved = created;
        if (
          latestRef.current.shouldTerminate &&
          typeof (created as Worker).terminate === 'function'
        ) {
          terminateWorker = () => {
            (created as Worker).terminate();
          };
        }
      }
    } else if (endpoint !== null) {
      resolved = endpoint;
      if (
        latestRef.current.shouldTerminate &&
        typeof (endpoint as Worker).terminate === 'function'
      ) {
        terminateWorker = () => {
          (endpoint as Worker).terminate();
        };
      }
    }

    if (resolved === null) {
      return;
    }

    liveRef.current = {
      client: createWorkerClient<TRouter>(resolved, {
        timeout: latestRef.current.timeout,
        autoTransfer: latestRef.current.autoTransfer,
      }),
      endpoint: resolved,
      terminateWorker,
      disposed: false,
    };
    buildKeyRef.current = { endpoint: isFactory ? null : resolved, deps };
  };

  const canReuseLive = (): boolean => {
    const live = liveRef.current;
    const key = buildKeyRef.current;
    return (
      live !== null &&
      !live.disposed &&
      key !== null &&
      areDepsEqual(key.deps, deps) &&
      (isFactory || key.endpoint === endpoint)
    );
  };

  if (factoryOrEndpoint != null) {
    if (facadeRef.current === null) {
      // Стабильный фасад: всегда один и тот же объект, каждый доступ к
      // свойству делегируется текущему живому клиенту. Поэтому пересоздание
      // клиента (StrictMode, смена deps/endpoint) не требует ререндера и не
      // меняет ссылку из result.current.
      //
      // dispose — собственное свойство фасада: vi.spyOn(client, 'dispose')
      // перехватывает именно его, а вызов через шпион (call-through) доходит
      // до живого клиента на момент вызова.
      const facadeTarget = {
        dispose: (): void => {
          const live = liveRef.current;
          if (live !== null && !live.disposed) {
            live.client.dispose();
          }
        },
      };
      facadeRef.current = new Proxy(facadeTarget as WorkerClient<TRouter>, {
        get(target, property) {
          if (typeof property === 'symbol') {
            return undefined;
          }
          // Собственные свойства фасада имеют приоритет (шпионы/подмены).
          if (Reflect.has(target, property)) {
            return Reflect.get(target, property);
          }
          const live = liveRef.current;
          if (live === null) {
            return undefined;
          }
          return (live.client as unknown as Record<string, unknown>)[property];
        },
      });
      // Клиент доступен уже на первом рендере с доступным endpoint'ом.
      buildLive();
    }
  }

  useEffect(() => {
    if (!isFactory && endpoint === null) {
      // Отложенная инициализация: endpoint ещё не появился.
      disposeLive();
      return undefined;
    }
    if (!canReuseLive()) {
      buildLive();
    }
    return () => {
      disposeLive();
    };
    // Зависимости: сам endpoint + пользовательский deps (опции читаем через
    // latestRef, чтобы объект options не попадал в зависимости).
  }, [endpoint, ...deps]);

  return facadeRef.current;
}
