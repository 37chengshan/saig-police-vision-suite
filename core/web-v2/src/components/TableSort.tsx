import * as React from 'react';

export type SortDirection = 'none' | 'asc' | 'desc';

export interface SortState<K extends string = string> {
  key: K | null;
  dir: SortDirection;
}

export type SortPrimitive = number | string | boolean | null | undefined;

export function nextSortState<K extends string>(
  prev: SortState<K>,
  clickedKey: K,
): SortState<K> {
  if (prev.key !== clickedKey || prev.dir === 'none') {
    return { key: clickedKey, dir: 'asc' };
  }
  if (prev.dir === 'asc') {
    return { key: clickedKey, dir: 'desc' };
  }
  return { key: null, dir: 'none' };
}

function isEmptySortValue(v: SortPrimitive): boolean {
  return (
    v === null ||
    v === undefined ||
    v === '' ||
    (typeof v === 'number' && Number.isNaN(v))
  );
}

export function compareSortValues(a: SortPrimitive, b: SortPrimitive): number {
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return (a ? 1 : 0) - (b ? 1 : 0);
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  return String(a).localeCompare(String(b), 'zh-CN', {
    numeric: true,
    sensitivity: 'base',
  });
}

/**
 * Strict stable tri-state sorter:
 * - dir === 'none' returns exact original order
 * - empty values sink consistently to the end
 * - ties preserve original array index (a.idx - b.idx)
 */
export function stableSortRows<T, K extends string>(
  rows: readonly T[],
  state: SortState<K>,
  getters: Record<K, (row: T) => SortPrimitive>,
): T[] {
  if (!state.key || state.dir === 'none' || rows.length <= 1) {
    return [...rows];
  }
  const getter = getters[state.key];
  if (!getter) {
    return [...rows];
  }
  const factor = state.dir === 'asc' ? 1 : -1;
  return rows
    .map((item, idx) => ({ item, idx, val: getter(item) }))
    .sort((a, b) => {
      const aEmpty = isEmptySortValue(a.val);
      const bEmpty = isEmptySortValue(b.val);
      if (aEmpty && bEmpty) return a.idx - b.idx;
      if (aEmpty) return 1;
      if (bEmpty) return -1;
      const cmp = compareSortValues(a.val, b.val) * factor;
      return cmp !== 0 ? cmp : a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

export interface UseTableSortOptions {
  /** Called whenever sort state changes (e.g., reset paginated table back to page 1 before slicing) */
  onPageReset?: () => void;
}

export function useTableSort<T, K extends string>(
  rows: readonly T[],
  getters: Record<K, (row: T) => SortPrimitive>,
  options?: UseTableSortOptions,
) {
  const [sort, setSort] = React.useState<SortState<K>>({ key: null, dir: 'none' });
  const onPageResetRef = React.useRef(options?.onPageReset);
  onPageResetRef.current = options?.onPageReset;

  const toggleSort = React.useCallback((clickedKey: K) => {
    setSort((prev) => nextSortState(prev, clickedKey));
    onPageResetRef.current?.();
  }, []);

  const resetSort = React.useCallback(() => {
    setSort({ key: null, dir: 'none' });
    onPageResetRef.current?.();
  }, []);

  const sortedRows = stableSortRows(rows, sort, getters);

  const paginate = React.useCallback(
    (page: number, pageSize: number): T[] => {
      const safeSize = Math.max(1, pageSize);
      const safePage = Math.max(1, page);
      const start = (safePage - 1) * safeSize;
      return sortedRows.slice(start, start + safeSize);
    },
    [sortedRows],
  );

  return {
    sort,
    toggleSort,
    resetSort,
    sortedRows,
    paginate,
  };
}

function SortArrowIcon({ dir }: { dir: SortDirection }) {
  return (
    <svg
      className="v-sort-icon"
      viewBox="0 0 10 12"
      width="9"
      height="11"
      aria-hidden="true"
    >
      <path
        d="M 2.1 4.4 L 5 1.5 L 7.9 4.4"
        fill="none"
        stroke={dir === 'asc' ? '#006FA0' : 'currentColor'}
        strokeWidth={dir === 'asc' ? '1.75' : '1.4'}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={dir === 'asc' ? 1 : dir === 'desc' ? 0.22 : 0.42}
      />
      <path
        d="M 2.1 7.6 L 5 10.5 L 7.9 7.6"
        fill="none"
        stroke={dir === 'desc' ? '#006FA0' : 'currentColor'}
        strokeWidth={dir === 'desc' ? '1.75' : '1.4'}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={dir === 'desc' ? 1 : dir === 'asc' ? 0.22 : 0.42}
      />
    </svg>
  );
}

export interface SortableThProps<K extends string = string> {
  sortKey: K;
  sort: SortState<K>;
  onToggle: (key: K) => void;
  align?: 'left' | 'right' | 'center';
  style?: React.CSSProperties;
  className?: string;
  title?: string;
  children: React.ReactNode;
}

export function SortableTh<K extends string>({
  sortKey,
  sort,
  onToggle,
  align = 'left',
  style,
  className,
  title,
  children,
}: SortableThProps<K>) {
  const activeDir: SortDirection = sort.key === sortKey ? sort.dir : 'none';
  const ariaSort: React.AriaAttributes['aria-sort'] =
    activeDir === 'asc'
      ? 'ascending'
      : activeDir === 'desc'
        ? 'descending'
        : 'none';

  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      data-sort-key={sortKey}
      data-sort-dir={activeDir}
      tabIndex={0}
      title={title ?? '点击切换升序 ↑ / 降序 ↓ / 恢复默认'}
      className={`v-th-sortable${activeDir !== 'none' ? ' is-sorted' : ''}${align === 'right' ? ' is-right' : align === 'center' ? ' is-center' : ''}${className ? ` ${className}` : ''}`}
      style={style}
      onClick={() => onToggle(sortKey)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onToggle(sortKey);
        }
      }}
    >
      <span className="v-th-inner">
        <span>{children}</span>
        <SortArrowIcon dir={activeDir} />
      </span>
    </th>
  );
}
