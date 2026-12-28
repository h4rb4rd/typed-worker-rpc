/**
 * typed-worker-rpc — wire protocol and client type mapping.
 *
 * Every message is tagged with the `__rpc` protocol marker so that foreign
 * postMessage traffic on a shared endpoint is safely ignored.
 */

/* ------------------------------------------------------------------ *
 * Worker-side handler contract
 * ------------------------------------------------------------------ */

/** Extra context passed to a worker procedure as its (optional) last argument. */
export interface RpcContext {
  /** Aborted when the client cancels the call (client AbortSignal → ABORT message). */
  signal: AbortSignal;
}

/** A single exposed procedure. */
export type RpcProcedure = (...args: any[]) => any;

/** A record of procedures exposed by a worker. */
export type RpcRouterRecord = Record<string, RpcProcedure>;

/* ------------------------------------------------------------------ *
 * Client call options
 * ------------------------------------------------------------------ */

/** Per-call options accepted by the client as its optional last argument. */
export interface RpcCallOptions {
  /** Cancel the call: rejects the client promise and aborts `ctx.signal` in the worker. */
  signal?: AbortSignal;
  /** Explicit list of Transferables to move (zero-copy) instead of copy. */
  transfer?: Transferable[];
}

/* ------------------------------------------------------------------ *
 * Client-side type mapping
 * ------------------------------------------------------------------ */

/** Appends an optional `options` parameter to a worker parameter tuple. */
type AppendOptions<A extends readonly unknown[]> = A extends readonly []
  ? [options?: RpcCallOptions]
  : A extends readonly [infer First, ...infer Rest]
    ? [First, ...AppendOptions<Rest>]
    : readonly unknown[];

/**
 * Client parameters for worker parameters `A`:
 * a trailing `RpcContext` is stripped, an optional `options` object is appended.
 */
type RpcClientArgs<A extends readonly unknown[]> = A extends readonly [
  ...infer Rest,
  infer Last,
]
  ? Last extends RpcContext
    ? AppendOptions<Rest>
    : AppendOptions<A>
  : AppendOptions<A>;

/** Maps a worker procedure to its async, abortable client signature. */
export type RpcClientMethod<F> = F extends (...args: infer A) => infer R
  ? (...args: RpcClientArgs<A>) => Promise<Awaited<R>>
  : never;

/** Async, abortable proxy of a worker router. */
export type RpcClient<TRouter extends RpcRouterRecord> = {
  [K in keyof TRouter]: RpcClientMethod<TRouter[K]>;
};

/** RpcClient plus lifecycle control. */
export type WorkerClient<TRouter extends RpcRouterRecord> = RpcClient<TRouter> & {
  dispose: () => void;
};

/* ------------------------------------------------------------------ *
 * Transport
 * ------------------------------------------------------------------ */

/**
 * Minimal message-passing surface shared by Worker, MessagePort,
 * DedicatedWorkerGlobalScope, ServiceWorker, ServiceWorkerContainer and Client.
 */
export interface MessageEndpoint {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

/* ------------------------------------------------------------------ *
 * Wire protocol
 * ------------------------------------------------------------------ */

/** Tag value that identifies typed-worker-rpc traffic on a shared endpoint. */
export type RpcProtocolMarker = 'typed-worker-rpc';

/** Serializable error description exchanged over the wire. */
export interface RpcWireError {
  name: string;
  message: string;
  stack?: string;
}

export interface RpcCallMessage {
  __rpc: RpcProtocolMarker;
  type: 'CALL';
  id: string;
  method: string;
  args: unknown[];
}

export interface RpcResultMessage {
  __rpc: RpcProtocolMarker;
  type: 'RESULT';
  id: string;
  result: unknown;
}

export interface RpcErrorMessage {
  __rpc: RpcProtocolMarker;
  type: 'ERROR';
  id: string;
  error: RpcWireError;
}

export interface RpcAbortMessage {
  __rpc: RpcProtocolMarker;
  type: 'ABORT';
  id: string;
}

export type RpcMessage =
  | RpcCallMessage
  | RpcResultMessage
  | RpcErrorMessage
  | RpcAbortMessage;

/* ------------------------------------------------------------------ *
 * Factory options
 * ------------------------------------------------------------------ */

export interface CreateClientOptions {
  /** Reject a call after this many ms. `0`/`undefined` disables the timeout. */
  timeout?: number;
  /** Auto-extract Transferables from call arguments. Default: `true`. */
  autoTransfer?: boolean;
}
