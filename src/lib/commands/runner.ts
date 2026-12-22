import type { RegisterName } from '../../types/debug';
import { hex2, hex4 } from '../../utils/hex';
import { assemble } from '../cpu/assembler/assembler';
import { readByte, writeByte } from '../cpu/memory';
import { CS, DS, isRegisterName, readRegister, writeRegister } from '../cpu/state';
import type { Machine } from '../cpu/state';
import type { Output } from '../dos/console';
import { keyFromLine } from '../dos/keyboard';
import { go, runJob, trace } from './execution';
import { out, registerDump } from './formatters';
import { manual } from './manual';
import { compare, dump, fill, hexArith, move, search, unassemble } from './memoryOps';
import { CommandError, errorLine, hexValue, parseAddress, parseByteList, tokenize } from './parser';
import type { Address, OutLine } from './parser';

export { MAX_STEPS } from './execution';
export { registerDump } from './formatters';
export { addressFromText } from './parser';
export type { Address, OutLine } from './parser';

/** Los comandos de DEBUG: analizan una línea, la ejecutan contra la máquina y devuelven qué imprimir. */

/** `input`: un programa espera una tecla; cada línea que llega es una tecla para él. */
export type Mode = 'command' | 'assemble' | 'register' | 'edit' | 'input';

/** Un `g`, `t` o `p` en curso: lo que hace falta para seguirlo cuando llegue la tecla que espera el programa. */
export type Job =
  | { kind: 'go'; breakpoints: Set<number>; steps: number }
  /** target: fin del paso en curso cuando es una llamada o un INT que se ejecuta entero. */
  | { kind: 'trace'; proceed: boolean; remaining: number; target: Address | null };

/** Estado de la sesión de DEBUG que no es parte de la máquina. */
export interface CommandState {
  mode: Mode;
  /** Próxima dirección de `a`. */
  asmAddr: Address;
  /** Próxima dirección de `u`; null hasta el primer `u` (arranca en CS:IP). */
  unasmAddr: Address | null;
  /** Próxima dirección de `d`; null hasta el primer `d` (arranca en DS:0100). */
  dumpAddr: Address | null;
  /** Dirección del byte que se edita con `e` interactivo. */
  editAddr: Address;
  /** Registro que se edita con `r <registro>`. */
  editReg: RegisterName | null;
  /** `g`, `t` o `p` en pausa porque el programa espera una tecla; null si no hay. */
  job: Job | null;
  /** La consola del programa mientras está en pausa: lo que lleva escrito en la línea a medias. */
  console: Output | null;
}

export interface RunResult {
  output: OutLine[];
  /** `q`: la sesión vuelve al estado inicial. */
  reset?: boolean;
  /** `clear`: borra la terminal sin tocar la máquina. */
  clear?: boolean;
  /** Desplazamiento en DS que muestra `d` o edita `e`: la ventana de datos se mueve ahí. */
  dataFocus?: number;
  /** El programa espera una tecla: lo que escribió en la línea que quedó a medias ("Nombre: "). */
  partial?: string;
}

const MAN_RE = /^man(\s|$)/i;
const CLEAR_RE = /^clear(\s|$)/i;

export function createCommandState(m: Machine): CommandState {
  return {
    mode: 'command',
    asmAddr: { seg: m.sregs[CS], off: 0x100 },
    unasmAddr: null,
    dumpAddr: null,
    editAddr: { seg: m.sregs[DS], off: 0 },
    editReg: null,
    job: null,
    console: null,
  };
}

export function promptFor(m: Machine, state: CommandState): string {
  switch (state.mode) {
    case 'command':
      return '-';
    case 'assemble':
      return `${hex4(state.asmAddr.seg)}:${hex4(state.asmAddr.off)} `;
    case 'register':
      return ':';
    case 'input':
      return '';
    case 'edit': {
      const { seg, off } = state.editAddr;
      return `${hex4(seg)}:${hex4(off)}  ${hex2(readByte(m, seg, off))}.`;
    }
  }
}

// ---------------------------------------------------------------- Modos interactivos

function runAssemble(m: Machine, state: CommandState, line: string, prompt: string): RunResult {
  if (line.trim() === '') {
    state.mode = 'command';
    return { output: [] };
  }
  const result = assemble(line, state.asmAddr.off);
  if (!result.ok) return { output: [errorLine(prompt, result.column)] };
  const { seg, off } = state.asmAddr;
  result.bytes.forEach((b, i) => writeByte(m, seg, off + i, b, 'code'));
  const next = off + result.bytes.length;
  state.asmAddr = { seg, off: next & 0xffff };
  return { output: [] };
}

function runRegister(m: Machine, state: CommandState, line: string, prompt: string): RunResult {
  const name = state.editReg;
  const tokens = tokenize(line, 0);
  if (!name || tokens.length === 0) {
    state.mode = 'command';
    return { output: [] };
  }
  try {
    if (tokens.length > 1) throw new CommandError(tokens[1].col);
    writeRegister(m, name, hexValue(tokens[0]));
  } catch (e) {
    if (!(e instanceof CommandError)) throw e;
    state.mode = 'command';
    return { output: [errorLine(prompt, e.column)] };
  }
  state.mode = 'command';
  return { output: [] };
}

function runEdit(m: Machine, state: CommandState, line: string, prompt: string): RunResult {
  if (line.trim() === '') {
    state.mode = 'command';
    return { output: [] };
  }
  let bytes: number[];
  try {
    bytes = parseByteList(line, 0);
  } catch (e) {
    if (!(e instanceof CommandError)) throw e;
    return { output: [errorLine(prompt, e.column)] };
  }
  const { seg, off } = state.editAddr;
  bytes.forEach((b, i) => writeByte(m, seg, off + i, b, 'edit'));
  state.editAddr = { seg, off: (off + bytes.length) & 0xffff };
  return { output: [], dataFocus: off };
}

function runCommand(m: Machine, state: CommandState, line: string): RunResult {
  const lead = line.length - line.trimStart().length;
  const text = line.trimStart();
  if (text === '') return { output: [] };
  // `man` no es de DEBUG: es la ayuda del simulador. DEBUG no tiene comandos de varias letras, así que no choca
  if (MAN_RE.test(text)) {
    const { ok, lines } = manual(text.slice(3));
    return { output: lines.map((l) => (ok ? out(l) : { kind: 'error', text: l })) };
  }
  // `clear`, como en Linux: limpia la pantalla y conserva memoria y registros (a diferencia de `q`)
  if (CLEAR_RE.test(text)) {
    const extra = tokenize(text.slice(5), lead + 5);
    if (extra.length > 0) throw new CommandError(extra[0].col);
    return { output: [], clear: true };
  }
  const cmd = text[0].toLowerCase();
  const argsCol = lead + 1;
  const argsText = text.slice(1);
  const tokens = tokenize(argsText, argsCol);

  switch (cmd) {
    case 'a': {
      if (tokens.length > 1) throw new CommandError(tokens[1].col);
      if (tokens[0]) state.asmAddr = parseAddress(m, tokens[0], CS);
      state.mode = 'assemble';
      return { output: [] };
    }
    case 'u':
      return { output: unassemble(m, state, tokens) };
    case 'r': {
      if (tokens.length === 0) return { output: registerDump(m).map(out) };
      if (tokens.length > 1) throw new CommandError(tokens[1].col);
      const name = tokens[0].text.toUpperCase() === 'PC' ? 'IP' : tokens[0].text.toUpperCase();
      if (!isRegisterName(name)) throw new CommandError(tokens[0].col);
      state.editReg = name;
      state.mode = 'register';
      return { output: [out(`${name} ${hex4(readRegister(m, name))}`)] };
    }
    case 't':
      return trace(m, state, tokens);
    case 'g':
      return go(m, state, tokens);
    case 'd': {
      const { lines, focus } = dump(m, state, tokens);
      return { output: lines, dataFocus: focus };
    }
    case 'e': {
      if (tokens.length === 0) throw new CommandError(argsCol + argsText.length);
      const addr = parseAddress(m, tokens[0], DS);
      const listCol = tokens[0].col + tokens[0].text.length;
      const list = line.slice(listCol);
      if (list.trim() === '') {
        state.editAddr = addr;
        state.mode = 'edit';
        return { output: [], dataFocus: addr.off };
      }
      const bytes = parseByteList(list, listCol);
      bytes.forEach((b, i) => writeByte(m, addr.seg, addr.off + i, b, 'edit'));
      return { output: [], dataFocus: addr.off };
    }
    case 'p':
      return trace(m, state, tokens, true);
    case 'h':
      return { output: hexArith(tokens, argsCol + argsText.length) };
    case 'f':
      return fill(m, line, tokens, argsCol + argsText.length);
    case 'm':
      return move(m, line, tokens, argsCol + argsText.length);
    case 'c':
      return { output: compare(m, line, tokens, argsCol + argsText.length) };
    case 's':
      return { output: search(m, line, tokens, argsCol + argsText.length) };
    case 'q':
      if (tokens.length > 0) throw new CommandError(tokens[0].col);
      return { output: [], reset: true };
    default:
      throw new CommandError(lead);
  }
}

/** Procesa una línea en el modo actual. `prompt` es el que tenía delante, para ubicar el "^ Error". */
export function run(m: Machine, state: CommandState, line: string): RunResult {
  const prompt = promptFor(m, state);
  switch (state.mode) {
    case 'assemble':
      return runAssemble(m, state, line, prompt);
    case 'register':
      return runRegister(m, state, line, prompt);
    case 'edit':
      return runEdit(m, state, line, prompt);
    case 'input':
      if (!state.job) {
        state.mode = 'command';
        return { output: [] };
      }
      // La línea es una tecla para el programa, que sigue donde se había pausado
      m.keyboard.keys.push(keyFromLine(line));
      return runJob(m, state, state.job);
    case 'command':
      try {
        return runCommand(m, state, line);
      } catch (e) {
        if (e instanceof CommandError) return { output: [errorLine(prompt, e.column)] };
        throw e;
      }
  }
}
