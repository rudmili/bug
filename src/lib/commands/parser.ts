import { parseHex } from '../../utils/hex';
import { SREG } from '../cpu/state';
import type { Machine } from '../cpu/state';

/** Análisis de argumentos de comandos DEBUG: direcciones, rangos, listas de bytes y errores con columna. */

export interface Address {
  seg: number;
  off: number;
}

export interface OutLine {
  kind: 'output' | 'error';
  text: string;
}

export interface Token {
  text: string;
  col: number;
}

export class CommandError extends Error {
  column: number;
  constructor(column: number) {
    super(`Error en la columna ${column}`);
    this.column = column;
  }
}

const LENGTH_PREFIX_RE = /^l/i;
const BYTE_WORD_RE = /^[^\s,'"]+/;

/** "^ Error" bajo la columna del problema, contando el prompt. */
export function errorLine(prompt: string, column: number): OutLine {
  return { kind: 'error', text: `${' '.repeat(prompt.length + column)}^ Error` };
}

/** Separa por espacios y comas; `=` va como token propio. */
export function tokenize(text: string, col: number): Token[] {
  const tokens: Token[] = [];
  const re = /=|[^\s,=]+/g;
  for (let match = re.exec(text); match; match = re.exec(text)) {
    tokens.push({ text: match[0], col: col + match.index });
  }
  return tokens;
}

export function hexValue(token: Token, max = 0xffff): number {
  const n = parseHex(token.text);
  if (n === null || n > max) throw new CommandError(token.col);
  return n;
}

/** Dirección con segmento opcional: "100", "cs:100", "073f:100". */
export function parseAddress(m: Machine, token: Token, defaultSeg: number): Address {
  const colon = token.text.indexOf(':');
  if (colon < 0) return { seg: m.sregs[defaultSeg], off: hexValue(token) };
  const segText = token.text.slice(0, colon).toUpperCase();
  const sreg = (SREG as readonly string[]).indexOf(segText);
  const seg = sreg >= 0 ? m.sregs[sreg] : hexValue({ text: segText, col: token.col });
  return { seg, off: hexValue({ text: token.text.slice(colon + 1), col: token.col + colon + 1 }) };
}

/** Dirección escrita fuera de un comando (el campo "ir a" de las ventanas de memoria), o null si no es válida. */
export function addressFromText(m: Machine, text: string, defaultSeg: number): Address | null {
  const trimmed = text.trim();
  if (trimmed === '' || /\s/.test(trimmed)) return null;
  try {
    return parseAddress(m, { text: trimmed, col: 0 }, defaultSeg);
  } catch (e) {
    if (e instanceof CommandError) return null;
    throw e;
  }
}

/** Rango al principio de los argumentos: "inicio fin" o "inicio L longitud". Devuelve el desplazamiento final incluido y cuántos tokens usó. */
export function leadingRange(m: Machine, tokens: Token[], defaultSeg: number, missingCol: number): { start: Address; end: number; used: number } {
  if (!tokens[0]) throw new CommandError(missingCol);
  const start = parseAddress(m, tokens[0], defaultSeg);
  const second = tokens[1];
  if (!second) throw new CommandError(tokens[0].col + tokens[0].text.length);
  if (LENGTH_PREFIX_RE.test(second.text)) {
    const rest = second.text.slice(1);
    const lengthToken = rest !== '' ? { text: rest, col: second.col + 1 } : tokens[2];
    if (!lengthToken) throw new CommandError(second.col + 1);
    const length = hexValue(lengthToken);
    if (length === 0 || start.off + length - 1 > 0xffff) throw new CommandError(lengthToken.col);
    return { start, end: start.off + length - 1, used: rest !== '' ? 2 : 3 };
  }
  const end = hexValue(second);
  if (end < start.off) throw new CommandError(second.col);
  return { start, end, used: 2 };
}

/** Rango de `u` y `d`: "inicio", "inicio fin" o "inicio L longitud". Devuelve el desplazamiento final incluido. */
export function parseRange(m: Machine, tokens: Token[], defaultSeg: number, defaultLength: number): { start: Address; end: number } {
  if (tokens.length === 1) {
    const start = parseAddress(m, tokens[0], defaultSeg);
    return { start, end: Math.min(start.off + defaultLength - 1, 0xffff) };
  }
  const { start, end, used } = leadingRange(m, tokens, defaultSeg, 0);
  if (tokens.length > used) throw new CommandError(tokens[used].col);
  return { start, end };
}

/** Bytes de una lista de `e`, `f` y `s`: hexadecimales y cadenas entre comillas, separados por espacios o comas. */
export function parseByteList(text: string, col: number): number[] {
  const bytes: number[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === ',') {
      i++;
    } else if (ch === '"' || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      if (end < 0) throw new CommandError(col + text.length);
      for (const c of text.slice(i + 1, end)) bytes.push(c.charCodeAt(0) & 0xff);
      i = end + 1;
    } else {
      const word = BYTE_WORD_RE.exec(text.slice(i))![0];
      bytes.push(hexValue({ text: word, col: col + i }, 0xff));
      i += word.length;
    }
  }
  return bytes;
}
