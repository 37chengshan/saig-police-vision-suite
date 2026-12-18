import { useEffect, useState, type RefObject } from 'react';

export type WidgetDensity = 'compact' | 'standard' | 'expanded';

export interface WidgetSizeState {
  width: number;
  height: number;
  density: WidgetDensity;
}

export function useWidgetResize(ref: RefObject<HTMLElement | null>): WidgetSizeState {
  const [size, setSize] = useState<WidgetSizeState>({
    width: 360,
    height: 200,
    density: 'standard',
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let rafId = 0;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(1, Math.round(el.clientWidth || rect.width));
      const h = Math.max(1, Math.round(el.clientHeight || rect.height));
      const density: WidgetDensity =
        w < 240 || h < 126 ? 'compact' : w > 540 && h > 230 ? 'expanded' : 'standard';
      setSize((prev) =>
        prev.width === w && prev.height === h && prev.density === density
          ? prev
          : { width: w, height: h, density }
      );
    };

    measure();
    const ro = new ResizeObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    });
    ro.observe(el);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [ref]);

  return size;
}
