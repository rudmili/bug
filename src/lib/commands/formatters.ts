import { hex2, hex4 } from '../../utils/hex';
import { decode } from '../cpu/decoder';
import type { Instr } from '../cpu/decoder';
import { formatLine } from '../cpu/disassembler';
import { effectiveOffset } from '../cpu/executor/operands';
import { flagsText } from '../cpu/flags';
import { readByte, readWord } from '../cpu/memory';
import { CS, REG16, SREG } from '../cpu/state';
import type { Machine } from '../cpu/state';
import type { OutLine } from './parser';

/** Formateo de salidas de DEBUG: volcados de registros (`r`/`t`) y filas de memoria (`d`). */

export function out(text: string): OutLine {
  return { kind: 'output', text };
}

/** Nota "DS:2000=00" de la tercera línea del volcado: el valor del operando de memoria. */
function memoryNote(m: Machine, instr: Instr): string {
  if (instr.mnem === 'LEA') return '';
  const mem = instr.operands.find((o) => o.kind === 'mem');
  if (!mem || mem.kind !== 'mem') return '';
  const off = effectiveOffset(m, mem);
  const seg = m.sregs[mem.seg];
  const value = mem.size === 8 ? hex2(readByte(m, seg, off)) : hex4(readWord(m, seg, off));
  return `${SREG[mem.seg]}:${hex4(off)}=${value}`;
}

/** Columna donde termina la nota de memoria (alineada a la derecha). */
const NOTE_END = 70;

/** Volcado de tres líneas de `r` y `t`, con el espaciado del DEBUG de MS-DOS: dos espacios entre registros y tres antes de las banderas. */
export function registerDump(m: Machine): string[] {
  const r = m.regs;
  const s = m.sregs;
  const line1 = (['AX', 'BX', 'CX', 'DX', 'SP', 'BP', 'SI', 'DI'] as const)
    .map((name) => `${name}=${hex4(r[REG16.indexOf(name)])}`)
    .join('  ');
  const line2 =
    (['DS', 'ES', 'SS', 'CS'] as const).map((name) => `${name}=${hex4(s[SREG.indexOf(name)])}`).join('  ') +
    `  IP=${hex4(m.ip)}   ${flagsText(m.flags)}`;
  const instr = decode(m, s[CS], m.ip);
  let line3 = formatLine(s[CS], m.ip, instr);
  const note = memoryNote(m, instr);
  if (note) line3 = line3.padEnd(Math.max(NOTE_END - note.length, line3.length + 1)) + note;
  return [line1, line2, line3];
}

/** Una línea de `d`: dirección, 16 bytes con guion en el medio y columna ASCII. Los bytes fuera del rango quedan en blanco. */
export function dumpLine(m: Machine, seg: number, row: number, from: number, to: number): string {
  let hex = '';
  let ascii = '';
  for (let i = 0; i < 16; i++) {
    const off = row + i;
    const inside = off >= from && off <= to;
    const b = inside ? readByte(m, seg, off) : 0;
    hex += inside ? hex2(b) : '  ';
    if (i < 15) hex += i === 7 ? (inside && off + 1 <= to ? '-' : ' ') : ' ';
    ascii += inside ? (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.') : ' ';
  }
  return `${hex4(seg)}:${hex4(row)}  ${hex}   ${ascii}`.trimEnd();
}
