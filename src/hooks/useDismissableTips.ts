import { useEffect } from 'react';
import type { RefObject } from 'react';

/** Elementos con popup (registros y banderas). */
const TIP_TARGET = '.reg, .flag';

/**
 * Escape oculta el popup abierto aunque el foco esté en la terminal (WCAG 1.4.13), hasta que el
 * cursor y el foco se van de ese registro o bandera.
 */
export function useDismissableTips(panel: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    function hide(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || !el) return;
      for (const target of el.querySelectorAll<HTMLElement>(TIP_TARGET)) {
        if (target.matches(':hover') || target === document.activeElement) target.dataset.tipHidden = '';
      }
    }
    function restore(event: Event) {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-tip-hidden]');
      const next = (event as FocusEvent | PointerEvent).relatedTarget as Node | null;
      if (!target || target.contains(next)) return;
      // Sigue oculto mientras quede el otro: el foco al irse el cursor, o el cursor al irse el foco
      const stays = event.type === 'pointerout' ? target === document.activeElement : target.matches(':hover');
      if (!stays) delete target.dataset.tipHidden;
    }
    document.addEventListener('keydown', hide);
    el.addEventListener('pointerout', restore);
    el.addEventListener('focusout', restore);
    return () => {
      document.removeEventListener('keydown', hide);
      el.removeEventListener('pointerout', restore);
      el.removeEventListener('focusout', restore);
    };
  }, [panel]);
}
