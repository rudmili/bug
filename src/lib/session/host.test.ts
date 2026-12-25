import { describe, expect, it } from 'vitest';
import { createSessionHost } from './host';

describe('host', () => {
  it('start repite las líneas en una sesión nueva', () => {
    const host = createSessionHost();
    host.handle({ id: 0, type: 'submit', tabId: 'a', line: 'r bx' });
    host.handle({ id: 1, type: 'submit', tabId: 'a', line: '5' });
    const { id, view } = host.handle({ id: 2, type: 'start', tabId: 'a', lines: ['r ax', '1234'] });
    expect(id).toBe(2);
    expect(view!.registers.find((r) => r.name === 'AX')?.value).toBe('1234');
    expect(view!.registers.find((r) => r.name === 'BX')?.value).toBe('0000');
  });

  it('submit sigue la sesión y reset la vuelve al estado inicial', () => {
    const host = createSessionHost();
    host.handle({ id: 0, type: 'start', tabId: 'a', lines: [] });
    expect(host.handle({ id: 1, type: 'submit', tabId: 'a', line: 'r' }).view!.lines).toHaveLength(4);
    const { id, view } = host.handle({ id: 2, type: 'reset', tabId: 'a' });
    expect(id).toBe(2);
    expect(view!.lines).toEqual([]);
  });

  it('window mueve una ventana de memoria, o responde null si la dirección no vale', () => {
    const host = createSessionHost();
    const { view } = host.handle({ id: 0, type: 'window', tabId: 'a', window: 'code', to: { by: 0x80 } });
    expect(view!.code.rows[0].address).toBe('0180');
    expect(host.handle({ id: 1, type: 'window', tabId: 'a', window: 'data', to: { address: 'xyz' } })).toEqual({ id: 1, view: null });
  });

  it('mantiene aisladas múltiples pestañas en el mismo host', () => {
    const host = createSessionHost();
    host.handle({ id: 0, type: 'activate', tabId: 't1', lines: ['r ax', '1111'] });
    host.handle({ id: 1, type: 'activate', tabId: 't2', lines: ['r ax', '2222'] });

    const v1 = host.handle({ id: 2, type: 'activate', tabId: 't1', lines: ['r ax', '1111'] }).view!;
    const v2 = host.handle({ id: 3, type: 'activate', tabId: 't2', lines: ['r ax', '2222'] }).view!;
    expect(v1.registers.find((r) => r.name === 'AX')?.value).toBe('1111');
    expect(v2.registers.find((r) => r.name === 'AX')?.value).toBe('2222');
    expect(host.liveCount()).toBe(2);
  });

  it('acota las sesiones vivas por LRU y rehidrata las hibernadas desde su log', () => {
    const host = createSessionHost(undefined, 2);
    host.handle({ id: 0, type: 'activate', tabId: 't1', lines: ['r ax', '1111'] });
    // Movemos la ventana de código de t1 para verificar luego si sigue viva o si se rehidrató
    host.handle({ id: 1, type: 'window', tabId: 't1', window: 'code', to: { by: 0x80 } });
    host.handle({ id: 2, type: 'activate', tabId: 't2', lines: ['r ax', '2222'] });
    expect(host.liveCount()).toBe(2);

    // Warm hit: t1 sigue viva y conserva la ventana de memoria en 0180
    const warm = host.handle({ id: 3, type: 'activate', tabId: 't1', lines: ['r ax', '1111'] }).view!;
    expect(warm.code.rows[0].address).toBe('0180');

    // t3 desaloja a t2 (la menos usada recientemente, porque t1 acaba de usarse)
    host.handle({ id: 4, type: 'activate', tabId: 't3', lines: ['r ax', '3333'] });
    expect(host.liveCount()).toBe(2);

    // t2 hibernó: al reactivarla se reconstruye determinísticamente desde su log y desaloja a t1
    const cold = host.handle({ id: 5, type: 'activate', tabId: 't2', lines: ['r ax', '2222'] }).view!;
    expect(cold.registers.find((r) => r.name === 'AX')?.value).toBe('2222');
    expect(host.liveCount()).toBe(2);

    // dispose libera inmediatamente la sesión del pool
    expect(host.handle({ id: 6, type: 'dispose', tabId: 't2' })).toEqual({ id: 6, view: null });
    expect(host.liveCount()).toBe(1);
  });
});
