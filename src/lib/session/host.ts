import type { DebugSession, DebugView, MemoryTarget, MemoryWindowName } from '../../types/debug';
import { createDebugSession } from './session';

/**
 * Protocolo para usar múltiples sesiones desde un único hilo (workers/debug.worker.ts). Un `g` largo
 * o la repetición de los comandos guardados corren fuera del hilo de la interfaz y no la congelan.
 *
 * Para acotar la memoria (cada máquina reserva 1 MB), el host mantiene un pool LRU con un máximo de
 * `MAX_LIVE_SESSIONS` sesiones vivas; las demás se liberan al GC y se reconstruyen de forma
 * determinista al volver a activarlas.
 */

export const MAX_LIVE_SESSIONS = 4;

export type SessionRequest =
  /** Activa una pestaña: si sigue viva en el pool LRU responde al instante; si hibernó, repite sus líneas. */
  | { id: number; type: 'activate'; tabId: string; lines: string[]; clock?: string }
  /** Sesión nueva para la pestaña con estas líneas ya ejecutadas (reemplaza cualquier instancia previa). */
  | { id: number; type: 'start'; tabId: string; lines: string[]; clock?: string }
  | { id: number; type: 'submit'; tabId: string; line: string }
  /** Sesión nueva, como al abrir sin nada guardado. */
  | { id: number; type: 'reset'; tabId: string }
  | { id: number; type: 'window'; tabId: string; window: MemoryWindowName; to: MemoryTarget }
  /** Libera la sesión de una pestaña cerrada para soltar su memoria de inmediato. */
  | { id: number; type: 'dispose'; tabId: string };

export interface SessionResponse {
  id: number;
  /** null en `window` cuando la dirección no es válida, y en `dispose`. */
  view: DebugView | null;
}

/** Atiende los pedidos en orden; cada respuesta lleva el id del pedido. */
export function createSessionHost(
  createSession: (clock?: string) => DebugSession = createDebugSession,
  maxLive: number = MAX_LIVE_SESSIONS,
) {
  const limit = Math.max(1, maxLive);
  // Map preserva el orden de inserción: el principio es la sesión menos usada (LRU) y el final la más reciente (MRU)
  const sessions = new Map<string, DebugSession>();

  function touch(tabId: string, session: DebugSession): void {
    sessions.delete(tabId);
    sessions.set(tabId, session);
    while (sessions.size > limit) {
      const oldest = sessions.keys().next().value;
      if (oldest !== undefined) sessions.delete(oldest);
    }
  }

  function getOrCreate(tabId: string): DebugSession {
    const existing = sessions.get(tabId);
    if (existing) {
      touch(tabId, existing);
      return existing;
    }
    const fresh = createSession();
    touch(tabId, fresh);
    return fresh;
  }

  function hydrate(tabId: string, lines: string[], clock?: string): DebugView {
    const session = createSession(clock);
    let view = session.getView();
    for (const line of lines) view = session.submit(line);
    touch(tabId, session);
    return view;
  }

  return {
    /** Cantidad de sesiones vivas actualmente en el pool (útil para diagnósticos y tests). */
    liveCount: () => sessions.size,
    handle(request: SessionRequest): SessionResponse {
      switch (request.type) {
        case 'activate': {
          const existing = sessions.get(request.tabId);
          if (existing) {
            touch(request.tabId, existing);
            return { id: request.id, view: existing.getView() };
          }
          return { id: request.id, view: hydrate(request.tabId, request.lines, request.clock) };
        }
        case 'start':
          return { id: request.id, view: hydrate(request.tabId, request.lines, request.clock) };
        case 'submit':
          return { id: request.id, view: getOrCreate(request.tabId).submit(request.line) };
        case 'reset': {
          const session = createSession();
          touch(request.tabId, session);
          return { id: request.id, view: session.getView() };
        }
        case 'window':
          return { id: request.id, view: getOrCreate(request.tabId).moveWindow(request.window, request.to) };
        case 'dispose':
          sessions.delete(request.tabId);
          return { id: request.id, view: null };
      }
    },
  };
}
