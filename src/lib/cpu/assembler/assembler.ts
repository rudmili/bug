import { IMPLICIT_WORD_OPS, SHIFT_OPS } from '../opcodes';
import { CANDIDATES, encode, matches } from './encoder';
import { AsmError, assembleData, parseOperand, splitOperands } from './operands';

/**
 * Ensamblador con la sintaxis de DEBUG: números hexadecimales sin prefijo ni sufijo,
 * sin etiquetas, destinos de salto como dirección absoluta.
 *
 * Usa las mismas tablas que decoder.ts. Entre las codificaciones posibles elige la más corta
 * y, a igual tamaño, la primera de la tabla: así coincide con las que elige DEBUG.
 */

export type AssembleResult = { ok: true; bytes: number[] } | { ok: false; column: number };

const WORD_RE = /^[a-z]+:?/i;

const ALIASES: Record<string, string> = {
  JE: 'JZ', JNE: 'JNZ', JC: 'JB', JNAE: 'JB', JNC: 'JNB', JAE: 'JNB', JNA: 'JBE', JNBE: 'JA',
  JP: 'JPE', JNP: 'JPO', JNGE: 'JL', JNL: 'JGE', JNG: 'JLE', JNLE: 'JG',
  LOOPE: 'LOOPZ', LOOPNE: 'LOOPNZ', SAL: 'SHL', RETN: 'RET',
};

const PREFIXES: Record<string, number> = {
  LOCK: 0xf0, REP: 0xf3, REPE: 0xf3, REPZ: 0xf3, REPNE: 0xf2, REPNZ: 0xf2,
  'ES:': 0x26, 'CS:': 0x2e, 'SS:': 0x36, 'DS:': 0x3e,
};

const KNOWN = new Set([...CANDIDATES.map((c) => c.entry.mnem.split(' ')[0]), ...Object.keys(ALIASES), 'DB', 'DW']);

function assembleInstruction(mnemText: string, mnemCol: number, rest: string, restCol: number, addr: number): number[] {
  let mnem = mnemText.toUpperCase();
  mnem = ALIASES[mnem] ?? mnem;
  if (!KNOWN.has(mnem)) throw new AsmError(mnemCol);

  if (mnem === 'DB' || mnem === 'DW') return assembleData(rest, restCol, mnem === 'DW');

  const parts = rest.trim() === '' ? [] : splitOperands(rest, restCol);
  const parsed = parts.map((p) => parseOperand(p.text, p.col));
  let ops = parsed.map((p) => p.op);
  // AAM y AAD sin operando trabajan en base 10, como en DEBUG: D4 0A y D5 0A
  if ((mnem === 'AAM' || mnem === 'AAD') && ops.length === 0) ops = [{ k: 'imm', value: 0x0a, col: restCol }];
  const distance = parsed.find((p) => p.distance)?.distance ?? null;

  const mems = ops.filter((o) => o.k === 'mem');
  if (mems.length > 1) throw new AsmError(mems[1].col);

  // XCHG es conmutativa: XCHG BX,AX usa la forma corta igual que XCHG AX,BX
  if (mnem === 'XCHG' && ops.length === 2 && ops[1].k === 'reg' && ops[1].size === 16 && ops[1].index === 0) {
    ops = [ops[1], ops[0]];
    // XCHG AX,AX es el mismo byte que NOP
    if (ops[1].k === 'reg' && ops[1].size === 16 && ops[1].index === 0) return [0x90];
  }

  const far = mems.some((m) => m.k === 'mem' && m.far);
  const fullMnem = far && (mnem === 'CALL' || mnem === 'JMP') ? `${mnem} FAR` : mnem;
  // Un operando de memoria sin tamaño necesita un registro que lo fije
  const sized =
    IMPLICIT_WORD_OPS.has(mnem) ||
    ops.some((o) => o.k === 'sreg' || (o.k === 'reg' && !SHIFT_OPS.has(mnem)));

  let best: number[] | null = null;
  for (const c of CANDIDATES) {
    if (c.entry.mnem !== fullMnem || c.entry.ops.length !== ops.length) continue;
    if (!c.entry.ops.every((spec, i) => matches(spec, ops[i], sized))) continue;
    if (distance === 'short' && c.entry.ops.includes('Jw')) continue;
    if (distance === 'near' && c.entry.ops.includes('Jb')) continue;
    const segPrefix = mems.find((m) => m.k === 'mem' && m.seg !== null);
    const prefix = segPrefix && segPrefix.k === 'mem' && segPrefix.seg !== null ? [0x26 + segPrefix.seg * 8] : [];
    const bytes = encode(c, ops, (addr + prefix.length) & 0xffff);
    if (bytes === null) continue;
    const full = [...prefix, ...bytes];
    if (best === null || full.length < best.length) best = full;
  }
  if (best === null) {
    const last = ops[ops.length - 1];
    throw new AsmError(last ? last.col : mnemCol + mnemText.length);
  }
  return best;
}

/** Ensambla una línea en la dirección `addr` (desplazamiento dentro de CS). */
export function assemble(text: string, addr: number): AssembleResult {
  try {
    const bytes: number[] = [];
    let col = 0;
    let rest = text;
    for (;;) {
      const lead = rest.length - rest.trimStart().length;
      col += lead;
      rest = rest.slice(lead);
      const word = WORD_RE.exec(rest);
      if (!word) throw new AsmError(col);
      const upper = word[0].toUpperCase();
      const after = rest.slice(word[0].length);
      if (upper in PREFIXES && (upper.endsWith(':') || after.trim() !== '' || upper === 'LOCK' || upper.startsWith('REP'))) {
        bytes.push(PREFIXES[upper]);
        col += word[0].length;
        rest = after;
        if (rest.trim() === '') return { ok: true, bytes };
        continue;
      }
      if (upper.endsWith(':')) throw new AsmError(col);
      bytes.push(...assembleInstruction(word[0], col, after, col + word[0].length, (addr + bytes.length) & 0xffff));
      return { ok: true, bytes };
    }
  } catch (e) {
    if (e instanceof AsmError) return { ok: false, column: e.column };
    throw e;
  }
}
