import { defineIcon, f, at, bump, clamp01, scaleAt } from '../packages/core/src/kit.js';
import { DISC, back, MARK, tick } from './_interface.js';
import { retrace, dashOff } from './_security-time-health.js';

export default defineIcon({
  name: 'circle-check',
  zh: '完成',
  category: 'interface',
  tags: ['done', 'success', 'complete', 'ok', 'confirm', '成功'],
  // A round done mark; on hover the disc presses in a little and its tick is written again.
  svg: (u) => `<g data-n="d">${back(u, DISC)}</g><path data-n="m" d="${tick()}" pathLength="10" stroke-dasharray="10 10" ${MARK}/>`,
  target: (h) => ({ o: h ? 1 : 0 }),
  draw(p, E) {
    const o = clamp01(p.o);
    at(E.d, { transform: scaleAt(f(1 - 0.06 * bump(o)), 15.5, 12.5) });
    at(E.m, { 'stroke-dashoffset': dashOff(retrace(o)) });
  }
});
