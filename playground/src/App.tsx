import { useEffect, useRef, useState } from 'react';

import { useWorker } from 'typed-worker-rpc';
import type { StreamResult, WorkerApi } from './worker';
import type { SwApi } from './sw';

const STREAM_STEPS = 50; // 50 × 100 ms ≈ 5 seconds of simulated generation
const BUFFER_BYTES = 10 * 1024 * 1024; // 10 MB
const MB = 1024 * 1024;

type StreamStatus = 'idle' | 'running' | 'aborted' | 'done' | 'error';

interface BufferReport {
  bytesBefore: number;
  bytesAfterSend: number;
  bytesFromWorker: number;
  firstValueFromWorker: number;
}

export function App() {
  /* --- Cards 1 and 2: a real Web Worker, terminated on unmount --- */
  const client = useWorker<WorkerApi>(
    () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
  );

  const [status, setStatus] = useState<StreamStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [streamResult, setStreamResult] = useState<StreamResult | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [throwInfo, setThrowInfo] = useState<string | null>(null);
  const [bufferReport, setBufferReport] = useState<BufferReport | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (status !== 'running') {
      return undefined;
    }
    const started = performance.now();
    const timer = window.setInterval(() => {
      setElapsed(Math.round(performance.now() - started));
    }, 100);
    return () => {
      window.clearInterval(timer);
    };
  }, [status]);

  const runStream = async (): Promise<void> => {
    if (client === null || status === 'running') {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setStreamResult(null);
    setStreamError(null);
    setStatus('running');
    try {
      const res = await client.streamTokens('token', STREAM_STEPS, {
        signal: controller.signal,
      });
      setStreamResult(res);
      setStatus('done');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        setStatus('aborted');
      } else {
        setStreamError(error instanceof Error ? error.message : String(error));
        setStatus('error');
      }
    } finally {
      abortRef.current = null;
    }
  };

  const runThrow = async (): Promise<void> => {
    if (client === null) {
      return;
    }
    try {
      await client.throwError();
      setThrowInfo('?! no error arrived');
    } catch (error) {
      if (error instanceof Error) {
        const stackLine = error.stack?.split('\n')[1]?.trim() ?? 'empty stack';
        setThrowInfo(`${error.name}: ${error.message}\n${stackLine}`);
      } else {
        setThrowInfo(String(error));
      }
    }
  };

  const runTransfer = async (): Promise<void> => {
    if (client === null) {
      return;
    }
    const buffer = new ArrayBuffer(BUFFER_BYTES);
    new Float32Array(buffer)[0] = 1.5;
    const bytesBefore = buffer.byteLength;
    // autoTransfer is on by default: no explicit transfer list needed.
    const modified = await client.processBuffer(buffer);
    setBufferReport({
      bytesBefore,
      bytesAfterSend: buffer.byteLength, // 0 = ownership moved, no copy
      bytesFromWorker: modified.byteLength,
      firstValueFromWorker: new Float32Array(modified)[0] ?? Number.NaN,
    });
  };

  /* --- Card 3: a real Service Worker, deferred initialization --- */
  const [swController, setSwController] = useState<ServiceWorker | null>(
    navigator.serviceWorker.controller ?? null,
  );
  const [swRegistered, setSwRegistered] = useState(false);
  const [swError, setSwError] = useState<string | null>(null);
  const [pingResult, setPingResult] = useState<string | null>(null);

  useEffect(() => {
    const onControllerChange = (): void => {
      setSwController(navigator.serviceWorker.controller);
    };
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  // An external endpoint (the Service Worker) — the hook never terminates it.
  const swClient = useWorker<SwApi>(swController, { terminateOnUnmount: false });

  const registerSw = async (): Promise<void> => {
    try {
      setSwError(null);
      // Relative path: works both locally and on GitHub Pages
      // (https://h4rb4rd.github.io/typed-worker-rpc/sw.js).
      await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      setSwRegistered(true);
      // clients.claim() in the SW activate handler fires controllerchange.
    } catch (error) {
      setSwError(error instanceof Error ? error.message : String(error));
    }
  };

  const ping = async (): Promise<void> => {
    if (swClient === null) {
      return;
    }
    try {
      setPingResult(await swClient.ping('Playground'));
    } catch (error) {
      setPingResult(`Error: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div className="app">
      <header>
        <h1>typed-worker-rpc playground</h1>
        <p className="muted">
          Live RPC check in the browser: a real Web Worker, AbortSignal, zero-copy
          Transferables and a Service Worker (event.source).
        </p>
      </header>

      <section className="card">
        <h2>1. Web Worker + AbortSignal</h2>
        <p className="muted">
          Simulated generation: {STREAM_STEPS} steps × 100 ms ≈ 5 seconds. Start it, then
          cancel.
        </p>
        <div className="row">
          <button onClick={() => void runStream()} disabled={status === 'running' || client === null}>
            Start generation
          </button>
          <button onClick={() => abortRef.current?.abort()} disabled={status !== 'running'}>
            Cancel (Abort)
          </button>
          <span className={`badge badge-${status}`}>{status}</span>
          {status === 'running' && <span className="timer">{elapsed} ms</span>}
        </div>
        {streamResult !== null && (
          <pre className="output">
            {`${streamResult.text}\nworker time: ${streamResult.elapsedMs} ms`}
          </pre>
        )}
        {status === 'aborted' && (
          <p className="warn">
            The client got AbortError instantly and the worker stopped its loop via
            ctx.signal.
          </p>
        )}
        {streamError !== null && <p className="error">{streamError}</p>}
        <hr />
        <div className="row">
          <button onClick={() => void runThrow()}>throwError(): RangeError from the worker</button>
        </div>
        {throwInfo !== null && <pre className="output">{throwInfo}</pre>}
      </section>

      <section className="card">
        <h2>2. Zero-Copy Transferable ({BUFFER_BYTES / MB} MB)</h2>
        <p className="muted">
          A {BUFFER_BYTES.toLocaleString('en-US')} byte buffer goes to the worker and comes
          back. If the sender's byteLength becomes 0, ownership was moved — nothing was
          copied.
        </p>
        <div className="row">
          <button onClick={() => void runTransfer()} disabled={client === null}>
            Send {BUFFER_BYTES / MB} MB to the worker
          </button>
        </div>
        {bufferReport !== null && (
          <table>
            <tbody>
              <tr>
                <td>byteLength before sending</td>
                <td>{bufferReport.bytesBefore.toLocaleString('en-US')}</td>
              </tr>
              <tr>
                <td>byteLength after sending (sender)</td>
                <td className={bufferReport.bytesAfterSend === 0 ? 'ok' : 'error'}>
                  {bufferReport.bytesAfterSend.toLocaleString('en-US')}
                  {bufferReport.bytesAfterSend === 0 ? ' — transferred zero-copy' : ''}
                </td>
              </tr>
              <tr>
                <td>byteLength of the buffer returned by the worker</td>
                <td>{bufferReport.bytesFromWorker.toLocaleString('en-US')}</td>
              </tr>
              <tr>
                <td>floats[0] after processing (1.5 → 1.5×2+1)</td>
                <td className={bufferReport.firstValueFromWorker === 4 ? 'ok' : 'error'}>
                  {bufferReport.firstValueFromWorker}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>3. Service Worker RPC (event.source)</h2>
        <p className="muted">
          Registers ./sw.js — exposeWorker runs on the ServiceWorkerGlobalScope and answers
          every client via event.source.postMessage. The hook waits for the controller via
          deferred initialization (null → endpoint appeared).
        </p>
        <div className="row">
          <button onClick={() => void registerSw()} disabled={swRegistered}>
            Register SW
          </button>
          <span className="muted">
            controller:{' '}
            {swController === null ? (
              <strong>null — the page is not controlled yet</strong>
            ) : (
              'active'
            )}
          </span>
        </div>
        <div className="row">
          <button onClick={() => void ping()} disabled={swClient === null}>
            ping('Playground')
          </button>
          {swClient === null && (
            <span className="muted">useWorker returned null — waiting for the controller</span>
          )}
        </div>
        {pingResult !== null && <pre className="output">{pingResult}</pre>}
        {swError !== null && <p className="error">{swError}</p>}
      </section>
    </div>
  );
}
