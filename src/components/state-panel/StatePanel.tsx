import { useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { useDismissableTips } from '../../hooks/useDismissableTips';
import type { DebugView, MemoryTarget, MemoryWindowName } from '../../types/debug';
import { AppInfo } from '../common/AppInfo';
import { Flags } from './Flags';
import { MemoryWindow } from './MemoryWindow';
import { Registers } from './Registers';
import { StackView } from './StackView';

type Tab = 'reg' | 'mem' | 'pila';
type DockView = 'code' | 'data' | 'stack';

/** Cada pestaña y las secciones que muestra en móvil (sus ids van en aria-controls). */
const TABS: { id: Tab; label: string; controls: string }[] = [
  { id: 'reg', label: 'Registros', controls: 'sec-regs sec-flags' },
  { id: 'mem', label: 'Memoria', controls: 'sec-code sec-data' },
  { id: 'pila', label: 'Pila', controls: 'sec-stack' },
];

type PanelView = Pick<DebugView, 'registers' | 'flags' | 'code' | 'data' | 'stack'>;

interface StatePanelProps {
  view: PanelView;
  /** Mueve una ventana de memoria; resuelve false si la dirección no es válida. */
  onMoveWindow: (window: MemoryWindowName, to: MemoryTarget) => Promise<boolean>;
  /** Acciones globales (Compartir, Guardar, Abrir, Reiniciar) ubicadas al pie del rail en escritorio. */
  tools: ReactNode;
}

/**
 * Panel de estado. El mismo marcado sirve para los tres diseños; el CSS decide:
 *  - móvil (< 768 px): pestañas WAI-ARIA, una sección a la vez (data-active)
 *  - tableta (768–1023 px): franja superior de dos columnas
 *  - notebook/escritorio (>= 1024 px): rail izquierdo de CPU + dock inferior navegable
 */
export function StatePanel({ view, onMoveWindow, tools }: StatePanelProps) {
  const [tab, setTab] = useState<Tab>('reg');
  const [dockView, setDockView] = useState<DockView>('code');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>());
  useDismissableTips(panelRef);

  // Patrón de pestañas de WAI-ARIA para móvil: flechas, Inicio y Fin mueven el foco y activan la pestaña
  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const i = TABS.findIndex((t) => t.id === tab);
    const next =
      event.key === 'ArrowRight' ? (i + 1) % TABS.length
        : event.key === 'ArrowLeft' ? (i - 1 + TABS.length) % TABS.length
          : event.key === 'Home' ? 0
            : event.key === 'End' ? TABS.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current.get(TABS[next].id)?.focus();
  }

  function selectDock(next: DockView) {
    setDockView(next);
    if (dockCollapsed) setDockCollapsed(false);
  }

  const stackOffset = view.stack.pointer.split(':').at(-1) ?? view.stack.pointer;

  return (
    <aside
      className="panel"
      data-active={tab}
      data-dock-view={dockView}
      data-dock-collapsed={dockCollapsed || undefined}
      aria-label="Estado de la máquina"
      ref={panelRef}
    >
      {/* Barra de pestañas para móvil (< 768 px) */}
      <div className="panel__tabs">
        <div className="panel__tablist" role="tablist" aria-label="Secciones del panel" onKeyDown={handleKeyDown}>
          {TABS.map((t) => (
            <button
              key={t.id}
              ref={(node) => {
                if (node) tabRefs.current.set(t.id, node);
                else tabRefs.current.delete(t.id);
              }}
              type="button"
              role="tab"
              className="panel__tab"
              aria-selected={tab === t.id}
              aria-controls={t.controls}
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <AppInfo className="info--tabs" />
      </div>

      {/* Rail izquierdo de CPU (en escritorio >= 1024 px) */}
      <div className="panel__rail">
        <div className="panel__rail-top">
          <div className="rail__brand">
            <span className="rail__title">
              <span className="rail__dot" aria-hidden="true" />
              DEBUG 8086
            </span>
            <AppInfo className="info--rail" />
          </div>
          <Registers registers={view.registers} />
          <Flags flags={view.flags} />
        </div>
        <div className="panel__rail-foot">{tools}</div>
      </div>

      {/* Dock inferior navegable para Memoria (Código / Datos) y Pila */}
      <div className="panel__dock">
        <div className="dock__bar">
          <div className="dock__tabs" role="group" aria-label="Vista de memoria y pila">
            <button
              type="button"
              className="dock__tab"
              aria-pressed={dockView === 'code'}
              onClick={() => selectDock('code')}
            >
              <span>Memoria · Código</span>
              <span className="dock__badge dock__badge--accent">{view.code.captionValue}</span>
            </button>
            <button
              type="button"
              className="dock__tab"
              aria-pressed={dockView === 'data'}
              onClick={() => selectDock('data')}
            >
              <span>Memoria · Datos</span>
              <span className={view.data.captionHot ? 'dock__badge dock__badge--hot' : 'dock__badge'}>
                {view.data.captionValue}
              </span>
            </button>
            <button
              type="button"
              className="dock__tab"
              aria-pressed={dockView === 'stack'}
              onClick={() => selectDock('stack')}
            >
              <span>Pila</span>
              <span className="dock__badge">{stackOffset}</span>
            </button>
          </div>
          <button
            type="button"
            className="dock__toggle"
            aria-expanded={!dockCollapsed}
            aria-controls="dock-body"
            onClick={() => setDockCollapsed((c) => !c)}
          >
            {dockCollapsed ? 'Mostrar' : 'Plegar'}
          </button>
        </div>

        <div id="dock-body" className="dock__body">
          <MemoryWindow id="sec-code" window={view.code} onMove={(to) => onMoveWindow('code', to)} />
          <MemoryWindow id="sec-data" window={view.data} onMove={(to) => onMoveWindow('data', to)} />
          <StackView stack={view.stack} />
        </div>
      </div>
    </aside>
  );
}
