import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent } from 'react';
import { MAX_TABS, MAX_TITLE_LENGTH } from '../../store/commandLogStore';
import type { TabState } from '../../store/commandLogStore';

interface TabBarProps {
  tabs: TabState[];
  activeTabId: string;
  canCreate: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onClose: (id: string) => void;
  onRename: (id: string, title: string) => void;
}

/**
 * Barra de pestañas estilo editor. Cada pestaña es una instancia independiente de simulación.
 * Doble clic o F2 renombra; clic central o × cierra; flechas/Inicio/Fin navegan según WAI-ARIA.
 */
export function TabBar({ tabs, activeTabId, canCreate, onSelect, onCreate, onClose, onRename }: TabBarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const inputRef = useRef<HTMLInputElement>(null);

  // Mantiene visible la pestaña activa cuando hay scroll horizontal
  useEffect(() => {
    const node = tabRefs.current.get(activeTabId);
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  // Al entrar en edición inline, enfoca y selecciona el nombre actual
  useEffect(() => {
    if (!editingId) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [editingId]);

  function startEdit(tab: TabState) {
    setEditingId(tab.id);
    setDraft(tab.title);
  }

  function commitEdit(id: string) {
    setEditingId(null);
    onRename(id, draft);
  }

  function cancelEdit() {
    setEditingId(null);
  }

  function handleListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (editingId) return;
    const i = tabs.findIndex((t) => t.id === activeTabId);
    if (i === -1) return;
    if (event.key === 'F2') {
      event.preventDefault();
      startEdit(tabs[i]);
      return;
    }
    const next =
      event.key === 'ArrowRight' ? (i + 1) % tabs.length
        : event.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length
          : event.key === 'Home' ? 0
            : event.key === 'End' ? tabs.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  }

  function handleAuxClick(event: MouseEvent<HTMLButtonElement>, id: string) {
    // Botón central del mouse cierra la pestaña, como en un editor o navegador
    if (event.button === 1) {
      event.preventDefault();
      onClose(id);
    }
  }

  return (
    <div className="tabbar">
      <div
        className="tabbar__list"
        role="tablist"
        aria-label="Sesiones de simulación"
        onKeyDown={handleListKeyDown}
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const isEditing = editingId === tab.id;
          return (
            <div
              key={tab.id}
              className={isActive ? 'tabbar__item tabbar__item--active' : 'tabbar__item'}
            >
              {isEditing ? (
                <input
                  ref={inputRef}
                  type="text"
                  className="tabbar__input"
                  value={draft}
                  maxLength={MAX_TITLE_LENGTH}
                  aria-label="Renombrar pestaña"
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => commitEdit(tab.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitEdit(tab.id);
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      cancelEdit();
                    }
                  }}
                />
              ) : (
                <button
                  ref={(node) => {
                    if (node) tabRefs.current.set(tab.id, node);
                    else tabRefs.current.delete(tab.id);
                  }}
                  type="button"
                  role="tab"
                  className="tabbar__tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  title={`${tab.title} (doble clic para renombrar)`}
                  onClick={() => onSelect(tab.id)}
                  onDoubleClick={() => startEdit(tab)}
                  onAuxClick={(e) => handleAuxClick(e, tab.id)}
                >
                  {tab.log.length > 0 ? <span className="tabbar__dot" aria-hidden="true" /> : null}
                  <span className="tabbar__title">{tab.title}</span>
                </button>
              )}
              <button
                type="button"
                className="tabbar__close"
                aria-label={`Cerrar ${tab.title}`}
                title={`Cerrar ${tab.title}`}
                onClick={() => onClose(tab.id)}
              >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                  <path d="M18 6L6 18" />
                  <path d="M6 6l12 12" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="tabbar__add"
        disabled={!canCreate}
        aria-label="Nueva pestaña"
        title={canCreate ? 'Nueva pestaña' : `Límite de ${MAX_TABS} pestañas alcanzado`}
        onClick={onCreate}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </svg>
      </button>
    </div>
  );
}
