import { createSessionHost } from '../lib/session/host';
import type { SessionRequest, SessionResponse } from '../lib/session/host';
import type { DebugSession, DebugView, MemoryTarget, MemoryWindowName } from '../types/debug';

/** Lo que la interfaz le pide a la sesión. Asíncrono: la sesión puede correr en otro hilo. */
export interface SessionClient {
  /** Sesión nueva con las líneas guardadas ya ejecutadas, desde la hora de arranque guardada (DebugView.clock). */
  start(lines: string[], clock?: string | null): Promise<DebugView>;
  submit(line: string): Promise<DebugView>;
  reset(): Promise<DebugView>;
  /** Mueve una ventana de memoria; null si la dirección no es válida. */
  moveWindow(window: MemoryWindowName, to: MemoryTarget): Promise<DebugView | null>;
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
  // Solo `window` puede responder null (dirección no válida)
  const view = (request: Request) => call(request) as Promise<DebugView>;
  const client: SessionClient = {
    start: (lines, clock) => view({ type: 'start', lines, clock: clock ?? undefined }),
    submit: (line) => view({ type: 'submit', line }),
    reset: () => view({ type: 'reset' }),
    moveWindow: (window, to) => call({ type: 'window', window, to }),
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

/** La sesión en un Web Worker: un `g` largo no congela la página. */
export function createWorkerClient(): SessionClient {
  const worker = new Worker(new URL('../workers/debug.worker.ts', import.meta.url), { type: 'module' });
  const { client, receive, fail } = clientFor((request) => worker.postMessage(request));
  worker.onmessage = (event: MessageEvent<SessionResponse>) => receive(event.data);
  worker.onerror = (event) => fail(new Error(event.message || 'El hilo del simulador dejó de responder'));
  return client;
}

/**
 * La sesión en el mismo hilo, con la misma interfaz. Para los tests y para ver el diseño:
 *   createLocalClient(createMockSession)   (lib/session/mock.ts)
 */
export function createLocalClient(createSession: (clock?: string) => DebugSession): SessionClient {
  const host = createSessionHost(createSession);
  const { client, receive } = clientFor((request) => {
    // Asíncrono como el worker, para que la interfaz se comporte igual con los dos
    queueMicrotask(() => receive(host.handle(request)));
  });
  return client;
}
