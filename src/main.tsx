import { StrictMode } from 'react';
// Fuentes servidas desde el propio sitio (solo el alfabeto latino): sin bloquear la carga en otro dominio
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { createWorkerClient } from './services/sessionClient';
import { sharedProgram } from './services/share';
import type { Program } from './services/share';
import { MAX_TABS, selectActiveTab, useCommandLog } from './store/commandLogStore';

// Modo sin conexión: sw.js solo existe en el build (vite.config.ts)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Sin service worker la aplicación funciona igual, solo que necesita conexión
    });
  });
}

// Todas las pestañas comparten un único worker, creado una sola vez fuera de React (StrictMode monta App dos veces)
const client = createWorkerClient();

// Programa compartido en el enlace (#p=…): si solo hay una pestaña vacía se carga ahí; si ya hay
// sesiones, se abre en una pestaña nueva sin pisarlas. Solo pide confirmación si se alcanzó MAX_TABS.
const shared = sharedProgram(location.hash);
if (shared) history.replaceState(null, '', location.pathname + location.search);
let pendingShared: Program | null = null;
if (shared) {
  const store = useCommandLog.getState();
  const active = selectActiveTab(store);
  if (store.tabs.length === 1 && active.log.length === 0 && active.history.length === 0) {
    store.load(active.id, shared, 'Compartido');
  } else if (store.tabs.length < MAX_TABS) {
    store.createTab({ title: 'Compartido', program: shared });
  } else {
    pendingShared = shared;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App client={client} shared={pendingShared} />
    </ErrorBoundary>
  </StrictMode>,
);
