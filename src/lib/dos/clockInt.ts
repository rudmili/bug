import { AH, AL, AX, CH, CL, CX, DH, DL, DX, getReg8, setReg8 } from '../cpu/state';
import type { Machine } from '../cpu/state';
import { addDays, clockNow, isDateValid, readTicks, takeMidnight, ticksToTime, timeToTicks, weekday, writeTicks } from './clock';
import type { ServiceResult } from './dosServices';
import { CF_MASK, setReturnFlag } from './keyboardInt';

const bcd = (n: number) => (Math.floor(n / 10) << 4) | n % 10;

/** INT 1Ah, el reloj del BIOS: los ticks desde medianoche y el reloj de tiempo real (en BCD). */
export function int1a(m: Machine): ServiceResult {
  switch (getReg8(m, AH)) {
    case 0x00: {
      // CX:DX = ticks; AL = cuántas veces pasó la medianoche desde la última lectura, y la marca se borra
      const ticks = readTicks(m);
      setReg8(m, AL, takeMidnight(m));
      m.regs[CX] = ticks >>> 16;
      m.regs[DX] = ticks & 0xffff;
      return 'continue';
    }
    case 0x01:
      writeTicks(m, ((m.regs[CX] << 16) | m.regs[DX]) >>> 0);
      return 'continue';
    case 0x02: {
      // Hora: CH horas, CL minutos, DH segundos, DL=0 (sin horario de verano)
      const t = clockNow(m);
      m.regs[CX] = (bcd(t.hour) << 8) | bcd(t.minute);
      m.regs[DX] = bcd(t.second) << 8;
      setReturnFlag(m, CF_MASK, false);
      return 'continue';
    }
    case 0x04: {
      // Fecha: CH siglo, CL año, DH mes, DL día
      const t = clockNow(m);
      m.regs[CX] = (bcd(Math.floor(t.year / 100)) << 8) | bcd(t.year % 100);
      m.regs[DX] = (bcd(t.month) << 8) | bcd(t.day);
      setReturnFlag(m, CF_MASK, false);
      return 'continue';
    }
    default:
      return 'continue';
  }
}

/** Antes de dar la fecha o la hora, DOS lee los ticks con INT 1A: si pasó la medianoche, avanza su fecha. */
function dosTicks(m: Machine): { ticks: number; midnight: number } {
  const midnight = takeMidnight(m);
  if (midnight) addDays(m.clock, midnight);
  return { ticks: readTicks(m), midnight };
}

/** INT 21 AH=2A a 2D: la fecha y la hora de DOS, como en DOSBox. */
export function int21Clock(m: Machine, ah: number): ServiceResult | null {
  switch (ah) {
    case 0x2a: {
      // CX año, DH mes, DL día, AL día de la semana (0 = domingo)
      dosTicks(m);
      const { year, month, day } = m.clock;
      setReg8(m, AL, weekday(year, month, day));
      m.regs[CX] = year;
      m.regs[DX] = (month << 8) | day;
      return 'continue';
    }
    case 0x2b: {
      const year = m.regs[CX];
      const month = getReg8(m, DH);
      const day = getReg8(m, DL);
      if (!isDateValid(year, month, day)) {
        setReg8(m, AL, 0xff);
        return 'continue';
      }
      Object.assign(m.clock, { year, month, day });
      setReg8(m, AL, 0);
      return 'continue';
    }
    case 0x2c: {
      // CH horas, CL minutos, DH segundos, DL centésimas; AL queda con lo que devolvió INT 1A
      const { ticks, midnight } = dosTicks(m);
      const t = ticksToTime(ticks);
      m.regs[AX] = 0x2c00 | midnight;
      m.regs[CX] = (t.hour << 8) | t.minute;
      m.regs[DX] = (t.second << 8) | t.hundredths;
      return 'continue';
    }
    case 0x2d: {
      const hour = getReg8(m, CH);
      const minute = getReg8(m, CL);
      const second = getReg8(m, DH);
      const hundredths = getReg8(m, DL);
      if (hour > 23 || minute > 59 || second > 59 || hundredths > 99) {
        setReg8(m, AL, 0xff);
        return 'continue';
      }
      writeTicks(m, timeToTicks(hour, minute, second, hundredths));
      setReg8(m, AL, 0);
      return 'continue';
    }
    default:
      return null;
  }
}
