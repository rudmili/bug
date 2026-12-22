import { SERVICE_CRITICAL, SERVICE_CTRL_C, SERVICE_TERMINATE, readByte, readVector, writeWord } from '../cpu/memory';
import { AH, AL, BX, DL, DS, DX, ES, getReg8, setReg8 } from '../cpu/state';
import type { Machine } from '../cpu/state';
import { int1a, int21Clock } from './clockInt';
import type { Output } from './console';
import { ctrlC, int16, int21Keyboard } from './keyboardInt';

export { Output } from './console';
export { POLLS_BEFORE_WAIT } from './keyboardInt';

/**
 * Lo mínimo de DOS. Como en DOSBox, los vectores de DOS apuntan a manejadores en F000 que piden un
 * servicio con FE 38 nnnn: acá se resuelve cada servicio, de una vez, sin código de DOS de por medio.
 */

/** `wait`: no hay tecla; el manejador se repite cuando llegue una. */
export type ServiceResult = 'continue' | 'terminate' | 'wait';

export const TERMINATED = 'Program terminated normally';

/** Números de servicio de DOSBox: el manejador del servicio n está en F000:1000 + n * 20h. */
export const SERVICE_INT10 = 0x18;
export const SERVICE_INT16 = 0x0f;
export const SERVICE_INT1A = 0x12;
export const SERVICE_INT20 = 0x24;
export const SERVICE_INT21 = 0x25;

function terminate(out: Output): ServiceResult {
  out.writeLine(TERMINATED);
  return 'terminate';
}

/** División por cero mientras el vector 0 sigue siendo el de arranque: lo que hace DOS. */
export function divideOverflow(out: Output): ServiceResult {
  out.writeLine('Divide overflow');
  return terminate(out);
}

/**
 * INT 10h, el video del BIOS. Solo AH=0E, escribir un carácter como en una teletipo, que es lo que
 * tiene sentido en una terminal de texto; las demás (modos, cursor, colores, píxeles) no hacen nada.
 */
function int10(m: Machine, out: Output): ServiceResult {
  if (getReg8(m, AH) === 0x0e) out.writeChar(getReg8(m, AL));
  return 'continue';
}

function int21(m: Machine, out: Output): ServiceResult {
  const ah = getReg8(m, AH);
  const al = getReg8(m, AL);
  const handled = int21Keyboard(m, out, ah) ?? int21Clock(m, ah);
  if (handled !== null) return handled;
  switch (ah) {
    case 0x00:
    case 0x4c:
      return terminate(out);
    case 0x02: {
      // Como en DOSBox, AL queda con el carácter escrito (un tab, como el espacio en que se convierte)
      const dl = getReg8(m, DL);
      out.writeChar(dl);
      setReg8(m, AL, dl === 0x09 ? 0x20 : dl);
      return 'continue';
    }
    case 0x09:
      // Una cadena sin $ se corta al dar la vuelta al segmento
      for (let i = 0; i < 0x10000; i++) {
        const c = readByte(m, m.sregs[DS], m.regs[DX] + i);
        if (c === 0x24) break;
        out.writeChar(c);
      }
      // Como en DOSBox, AL queda con el último carácter leído: el $
      setReg8(m, AL, 0x24);
      return 'continue';
    case 0x25:
      // Instala DS:DX como manejador de la interrupción AL
      writeWord(m, 0, al * 4, m.regs[DX], 'system');
      writeWord(m, 0, al * 4 + 2, m.sregs[DS], 'system');
      return 'continue';
    case 0x35: {
      // Devuelve en ES:BX el manejador de la interrupción AL
      const { seg, off } = readVector(m, al);
      m.sregs[ES] = seg;
      m.regs[BX] = off;
      return 'continue';
    }
    default:
      return 'continue';
  }
}

/** Atiende el servicio que pidió un manejador. Los que no conoce no hacen nada, como el manejador vacío. */
export function runService(m: Machine, id: number, out: Output): ServiceResult {
  switch (id) {
    case SERVICE_INT10:
      return int10(m, out);
    case SERVICE_INT16:
      return int16(m);
    case SERVICE_INT1A:
      return int1a(m);
    case SERVICE_INT20:
    case SERVICE_TERMINATE:
      return terminate(out);
    case SERVICE_INT21:
      return int21(m, out);
    case SERVICE_CTRL_C:
      // Ctrl+C corta el programa y vuelve a DEBUG, sin "Program terminated normally"
      return ctrlC(out);
    case SERVICE_CRITICAL:
      // Error crítico de disco: "Fail"
      setReg8(m, AL, 3);
      return 'continue';
    default:
      return 'continue';
  }
}
