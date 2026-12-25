// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_HISTORY, MAX_TABS, selectActiveTab, useCommandLog } from './commandLogStore';

const active = () => selectActiveTab(useCommandLog.getState());

describe('registro de comandos multi-pestaña', () => {
  beforeEach(() => {
    useCommandLog.getState().resetAll();
    localStorage.clear();
  });

  it('guarda todas las líneas y deja fuera del historial las vacías', () => {
    const { append } = useCommandLog.getState();
    const id = active().id;
    for (const line of ['a', 'mov ax,1', '', 'r']) append(id, line);
    expect(active().log).toEqual(['a', 'mov ax,1', '', 'r']);
    expect(active().history).toEqual(['a', 'mov ax,1', 'r']);
  });

  it('restart olvida lo que se vuelve a ejecutar pero conserva las flechas', () => {
    const { append, restart } = useCommandLog.getState();
    const id = active().id;
    append(id, 'r ax');
    append(id, '1234');
    append(id, 'q');
    restart(id);
    append(id, 'r');
    expect(active().log).toEqual(['r']);
    expect(active().history).toEqual(['r ax', '1234', 'q', 'r']);
  });

  it('el historial conserva solo las últimas MAX_HISTORY entradas', () => {
    const { append } = useCommandLog.getState();
    const id = active().id;
    for (let i = 0; i <= MAX_HISTORY; i++) append(id, `r ${i}`);
    const { history } = active();
    expect(history).toHaveLength(MAX_HISTORY);
    expect(history[0]).toBe('r 1');
  });

  it('migra lo guardado por las versiones 1, 2 y 3 a una primera pestaña', async () => {
    localStorage.setItem('debug8086-commands', JSON.stringify({ state: { log: ['a', 'nop', '', 'r'] }, version: 1 }));
    await useCommandLog.persist.rehydrate();
    expect(useCommandLog.getState().tabs).toHaveLength(1);
    expect(active()).toMatchObject({ title: 'Sesión 1', log: ['a', 'nop', '', 'r'], history: ['a', 'nop', 'r'], clock: null });

    localStorage.setItem('debug8086-commands', JSON.stringify({ state: { log: ['r'], history: ['r'] }, version: 2 }));
    await useCommandLog.persist.rehydrate();
    expect(active()).toMatchObject({ title: 'Sesión 1', log: ['r'], history: ['r'], clock: null });

    localStorage.setItem(
      'debug8086-commands',
      JSON.stringify({ state: { log: ['r'], history: ['r'], clock: '2026-10-22T23:18:45.32' }, version: 3 }),
    );
    await useCommandLog.persist.rehydrate();
    expect(active()).toMatchObject({ title: 'Sesión 1', log: ['r'], history: ['r'], clock: '2026-10-22T23:18:45.32' });
  });

  it('load trae la hora de arranque del programa y clearTab limpia solo esa pestaña', () => {
    const id = active().id;
    useCommandLog.getState().load(id, { lines: ['r'], clock: '2026-10-22T23:18:45.32' });
    expect(active()).toMatchObject({ log: ['r'], clock: '2026-10-22T23:18:45.32' });

    useCommandLog.getState().clearTab(id);
    expect(active()).toMatchObject({ log: [], history: [], clock: null });
  });

  it('crea, renombra, cierra pestañas y respeta el límite MAX_TABS', () => {
    const firstId = active().id;
    const secondId = useCommandLog.getState().createTab();
    expect(secondId).toBeTruthy();
    expect(useCommandLog.getState().tabs).toHaveLength(2);
    expect(useCommandLog.getState().activeTabId).toBe(secondId);

    useCommandLog.getState().renameTab(secondId!, '  Práctica 2  ');
    expect(active().title).toBe('Práctica 2');
    // Un título vacío se ignora
    useCommandLog.getState().renameTab(secondId!, '   ');
    expect(active().title).toBe('Práctica 2');

    // Al cerrar la pestaña activa vuelve a la primera
    useCommandLog.getState().closeTab(secondId!);
    expect(useCommandLog.getState().tabs).toHaveLength(1);
    expect(useCommandLog.getState().activeTabId).toBe(firstId);

    // Al cerrar la última pestaña queda una pestaña nueva y limpia con otro id
    useCommandLog.getState().append(firstId, 'r');
    useCommandLog.getState().closeTab(firstId);
    expect(useCommandLog.getState().tabs).toHaveLength(1);
    expect(active().id).not.toBe(firstId);
    expect(active().log).toEqual([]);

    // Límite MAX_TABS
    while (useCommandLog.getState().tabs.length < MAX_TABS) {
      expect(useCommandLog.getState().createTab()).toBeTruthy();
    }
    expect(useCommandLog.getState().createTab()).toBeNull();
    expect(useCommandLog.getState().tabs).toHaveLength(MAX_TABS);
  });
});
