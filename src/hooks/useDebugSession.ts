import { useEffect, useRef, useState } from 'react';
import type { SessionClient } from '../services/sessionClient';
import { sessionText, shareUrl } from '../services/share';
import type { Program } from '../services/share';
import { MAX_TABS, selectActiveTab, useCommandLog } from '../store/commandLogStore';
import type { DebugView, MemoryTarget, MemoryWindowName } from '../types/debug';

/** Lo que espera confirmación porque descarta trabajo de una pestaña. */
export type PendingAction =
  | { kind: 'reset' }
  | { kind: 'load'; program: Program; from: 'link' | 'file'; title?: string }
  | { kind: 'close-tab'; tabId: string; title: string };

/** Cuánto se ve el aviso de "Enlace copiado". */
const STATUS_MS = 2500;

function dialogFor(pending: PendingAction | null): { title: string; detail: string; confirmLabel: string } {
  if (pending?.kind === 'close-tab') {
    return {
      title: `¿Cerrar «${pending.title}»?`,
      detail: 'Se pierden la memoria, los registros y los comandos guardados en esta pestaña.',
      confirmLabel: 'Cerrar',
    };
  }
  if (pending?.kind === 'load') {
    return pending.from === 'link'
      ? {
          title: '¿Abrir el programa compartido?',
          detail: `Ya hay ${MAX_TABS} pestañas abiertas. Reemplaza la pestaña actual: la memoria, los registros y los comandos guardados.`,
          confirmLabel: 'Abrir',
        }
      : {
          title: '¿Abrir el archivo?',
          detail: `Ya hay ${MAX_TABS} pestañas abiertas. Reemplaza la pestaña actual: la memoria, los registros y los comandos guardados.`,
          confirmLabel: 'Abrir',
        };
  }
  return {
    title: '¿Reiniciar la máquina?',
    detail: 'Se borran la memoria, los registros y los comandos guardados en esta pestaña.',
    confirmLabel: 'Reiniciar',
  };
}

/** Nombre limpio de pestaña a partir de un nombre de archivo (sin extensión .txt). */
function titleFromFileName(fileName?: string): string | undefined {
  if (!fileName) return undefined;
  const stem = fileName.replace(/\.txt$/i, '').trim();
  return stem || undefined;
}

/** La hora de arranque se guarda con los comandos de la pestaña: la sesión la elige al empezar y la cambia tras `q`. */
function saveClock(tabId: string, view: DebugView) {
  const store = useCommandLog.getState();
  const tab = store.tabs.find((t) => t.id === tabId);
  if (tab && view.clock !== tab.clock) store.setClock(tabId, view.clock);
}

/**
 * Orquesta la comunicación con el simulador multi-pestaña: activación/rehidratación desde el pool
 * LRU del worker, cola ordenada de comandos/teclas, navegación de ventanas de memoria,
 * confirmaciones y acciones de pestañas y archivo.
 */
export function useDebugSession(client: SessionClient, shared: Program | null) {
  const tabs = useCommandLog((s) => s.tabs);
  const activeTabId = useCommandLog((s) => s.activeTabId);
  const activeTab = selectActiveTab({ tabs, activeTabId });

  const history = activeTab.history;
  const hasProgram = activeTab.log.length > 0;
  const empty = activeTab.log.length === 0 && activeTab.history.length === 0;
  const canCreateTab = tabs.length < MAX_TABS;

  const [viewState, setViewState] = useState<{ tabId: string; view: DebugView } | null>(null);
  const view = viewState?.view ?? null;
  const activating = viewState !== null && viewState.tabId !== activeTab.id;
  // Los pedidos al simulador van en fila, en el orden en que se hicieron: así no se pierden ni se
  // cruzan las teclas que se escriben rápido mientras un programa lee el teclado
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const statusTimer = useRef<number | null>(null);
  const sharedHandled = useRef(false);
  const [running, setRunning] = useState(0);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [status, setStatus] = useState('');
  // Un fallo del hilo del simulador llega al ErrorBoundary en lugar de dejar la línea bloqueada
  const [failure, setFailure] = useState<unknown>(null);

  // Al abrir o cambiar de pestaña, la activa en el worker (instantáneo si está en el pool LRU;
  // si hibernó, vuelve a ejecutar sus líneas guardadas).
  useEffect(() => {
    let current = true;
    const tabId = activeTab.id;
    const tab = useCommandLog.getState().tabs.find((t) => t.id === tabId);
    const lines = tab?.log ?? [];
    const clock = tab?.clock ?? null;

    const task = queue.current
      .then(() => client.activate(tabId, lines, clock))
      .then(
        (next) => {
          saveClock(tabId, next);
          if (!current || selectActiveTab(useCommandLog.getState()).id !== tabId) return;
          setViewState({ tabId, view: next });
          if (shared && !sharedHandled.current) {
            sharedHandled.current = true;
            setPending({ kind: 'load', program: shared, from: 'link' });
          }
        },
        (error: unknown) => {
          if (current) setFailure(error);
        },
      );
    queue.current = task;

    return () => {
      current = false;
    };
  }, [client, activeTab.id, shared]);

  // Limpia el temporizador de aviso si el componente se desmonta
  useEffect(() => {
    return () => {
      if (statusTimer.current !== null) window.clearTimeout(statusTimer.current);
    };
  }, []);

  function show(tabId: string, next: DebugView) {
    saveClock(tabId, next);
    if (selectActiveTab(useCommandLog.getState()).id === tabId) setViewState({ tabId, view: next });
  }

  function run(tabId: string, task: () => Promise<DebugView>) {
    setRunning((n) => n + 1);
    queue.current = queue.current
      .then(task)
      .then((next) => show(tabId, next), setFailure)
      .finally(() => setRunning((n) => n - 1));
  }

  function submit(line: string) {
    const store = useCommandLog.getState();
    const tabId = selectActiveTab(store).id;
    // Las teclas que lee un programa se guardan para repetirlas, pero no van a las flechas
    store.append(tabId, line, !view?.waiting);
    run(tabId, async () => {
      const next = await client.submit(tabId, line);
      // Tras `q` solo hace falta guardar lo que venga después; las flechas conservan lo anterior
      if (next.restarted) store.restart(tabId);
      return next;
    });
  }

  // Navegar la memoria no ejecuta nada: no bloquea la línea ni va al registro guardado
  async function moveWindow(window: MemoryWindowName, to: MemoryTarget): Promise<boolean> {
    const tabId = selectActiveTab(useCommandLog.getState()).id;
    try {
      const next = await client.moveWindow(tabId, window, to);
      if (next && selectActiveTab(useCommandLog.getState()).id === tabId) setViewState({ tabId, view: next });
      return next !== null;
    } catch (error) {
      setFailure(error);
      return false;
    }
  }

  function loadInto(tabId: string, program: Program, title?: string) {
    useCommandLog.getState().load(tabId, program, title);
    run(tabId, () => client.start(tabId, program.lines, program.clock));
  }

  function disposeAndClose(tabId: string) {
    useCommandLog.getState().closeTab(tabId);
    void client.dispose(tabId).catch(setFailure);
  }

  function confirm(confirmed: boolean) {
    const action = pending;
    setPending(null);
    if (!confirmed || !action) return;
    if (action.kind === 'reset') {
      const store = useCommandLog.getState();
      const tabId = selectActiveTab(store).id;
      store.clearTab(tabId);
      run(tabId, () => client.reset(tabId));
    } else if (action.kind === 'close-tab') {
      disposeAndClose(action.tabId);
    } else {
      const tabId = selectActiveTab(useCommandLog.getState()).id;
      loadInto(tabId, action.program, action.title);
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
    const tab = selectActiveTab(useCommandLog.getState());
    const url = shareUrl(`${location.origin}${location.pathname}`, { lines: tab.log, clock: tab.clock });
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
    const tab = selectActiveTab(useCommandLog.getState());
    const blob = new Blob([sessionText({ lines: tab.log, clock: tab.clock })], { type: 'text/plain' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'debug-8086.txt';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function open(program: Program, fileName?: string) {
    const title = titleFromFileName(fileName);
    const store = useCommandLog.getState();
    const current = selectActiveTab(store);
    // Si la pestaña actual está vacía se reutiliza; si tiene sesión se abre una pestaña nueva sin pisarla
    if (current.log.length === 0 && current.history.length === 0) {
      loadInto(current.id, program, title);
    } else if (store.tabs.length < MAX_TABS) {
      store.createTab({ title, program });
    } else {
      setPending({ kind: 'load', program, from: 'file', title });
    }
  }

  function selectTab(id: string) {
    useCommandLog.getState().selectTab(id);
  }

  function newTab() {
    useCommandLog.getState().createTab();
  }

  function renameTab(id: string, title: string) {
    useCommandLog.getState().renameTab(id, title);
  }

  function requestCloseTab(id: string) {
    const tab = useCommandLog.getState().tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.log.length === 0) disposeAndClose(id);
    else setPending({ kind: 'close-tab', tabId: id, title: tab.title });
  }

  function requestReset() {
    setPending({ kind: 'reset' });
  }

  const dialog = dialogFor(pending);

  return {
    tabs,
    activeTabId: activeTab.id,
    canCreateTab,
    view,
    failure,
    history,
    hasProgram,
    canReset: !empty,
    busy: running > 0 || activating,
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
    selectTab,
    newTab,
    renameTab,
    requestCloseTab,
  };
}
