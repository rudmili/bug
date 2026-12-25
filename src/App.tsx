import './styles/tokens.css';
import './styles/base.css';
import './styles/tabs.css';
import './styles/terminal.css';
import './styles/panel.css';
import './styles/dialog.css';
import './styles/responsive.css';
import { ConfirmDialog } from './components/common/ConfirmDialog';
import { StatePanel } from './components/state-panel/StatePanel';
import { TabBar } from './components/tabs/TabBar';
import { Terminal } from './components/terminal/Terminal';
import { Tools } from './components/terminal/Tools';
import { useDebugSession } from './hooks/useDebugSession';
import type { SessionClient } from './services/sessionClient';
import type { Program } from './services/share';

interface AppProps {
  /**
   * El cliente del simulador:
   *   - con la lógica real, en un worker:   createWorkerClient()
   *   - para ver el diseño:                 createLocalClient(createMockSession)   (lib/session/mock.ts)
   */
  client: SessionClient;
  /** Programa recibido en un enlace (#p=…) que espera confirmación porque ya se alcanzó MAX_TABS. */
  shared?: Program | null;
}

export function App({ client, shared = null }: AppProps) {
  const {
    tabs,
    activeTabId,
    canCreateTab,
    view,
    failure,
    history,
    hasProgram,
    canReset,
    busy,
    status,
    dialogOpen,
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
  } = useDebugSession(client, shared);

  if (failure) throw failure;

  // El primer arranque tarda lo que el worker en cargar: la página queda con el fondo oscuro
  if (!view) return <div className="app" aria-busy="true" />;

  return (
    <div className="app">
      {/* Título de la página para lectores de pantalla y buscadores */}
      <h1 className="sr-only">Simulador DEBUG 8086</h1>
      <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        canCreate={canCreateTab}
        onSelect={selectTab}
        onCreate={newTab}
        onClose={requestCloseTab}
        onRename={renameTab}
      />
      <StatePanel
        view={view}
        onMoveWindow={moveWindow}
        tools={
          <Tools
            hasProgram={hasProgram}
            canReset={canReset}
            status={status}
            onShare={share}
            onSave={save}
            onOpen={open}
            onReset={requestReset}
          />
        }
      />
      <Terminal
        key={activeTabId}
        lines={view.lines}
        prompt={view.prompt}
        history={history}
        busy={busy}
        waiting={view.waiting}
        onSubmit={submit}
      />
      <ConfirmDialog open={dialogOpen} onClose={confirm} {...dialog} />
    </div>
  );
}
