import { REG16, REG8, SREG } from '../state';

/** Error de ensamblado con la columna (0 = primer carácter de la línea) donde se detectó. */
export class AsmError extends Error {
  column: number;
  constructor(column: number) {
    super(`Error en la columna ${column}`);
    this.column = column;
  }
}

export type ParsedOperand =
  | { k: 'reg'; size: 8 | 16; index: number; col: number }
  | { k: 'sreg'; index: number; col: number }
  | { k: 'imm'; value: number; col: number }
  | { k: 'far'; seg: number; off: number; col: number }
  | { k: 'mem'; size: 8 | 16 | null; far: boolean; rm: number | null; disp: number; seg: number | null; col: number };

export type Distance = 'short' | 'near' | null;

const HEX_RE = /^[0-9a-f]+$/i;
const KEYWORD_RE = /^(byte|word|dword|far|near|short)\b\s*(ptr\b)?/i;
const SEG_OVERRIDE_RE = /^(es|cs|ss|ds)\s*:/i;
const SEG_HEX_RE = /^(es|cs|ss|ds)\s*:\s*[0-9a-f]+$/i;
const FAR_PTR_RE = /^([0-9a-f]+)\s*:\s*([0-9a-f]+)$/i;
const IMM_RE = /^([+-]?)\s*([0-9a-z]+)$/i;
const DATA_WORD_RE = /^[0-9a-z]+/i;

const RM_MAP: Record<string, number> = {
  'BX+SI': 0, 'BX+DI': 1, 'BP+SI': 2, 'BP+DI': 3, SI: 4, DI: 5, BP: 6, BX: 7,
};

export function parseNumber(text: string, col: number): number {
  if (!HEX_RE.test(text)) throw new AsmError(col);
  const value = parseInt(text, 16);
  if (value > 0xffff) throw new AsmError(col);
  return value;
}

function registerOf(word: string, col: number): ParsedOperand | null {
  const upper = word.toUpperCase();
  const r8 = (REG8 as readonly string[]).indexOf(upper);
  if (r8 >= 0) return { k: 'reg', size: 8, index: r8, col };
  const r16 = (REG16 as readonly string[]).indexOf(upper);
  if (r16 >= 0) return { k: 'reg', size: 16, index: r16, col };
  const s = (SREG as readonly string[]).indexOf(upper);
  if (s >= 0) return { k: 'sreg', index: s, col };
  return null;
}

/** Contenido de los corchetes: registros base e índice y desplazamiento. */
function parseMemory(inner: string, col: number): { rm: number | null; disp: number } {
  let base: 'BX' | 'BP' | null = null;
  let index: 'SI' | 'DI' | null = null;
  let disp = 0;
  const term = /\s*([+-]?)\s*([0-9a-z]+)\s*/giy;
  let pos = 0;
  while (pos < inner.length) {
    term.lastIndex = pos;
    const match = term.exec(inner);
    if (!match || (pos > 0 && match[1] === '')) throw new AsmError(col + pos);
    const word = match[2].toUpperCase();
    const wordCol = col + match.index + match[0].indexOf(match[2]);
    if (registerOf(word, wordCol)) {
      if (match[1] === '-') throw new AsmError(wordCol);
      if ((word === 'BX' || word === 'BP') && base === null) base = word;
      else if ((word === 'SI' || word === 'DI') && index === null) index = word;
      else throw new AsmError(wordCol);
    } else {
      const n = parseNumber(match[2], wordCol);
      disp += match[1] === '-' ? -n : n;
    }
    pos = term.lastIndex;
  }
  const key = [base, index].filter(Boolean).join('+');
  return { rm: key === '' ? null : RM_MAP[key], disp: disp & 0xffff };
}

export function parseOperand(raw: string, rawCol: number): { op: ParsedOperand; distance: Distance } {
  let text = raw.trimEnd();
  let c = rawCol;
  const skip = (n: number) => {
    const rest = text.slice(n);
    c += n + (rest.length - rest.trimStart().length);
    text = rest.trimStart();
  };
  skip(0);
  const col = c;

  let size: 8 | 16 | null = null;
  let far = false;
  let distance: Distance = null;
  for (;;) {
    const kw = KEYWORD_RE.exec(text);
    if (!kw) break;
    const word = kw[1].toLowerCase();
    if (word === 'byte') size = 8;
    else if (word === 'word') size = 16;
    else if (word === 'far' || word === 'dword') far = true;
    else distance = word as Distance;
    skip(kw[0].length);
  }

  let seg: number | null = null;
  const override = SEG_OVERRIDE_RE.exec(text);
  if (override && !SEG_HEX_RE.test(text)) {
    seg = SREG.indexOf(override[1].toUpperCase() as (typeof SREG)[number]);
    skip(override[0].length);
  }

  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close < 0) throw new AsmError(c + text.length);
    if (text.slice(close + 1).trim() !== '') throw new AsmError(c + close + 1);
    const { rm, disp } = parseMemory(text.slice(1, close), c + 1);
    return { op: { k: 'mem', size, far, rm, disp, seg, col }, distance };
  }
  if (seg !== null || size !== null) throw new AsmError(c);

  const reg = registerOf(text, c);
  if (reg) return { op: reg, distance };

  const farPtr = FAR_PTR_RE.exec(text);
  if (farPtr) {
    return { op: { k: 'far', seg: parseNumber(farPtr[1], c), off: parseNumber(farPtr[2], c), col }, distance };
  }

  const imm = IMM_RE.exec(text);
  if (!imm) throw new AsmError(c);
  const n = parseNumber(imm[2], c + text.indexOf(imm[2]));
  return { op: { k: 'imm', value: imm[1] === '-' ? -n : n, col }, distance };
}

/** Divide por comas fuera de comillas, conservando la columna de cada parte. */
export function splitOperands(text: string, col: number): { text: string; col: number }[] {
  const parts: { text: string; col: number }[] = [];
  let start = 0;
  let quote: string | null = null;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',' || i === text.length) {
      parts.push({ text: text.slice(start, i), col: col + start });
      start = i + 1;
    }
  }
  return parts;
}

/** Ensambla directivas DB y DW. */
export function assembleData(text: string, col: number, word: boolean): number[] {
  const bytes: number[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === ',') {
      i++;
    } else if (ch === '"' || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      if (end < 0) throw new AsmError(col + text.length);
      for (const c of text.slice(i + 1, end)) bytes.push(c.charCodeAt(0) & 0xff);
      i = end + 1;
    } else {
      const m = DATA_WORD_RE.exec(text.slice(i));
      if (!m) throw new AsmError(col + i);
      const n = parseNumber(m[0], col + i);
      if (word) bytes.push(n & 0xff, n >> 8);
      else if (n > 0xff) throw new AsmError(col + i);
      else bytes.push(n);
      i += m[0].length;
    }
  }
  if (bytes.length === 0) throw new AsmError(col + text.length);
  return bytes;
}
