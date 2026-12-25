import { createSessionHost } from '../lib/session/host';
import type { SessionRequest, SessionResponse } from '../lib/session/host';
import type { DebugSession, DebugView, MemoryTarget, MemoryWindowName } from '../types/debug';

/** Lo que la interfaz le pide al simulador. Asíncrono: todas las pestañas comparten un único hilo. */
export interface SessionClient {
  /** Activa una pestaña: instantáneo si sigue en el pool LRU, o rehidratado desde `lines` y `clock`. */
  activate(tabId: string, lines: string[], clock?: string | null): Promise<DebugView>;
  /** Sesión nueva con las líneas guardadas ya ejecutadas, desde la hora de arranque guardada (DebugView.clock). */
  start(tabId: string, lines: string[], clock?: string | null): Promise<DebugView>;
  submit(tabId: string, line: string): Promise<DebugView>;
  reset(tabId: string): Promise<DebugView>;
  /** Mueve una ventana de memoria; null si la dirección no es válida. */
  moveWindow(tabId: string, window: MemoryWindowName, to: MemoryTarget): Promise<DebugView | null>;
  /** Libera la sesión en memoria de una pestaña cerrada. */
  dispose(tabId: string): Promise<void>;
}

/** Omit que se reparte sobre cada variante de la unión (Omit sobre la unión entera perdería los campos propios). */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never;
/** Un pedido sin el id, que lo pone el cliente. */
type Request = WithoutId<SessionRequest>;

function clientFor(send: (request: SessionRequest) => void) {
  let nextId = 0;
  const pending = new Map<number, { resolve: (view: DebugView | null) => void; reject: (error: unknown) => void }>();
  const call = (request: Request) =>
    new Promise<DebugView | null>((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ ...request, id } as SessionRequest);
    });
  // `activate`, `start`, `submit` y `reset` siempre devuelven una vista
  const view = (request: Request) => call(request) as Promise<DebugView>;
  const client: SessionClient = {
    activate: (tabId, lines, clock) => view({ type: 'activate', tabId, lines, clock: clock ?? undefined }),
    start: (tabId, lines, clock) => view({ type: 'start', tabId, lines, clock: clock ?? undefined }),
    submit: (tabId, line) => view({ type: 'submit', tabId, line }),
    reset: (tabId) => view({ type: 'reset', tabId }),
    moveWindow: (tabId, window, to) => call({ type: 'window', tabId, window, to }),
    dispose: (tabId) => call({ type: 'dispose', tabId }).then(() => undefined),
  };
  return {
    client,
    receive(response: SessionResponse) {
      pending.get(response.id)?.resolve(response.view);
      pending.delete(response.id);
    },
    fail(error: unknown) {
      for (const p of pending.values()) p.reject(error);
      pending.clear();
    },
  };
}

/** Todas las pestañas comparten un único Web Worker: un `g` largo no congela la página ni multiplica entornos JS. */
export function createWorkerClient(): SessionClient {
  const worker = new Worker(new URL('../workers/debug.worker.ts', import.meta.url), { type: 'module' });
  const { client, receive, fail } = clientFor((request) => worker.postMessage(request));
  worker.onmessage = (event: MessageEvent<SessionResponse>) => receive(event.data);
  worker.onerror = (event) => fail(new Error(event.message || 'El hilo del simulador dejó de responder'));
  return client;
}

/**
 * Las sesiones en el mismo hilo, con la misma interfaz. Para los tests y para ver el diseño:
 *   createLocalClient(createMockSession)   (lib/session/mock.ts)
 */
export function createLocalClient(createSession: (clock?: string) => DebugSession, maxLive?: number): SessionClient {
  const host = createSessionHost(createSession, maxLive);
  const { client, receive } = clientFor((request) => {
    // Asíncrono como el worker, para que la interfaz se comporte igual con los dos
    queueMicrotask(() => receive(host.handle(request)));
  });
  return client;
}
