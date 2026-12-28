import { useEffect, useRef, useState } from 'react';

import { useWorker } from 'typed-worker-rpc';
import type { StreamResult, WorkerApi } from './worker';
import type { SwApi } from './sw';

const STREAM_STEPS = 50; // 50 × 100 мс ≈ 5 секунд имитации генерации
const BUFFER_BYTES = 10 * 1024 * 1024; // 10 МБ
const MB = 1024 * 1024;

type StreamStatus = 'idle' | 'running' | 'aborted' | 'done' | 'error';

interface BufferReport {
  bytesBefore: number;
  bytesAfterSend: number;
  bytesFromWorker: number;
  firstValueFromWorker: number;
}

export function App() {
  /* --- Карточка 1 и 2: настоящий Web Worker, терминируется при unmount --- */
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
      const res = await client.streamTokens('токен', STREAM_STEPS, {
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
      setThrowInfo('?! ошибка не прилетела');
    } catch (error) {
      if (error instanceof Error) {
        const stackLine = error.stack?.split('\n')[1]?.trim() ?? 'стек пуст';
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
    // autoTransfer включён по умолчанию: явный transfer не нужен.
    const modified = await client.processBuffer(buffer);
    setBufferReport({
      bytesBefore,
      bytesAfterSend: buffer.byteLength, // 0 = владение передано, копии нет
      bytesFromWorker: modified.byteLength,
      firstValueFromWorker: new Float32Array(modified)[0] ?? Number.NaN,
    });
  };

  /* --- Карточка 3: настоящий Service Worker, отложенная инициализация --- */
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

  // Внешний endpoint (ServiceWorker) — хук никогда не терминирует его.
  const swClient = useWorker<SwApi>(swController, { terminateOnUnmount: false });

  const registerSw = async (): Promise<void> => {
    try {
      setSwError(null);
      // Относительный путь: работает и локально, и на GitHub Pages
      // (https://h4rb4rd.github.io/typed-worker-rpc/sw.js).
      await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      setSwRegistered(true);
      // clients.claim() в activate-обработчике SW вызовет controllerchange.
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
      setPingResult(`Ошибка: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  return (
    <div className="app">
      <header>
        <h1>typed-worker-rpc playground</h1>
        <p className="muted">
          Живая проверка RPC в браузере: настоящий Web Worker, AbortSignal, zero-copy
          Transferable и Service Worker (event.source).
        </p>
      </header>

      <section className="card">
        <h2>1. Web Worker + AbortSignal</h2>
        <p className="muted">
          Имитация генерации: {STREAM_STEPS} шагов × 100 мс ≈ 5 секунд. Запусти и отмени.
        </p>
        <div className="row">
          <button onClick={() => void runStream()} disabled={status === 'running' || client === null}>
            Запустить генерацию
          </button>
          <button onClick={() => abortRef.current?.abort()} disabled={status !== 'running'}>
            Отменить (Abort)
          </button>
          <span className={`badge badge-${status}`}>{status}</span>
          {status === 'running' && <span className="timer">{elapsed} мс</span>}
        </div>
        {streamResult !== null && (
          <pre className="output">
            {`${streamResult.text}\nвремя в воркере: ${streamResult.elapsedMs} мс`}
          </pre>
        )}
        {status === 'aborted' && (
          <p className="warn">
            Клиент получил AbortError мгновенно, воркер остановил цикл по ctx.signal.
          </p>
        )}
        {streamError !== null && <p className="error">{streamError}</p>}
        <hr />
        <div className="row">
          <button onClick={() => void runThrow()}>throwError(): RangeError из воркера</button>
        </div>
        {throwInfo !== null && <pre className="output">{throwInfo}</pre>}
      </section>

      <section className="card">
        <h2>2. Zero-Copy Transferable ({BUFFER_BYTES / MB} МБ)</h2>
        <p className="muted">
          Буфер {BUFFER_BYTES.toLocaleString('ru-RU')} байт уходит в воркер и возвращается
          обратно. Если byteLength у отправителя стал 0 — владение передано без копирования.
        </p>
        <div className="row">
          <button onClick={() => void runTransfer()} disabled={client === null}>
            Отправить {BUFFER_BYTES / MB} МБ в воркер
          </button>
        </div>
        {bufferReport !== null && (
          <table>
            <tbody>
              <tr>
                <td>byteLength до отправки</td>
                <td>{bufferReport.bytesBefore.toLocaleString('ru-RU')}</td>
              </tr>
              <tr>
                <td>byteLength после отправки (отправитель)</td>
                <td className={bufferReport.bytesAfterSend === 0 ? 'ok' : 'error'}>
                  {bufferReport.bytesAfterSend.toLocaleString('ru-RU')}
                  {bufferReport.bytesAfterSend === 0 ? ' — передан zero-copy' : ''}
                </td>
              </tr>
              <tr>
                <td>byteLength буфера из воркера</td>
                <td>{bufferReport.bytesFromWorker.toLocaleString('ru-RU')}</td>
              </tr>
              <tr>
                <td>floats[0] после обработки (1.5 → 1.5×2+1)</td>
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
          Регистрируем ./sw.js — внутри него exposeWorker на ServiceWorkerGlobalScope, ответ
          уходит каждому клиенту через event.source.postMessage. Хук ждёт контроллер через
          отложенную инициализацию (null → endpoint появился).
        </p>
        <div className="row">
          <button onClick={() => void registerSw()} disabled={swRegistered}>
            Зарегистрировать SW
          </button>
          <span className="muted">
            контроллер:{' '}
            {swController === null ? (
              <strong>null — вкладка ещё не под контролем</strong>
            ) : (
              'есть'
            )}
          </span>
        </div>
        <div className="row">
          <button onClick={() => void ping()} disabled={swClient === null}>
            ping('Playground')
          </button>
          {swClient === null && <span className="muted">useWorker вернул null — ждём контроллер</span>}
        </div>
        {pingResult !== null && <pre className="output">{pingResult}</pre>}
        {swError !== null && <p className="error">{swError}</p>}
      </section>
    </div>
  );
}
