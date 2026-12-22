/**
 * La consola: lo que escribe el programa, como en la pantalla de DOS. 0D vuelve al principio de la
 * línea (lo que sigue pisa lo anterior), 0A baja una línea sin cambiar de columna, 08 retrocede una
 * columna, 09 avanza hasta la siguiente columna múltiplo de 8 y 07 (la campana) no se ve.
 */
export class Output {
  lines: string[] = [];
  private current = '';
  private col = 0;

  writeChar(code: number): void {
    switch (code) {
      case 0x07:
        return;
      case 0x08:
        if (this.col > 0) this.col--;
        return;
      case 0x09:
        do this.put(' ');
        while (this.col % 8 !== 0);
        return;
      case 0x0a:
        this.lines.push(this.current);
        this.current = '';
        return;
      case 0x0d:
        this.col = 0;
        return;
      default:
        this.put(String.fromCharCode(code));
    }
  }

  private put(ch: string): void {
    this.current = this.current.slice(0, this.col).padEnd(this.col) + ch + this.current.slice(this.col + 1);
    this.col++;
  }

  /** Línea completa propia de DEBUG: si el programa dejó texto a medias, empieza en una línea nueva. */
  writeLine(text: string): void {
    this.flush();
    this.lines.push(text);
  }

  /** Pasa a `lines` el texto pendiente sin salto de línea. */
  flush(): void {
    if (this.current !== '') {
      this.lines.push(this.current);
      this.current = '';
    }
    this.col = 0;
  }

  /** La línea a medias, para mostrarla mientras el programa espera una tecla ("Nombre: "). */
  get partial(): string {
    return this.current;
  }
}
