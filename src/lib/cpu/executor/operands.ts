import type { MemOperand, Operand } from '../decoder';
import type { Size } from '../flags';
import { readByte, readWord, writeByte, writeWord } from '../memory';
import { BP, BX, DI, SI, SP, SS, getReg8, setFlags, setReg8 } from '../state';
import type { Machine } from '../state';

/** Desplazamiento efectivo de un operando de memoria. */
export function effectiveOffset(m: Machine, op: MemOperand): number {
  if (op.rm === null) return op.disp;
  const r = m.regs;
  const bases = [
    r[BX] + r[SI], r[BX] + r[DI], r[BP] + r[SI], r[BP] + r[DI],
    r[SI], r[DI], r[BP], r[BX],
  ];
  return (bases[op.rm] + op.disp) & 0xffff;
}

// ---------------------------------------------------------------- Pila

export function push(m: Machine, value: number): void {
  m.regs[SP] = (m.regs[SP] - 2) & 0xffff;
  writeWord(m, m.sregs[SS], m.regs[SP], value, 'stack');
}

export function pop(m: Machine): number {
  const value = readWord(m, m.sregs[SS], m.regs[SP]);
  m.regs[SP] = (m.regs[SP] + 2) & 0xffff;
  return value;
}

// ---------------------------------------------------------------- Operandos y banderas

export function opSize(op: Operand): Size {
  if (op.kind === 'reg' || op.kind === 'imm') return op.size;
  if (op.kind === 'mem') return op.size === 8 ? 8 : 16;
  return 16;
}

export function readOperand(m: Machine, op: Operand): number {
  switch (op.kind) {
    case 'reg':
      return op.size === 8 ? getReg8(m, op.index) : m.regs[op.index];
    case 'sreg':
      return m.sregs[op.index];
    case 'imm':
    case 'const':
      return op.value;
    case 'mem': {
      const off = effectiveOffset(m, op);
      return op.size === 8 ? readByte(m, m.sregs[op.seg], off) : readWord(m, m.sregs[op.seg], off);
    }
    case 'rel':
      return op.target;
    case 'far':
      return op.off;
  }
}

export function writeOperand(m: Machine, op: Operand, value: number): void {
  switch (op.kind) {
    case 'reg':
      if (op.size === 8) setReg8(m, op.index, value);
      else m.regs[op.index] = value;
      return;
    case 'sreg':
      m.sregs[op.index] = value;
      return;
    case 'mem': {
      const off = effectiveOffset(m, op);
      if (op.size === 8) writeByte(m, m.sregs[op.seg], off, value);
      else writeWord(m, m.sregs[op.seg], off, value);
      return;
    }
    default:
      throw new Error(`Operando de solo lectura: ${op.kind}`);
  }
}

export function farMem(m: Machine, op: Operand): { off: number; seg: number } {
  if (op.kind !== 'mem') throw new Error(`Se esperaba operando de memoria: ${op.kind}`);
  const off = effectiveOffset(m, op);
  const seg = m.sregs[op.seg];
  return { off: readWord(m, seg, off), seg: readWord(m, seg, off + 2) };
}

export function flagsWord(m: Machine): number {
  const f = m.flags;
  return (
    0xf002 |
    (f.CF ? 0x0001 : 0) | (f.PF ? 0x0004 : 0) | (f.AF ? 0x0010 : 0) | (f.ZF ? 0x0040 : 0) |
    (f.SF ? 0x0080 : 0) | (f.TF ? 0x0100 : 0) | (f.IF ? 0x0200 : 0) | (f.DF ? 0x0400 : 0) | (f.OF ? 0x0800 : 0)
  );
}

export function setFlagsWord(m: Machine, w: number): void {
  setFlags(m, {
    CF: (w & 0x0001) !== 0, PF: (w & 0x0004) !== 0, AF: (w & 0x0010) !== 0, ZF: (w & 0x0040) !== 0,
    SF: (w & 0x0080) !== 0, TF: (w & 0x0100) !== 0, IF: (w & 0x0200) !== 0, DF: (w & 0x0400) !== 0,
    OF: (w & 0x0800) !== 0,
  });
}
