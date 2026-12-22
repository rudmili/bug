import './styles/tokens.css';
import './styles/base.css';
import './styles/terminal.css';
import './styles/panel.css';
import './styles/dialog.css';
import './styles/responsive.css';
import { AppInfo } from './components/common/AppInfo';
import { ConfirmDialog } from './components/common/ConfirmDialog';
import { StatePanel } from './components/state-panel/StatePanel';
import { Terminal } from './components/terminal/Terminal';
import { Tools } from './components/terminal/Tools';
import { useDebugSession } from './hooks/useDebugSession';
import type { SessionClient } from './services/sessionClient';
import type { Program } from './services/share';

interface AppProps {
  /**
   * La sesión ya creada:
   *   - con la lógica real, en un worker:   createWorkerClient()
   *   - para ver el diseño:                 createLocalClient(createMockSession)   (lib/session/mock.ts)
   */
  client: SessionClient;
  /** Programa recibido en un enlace (#p=…) que espera confirmación porque ya había una sesión guardada. */
  shared?: Program | null;
}

export function App({ client, shared = null }: AppProps) {
  const {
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
  } = useDebugSession(client, shared);

  if (failure) throw failure;

  // El primer arranque tarda lo que el worker en cargar: la página queda con el fondo de la terminal
  if (!view) return <div className="app" aria-busy="true" />;

  return (
    <div className="app">
      {/* Título de la página para lectores de pantalla y buscadores; la terminal ya lo deja claro a la vista */}
      <h1 className="sr-only">Simulador DEBUG 8086</h1>
      <StatePanel view={view} onMoveWindow={moveWindow} />
      <Terminal lines={view.lines} prompt={view.prompt} history={history} busy={busy} waiting={view.waiting} onSubmit={submit}>
        <AppInfo className="info--float" />
        <Tools
          hasProgram={hasProgram}
          canReset={canReset}
          status={status}
          onShare={share}
          onSave={save}
          onOpen={open}
          onReset={requestReset}
        />
      </Terminal>
      <ConfirmDialog open={dialogOpen} onClose={confirm} {...dialog} />
    </div>
  );
}
