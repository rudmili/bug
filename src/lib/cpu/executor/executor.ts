import { toSigned8 } from '../../../utils/hex';
import { decode } from '../decoder';
import type { Instr, MemOperand } from '../decoder';
import { decFlags, incFlags, mask, subFlags } from '../flags';
import { readByte, readWord } from '../memory';
import { AH, AL, AX, BX, CS, CX, DS, DX, ES, SP, getReg8, setFlags, setReg8 } from '../state';
import type { Machine } from '../state';
import { STRING_OPS, execArith, execBcdAdjust, execMulDiv, execShift, execStringOp } from './alu';
import { effectiveOffset, farMem, flagsWord, opSize, pop, push, readOperand, setFlagsWord, writeOperand } from './operands';

export { effectiveOffset, pop, push } from './operands';

/**
 * Ejecución de una instrucción. No conoce DOS: ante una interrupción devuelve un aviso y quien
 * llama (commands) decide si la atiende DEBUG o si la despacha por la tabla con raiseInterrupt.
 */
export type StepResult =
  | { kind: 'ok' }
  /** INT n, INT 3, INTO con OF, o interrupción 0 por división. IP ya apunta a la siguiente instrucción. */
  | { kind: 'int'; n: number }
  /** FE 38 nnnn: un manejador pide el servicio nnnn del simulador (como en DOSBox). IP ya apunta a la siguiente. */
  | { kind: 'service'; id: number }
  | { kind: 'halt' }
  /** Opcode no definido: IP no se mueve. */
  | { kind: 'undefined'; byte: number };

const JCC: Record<string, (m: Machine) => boolean> = {
  JO: (m) => m.flags.OF,
  JNO: (m) => !m.flags.OF,
  JB: (m) => m.flags.CF,
  JNB: (m) => !m.flags.CF,
  JZ: (m) => m.flags.ZF,
  JNZ: (m) => !m.flags.ZF,
  JBE: (m) => m.flags.CF || m.flags.ZF,
  JA: (m) => !m.flags.CF && !m.flags.ZF,
  JS: (m) => m.flags.SF,
  JNS: (m) => !m.flags.SF,
  JPE: (m) => m.flags.PF,
  JPO: (m) => !m.flags.PF,
  JL: (m) => m.flags.SF !== m.flags.OF,
  JGE: (m) => m.flags.SF === m.flags.OF,
  JLE: (m) => m.flags.ZF || m.flags.SF !== m.flags.OF,
  JG: (m) => !m.flags.ZF && m.flags.SF === m.flags.OF,
};

/** Interrupción como en el 8086: apila FLAGS, CS e IP, apaga IF y TF, y salta al vector de 0000:n*4. */
export function raiseInterrupt(m: Machine, n: number): void {
  push(m, flagsWord(m));
  push(m, m.sregs[CS]);
  push(m, m.ip);
  setFlags(m, { IF: false, TF: false });
  m.ip = readWord(m, 0, n * 4);
  m.sregs[CS] = readWord(m, 0, n * 4 + 2);
}

/** IRET: vuelve de una interrupción. */
export function returnFromInterrupt(m: Machine): void {
  m.ip = pop(m);
  m.sregs[CS] = pop(m);
  setFlagsWord(m, pop(m));
}

/**
 * Ejecuta una instrucción ya decodificada. IP ya apunta a la siguiente.
 * `rep`: prefijo REPZ/REPNZ previo, para las instrucciones de cadena.
 */
function execute(m: Machine, instr: Instr, rep: string | null, segOverride: number | null): StepResult {
  const [a, b] = instr.operands;
  const mnem = instr.mnem;

  if (STRING_OPS.has(mnem)) {
    if (rep === null) {
      execStringOp(m, mnem, segOverride);
      return { kind: 'ok' };
    }
    const compares = mnem.startsWith('CMPS') || mnem.startsWith('SCAS');
    while (m.regs[CX] !== 0) {
      execStringOp(m, mnem, segOverride);
      m.regs[CX] = (m.regs[CX] - 1) & 0xffff;
      if (compares && (rep === 'REPZ' ? !m.flags.ZF : m.flags.ZF)) break;
    }
    return { kind: 'ok' };
  }

  if (mnem in JCC) {
    if (JCC[mnem](m)) m.ip = readOperand(m, a);
    return { kind: 'ok' };
  }

  switch (mnem) {
    case 'MOV':
      writeOperand(m, a, readOperand(m, b));
      break;
    case 'ADD': case 'ADC': case 'SUB': case 'SBB': case 'CMP':
    case 'AND': case 'OR': case 'XOR': case 'TEST':
      execArith(m, mnem, a, b);
      break;
    case 'INC':
    case 'DEC': {
      const size = opSize(a);
      const v = readOperand(m, a);
      setFlags(m, mnem === 'INC' ? incFlags(v, size) : decFlags(v, size));
      writeOperand(m, a, (v + (mnem === 'INC' ? 1 : -1)) & mask(size));
      break;
    }
    case 'NOT':
      writeOperand(m, a, ~readOperand(m, a) & mask(opSize(a)));
      break;
    case 'NEG': {
      const size = opSize(a);
      const v = readOperand(m, a);
      setFlags(m, subFlags(0, v, -v, size));
      writeOperand(m, a, -v & mask(size));
      break;
    }
    case 'ROL': case 'ROR': case 'RCL': case 'RCR': case 'SHL': case 'SHR': case 'SAR':
      execShift(m, mnem, a, b);
      break;
    case 'MUL': case 'IMUL': case 'DIV': case 'IDIV':
      if (!execMulDiv(m, mnem, a)) return { kind: 'int', n: 0 };
      break;
    case 'XCHG': {
      const va = readOperand(m, a);
      writeOperand(m, a, readOperand(m, b));
      writeOperand(m, b, va);
      break;
    }
    case 'LEA':
      writeOperand(m, a, effectiveOffset(m, b as MemOperand));
      break;
    case 'LDS':
    case 'LES': {
      const p = farMem(m, b);
      writeOperand(m, a, p.off);
      m.sregs[mnem === 'LDS' ? DS : ES] = p.seg;
      break;
    }
    case 'PUSH':
      // PUSH SP en el 8086 apila el valor ya decrementado
      if (a.kind === 'reg' && a.index === SP) push(m, (m.regs[SP] - 2) & 0xffff);
      else push(m, readOperand(m, a));
      break;
    case 'POP':
      writeOperand(m, a, pop(m));
      break;
    case 'PUSHF':
      push(m, flagsWord(m));
      break;
    case 'POPF':
      setFlagsWord(m, pop(m));
      break;
    case 'LAHF':
      setReg8(m, AH, flagsWord(m) & 0xff);
      break;
    case 'SAHF':
      setFlagsWord(m, (flagsWord(m) & 0xff00) | getReg8(m, AH));
      break;
    case 'CBW':
      m.regs[AX] = toSigned8(getReg8(m, AL)) & 0xffff;
      break;
    case 'CWD':
      m.regs[DX] = m.regs[AX] & 0x8000 ? 0xffff : 0;
      break;
    case 'XLAT':
      setReg8(m, AL, readByte(m, m.sregs[segOverride ?? DS], (m.regs[BX] + getReg8(m, AL)) & 0xffff));
      break;
    case 'JMP':
      if (a.kind === 'far') {
        m.sregs[CS] = a.seg;
        m.ip = a.off;
      } else {
        m.ip = readOperand(m, a);
      }
      break;
    case 'JMP FAR': {
      const p = farMem(m, a);
      m.sregs[CS] = p.seg;
      m.ip = p.off;
      break;
    }
    case 'CALL': {
      const target = a.kind === 'far' ? a.off : readOperand(m, a);
      if (a.kind === 'far') {
        push(m, m.sregs[CS]);
        m.sregs[CS] = a.seg;
      }
      push(m, m.ip);
      m.ip = target;
      break;
    }
    case 'CALL FAR': {
      const p = farMem(m, a);
      push(m, m.sregs[CS]);
      push(m, m.ip);
      m.sregs[CS] = p.seg;
      m.ip = p.off;
      break;
    }
    case 'RET':
      m.ip = pop(m);
      if (a) m.regs[SP] = (m.regs[SP] + readOperand(m, a)) & 0xffff;
      break;
    case 'RETF':
      m.ip = pop(m);
      m.sregs[CS] = pop(m);
      if (a) m.regs[SP] = (m.regs[SP] + readOperand(m, a)) & 0xffff;
      break;
    case 'IRET':
      returnFromInterrupt(m);
      break;
    case 'LOOP':
    case 'LOOPZ':
    case 'LOOPNZ': {
      m.regs[CX] = (m.regs[CX] - 1) & 0xffff;
      const extra = mnem === 'LOOPZ' ? m.flags.ZF : mnem === 'LOOPNZ' ? !m.flags.ZF : true;
      if (m.regs[CX] !== 0 && extra) m.ip = readOperand(m, a);
      break;
    }
    case 'JCXZ':
      if (m.regs[CX] === 0) m.ip = readOperand(m, a);
      break;
    case 'INT':
      return { kind: 'int', n: readOperand(m, a) };
    case 'INTO':
      if (m.flags.OF) return { kind: 'int', n: 4 };
      break;
    case 'IN':
      if (opSize(a) === 8) setReg8(m, AL, 0xff);
      else m.regs[AX] = 0xffff;
      break;
    case 'OUT':
      break;
    case 'HLT':
      return { kind: 'halt' };
    case 'CLC': m.flags.CF = false; break;
    case 'STC': m.flags.CF = true; break;
    case 'CMC': m.flags.CF = !m.flags.CF; break;
    case 'CLD': m.flags.DF = false; break;
    case 'STD': m.flags.DF = true; break;
    case 'CLI': m.flags.IF = false; break;
    case 'STI': m.flags.IF = true; break;
    case 'NOP':
    case 'WAIT':
      break;
    case 'DAA': case 'DAS': case 'AAA': case 'AAS': case 'AAM': case 'AAD':
      if (!execBcdAdjust(m, mnem, a)) return { kind: 'int', n: 0 };
      break;
    default:
      throw new Error(`Instrucción sin implementar: ${mnem}`);
  }
  return { kind: 'ok' };
}

/** Decodifica la instrucción en CS:IP, la ejecuta y deja IP en la siguiente. Los prefijos se ejecutan junto con su instrucción. */
export function step(m: Machine): StepResult {
  let segOverride: number | null = null;
  let rep: string | null = null;
  // Un máximo de prefijos evita un bucle infinito con memoria llena de prefijos
  for (let i = 0; i < 16; i++) {
    const instr = decode(m, m.sregs[CS], m.ip, segOverride);
    if (instr.undefined) {
      if (instr.bytes[0] === 0xfe && instr.bytes[1] === 0x38) {
        const id = readWord(m, m.sregs[CS], m.ip + 2);
        m.ip = (m.ip + 4) & 0xffff;
        return { kind: 'service', id };
      }
      return { kind: 'undefined', byte: instr.bytes[0] };
    }
    m.ip = (m.ip + instr.length) & 0xffff;
    if (instr.prefix === 'seg') segOverride = instr.sreg ?? null;
    else if (instr.prefix === 'rep') rep = instr.mnem;
    else if (instr.prefix !== 'lock') return execute(m, instr, rep, segOverride);
  }
  return { kind: 'ok' };
}
