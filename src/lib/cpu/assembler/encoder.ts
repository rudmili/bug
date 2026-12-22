import { OPCODES, isGroup } from '../opcodes';
import type { OpEntry, Spec } from '../opcodes';
import { SREG } from '../state';
import type { ParsedOperand } from './operands';

export interface Candidate {
  opcode: number;
  /** Campo reg fijo para los grupos. */
  group: number | null;
  entry: OpEntry;
}

/** Todas las codificaciones de la tabla. 82 es un alias de 80 que DEBUG no genera. */
export const CANDIDATES: Candidate[] = OPCODES.flatMap((entry, opcode): Candidate[] => {
  if (entry === null || opcode === 0x82) return [];
  if (isGroup(entry)) {
    return entry.group.flatMap((e, reg) => (e === null ? [] : [{ opcode, group: reg, entry: e }]));
  }
  return entry.prefix ? [] : [{ opcode, group: null, entry }];
});

function fitsByte(v: number): boolean {
  return v >= -0x80 && v <= 0xff;
}

function fitsWord(v: number): boolean {
  return v >= -0x8000 && v <= 0xffff;
}

function isSignExtendedByte(v: number): boolean {
  const w = v & 0xffff;
  return w <= 0x7f || w >= 0xff80;
}

export function matches(spec: Spec, op: ParsedOperand, sized: boolean): boolean {
  switch (spec) {
    case 'Eb':
    case 'Ew': {
      const size = spec === 'Eb' ? 8 : 16;
      if (op.k === 'reg') return op.size === size;
      return op.k === 'mem' && !op.far && (op.size === size || (op.size === null && sized));
    }
    case 'Gb': case 'Zb': return op.k === 'reg' && op.size === 8;
    case 'Gw': case 'Zw': return op.k === 'reg' && op.size === 16;
    case 'Sw': return op.k === 'sreg';
    case 'ES': case 'CS': case 'SS': case 'DS': return op.k === 'sreg' && SREG[op.index] === spec;
    case 'AL': return op.k === 'reg' && op.size === 8 && op.index === 0;
    case 'CL': return op.k === 'reg' && op.size === 8 && op.index === 1;
    case 'AX': return op.k === 'reg' && op.size === 16 && op.index === 0;
    case 'DX': return op.k === 'reg' && op.size === 16 && op.index === 2;
    case 'Ib': return op.k === 'imm' && fitsByte(op.value);
    case 'Iw': return op.k === 'imm' && fitsWord(op.value);
    case 'Ibs': return op.k === 'imm' && fitsWord(op.value) && isSignExtendedByte(op.value);
    case '1': return op.k === 'imm' && op.value === 1;
    case '3': return op.k === 'imm' && op.value === 3;
    case 'Ob': case 'Ow': {
      const size = spec === 'Ob' ? 8 : 16;
      return op.k === 'mem' && !op.far && op.rm === null && (op.size === size || (op.size === null && sized));
    }
    case 'M': return op.k === 'mem' && !op.far;
    case 'Mp': return op.k === 'mem';
    case 'Jb': case 'Jw': return op.k === 'imm' && fitsWord(op.value);
    case 'Ap': return op.k === 'far';
  }
}

function regIndexOf(op: ParsedOperand): number {
  if (op.k === 'reg' || op.k === 'sreg') return op.index;
  throw new Error('se esperaba un operando de registro');
}

function modrmBytes(reg: number, op: ParsedOperand): number[] {
  if (op.k === 'reg') return [0xc0 | (reg << 3) | op.index];
  if (op.k !== 'mem') throw new Error('modrm sin operando de memoria');
  const lo = op.disp & 0xff;
  const hi = op.disp >> 8;
  if (op.rm === null) return [(reg << 3) | 6, lo, hi];
  const signed = op.disp >= 0x8000 ? op.disp - 0x10000 : op.disp;
  if (op.disp === 0 && op.rm !== 6) return [(reg << 3) | op.rm];
  if (signed >= -128 && signed <= 127) return [0x40 | (reg << 3) | op.rm, lo];
  return [0x80 | (reg << 3) | op.rm, lo, hi];
}

/** Bytes de una codificación en `addr`, o null si un salto corto no llega al destino. */
export function encode(c: Candidate, ops: ParsedOperand[], addr: number): number[] | null {
  const specs = c.entry.ops;
  const bytes = [c.opcode];
  const eIndex = specs.findIndex((s) => s === 'Eb' || s === 'Ew' || s === 'M' || s === 'Mp');
  const gIndex = specs.findIndex((s) => s === 'Gb' || s === 'Gw' || s === 'Sw');
  if (eIndex >= 0) {
    const reg = c.group ?? (gIndex >= 0 ? regIndexOf(ops[gIndex]) : 0);
    bytes.push(...modrmBytes(reg, ops[eIndex]));
  } else if (c.group !== null) {
    throw new Error('grupo sin operando r/m');
  }
  // Registro dentro del opcode (40+r, 90+r, B0+r…): cada registro tiene su propio candidato en la tabla
  const zIndex = specs.findIndex((s) => s === 'Zb' || s === 'Zw');
  if (zIndex >= 0 && regIndexOf(ops[zIndex]) !== (c.opcode & 7)) return null;

  for (let i = 0; i < specs.length; i++) {
    const op = ops[i];
    switch (specs[i]) {
      case 'Ib':
      case 'Ibs':
        if (op.k === 'imm') bytes.push(op.value & 0xff);
        break;
      case 'Iw':
        if (op.k === 'imm') {
          const v = op.value & 0xffff;
          bytes.push(v & 0xff, v >> 8);
        }
        break;
      case 'Ob':
      case 'Ow':
        if (op.k === 'mem') bytes.push(op.disp & 0xff, op.disp >> 8);
        break;
      case 'Ap':
        if (op.k === 'far') bytes.push(op.off & 0xff, op.off >> 8, op.seg & 0xff, op.seg >> 8);
        break;
      case 'Jb':
        if (op.k === 'imm') {
          const rel = (op.value - (addr + bytes.length + 1)) & 0xffff;
          const signed = rel >= 0x8000 ? rel - 0x10000 : rel;
          if (signed < -128 || signed > 127) return null;
          bytes.push(signed & 0xff);
        }
        break;
      case 'Jw':
        if (op.k === 'imm') {
          const rel = (op.value - (addr + bytes.length + 2)) & 0xffff;
          bytes.push(rel & 0xff, rel >> 8);
        }
        break;
    }
  }
  return bytes;
}
