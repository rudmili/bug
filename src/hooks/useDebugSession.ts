import { useEffect, useRef, useState } from 'react';
import type { SessionClient } from '../services/sessionClient';
import { sessionText, shareUrl } from '../services/share';
import type { Program } from '../services/share';
import { useCommandLog } from '../store/commandLogStore';
import type { DebugView, MemoryTarget, MemoryWindowName } from '../types/debug';

/** Lo que espera confirmación porque borra la sesión actual. */
export type PendingAction = { kind: 'reset' } | { kind: 'load'; program: Program; from: 'link' | 'file' };

/** Textos del diálogo según qué se confirma. */
const CONFIRM_TEXT: Record<'reset' | 'link' | 'file', { title: string; detail: string; confirmLabel: string }> = {
  reset: {
    title: '¿Reiniciar la máquina?',
    detail: 'Se borran la memoria, los registros y los comandos guardados.',
    confirmLabel: 'Reiniciar',
  },
  link: {
    title: '¿Abrir el programa compartido?',
    detail: 'Reemplaza la sesión actual: la memoria, los registros y los comandos guardados.',
    confirmLabel: 'Abrir',
  },
  file: {
    title: '¿Abrir el archivo?',
    detail: 'Reemplaza la sesión actual: la memoria, los registros y los comandos guardados.',
    confirmLabel: 'Abrir',
  },
};

/** Cuánto se ve el aviso de "Enlace copiado". */
const STATUS_MS = 2500;

/** La hora de arranque se guarda con los comandos: la sesión la elige al empezar y la cambia tras `q`. */
function saveClock(view: DebugView) {
  const store = useCommandLog.getState();
  if (view.clock !== store.clock) store.setClock(view.clock);
}

/**
 * Orquesta la comunicación con la sesión del simulador: arranque con el historial guardado,
 * cola ordenada de comandos/teclas, navegación de ventanas de memoria, confirmaciones y
 * acciones de compartir/guardar/abrir.
 */
export function useDebugSession(client: SessionClient, shared: Program | null) {
  const history = useCommandLog((s) => s.history);
  const hasProgram = useCommandLog((s) => s.log.length > 0);
  const empty = useCommandLog((s) => s.log.length === 0 && s.history.length === 0);

  const [view, setView] = useState<DebugView | null>(null);
  // Los pedidos a la sesión van en fila, en el orden en que se hicieron: así no se pierden ni se
  // cruzan las teclas que se escriben rápido mientras un programa lee el teclado
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const statusTimer = useRef<number | null>(null);
  const [running, setRunning] = useState(0);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [status, setStatus] = useState('');
  // Un fallo del hilo del simulador llega al ErrorBoundary en lugar de dejar la línea bloqueada
  const [failure, setFailure] = useState<unknown>(null);

  // Al abrir, la sesión vuelve a ejecutar las líneas guardadas: así se recupera todo tras recargar.
  // En StrictMode corre dos veces; la segunda crea otra sesión igual y es la que queda.
  useEffect(() => {
    let current = true;
    const { log, clock } = useCommandLog.getState();
    client.start(log, clock).then(
      (next) => {
        if (!current) return;
        saveClock(next);
        setView(next);
        if (shared) setPending({ kind: 'load', program: shared, from: 'link' });
      },
      (error: unknown) => current && setFailure(error),
    );
    return () => {
      current = false;
    };
  }, [client, shared]);

  // Limpia el temporizador de aviso si el componente se desmonta
  useEffect(() => {
    return () => {
      if (statusTimer.current !== null) window.clearTimeout(statusTimer.current);
    };
  }, []);

  function show(next: DebugView) {
    saveClock(next);
    setView(next);
  }

  function run(task: () => Promise<DebugView>) {
    setRunning((n) => n + 1);
    queue.current = queue.current
      .then(task)
      .then(show, setFailure)
      .finally(() => setRunning((n) => n - 1));
  }

  function submit(line: string) {
    const store = useCommandLog.getState();
    // Las teclas que lee un programa se guardan para repetirlas, pero no van a las flechas
    store.append(line, !view?.waiting);
    run(async () => {
      const next = await client.submit(line);
      // Tras `q` solo hace falta guardar lo que venga después; las flechas conservan lo anterior
      if (next.restarted) store.restart();
      return next;
    });
  }

  // Navegar la memoria no ejecuta nada: no bloquea la línea ni va al registro guardado
  async function moveWindow(window: MemoryWindowName, to: MemoryTarget): Promise<boolean> {
    try {
      const next = await client.moveWindow(window, to);
      if (next) setView(next);
      return next !== null;
    } catch (error) {
      setFailure(error);
      return false;
    }
  }

  function load(program: Program) {
    useCommandLog.getState().load(program);
    run(() => client.start(program.lines, program.clock));
  }

  function confirm(confirmed: boolean) {
    const action = pending;
    setPending(null);
    if (!confirmed || !action) return;
    if (action.kind === 'reset') {
      useCommandLog.getState().clear();
      run(() => client.reset());
    } else {
      load(action.program);
    }
  }

  function notify(message: string) {
    if (statusTimer.current !== null) window.clearTimeout(statusTimer.current);
    setStatus(message);
    statusTimer.current = window.setTimeout(() => {
      statusTimer.current = null;
      setStatus('');
    }, STATUS_MS);
  }

  async function share() {
    const { log, clock } = useCommandLog.getState();
    const url = shareUrl(`${location.origin}${location.pathname}`, { lines: log, clock });
    try {
      // En el móvil, el menú de compartir del sistema; en el escritorio, al portapapeles
      if (navigator.share) {
        await navigator.share({ title: 'Programa para DEBUG 8086', url });
      } else {
        await navigator.clipboard.writeText(url);
        notify('Enlace copiado');
      }
    } catch (error) {
      // Cerrar el menú de compartir no es un error
      if (!(error instanceof DOMException && error.name === 'AbortError')) notify('No se pudo copiar el enlace');
    }
  }

  function save() {
    const { log, clock } = useCommandLog.getState();
    const blob = new Blob([sessionText({ lines: log, clock })], { type: 'text/plain' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'debug-8086.txt';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function open(program: Program) {
    if (useCommandLog.getState().log.length === 0) load(program);
    else setPending({ kind: 'load', program, from: 'file' });
  }

  function requestReset() {
    setPending({ kind: 'reset' });
  }

  const dialog = CONFIRM_TEXT[pending?.kind === 'load' ? pending.from : 'reset'];

  return {
    view,
    failure,
    history,
    hasProgram,
    canReset: !empty,
    busy: running > 0,
    status,
    dialogOpen: pending !== null,
    dialog,
    submit,
    moveWindow,
    confirm,
    share,
    save,
    open,
    requestReset,
  };
}
