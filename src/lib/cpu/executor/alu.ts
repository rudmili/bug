import { toSigned16, toSigned8 } from '../../../utils/hex';
import type { Operand } from '../decoder';
import {
  addFlags,
  logicFlags,
  mask,
  mulFlags,
  resultFlags,
  rotateFlags,
  shiftFlags,
  signBit,
  subFlags,
} from '../flags';
import type { RotateKind, ShiftKind, Size } from '../flags';
import { readByte, readWord, writeByte, writeWord } from '../memory';
import { AH, AL, AX, DI, DS, DX, ES, SI, getReg8, setFlags, setReg8 } from '../state';
import type { Machine } from '../state';
import { opSize, readOperand, writeOperand } from './operands';

export const STRING_OPS = new Set(['MOVSB', 'MOVSW', 'CMPSB', 'CMPSW', 'STOSB', 'STOSW', 'LODSB', 'LODSW', 'SCASB', 'SCASW']);

export function execArith(m: Machine, mnem: string, dst: Operand, src: Operand): void {
  const size = opSize(dst);
  const a = readOperand(m, dst);
  const b = readOperand(m, src) & mask(size);
  const carry = m.flags.CF ? 1 : 0;
  let result: number;
  switch (mnem) {
    case 'ADD':
    case 'ADC': {
      const raw = a + b + (mnem === 'ADC' ? carry : 0);
      setFlags(m, addFlags(a, b, raw, size));
      result = raw;
      break;
    }
    case 'SUB':
    case 'SBB':
    case 'CMP': {
      const raw = a - b - (mnem === 'SBB' ? carry : 0);
      setFlags(m, subFlags(a, b, raw, size));
      if (mnem === 'CMP') return;
      result = raw;
      break;
    }
    case 'AND':
    case 'TEST':
      result = a & b;
      setFlags(m, logicFlags(result, size));
      if (mnem === 'TEST') return;
      break;
    case 'OR':
      result = a | b;
      setFlags(m, logicFlags(result, size));
      break;
    default: // XOR
      result = a ^ b;
      setFlags(m, logicFlags(result, size));
      break;
  }
  writeOperand(m, dst, result & mask(size));
}

export function execShift(m: Machine, mnem: string, dst: Operand, countOp: Operand): void {
  const size = opSize(dst);
  const count = readOperand(m, countOp) & 0xff;
  if (count === 0) return;
  const msk = mask(size);
  const sign = signBit(size);
  const original = readOperand(m, dst);
  let value = original;
  let cf = m.flags.CF;
  for (let i = 0; i < count; i++) {
    switch (mnem) {
      case 'SHL':
        cf = (value & sign) !== 0;
        value = (value << 1) & msk;
        break;
      case 'SHR':
        cf = (value & 1) !== 0;
        value >>= 1;
        break;
      case 'SAR':
        cf = (value & 1) !== 0;
        value = (value >> 1) | (value & sign);
        break;
      case 'ROL':
        cf = (value & sign) !== 0;
        value = ((value << 1) | (cf ? 1 : 0)) & msk;
        break;
      case 'ROR':
        cf = (value & 1) !== 0;
        value = (value >> 1) | (cf ? sign : 0);
        break;
      case 'RCL': {
        const out = (value & sign) !== 0;
        value = ((value << 1) | (cf ? 1 : 0)) & msk;
        cf = out;
        break;
      }
      case 'RCR': {
        const out = (value & 1) !== 0;
        value = (value >> 1) | (cf ? sign : 0);
        cf = out;
        break;
      }
    }
  }
  if (mnem === 'SHL' || mnem === 'SHR' || mnem === 'SAR') {
    setFlags(m, shiftFlags(mnem as ShiftKind, original, value, cf, size));
  } else {
    setFlags(m, rotateFlags(mnem as RotateKind, value, cf, size));
  }
  writeOperand(m, dst, value);
}

/** MUL, IMUL, DIV, IDIV. Devuelve false si la división falla (interrupción 0). */
export function execMulDiv(m: Machine, mnem: string, src: Operand): boolean {
  const size = opSize(src);
  const b = readOperand(m, src);
  if (mnem === 'MUL' || mnem === 'IMUL') {
    const signed = mnem === 'IMUL';
    if (size === 8) {
      const al = getReg8(m, AL);
      const r = signed ? toSigned8(al) * toSigned8(b) : al * b;
      m.regs[AX] = r & 0xffff;
      setFlags(m, mulFlags(signed, (r >> 8) & 0xff, r & 0xff, 8));
    } else {
      const ax = m.regs[AX];
      const r = signed ? BigInt(toSigned16(ax)) * BigInt(toSigned16(b)) : BigInt(ax) * BigInt(b);
      const u = Number(BigInt.asUintN(32, r));
      m.regs[AX] = u & 0xffff;
      m.regs[DX] = u >>> 16;
      setFlags(m, mulFlags(signed, u >>> 16, u & 0xffff, 16));
    }
    return true;
  }

  if (b === 0) return false;
  const signed = mnem === 'IDIV';
  if (size === 8) {
    const ax = m.regs[AX];
    const dividend = signed ? toSigned16(ax) : ax;
    const divisor = signed ? toSigned8(b) : b;
    const q = Math.trunc(dividend / divisor);
    const r = dividend - q * divisor;
    if (signed ? q < -128 || q > 127 : q > 0xff) return false;
    setReg8(m, AL, q);
    setReg8(m, AH, r);
  } else {
    const u = ((m.regs[DX] << 16) | m.regs[AX]) >>> 0;
    const dividend = signed ? u | 0 : u;
    const divisor = signed ? toSigned16(b) : b;
    const q = Math.trunc(dividend / divisor);
    const r = dividend - q * divisor;
    if (signed ? q < -32768 || q > 32767 : q > 0xffff) return false;
    m.regs[AX] = q & 0xffff;
    m.regs[DX] = r & 0xffff;
  }
  return true;
}

export function execStringOp(m: Machine, mnem: string, segOverride: number | null): void {
  const size: Size = mnem.endsWith('B') ? 8 : 16;
  const delta = (m.flags.DF ? -1 : 1) * (size === 8 ? 1 : 2);
  const srcSeg = m.sregs[segOverride ?? DS];
  const es = m.sregs[ES];
  const rd = (seg: number, off: number) => (size === 8 ? readByte(m, seg, off) : readWord(m, seg, off));
  const wr = (seg: number, off: number, v: number) => (size === 8 ? writeByte(m, seg, off, v) : writeWord(m, seg, off, v));
  const acc = size === 8 ? getReg8(m, AL) : m.regs[AX];
  const base = mnem.slice(0, -1);
  switch (base) {
    case 'MOVS':
      wr(es, m.regs[DI], rd(srcSeg, m.regs[SI]));
      break;
    case 'CMPS': {
      const a = rd(srcSeg, m.regs[SI]);
      const b = rd(es, m.regs[DI]);
      setFlags(m, subFlags(a, b, a - b, size));
      break;
    }
    case 'STOS':
      wr(es, m.regs[DI], acc);
      break;
    case 'LODS': {
      const v = rd(srcSeg, m.regs[SI]);
      if (size === 8) setReg8(m, AL, v);
      else m.regs[AX] = v;
      break;
    }
    case 'SCAS': {
      const b = rd(es, m.regs[DI]);
      setFlags(m, subFlags(acc, b, acc - b, size));
      break;
    }
  }
  if (base === 'MOVS' || base === 'CMPS' || base === 'LODS') m.regs[SI] = (m.regs[SI] + delta) & 0xffff;
  if (base !== 'LODS') m.regs[DI] = (m.regs[DI] + delta) & 0xffff;
}

/** DAA, DAS, AAA, AAS, AAM, AAD. Devuelve false si AAM divide por cero (interrupción 0). */
export function execBcdAdjust(m: Machine, mnem: string, a?: Operand): boolean {
  switch (mnem) {
    case 'DAA':
    case 'DAS': {
      let al = getReg8(m, AL);
      const oldAl = al;
      const oldCf = m.flags.CF;
      const add = mnem === 'DAA';
      let af = false;
      let cf = false;
      if ((al & 0x0f) > 9 || m.flags.AF) {
        al = add ? al + 6 : al - 6;
        af = true;
      }
      if (oldAl > 0x99 || oldCf) {
        al = add ? al + 0x60 : al - 0x60;
        cf = true;
      }
      setReg8(m, AL, al);
      setFlags(m, { AF: af, CF: cf, ...resultFlags(al, 8) });
      return true;
    }
    case 'AAA':
    case 'AAS': {
      if ((getReg8(m, AL) & 0x0f) > 9 || m.flags.AF) {
        const add = mnem === 'AAA';
        m.regs[AX] = (m.regs[AX] + (add ? 0x106 : -0x106)) & 0xffff;
        setFlags(m, { AF: true, CF: true });
      } else {
        setFlags(m, { AF: false, CF: false });
      }
      setReg8(m, AL, getReg8(m, AL) & 0x0f);
      return true;
    }
    case 'AAM': {
      const base = readOperand(m, a!);
      if (base === 0) return false;
      const al = getReg8(m, AL);
      setReg8(m, AH, Math.floor(al / base));
      setReg8(m, AL, al % base);
      setFlags(m, resultFlags(getReg8(m, AL), 8));
      return true;
    }
    case 'AAD': {
      const al = (getReg8(m, AH) * readOperand(m, a!) + getReg8(m, AL)) & 0xff;
      m.regs[AX] = al;
      setFlags(m, resultFlags(al, 8));
      return true;
    }
    default:
      return true;
  }
}
