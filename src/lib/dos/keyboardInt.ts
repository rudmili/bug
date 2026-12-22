import { readByte, readWord, writeByte, writeWord } from '../cpu/memory';
import { AH, AL, AX, CX, DL, DS, DX, SP, SS, getReg8, setReg8 } from '../cpu/state';
import type { Key, Machine } from '../cpu/state';
import type { Output } from './console';
import type { ServiceResult } from './dosServices';

/** Consultas seguidas sin tecla tras las que la ejecución se pausa a esperar una (ver Keyboard.emptyPolls). */
export const POLLS_BEFORE_WAIT = 100;

export const CF_MASK = 0x0001;
const ZF_MASK = 0x0040;
const FLUSH_FUNCTIONS = new Set([0x01, 0x06, 0x07, 0x08, 0x0a]);

/** Ctrl+C en una lectura de DOS: "^C", salto de línea, y DEBUG recupera el control. */
export function ctrlC(out: Output): ServiceResult {
  for (const c of '^C\r\n') out.writeChar(c.charCodeAt(0));
  out.flush();
  return 'terminate';
}

/**
 * Una bandera al volver de la interrupción. El manejador termina con IRET, que recupera FLAGS de la pila:
 * hay que cambiarla ahí (FLAGS quedó en SS:SP+4, debajo de IP y CS), como hace DOSBox.
 */
export function setReturnFlag(m: Machine, mask: number, on: boolean): void {
  const at = (m.regs[SP] + 4) & 0xffff;
  const flags = readWord(m, m.sregs[SS], at);
  writeWord(m, m.sregs[SS], at, on ? flags | mask : flags & ~mask, 'system');
}

const setReturnZF = (m: Machine, zf: boolean) => setReturnFlag(m, ZF_MASK, zf);

/** Una consulta sin tecla. Devuelve true si ya fueron demasiadas y hay que pausar a esperar. */
function emptyPoll(m: Machine): boolean {
  const kb = m.keyboard;
  if (kb.keys.length > 0 || kb.pendingScan !== null) {
    kb.emptyPolls = 0;
    return false;
  }
  kb.emptyPolls++;
  return kb.emptyPolls >= POLLS_BEFORE_WAIT;
}

/** Saca la próxima tecla del buffer del BIOS, o null si no hay. */
function takeKey(m: Machine): Key | null {
  const key = m.keyboard.keys.shift() ?? null;
  if (key) m.keyboard.emptyPolls = 0;
  return key;
}

/** Lectura de un carácter de DOS: una tecla extendida llega en dos lecturas, 00 y después su código. */
function takeChar(m: Machine): number | null {
  const kb = m.keyboard;
  if (kb.pendingScan !== null) {
    const scan = kb.pendingScan;
    kb.pendingScan = null;
    return scan;
  }
  const key = takeKey(m);
  if (!key) return null;
  if (key.ascii === 0) kb.pendingScan = key.scan;
  return key.ascii;
}

/** INT 21 AH=01, 07 y 08: espera un carácter. 01 lo muestra; 01 y 08 cortan el programa con Ctrl+C. */
function readChar(m: Machine, out: Output, echo: boolean, ctrlCBreaks: boolean): ServiceResult {
  const c = takeChar(m);
  if (c === null) return 'wait';
  if (c === 0x03 && ctrlCBreaks) return ctrlC(out);
  if (echo) out.writeChar(c);
  setReg8(m, AL, c);
  return 'continue';
}

/**
 * INT 21 AH=0A: lee una línea al buffer de DS:DX ([DX] = máximo, [DX+1] = cantidad leída, desde DX+2
 * los caracteres y un 0D). Se escribe de a una tecla con eco: Backspace borra, Enter termina y lo que
 * no entra se ignora, como en DOS.
 */
function readLine(m: Machine, out: Output): ServiceResult {
  const kb = m.keyboard;
  const seg = m.sregs[DS];
  const buffer = m.regs[DX];
  const max = readByte(m, seg, buffer);
  if (max === 0) return 'continue';
  kb.lineLength ??= 0;
  for (;;) {
    const c = takeChar(m);
    if (c === null) return 'wait';
    if (c === 0x03) {
      kb.lineLength = null;
      return ctrlC(out);
    }
    if (c === 0x0d) {
      writeByte(m, seg, buffer + 2 + kb.lineLength, 0x0d, 'system');
      writeByte(m, seg, buffer + 1, kb.lineLength, 'system');
      out.writeChar(0x0d);
      kb.lineLength = null;
      return 'continue';
    }
    if (c === 0x08) {
      if (kb.lineLength > 0) {
        kb.lineLength--;
        for (const e of [0x08, 0x20, 0x08]) out.writeChar(e);
      }
      continue;
    }
    // Las teclas extendidas no escriben nada (DOS las usa para editar con la plantilla)
    if (c === 0x00) {
      kb.pendingScan = null;
      continue;
    }
    if (kb.lineLength < max - 1) {
      writeByte(m, seg, buffer + 2 + kb.lineLength, c, 'system');
      kb.lineLength++;
      out.writeChar(c);
    }
  }
}

export function int21Keyboard(m: Machine, out: Output, ah: number): ServiceResult | null {
  const kb = m.keyboard;
  switch (ah) {
    case 0x01:
      return readChar(m, out, true, true);
    case 0x07:
      return readChar(m, out, false, false);
    case 0x08:
      return readChar(m, out, false, true);
    case 0x0a:
      return readLine(m, out);
    case 0x06: {
      // DL=FF lee sin esperar (ZF=1 si no hay tecla); con otro DL escribe ese carácter
      const dl = getReg8(m, DL);
      if (dl !== 0xff) {
        out.writeChar(dl);
        setReg8(m, AL, dl);
        return 'continue';
      }
      if (emptyPoll(m)) return 'wait';
      const c = takeChar(m);
      setReg8(m, AL, c ?? 0);
      setReturnZF(m, c === null);
      return 'continue';
    }
    case 0x0b:
      if (emptyPoll(m)) return 'wait';
      setReg8(m, AL, kb.keys.length > 0 || kb.pendingScan !== null ? 0xff : 0x00);
      return 'continue';
    case 0x0c: {
      // Vacía el buffer y llama a la función de AL. Si espera una tecla, al reanudar no lo vuelve a vaciar
      if (!kb.flushed) {
        kb.keys = [];
        kb.pendingScan = null;
        kb.flushed = true;
      }
      const al = getReg8(m, AL);
      // Con otra función solo vacía, y DOSBox deja AL=00
      if (!FLUSH_FUNCTIONS.has(al)) {
        kb.flushed = false;
        setReg8(m, AL, 0);
        return 'continue';
      }
      const result = int21Keyboard(m, out, al)!;
      if (result !== 'wait') kb.flushed = false;
      return result;
    }
    default:
      return null;
  }
}

/** INT 16h, el teclado del BIOS: AX = código de tecla y ASCII. */
export function int16(m: Machine): ServiceResult {
  const ah = getReg8(m, AH);
  const kb = m.keyboard;
  const word = (key: Key) => (key.scan << 8) | key.ascii;
  switch (ah) {
    case 0x00:
    case 0x10: {
      const key = takeKey(m);
      if (!key) return 'wait';
      m.regs[AX] = word(key);
      return 'continue';
    }
    case 0x01:
    case 0x11: {
      // Mira sin sacar: ZF=1 si no hay tecla
      if (emptyPoll(m)) return 'wait';
      const key = kb.keys[0];
      if (key) m.regs[AX] = word(key);
      setReturnZF(m, !key);
      return 'continue';
    }
    case 0x02:
    case 0x12:
      // Ninguna tecla de cambio (Shift, Ctrl, Alt) apretada
      setReg8(m, AL, 0);
      if (ah === 0x12) setReg8(m, AH, 0);
      return 'continue';
    case 0x05:
      // Mete CX en el buffer como si se hubiera pulsado
      kb.keys.push({ ascii: m.regs[CX] & 0xff, scan: m.regs[CX] >> 8 });
      setReg8(m, AL, 0);
      return 'continue';
    default:
      return 'continue';
  }
}
