import { toSigned8 } from '../../utils/hex';
import { readByte } from './memory';
import { OPCODES, isGroup } from './opcodes';
import type { OpEntry, PrefixKind } from './opcodes';
import { CS, DS, ES, SS } from './state';
import type { Machine } from './state';

/** Decodificador de instrucciones del 8086 a partir de bytes en memoria. */

export type Operand =
  | { kind: 'reg'; size: 8 | 16; index: number }
  | { kind: 'sreg'; index: number }
  /** `signed`: byte con extensión de signo (83 /x), DEBUG lo muestra como +03 o −01. */
  | { kind: 'imm'; size: 8 | 16; value: number; signed?: boolean }
  /** El 1 de los desplazamientos y el 3 de INT 3: se muestran sin relleno. */
  | { kind: 'const'; value: number }
  /** rm null: dirección directa. seg: registro de segmento efectivo. */
  | { kind: 'mem'; size: 8 | 16 | 32; rm: number | null; disp: number; dispSize: 0 | 8 | 16; seg: number }
  | { kind: 'rel'; target: number }
  | { kind: 'far'; seg: number; off: number };

export type MemOperand = Extract<Operand, { kind: 'mem' }>;

export interface Instr {
  mnem: string;
  operands: Operand[];
  /** Tamaño en bytes. */
  length: number;
  bytes: number[];
  prefix?: PrefixKind;
  /** Para prefijos de segmento. */
  sreg?: number;
  /** Opcode no definido en el 8086: se muestra como DB, o como ??? si es un campo vacío de un grupo. */
  undefined?: boolean;
}

function undefinedInstr(byte: number): Instr {
  return {
    mnem: 'DB',
    operands: [{ kind: 'imm', size: 8, value: byte }],
    length: 1,
    bytes: [byte],
    undefined: true,
  };
}

/**
 * Decodifica la instrucción en cs:ip.
 * `segOverride` lo usa executor cuando la instrucción viene después de un prefijo de segmento.
 */
export function decode(m: Machine, cs: number, ip: number, segOverride: number | null = null): Instr {
  let pos = ip;
  const bytes: number[] = [];
  const next = (): number => {
    const b = readByte(m, cs, pos);
    pos = (pos + 1) & 0xffff;
    bytes.push(b);
    return b;
  };
  const nextWord = (): number => {
    const lo = next();
    return lo | (next() << 8);
  };

  const opcode = next();
  let entry = OPCODES[opcode];
  if (entry === null) return undefinedInstr(opcode);

  let modrm: number | null = null;
  // Un grupo sin instrucción para ese campo reg: DEBUG muestra "???" con el operando (FE38 = ??? [BX+SI])
  let invalid = false;
  if (isGroup(entry)) {
    modrm = next();
    const sub: OpEntry | null = entry.group[(modrm >> 3) & 7];
    invalid = sub === null;
    entry = sub ?? { mnem: '???', ops: ['Eb'] };
  }
  if (entry.prefix) {
    return { mnem: entry.mnem, operands: [], length: 1, bytes, prefix: entry.prefix, sreg: entry.sreg };
  }

  const needsModrm = entry.ops.some((s) => s === 'Eb' || s === 'Ew' || s === 'Gb' || s === 'Gw' || s === 'Sw' || s === 'M' || s === 'Mp');
  if (needsModrm && modrm === null) modrm = next();

  const mod = modrm === null ? 0 : modrm >> 6;
  const reg = modrm === null ? 0 : (modrm >> 3) & 7;
  const rm = modrm === null ? 0 : modrm & 7;

  // El operando de memoria se lee una sola vez, en el orden de los bytes (desplazamiento antes que inmediato)
  let memOperand: MemOperand | null = null;
  const readRm = (size: 8 | 16 | 32): Operand => {
    if (mod === 3) return { kind: 'reg', size: size === 8 ? 8 : 16, index: rm };
    if (memOperand) return { ...memOperand, size };
    let disp = 0;
    let dispSize: 0 | 8 | 16 = 0;
    let base: number | null = rm;
    if (mod === 0 && rm === 6) {
      base = null;
      disp = nextWord();
      dispSize = 16;
    } else if (mod === 1) {
      disp = toSigned8(next()) & 0xffff;
      dispSize = 8;
    } else if (mod === 2) {
      disp = nextWord();
      dispSize = 16;
    }
    const usesBp = base === 2 || base === 3 || base === 6;
    memOperand = { kind: 'mem', size, rm: base, disp, dispSize, seg: segOverride ?? (usesBp ? SS : DS) };
    return memOperand;
  };

  const operands: Operand[] = [];
  for (const spec of entry.ops) {
    switch (spec) {
      case 'Eb': operands.push(readRm(8)); break;
      case 'Ew': operands.push(readRm(16)); break;
      case 'M':
      case 'Mp':
        if (mod === 3) return undefinedInstr(opcode);
        operands.push(readRm(spec === 'Mp' ? 32 : 16));
        break;
      case 'Gb': operands.push({ kind: 'reg', size: 8, index: reg }); break;
      case 'Gw': operands.push({ kind: 'reg', size: 16, index: reg }); break;
      case 'Sw': operands.push({ kind: 'sreg', index: reg & 3 }); break;
      case 'Zb': operands.push({ kind: 'reg', size: 8, index: opcode & 7 }); break;
      case 'Zw': operands.push({ kind: 'reg', size: 16, index: opcode & 7 }); break;
      case 'Ib': operands.push({ kind: 'imm', size: 8, value: next() }); break;
      case 'Iw': operands.push({ kind: 'imm', size: 16, value: nextWord() }); break;
      case 'Ibs': operands.push({ kind: 'imm', size: 16, value: toSigned8(next()) & 0xffff, signed: true }); break;
      case 'Jb': {
        const rel = toSigned8(next());
        operands.push({ kind: 'rel', target: (pos + rel) & 0xffff });
        break;
      }
      case 'Jw': {
        const rel = nextWord();
        operands.push({ kind: 'rel', target: (pos + rel) & 0xffff });
        break;
      }
      case 'Ap': {
        const off = nextWord();
        operands.push({ kind: 'far', seg: nextWord(), off });
        break;
      }
      case 'Ob':
      case 'Ow':
        operands.push({ kind: 'mem', size: spec === 'Ob' ? 8 : 16, rm: null, disp: nextWord(), dispSize: 16, seg: segOverride ?? DS });
        break;
      case 'AL': operands.push({ kind: 'reg', size: 8, index: 0 }); break;
      case 'CL': operands.push({ kind: 'reg', size: 8, index: 1 }); break;
      case 'AX': operands.push({ kind: 'reg', size: 16, index: 0 }); break;
      case 'DX': operands.push({ kind: 'reg', size: 16, index: 2 }); break;
      case '1': operands.push({ kind: 'const', value: 1 }); break;
      case '3': operands.push({ kind: 'const', value: 3 }); break;
      case 'ES': operands.push({ kind: 'sreg', index: ES }); break;
      case 'CS': operands.push({ kind: 'sreg', index: CS }); break;
      case 'SS': operands.push({ kind: 'sreg', index: SS }); break;
      case 'DS': operands.push({ kind: 'sreg', index: DS }); break;
    }
  }

  return invalid
    ? { mnem: entry.mnem, operands, length: bytes.length, bytes, undefined: true }
    : { mnem: entry.mnem, operands, length: bytes.length, bytes };
}
