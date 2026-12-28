# typed-worker-rpc

[![npm version](https://img.shields.io/npm/v/typed-worker-rpc)](https://www.npmjs.com/package/typed-worker-rpc)
[![live demo](https://img.shields.io/badge/live_demo-Playground-8b5cf6)](https://h4rb4rd.github.io/typed-worker-rpc/)
[![bundle size](https://img.shields.io/badge/bundle_size-~2.4_kB_gzip-6366f1)](https://bundlephobia.com/package/typed-worker-rpc)
[![dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](package.json)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

Type-safe, zero-dependency RPC for Web Workers and Service Workers with a thin React adapter.
Built-in `AbortSignal` cancellation, automatic `Transferable` discovery, first-class Service
Worker mode (`event.source`) and a StrictMode-safe `useWorker` hook.

- **`typed-worker-rpc/core`** — pure TypeScript RPC router, ~1.8 kB gzip, zero dependencies, React-free
- **`typed-worker-rpc`** — the same core plus `useWorker` (React ≥ 18 is the only peer dependency)

```ts
const sum = await client.add(2, 3); // Promise<number>
```

## Install

```bash
npm install typed-worker-rpc
```

## Quick start

```ts
// worker.ts
import { exposeWorker } from 'typed-worker-rpc/core';

export const router = {
  add(a: number, b: number): number {
    return a + b;
  },
  fib(n: number): number {
    let a = 0;
    let b = 1;
    for (let i = 0; i < n; i += 1) {
      [a, b] = [b, a + b];
    }
    return a;
  },
};

// Default endpoint = the worker's global scope.
exposeWorker(router);

export type WorkerApi = typeof router;
```

```tsx
// App.tsx
import { useWorker } from 'typed-worker-rpc';
// Type-only import keeps the router code out of the main bundle.
import type { WorkerApi } from './worker';

function App() {
  // The factory runs once — not on every render. The worker is terminated on unmount.
  const client = useWorker<WorkerApi>(
    () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
  );

  return (
    <button
      onClick={() => {
        void client?.fib(10).then((n) => console.log('fib(10) =', n));
      }}
    >
      fib(10)
    </button>
  );
}
```

Every client method returns a `Promise` and accepts an optional last argument
`{ signal?: AbortSignal; transfer?: Transferable[] }`.

The hook is **StrictMode-safe**: React 18/19 dev double-mount disposes the first worker and
transparently re-creates it behind a stable reference — no extra re-renders, no stale client,
and calls keep working after the double mount settles.

## AbortSignal — cancel long tasks

Worker side: the handler context is always appended as the last argument.

```ts
import { exposeWorker } from 'typed-worker-rpc/core';
import type { RpcContext } from 'typed-worker-rpc/core';

async function streamTokens(prompt: string, steps: number, ctx: RpcContext): Promise<string> {
  let text = '';
  for (let step = 0; step < steps; step += 1) {
    if (ctx.signal.aborted) {
      throw new Error('Aborted'); // stop the heavy work
    }
    await delay(100);
    text += `${prompt}#${step} `;
  }
  return text;
}

exposeWorker({ streamTokens });
```

Client side:

```tsx
const controller = new AbortController();
const promise = client.streamTokens('token', 100, { signal: controller.signal });

promise.catch((error) => console.log(error.name)); // 'AbortError'
controller.abort(); // client rejects instantly; ctx.signal flips inside the worker
```

- An already-aborted signal rejects immediately **without sending any message**.
- `createWorkerClient(endpoint, { timeout: 5000 })` rejects slow calls with a
  `TimeoutError` (and aborts the worker-side task the same way).

## Zero-Copy Transferables

`Transferable` values found in the arguments (and in the worker's result) are moved, not
copied. Discovery covers `ArrayBuffer`, every `TypedArray`/`DataView` (their `.buffer`),
`MessagePort`, `ImageBitmap`, `OffscreenCanvas`, `ReadableStream`, `WritableStream` and
`TransformStream`, deduplicated across nested objects/arrays and cycle-safe.

```ts
// 10 MB buffer: auto-transferred — no explicit options needed
const view = new Uint8Array(10 * 1024 * 1024);
await client.processBuffer(view.buffer);
view.buffer.byteLength; // 0 — ownership moved to the worker, nothing was copied

// Explicit list, when you need precise control:
await client.processBuffer(buffer, { transfer: [buffer] });
```

On the worker side the returned buffer is transferred back the same way.

## Service Worker RPC

A Service Worker serves **many tabs**, so every call is answered on the caller's
`event.source` — each client gets its own responses over the shared global scope.

```ts
// sw.ts
import { exposeWorker } from 'typed-worker-rpc/core';

exposeWorker({
  ping(name: string): string {
    return `Pong from Service Worker, ${name}`;
  },
});

// Take control of already-open tabs so `navigator.serviceWorker.controller` appears
// on the current page without a reload.
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
```

```tsx
// Deferred initialization: the hook returns null while there is no controller yet,
// and creates the client as soon as one appears.
const swClient = useWorker<SwApi>(navigator.serviceWorker.controller, {
  terminateOnUnmount: false, // you didn't create it — the hook won't terminate it
});

const reply = await swClient?.ping('Playground'); // 'Pong from Service Worker, Playground'
```

## API

| Export | Kind | Description |
|---|---|---|
| `useWorker(factoryOrEndpoint, options?)` | React | Stable, StrictMode-safe client; returns `null` until a deferred endpoint appears. Options: `timeout`, `autoTransfer`, `terminateOnUnmount` (default: `true` for factories, `false` for external endpoints), `deps`. |
| `createWorkerClient<TRouter>(endpoint, options?)` | core | Typed async proxy over any `MessageEndpoint`. Options: `timeout?`, `autoTransfer?` (default `true`). |
| `exposeWorker<TRouter>(router, endpoint?)` | core | Expose a router; defaults to the current global scope. In Service Worker mode answers on `event.source`. Returns a teardown function. |
| `extractTransferables(value)` | core | Recursively collects unique `Transferable` values (cycle-safe). |
| `WorkerClient<TRouter>` | type | `RpcClient<TRouter>` + `dispose()`. |
| `RpcClient<TRouter>` | type | Router mapped to async methods with a trailing optional `{ signal?, transfer? }`. |
| `RpcContext` | type | Worker handler context: `{ signal: AbortSignal }`. |
| `RpcCallOptions` | type | Per-call options: `{ signal?: AbortSignal; transfer?: Transferable[] }`. |
| `MessageEndpoint` | type | Minimal transport interface implemented by `Worker`, `MessagePort`, `DedicatedWorkerGlobalScope`, `ServiceWorker`, `ServiceWorkerContainer`, `Client`. |
| `UseWorkerOptions` | type | `CreateClientOptions` + `terminateOnUnmount?`, `deps?`. |

Error contract: worker exceptions arrive on the client as `Error` with the original `name`,
`message` and `stack`. Unknown methods reject with `"Method \"<name>\" not found"`.

## Playground

**Live demo is hosted on GitHub Pages — no setup needed:**
https://h4rb4rd.github.io/typed-worker-rpc/

The demo has three cards, each proving one feature live:

1. **Web Worker + AbortSignal** — 5-second "generation" with a live timer; Cancel rejects
   the client with `AbortError` and stops the worker loop via `ctx.signal`. Plus a
   `throwError()` button that shows the original `RangeError` with its stack on the client.
2. **Zero-Copy Transferable** — sends a 10 MB buffer with `autoTransfer` (the default):
   `byteLength` at the sender drops `10485760 → 0` (detached, not copied), the worker
   computes over it and the buffer is transferred back.
3. **Service Worker RPC** — registers the SW, waits for `navigator.serviceWorker.controller`
   (deferred init: the hook is `null` first) and pings it over `event.source`.

Local run:

```bash
npm run playground
# → http://localhost:5173/typed-worker-rpc/
```

(the playground aliases the package to `../src` for hot editing; the dev script rebuilds
`sw.js` before starting Vite)

## License

MIT
