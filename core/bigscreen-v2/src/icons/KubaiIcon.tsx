import React, { useId, useMemo, useState } from 'react';
import { KUBAI_LAYERED, KUBAI_LINE, type KubaiLayeredName, type KubaiLineName } from './kubaiData';

interface LayeredProps {
  name: KubaiLayeredName;
  size?: number;
  hovered?: boolean;
  className?: string;
}

export const KubaiLayeredIcon: React.FC<LayeredProps> = ({
  name,
  size = 24,
  hovered: controlledHover,
  className = '',
}) => {
  const rawId = useId();
  const uid = 'kl' + rawId.replace(/[^a-zA-Z0-9]/g, '');
  const [selfHover, setSelfHover] = useState(false);
  const isHover = controlledHover !== undefined ? controlledHover : selfHover;
  const entry = KUBAI_LAYERED[name];

  const html = useMemo(() => {
    const src = isHover ? entry.hover : entry.rest;
    return src.replace(/__K__/g, uid);
  }, [entry, isHover, uid]);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 -3 31 31"
      width={size}
      height={size}
      fill="none"
      overflow="visible"
      aria-hidden="true"
      className={`kubai-layered-icon ${isHover ? 'is-hovered' : ''} ${className}`}
      onMouseEnter={() => setSelfHover(true)}
      onMouseLeave={() => setSelfHover(false)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

interface LineProps {
  name: KubaiLineName;
  size?: number;
  className?: string;
}

export const KubaiLineIcon: React.FC<LineProps> = ({
  name,
  size = 15,
  className = '',
}) => {
  const html = KUBAI_LINE[name];
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={`kubai-line-icon ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};
