import { exposeWorker } from 'typed-worker-rpc/core';

const swRouter = {
  ping(name: string): string {
    return `Pong from Service Worker, ${name}`;
  },
};

export type SwApi = typeof swRouter;

// Inside a Service Worker the default endpoint is the ServiceWorkerGlobalScope
// itself: exposeWorker answers every client via event.source.postMessage.
exposeWorker(swRouter);

/**
 * Activation: claim already-open tabs so that navigator.serviceWorker.controller
 * appears on the current page without a reload. (Minimal structural types —
 * lib.webworker is not enabled.)
 */
interface SwGlobal {
  addEventListener(
    type: 'activate',
    listener: (event: { waitUntil(promise: Promise<unknown>): void }) => void,
  ): void;
  clients: { claim(): Promise<unknown> };
}

const swSelf = globalThis as unknown as SwGlobal;
swSelf.addEventListener('activate', (event) => {
  event.waitUntil(swSelf.clients.claim());
});
