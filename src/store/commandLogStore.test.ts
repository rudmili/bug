// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_HISTORY, useCommandLog } from './commandLogStore';

describe('registro de comandos', () => {
  beforeEach(() => useCommandLog.getState().clear());

  it('guarda todas las líneas y deja fuera del historial las vacías', () => {
    const { append } = useCommandLog.getState();
    for (const line of ['a', 'mov ax,1', '', 'r']) append(line);
    expect(useCommandLog.getState().log).toEqual(['a', 'mov ax,1', '', 'r']);
    expect(useCommandLog.getState().history).toEqual(['a', 'mov ax,1', 'r']);
  });

  it('restart olvida lo que se vuelve a ejecutar pero conserva las flechas', () => {
    const { append, restart } = useCommandLog.getState();
    append('r ax');
    append('1234');
    append('q');
    restart();
    append('r');
    expect(useCommandLog.getState().log).toEqual(['r']);
    expect(useCommandLog.getState().history).toEqual(['r ax', '1234', 'q', 'r']);
  });

  it('el historial conserva solo las últimas MAX_HISTORY entradas', () => {
    const { append } = useCommandLog.getState();
    for (let i = 0; i <= MAX_HISTORY; i++) append(`r ${i}`);
    const { history } = useCommandLog.getState();
    expect(history).toHaveLength(MAX_HISTORY);
    expect(history[0]).toBe('r 1');
  });

  it('migra lo guardado por la versión 1, que usaba log también como historial', async () => {
    localStorage.setItem('debug8086-commands', JSON.stringify({ state: { log: ['a', 'nop', '', 'r'] }, version: 1 }));
    await useCommandLog.persist.rehydrate();
    expect(useCommandLog.getState()).toMatchObject({ log: ['a', 'nop', '', 'r'], history: ['a', 'nop', 'r'] });
  });

  it('migra lo guardado por la versión 2, que no tenía reloj', async () => {
    localStorage.setItem('debug8086-commands', JSON.stringify({ state: { log: ['r'], history: ['r'] }, version: 2 }));
    await useCommandLog.persist.rehydrate();
    expect(useCommandLog.getState()).toMatchObject({ log: ['r'], history: ['r'], clock: null });
  });

  it('load trae la hora de arranque del programa', () => {
    useCommandLog.getState().load({ lines: ['r'], clock: '2026-10-22T23:18:45.32' });
    expect(useCommandLog.getState()).toMatchObject({ log: ['r'], clock: '2026-10-22T23:18:45.32' });
  });

  it('clear borra todo', () => {
    useCommandLog.getState().append('r');
    useCommandLog.getState().setClock('2026-10-22T23:18:45.32');
    useCommandLog.getState().clear();
    expect(useCommandLog.getState()).toMatchObject({ log: [], history: [], clock: null });
  });
});
