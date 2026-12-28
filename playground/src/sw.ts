import { exposeWorker } from 'typed-worker-rpc/core';

const swRouter = {
  ping(name: string): string {
    return `Pong from Service Worker, ${name}`;
  },
};

export type SwApi = typeof swRouter;

// Внутри Service Worker endpoint по умолчанию — сам ServiceWorkerGlobalScope:
// exposeWorker отвечает каждому клиенту через event.source.postMessage.
exposeWorker(swRouter);

/**
 * Активация: забираем контроль над уже открытыми вкладками, чтобы
 * navigator.serviceWorker.controller появился без перезагрузки страницы.
 * (Минимальные структурные типы — lib.webworker не подключён.)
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
