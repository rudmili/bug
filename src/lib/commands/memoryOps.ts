import { hex2, hex4 } from '../../utils/hex';
import { decode } from '../cpu/decoder';
import { formatLine } from '../cpu/disassembler';
import { readByte, writeByte } from '../cpu/memory';
import { CS, DS } from '../cpu/state';
import type { Machine } from '../cpu/state';
import { dumpLine, out } from './formatters';
import { CommandError, hexValue, leadingRange, parseAddress, parseByteList, parseRange } from './parser';
import type { Address, OutLine, Token } from './parser';
import type { CommandState, RunResult } from './runner';

/** Comandos de memoria y aritmética de DEBUG: `u`, `d`, `f`, `m`, `c`, `s` y `h`. */

export function unassemble(m: Machine, state: CommandState, tokens: Token[]): OutLine[] {
  let start: Address;
  let end: number;
  if (tokens.length === 0) {
    start = state.unasmAddr ?? { seg: m.sregs[CS], off: m.ip };
    end = Math.min(start.off + 0x1f, 0xffff);
  } else {
    ({ start, end } = parseRange(m, tokens, CS, 0x20));
  }
  const lines: OutLine[] = [];
  let off = start.off;
  // Nunca corta una instrucción: imprime toda instrucción que empiece dentro del rango
  while (off <= end) {
    const instr = decode(m, start.seg, off);
    lines.push(out(formatLine(start.seg, off, instr)));
    off += instr.length;
    if (off > 0xffff) break;
  }
  state.unasmAddr = { seg: start.seg, off: off & 0xffff };
  return lines;
}

export function dump(m: Machine, state: CommandState, tokens: Token[]): { lines: OutLine[]; focus: number } {
  let start: Address;
  let end: number;
  if (tokens.length === 0) {
    start = state.dumpAddr ?? { seg: m.sregs[DS], off: 0x100 };
    end = Math.min(start.off + 0x7f, 0xffff);
  } else {
    ({ start, end } = parseRange(m, tokens, DS, 0x80));
  }
  const lines: OutLine[] = [];
  for (let row = start.off & 0xfff0; row <= end; row += 16) {
    lines.push(out(dumpLine(m, start.seg, row, start.off, end)));
  }
  state.dumpAddr = { seg: start.seg, off: (end + 1) & 0xffff };
  return { lines, focus: start.off };
}

/** Rango y lista de bytes de `f` y `s`: "f 200 l 10 41 42", "s 100 1ff 'Hola'". */
function rangeAndList(m: Machine, line: string, tokens: Token[], missingCol: number): { start: Address; end: number; bytes: number[] } {
  const { start, end, used } = leadingRange(m, tokens, DS, missingCol);
  const listToken = tokens[used];
  if (!listToken) throw new CommandError(line.length);
  return { start, end, bytes: parseByteList(line.slice(listToken.col), listToken.col) };
}

/** Rango y dirección de destino de `m` y `c`. */
function rangeAndAddress(m: Machine, line: string, tokens: Token[], missingCol: number): { start: Address; end: number; dest: Address } {
  const { start, end, used } = leadingRange(m, tokens, DS, missingCol);
  const destToken = tokens[used];
  if (!destToken) throw new CommandError(line.length);
  if (tokens.length > used + 1) throw new CommandError(tokens[used + 1].col);
  return { start, end, dest: parseAddress(m, destToken, DS) };
}

/** `f`: llena el rango repitiendo la lista. */
export function fill(m: Machine, line: string, tokens: Token[], missingCol: number): RunResult {
  const { start, end, bytes } = rangeAndList(m, line, tokens, missingCol);
  for (let off = start.off, i = 0; off <= end; off++, i++) writeByte(m, start.seg, off, bytes[i % bytes.length], 'edit');
  return { output: [], dataFocus: start.off };
}

/** `m`: copia el rango al destino. Lee todo antes de escribir, así un destino que se superpone sale bien. */
export function move(m: Machine, line: string, tokens: Token[], missingCol: number): RunResult {
  const { start, end, dest } = rangeAndAddress(m, line, tokens, missingCol);
  const bytes = Array.from({ length: end - start.off + 1 }, (_, i) => readByte(m, start.seg, start.off + i));
  bytes.forEach((b, i) => writeByte(m, dest.seg, dest.off + i, b, 'edit'));
  return { output: [], dataFocus: dest.off };
}

/** `c`: una línea por cada byte distinto, "073F:0100  41  42  073F:0200". */
export function compare(m: Machine, line: string, tokens: Token[], missingCol: number): OutLine[] {
  const { start, end, dest } = rangeAndAddress(m, line, tokens, missingCol);
  const at = (seg: number, off: number) => `${hex4(seg)}:${hex4(off & 0xffff)}`;
  const lines: OutLine[] = [];
  for (let i = 0; i <= end - start.off; i++) {
    const a = readByte(m, start.seg, start.off + i);
    const b = readByte(m, dest.seg, dest.off + i);
    if (a !== b) lines.push(out(`${at(start.seg, start.off + i)}  ${hex2(a)}  ${hex2(b)}  ${at(dest.seg, dest.off + i)}`));
  }
  return lines;
}

/** `s`: la dirección de cada aparición de la lista que entra entera en el rango. */
export function search(m: Machine, line: string, tokens: Token[], missingCol: number): OutLine[] {
  const { start, end, bytes } = rangeAndList(m, line, tokens, missingCol);
  const lines: OutLine[] = [];
  for (let off = start.off; off + bytes.length - 1 <= end; off++) {
    if (bytes.every((b, i) => readByte(m, start.seg, off + i) === b)) lines.push(out(`${hex4(start.seg)}:${hex4(off)}`));
  }
  return lines;
}

/** `h`: suma y resta de dos números de 16 bits, "0008  0002". */
export function hexArith(tokens: Token[], missingCol: number): OutLine[] {
  if (tokens.length < 2) throw new CommandError(tokens[0] ? tokens[0].col + tokens[0].text.length : missingCol);
  if (tokens.length > 2) throw new CommandError(tokens[2].col);
  const [a, b] = tokens.map((t) => hexValue(t));
  return [out(`${hex4((a + b) & 0xffff)}  ${hex4((a - b) & 0xffff)}`)];
}
