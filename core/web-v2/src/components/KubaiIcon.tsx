// Genuine Kubai Layered Animated SVG Icon Renderer
// Imports real icon definitions and animation engine directly from local ~/.kubai-icons
import * as React from 'react';
import { renderInner } from '@kubai/packages/core/src/render.js';
import { animate, bindTrigger, badgeStyle, VARIANTS } from '@kubai/packages/core/src/runtime.js';

import layoutDashboard from '@kubai/icons/layout-dashboard.js';
import cctv from '@kubai/icons/cctv.js';
import layers from '@kubai/icons/layers.js';
import shieldCheck from '@kubai/icons/shield-check.js';
import tv from '@kubai/icons/tv.js';
import usersRound from '@kubai/icons/users-round.js';
import gauge from '@kubai/icons/gauge.js';
import heartPulse from '@kubai/icons/heart-pulse.js';
import flame from '@kubai/icons/flame.js';
import radar from '@kubai/icons/radar.js';
import siren from '@kubai/icons/siren.js';
import route from '@kubai/icons/route.js';
import pkg from '@kubai/icons/package.js';
import search from '@kubai/icons/search.js';
import circleCheck from '@kubai/icons/circle-check.js';
import circleAlert from '@kubai/icons/circle-alert.js';
import circlePlus from '@kubai/icons/circle-plus.js';
import sliders from '@kubai/icons/sliders.js';
import aperture from '@kubai/icons/aperture.js';
import rotateCw from '@kubai/icons/rotate-cw.js';
import list from '@kubai/icons/list.js';
import listView from '@kubai/icons/list-view.js';
import grid from '@kubai/icons/grid.js';
import map from '@kubai/icons/map.js';
import mapPin from '@kubai/icons/map-pin.js';
import download from '@kubai/icons/download.js';
import filter from '@kubai/icons/filter.js';
import eye from '@kubai/icons/eye.js';
import clock from '@kubai/icons/clock.js';
import play from '@kubai/icons/play.js';
import pause from '@kubai/icons/pause.js';
import video from '@kubai/icons/video.js';
import camera from '@kubai/icons/camera.js';
import expand from '@kubai/icons/expand.js';
import chevronDown from '@kubai/icons/chevron-down.js';
import chevronRight from '@kubai/icons/chevron-right.js';
import chevronsLeft from '@kubai/icons/chevrons-left.js';
import chevronsRight from '@kubai/icons/chevrons-right.js';
import arrowLeft from '@kubai/icons/arrow-left.js';
import arrowRight from '@kubai/icons/arrow-right.js';
import bellRing from '@kubai/icons/bell-ring.js';
import activity from '@kubai/icons/activity.js';
import clipboardCheck from '@kubai/icons/clipboard-check.js';
import sun from '@kubai/icons/sun.js';
import moon from '@kubai/icons/moon.js';

import type { KubaiIconKey } from '../types';

const RAW_ICONS: Record<KubaiIconKey, any> = {
  'layout-dashboard': layoutDashboard,
  cctv,
  layers,
  'shield-check': shieldCheck,
  tv,
  'users-round': usersRound,
  gauge,
  'heart-pulse': heartPulse,
  flame,
  radar,
  siren,
  route,
  package: pkg,
  search,
  'circle-check': circleCheck,
  'circle-alert': circleAlert,
  'circle-plus': circlePlus,
  sliders,
  aperture,
  'rotate-cw': rotateCw,
  list,
  'list-view': listView,
  grid,
  map,
  'map-pin': mapPin,
  download,
  filter,
  eye,
  clock,
  play,
  pause,
  video,
  camera,
  expand,
  'chevron-down': chevronDown,
  'chevron-right': chevronRight,
  'chevrons-left': chevronsLeft,
  'chevrons-right': chevronsRight,
  'arrow-left': arrowLeft,
  'arrow-right': arrowRight,
  'bell-ring': bellRing,
  activity,
  'clipboard-check': clipboardCheck,
  sun,
  moon,
};

const COMPILED_CACHE = new Map<string, { name: string; markup: string; target: any; draw: any; viewBox?: string; tone?: string; tap?: boolean }>();

function getCompiled(name: KubaiIconKey) {
  let cached = COMPILED_CACHE.get(name);
  if (cached) return cached;
  const def = RAW_ICONS[name] ?? RAW_ICONS.activity;
  const markup = renderInner(def, { k: '__K__', paint: 'css', names: true });
  cached = {
    name: def.name ?? name,
    markup,
    target: def.target,
    draw: def.draw,
    viewBox: def.viewBox,
    tone: def.tone,
    tap: def.tap,
  };
  COMPILED_CACHE.set(name, cached);
  return cached;
}

export interface KubaiIconProps extends Omit<React.SVGProps<SVGSVGElement>, 'name'> {
  name: KubaiIconKey;
  size?: number;
  color?: string;
  variant?: 'color' | 'soft';
  trigger?: 'hover' | 'parent' | 'none';
  hover?: boolean;
  title?: string;
}

const VIEWBOX = '0 -3 31 31';

export const KubaiIcon = React.forwardRef<SVGSVGElement, KubaiIconProps>(function KubaiIcon(
  {
    name,
    size = 18,
    color = '#499DEE',
    variant = 'color',
    trigger = 'parent',
    hover,
    title,
    className,
    style,
    ...rest
  },
  ref,
) {
  const rawId = React.useId();
  const uid = 'k' + rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const compiled = React.useMemo(() => getCompiled(name), [name]);
  const inner = React.useMemo(
    () => ({
      __html:
        (title ? `<title>${title.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title>` : '') +
        compiled.markup.replace(/__K__/g, uid),
    }),
    [compiled.markup, uid, title],
  );

  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const ctlRef = React.useRef<any>(null);

  React.useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const ctl = (animate as any)(svg, compiled, { state: {}, variant });
    ctlRef.current = ctl;
    if (hover !== undefined) ctl.hover(hover, true);

    let unbind: (() => void) | undefined;
    if (trigger !== 'none') {
      const host =
        trigger === 'parent'
          ? (svg.closest('[data-kubai-trigger]') || svg.parentElement || svg)
          : svg;
      unbind = bindTrigger(host, ctl, compiled);
    }
    return () => {
      unbind?.();
      ctl.destroy();
      ctlRef.current = null;
    };
  }, [compiled, inner, trigger, variant]);

  React.useEffect(() => {
    if (hover !== undefined) ctlRef.current?.hover(hover);
  }, [hover]);

  const setRef = (el: SVGSVGElement | null) => {
    svgRef.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as React.MutableRefObject<SVGSVGElement | null>).current = el;
  };

  return (
    <svg
      ref={setRef}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={compiled.viewBox || VIEWBOX}
      width={size}
      height={size}
      fill="none"
      overflow="visible"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      className={['kubai-icon', `kubai-icon-${compiled.name}`, className].filter(Boolean).join(' ')}
      style={{
        ...(VARIANTS?.[variant] ?? null),
        color,
        ...badgeStyle(compiled),
        flexShrink: 0,
        display: 'block',
        ...style,
      }}
      dangerouslySetInnerHTML={inner}
      {...rest}
    />
  );
});
