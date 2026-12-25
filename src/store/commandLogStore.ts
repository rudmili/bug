import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Program } from '../services/share';

/** Entradas que recorren las flechas ↑ ↓ por pestaña; las más viejas se descartan. */
export const MAX_HISTORY = 500;
/** Tope de pestañas abiertas simultáneamente para acotar la interfaz y el almacenamiento. */
export const MAX_TABS = 12;
/** Longitud máxima del título visible de una pestaña. */
export const MAX_TITLE_LENGTH = 32;

const DEFAULT_TITLE_RE = /^Sesión \d+$/;

export interface TabState {
  id: string;
  title: string;
  /** Líneas desde el último `q`, también las vacías (salen del modo ensamblado). Es lo que se vuelve a ejecutar. */
  log: string[];
  /** Líneas no vacías para las flechas, sin cortar en `q`. */
  history: string[];
  /** Hora en que arrancó la máquina de `log` (DebugView.clock): repetir `log` desde ella da la misma hora. */
  clock: string | null;
}

/**
 * Lo que sobrevive a una recarga: las pestañas y las líneas que escribió el usuario en cada una.
 * El simulador es determinista, así que al abrir la página o rehidratar una pestaña hibernada se
 * vuelven a ejecutar y la memoria, los registros y la terminal quedan exactamente como estaban.
 * Ocupa poco más que el texto tecleado, en lugar de guardar el megabyte de memoria por pestaña.
 */
interface CommandLogState {
  tabs: TabState[];
  activeTabId: string;
  /** Contador monótono para generar ids únicos y nombres por defecto ("Sesión 1", "Sesión 2"…). */
  nextNumber: number;
  selectTab: (id: string) => void;
  /** Crea una pestaña nueva y la activa; devuelve su id, o null si ya se alcanzó MAX_TABS. */
  createTab: (options?: { title?: string; program?: Program }) => string | null;
  /** Cierra una pestaña. Si era la única, deja una pestaña vacía nueva (nunca 0 pestañas). */
  closeTab: (id: string) => void;
  /** Renombra una pestaña; ignora títulos vacíos. */
  renameTab: (id: string, title: string) => void;
  /** La sesión informó su hora de arranque: la primera vez, tras `q` o al reiniciar. */
  setClock: (tabId: string, clock: string) => void;
  /** `remember: false` para las teclas que lee un programa: se guardan, pero no van a las flechas. */
  append: (tabId: string, line: string, remember?: boolean) => void;
  /** `q` dejó la máquina en el estado inicial: lo anterior ya no hace falta para reconstruirla. */
  restart: (tabId: string) => void;
  /** Carga un programa en una pestaña existente; sus líneas se suman a las flechas. */
  load: (tabId: string, program: Program, title?: string) => void;
  /** Botón "Reiniciar": olvida todo lo escrito en la pestaña indicada. */
  clearTab: (tabId: string) => void;
  /** Restablece el store completo a una única pestaña vacía (útil en tests). */
  resetAll: () => void;
}

type PersistedCommandLog = Pick<CommandLogState, 'tabs' | 'activeTabId' | 'nextNumber'>;

interface LegacyPersisted {
  log?: unknown;
  history?: unknown;
  clock?: unknown;
}

function sanitizeTitle(title: string): string {
  return title.trim().slice(0, MAX_TITLE_LENGTH);
}

function makeTab(idNum: number, displayNum: number, options?: { title?: string; program?: Program }): TabState {
  const custom = options?.title ? sanitizeTitle(options.title) : '';
  const lines = options?.program?.lines ?? [];
  return {
    id: `tab-${idNum}`,
    title: custom || `Sesión ${displayNum}`,
    log: [...lines],
    history: lines.filter((line) => line.trim() !== '').slice(-MAX_HISTORY),
    clock: options?.program?.clock ?? null,
  };
}

function initialPersisted(): PersistedCommandLog {
  const first = makeTab(1, 1);
  return { tabs: [first], activeTabId: first.id, nextNumber: 2 };
}

function updateTab(tabs: TabState[], tabId: string, fn: (tab: TabState) => TabState): TabState[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    changed = true;
    return fn(tab);
  });
  return changed ? next : tabs;
}

export function selectActiveTab(state: Pick<CommandLogState, 'tabs' | 'activeTabId'>): TabState {
  return state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0];
}

export function isDefaultTabTitle(title: string): boolean {
  return DEFAULT_TITLE_RE.test(title);
}

function migrateCommandLog(persisted: unknown, version: number): PersistedCommandLog {
  const data = typeof persisted === 'object' && persisted !== null ? (persisted as Record<string, unknown>) : {};
  if (version < 4) {
    const legacy = data as LegacyPersisted;
    const log = Array.isArray(legacy.log) ? legacy.log.filter((l): l is string => typeof l === 'string') : [];
    const history =
      version < 2
        ? log.filter((line) => line.trim() !== '').slice(-MAX_HISTORY)
        : Array.isArray(legacy.history)
          ? legacy.history.filter((l): l is string => typeof l === 'string').slice(-MAX_HISTORY)
          : [];
    const clock = version >= 2 && typeof legacy.clock === 'string' ? legacy.clock : null;
    const first: TabState = { id: 'tab-1', title: 'Sesión 1', log, history, clock };
    return { tabs: [first], activeTabId: first.id, nextNumber: 2 };
  }

  const rawTabs = Array.isArray(data.tabs) ? data.tabs : [];
  const tabs: TabState[] = [];
  for (const item of rawTabs) {
    if (tabs.length >= MAX_TABS) break;
    if (typeof item !== 'object' || item === null) continue;
    const t = item as Partial<TabState>;
    const id = typeof t.id === 'string' && t.id ? t.id : `tab-${tabs.length + 1}`;
    const title = typeof t.title === 'string' && sanitizeTitle(t.title) ? sanitizeTitle(t.title) : `Sesión ${tabs.length + 1}`;
    const log = Array.isArray(t.log) ? t.log.filter((l): l is string => typeof l === 'string') : [];
    const history = Array.isArray(t.history) ? t.history.filter((l): l is string => typeof l === 'string').slice(-MAX_HISTORY) : [];
    const clock = typeof t.clock === 'string' ? t.clock : null;
    tabs.push({ id, title, log, history, clock });
  }
  if (tabs.length === 0) return initialPersisted();
  const activeTabId = typeof data.activeTabId === 'string' && tabs.some((t) => t.id === data.activeTabId) ? data.activeTabId : tabs[0].id;
  const nextNumber = typeof data.nextNumber === 'number' && data.nextNumber > tabs.length ? Math.floor(data.nextNumber) : tabs.length + 1;
  return { tabs, activeTabId, nextNumber };
}

export const useCommandLog = create<CommandLogState>()(
  persist(
    (set, get) => ({
      ...initialPersisted(),
      selectTab: (id) =>
        set((s) => (s.tabs.some((t) => t.id === id) ? { activeTabId: id } : s)),
      createTab: (options) => {
        const state = get();
        if (state.tabs.length >= MAX_TABS) return null;
        const tab = makeTab(state.nextNumber, state.nextNumber, options);
        set({
          tabs: [...state.tabs, tab],
          activeTabId: tab.id,
          nextNumber: state.nextNumber + 1,
        });
        return tab.id;
      },
      closeTab: (id) =>
        set((s) => {
          const index = s.tabs.findIndex((t) => t.id === id);
          if (index === -1) return s;
          if (s.tabs.length === 1) {
            // Al cerrar la única pestaña, se reemplaza por una limpia con nuevo id para no cruzar respuestas del worker
            const fresh = makeTab(s.nextNumber, 1);
            return { tabs: [fresh], activeTabId: fresh.id, nextNumber: s.nextNumber + 1 };
          }
          const tabs = s.tabs.filter((t) => t.id !== id);
          const activeTabId = s.activeTabId === id ? tabs[Math.min(index, tabs.length - 1)].id : s.activeTabId;
          return { tabs, activeTabId };
        }),
      renameTab: (id, title) =>
        set((s) => {
          const clean = sanitizeTitle(title);
          if (!clean) return s;
          return { tabs: updateTab(s.tabs, id, (tab) => ({ ...tab, title: clean })) };
        }),
      setClock: (tabId, clock) =>
        set((s) => ({
          tabs: updateTab(s.tabs, tabId, (tab) => (tab.clock === clock ? tab : { ...tab, clock })),
        })),
      append: (tabId, line, remember = true) =>
        set((s) => ({
          tabs: updateTab(s.tabs, tabId, (tab) => ({
            ...tab,
            log: [...tab.log, line],
            history: !remember || line.trim() === '' ? tab.history : [...tab.history, line].slice(-MAX_HISTORY),
          })),
        })),
      restart: (tabId) =>
        set((s) => ({
          tabs: updateTab(s.tabs, tabId, (tab) => ({ ...tab, log: [] })),
        })),
      load: (tabId, { lines, clock }, title) =>
        set((s) => {
          const cleanTitle = title ? sanitizeTitle(title) : '';
          return {
            tabs: updateTab(s.tabs, tabId, (tab) => ({
              ...tab,
              title: cleanTitle && isDefaultTabTitle(tab.title) ? cleanTitle : tab.title,
              log: [...lines],
              clock,
              history: [...tab.history, ...lines.filter((line) => line.trim() !== '')].slice(-MAX_HISTORY),
            })),
          };
        }),
      clearTab: (tabId) =>
        set((s) => ({
          tabs: updateTab(s.tabs, tabId, (tab) => ({ ...tab, log: [], history: [], clock: null })),
        })),
      resetAll: () => set(initialPersisted()),
    }),
    {
      name: 'debug8086-commands',
      version: 4,
      // v1 guardaba solo `log`; v2 sumó `history`; v3 sumó `clock`; v4 soporta múltiples pestañas
      migrate: migrateCommandLog,
      // localStorage puede no estar disponible (modo privado, almacenamiento bloqueado): entonces no persiste
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ tabs: s.tabs, activeTabId: s.activeTabId, nextNumber: s.nextNumber }),
    },
  ),
);
