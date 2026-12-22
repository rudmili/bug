import { hex2, hex4 } from '../../utils/hex';
import { decode } from '../cpu/decoder';
import type { Instr } from '../cpu/decoder';
import { raiseInterrupt, returnFromInterrupt, step } from '../cpu/executor/executor';
import { isBootVector } from '../cpu/memory';
import { CS } from '../cpu/state';
import type { Machine } from '../cpu/state';
import { advanceClock } from '../dos/clock';
import { Output } from '../dos/console';
import { divideOverflow, runService } from '../dos/dosServices';
import { out, registerDump } from './formatters';
import { CommandError, hexValue, parseAddress } from './parser';
import type { Address, OutLine, Token } from './parser';
import type { CommandState, Job, RunResult } from './runner';

/** Motor de ejecución de los comandos `t`, `p` y `g`, incluyendo pausas por lectura de teclado. */

/** Límite de `g` para no congelar la pestaña. */
export const MAX_STEPS = 1_000_000;

/** `waiting`: el programa espera una tecla; CS:IP quedó en el manejador, que se repite cuando llegue. */
type RunEnd = 'step' | 'terminated' | 'stopped' | 'waiting';

/** Instrucciones que `p` ejecuta enteras: sigue hasta que la ejecución vuelve a la instrucción siguiente. */
const PROCEED = new Set(['CALL', 'CALL FAR', 'LOOP', 'LOOPZ', 'LOOPNZ', 'INT', 'INTO']);

/** Ejecuta una instrucción. Las interrupciones van por la tabla de vectores, salvo las que atiende DEBUG. */
function runOne(m: Machine, output: Output, lines: OutLine[]): { end: RunEnd; brk: boolean } {
  const at = { seg: m.sregs[CS], off: m.ip };
  const result = step(m);
  // El tiempo avanza con cada instrucción ejecutada (clock.ts)
  advanceClock(m);
  switch (result.kind) {
    case 'ok':
      return { end: 'step', brk: false };
    case 'int':
      // Los puntos de parada los atiende DEBUG
      if (result.n === 3) return { end: 'step', brk: true };
      // La división por cero la atiende DOS, mientras nadie haya instalado otro manejador
      if (result.n === 0 && isBootVector(m, 0)) {
        divideOverflow(output);
        return { end: 'terminated', brk: false };
      }
      raiseInterrupt(m, result.n);
      return { end: 'step', brk: false };
    case 'service': {
      const r = runService(m, result.id, output);
      if (r === 'wait') {
        // Vuelve a FE 38 nnnn: al reanudar, el manejador pide el servicio otra vez
        m.ip = (m.ip - 4) & 0xffff;
        return { end: 'waiting', brk: false };
      }
      if (r === 'terminate') {
        // Se deshace la interrupción: CS:IP queda después del INT que terminó el programa
        returnFromInterrupt(m);
        return { end: 'terminated', brk: false };
      }
      return { end: 'step', brk: false };
    }
    case 'halt':
      return { end: 'step', brk: true };
    case 'undefined':
      output.flush();
      lines.push(...output.lines.map(out));
      output.lines = [];
      lines.push(out(`Opcode no definido (${hex2(result.byte)}) en ${hex4(at.seg)}:${hex4(at.off)}: ejecución detenida`));
      return { end: 'stopped', brk: true };
  }
}

function drain(output: Output, lines: OutLine[]): void {
  output.flush();
  lines.push(...output.lines.map(out));
  output.lines = [];
}

/** `=dirección` al principio de los argumentos de `t`, `p` y `g`. */
function takeStart(m: Machine, tokens: Token[]): Token[] {
  if (tokens[0]?.text !== '=') return tokens;
  if (!tokens[1]) throw new CommandError(tokens[0].col + 1);
  const addr = parseAddress(m, tokens[1], CS);
  m.sregs[CS] = addr.seg;
  m.ip = addr.off;
  return tokens.slice(2);
}

/** Número de interrupción de un INT o un INTO; null si es otra instrucción. */
function interruptNumber(instr: Instr): number | null {
  if (instr.mnem === 'INTO') return 4;
  const op = instr.operands[0];
  if (instr.mnem !== 'INT' || !op) return null;
  return op.kind === 'const' || op.kind === 'imm' ? op.value : null;
}

/** La instrucción en CS:IP sin sus prefijos, y cuántos bytes ocupa con ellos. */
function instructionAt(m: Machine): { instr: Instr; length: number } {
  let length = 0;
  for (let i = 0; i < 16; i++) {
    const instr = decode(m, m.sregs[CS], (m.ip + length) & 0xffff);
    length += instr.length;
    if (!instr.prefix) return { instr, length };
  }
  return { instr: decode(m, m.sregs[CS], m.ip), length };
}

/** Ejecuta hasta que CS:IP llega a `target`: una llamada, un LOOP o un INT enteros. */
function runPast(m: Machine, target: Address, output: Output, lines: OutLine[]): RunEnd {
  for (let i = 0; i < MAX_STEPS; i++) {
    const { end, brk } = runOne(m, output, lines);
    if (end !== 'step' || brk) return end;
    if (m.sregs[CS] === target.seg && m.ip === target.off) return 'step';
  }
  output.writeLine(`Ejecución detenida tras ${MAX_STEPS.toLocaleString('es')} instrucciones`);
  return 'step';
}

/**
 * Dónde termina el paso que empieza en CS:IP, si no es una sola instrucción. Para `t`, un INT a un
 * servicio del simulador (su vector es el de arranque) se resuelve entero; a un manejador propio, entra.
 * Para `p`, además, una llamada, un LOOP o cualquier INT se ejecutan enteros.
 */
function stepTarget(m: Machine, proceed: boolean): Address | null {
  const { instr, length } = instructionAt(m);
  const n = interruptNumber(instr);
  const whole = proceed ? PROCEED.has(instr.mnem) && n !== 3 : n !== null && n !== 3 && isBootVector(m, n);
  return whole ? { seg: m.sregs[CS], off: (m.ip + length) & 0xffff } : null;
}

/** Los pasos de `t` y `p` que faltan, con los registros después de cada uno. */
function runTrace(m: Machine, job: Extract<Job, { kind: 'trace' }>, output: Output, lines: OutLine[]): RunEnd {
  while (job.remaining > 0) {
    job.target ??= stepTarget(m, job.proceed);
    const end = job.target ? runPast(m, job.target, output, lines) : runOne(m, output, lines).end;
    if (end === 'waiting') return end;
    job.target = null;
    job.remaining--;
    drain(output, lines);
    if (end === 'terminated' || end === 'stopped') return end;
    lines.push(...registerDump(m).map(out));
  }
  return 'step';
}

/** `g` hasta que el programa termina, llega a un punto de parada o al límite de instrucciones. */
function runGo(m: Machine, job: Extract<Job, { kind: 'go' }>, output: Output, lines: OutLine[]): RunEnd {
  for (; job.steps < MAX_STEPS; job.steps++) {
    const { end, brk } = runOne(m, output, lines);
    if (end === 'waiting') return end;
    if (end === 'terminated' || end === 'stopped') {
      drain(output, lines);
      return end;
    }
    if (brk || job.breakpoints.has(m.sregs[CS] * 0x10000 + m.ip)) {
      drain(output, lines);
      lines.push(...registerDump(m).map(out));
      return 'step';
    }
  }
  drain(output, lines);
  lines.push(out(`Ejecución detenida tras ${MAX_STEPS.toLocaleString('es')} instrucciones`));
  lines.push(...registerDump(m).map(out));
  return 'step';
}

/**
 * Corre un `g`, `t` o `p`, nuevo o en pausa. Si el programa pide una tecla que no hay, queda en pausa
 * (modo `input`) con lo que escribió hasta ahí; la tecla que llegue lo hace seguir.
 */
export function runJob(m: Machine, state: CommandState, job: Job): RunResult {
  const output = state.console ?? new Output();
  const lines: OutLine[] = [];
  const end = job.kind === 'go' ? runGo(m, job, output, lines) : runTrace(m, job, output, lines);
  if (end === 'waiting') {
    state.job = job;
    state.console = output;
    state.mode = 'input';
    // Las líneas que el programa ya completó se muestran ahora; la que quedó a medias, como `partial`
    lines.push(...output.lines.map(out));
    output.lines = [];
    return { output: lines, partial: output.partial };
  }
  state.job = null;
  state.console = null;
  state.mode = 'command';
  return { output: lines };
}

/** `t` y `p`: ejecutan `cantidad` pasos y muestran los registros después de cada uno. */
export function trace(m: Machine, state: CommandState, tokens: Token[], proceed = false): RunResult {
  const rest = takeStart(m, tokens);
  if (rest.length > 1) throw new CommandError(rest[1].col);
  const count = rest[0] ? hexValue(rest[0]) : 1;
  if (count === 0) throw new CommandError(rest[0].col);
  return runJob(m, state, { kind: 'trace', proceed, remaining: count, target: null });
}

export function go(m: Machine, state: CommandState, tokens: Token[]): RunResult {
  const rest = takeStart(m, tokens);
  const breakpoints = new Set(rest.map((t) => parseAddress(m, t, CS)).map((a) => a.seg * 0x10000 + a.off));
  return runJob(m, state, { kind: 'go', breakpoints, steps: 0 });
}
