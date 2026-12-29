import { memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CalibrationMap } from '../domain';
import {
  formatClipboardBlock,
  formatValue,
  inRange,
  parseClipboardBlock,
  rangeCount,
  type Cell,
  type TableOperation,
} from '../editor/tableOps';
import {
  moveSelection,
  selectAll,
  selectionRange,
  type GridSize,
  type Selection,
} from '../editor/selection';
import { deltaColor, heatColor, heatText, normalizer } from './palette';

interface Props {
  map: CalibrationMap;
  baseline?: CalibrationMap;
  changed: boolean[][] | null;
  selection: Selection;
  onSelectionChange: (selection: Selection) => void;
  onApply: (operation: TableOperation, label: string) => void;
  onError: (message: string) => void;
  onCopied: (cells: number) => void;
  decimals: number;
  step: number;
  showDelta: boolean;
  /** Baseline is another project file rather than the loaded project. */
  comparing?: boolean;
  trace?: Cell | null;
}

interface Editing {
  initial: string;
  selectAll: boolean;
}

const NUMBER_START = /^[0-9.,]$/;

function parseEntry(text: string): number {
  const trimmed = text.trim();
  // Accept a decimal comma when it is the only separator, as typed on many keyboards.
  const normalized = /^[-+]?\d*,\d+$/.test(trimmed) ? trimmed.replace(',', '.') : trimmed;
  return normalized === '' ? NaN : Number(normalized);
}

function signed(value: number, decimals: number) {
  const text = formatValue(Math.abs(value), decimals);
  return value > 0 ? `+${text}` : value < 0 ? `−${text}` : text;
}

/** Spreadsheet-style editor for one calibration table. All edits go through `onApply`. */
function TableEditor({
  map,
  baseline,
  changed,
  selection,
  onSelectionChange,
  onApply,
  onError,
  onCopied,
  decimals,
  step,
  showDelta,
  comparing = false,
  trace,
}: Props) {
  const grid = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const size: GridSize = { rows: map.values.length, cols: map.xAxis.values.length };
  const range = selectionRange(selection);
  const { focus } = selection;
  const heat = useMemo(() => normalizer(map.values), [map.values]);
  const comparable = !!changed && !!baseline;
  const maxDelta = useMemo(() => {
    if (!comparable) return 0;
    let max = 0;
    map.values.forEach((row, r) =>
      row.forEach((value, c) => {
        max = Math.max(max, Math.abs(value - baseline!.values[r][c]));
      }),
    );
    return max;
  }, [comparable, map.values, baseline]);
  const axisDecimals = (values: number[]) =>
    Math.min(3, Math.max(0, ...values.map((v) => (String(v).split('.')[1] ?? '').length)));
  const xDecimals = axisDecimals(map.xAxis.values);
  const yDecimals = axisDecimals(map.yAxis.values);
  const idPrefix = useId();
  const cellId = (row: number, col: number) => `${idPrefix}c${row}-${col}`;

  // Keep a stable reference to the latest props for document-level clipboard listeners.
  const latest = useRef({ map, range, onApply, onError, onCopied });
  latest.current = { map, range, onApply, onError, onCopied };

  useEffect(() => setEditing(null), [map.id]);

  useEffect(() => {
    // Scroll just the grid. scrollIntoView can move the entire page when a
    // narrow window stacks the editor, surface and inspector vertically.
    const pane = grid.current;
    const cell = document.getElementById(cellId(focus.row, focus.col));
    if (!pane || !cell) return;
    const reveal = () => {
      const box = pane.getBoundingClientRect();
      const selected = cell.getBoundingClientRect();
      const corner = pane.querySelector('th.corner')?.getBoundingClientRect();
      const top = box.top + (corner?.height ?? 0);
      const left = box.left + (corner?.width ?? 0);
      const bottom = box.top + pane.clientHeight;
      const right = box.left + pane.clientWidth;
      if (selected.top < top) pane.scrollTop -= Math.ceil(top - selected.top);
      else if (selected.bottom > bottom) pane.scrollTop += Math.ceil(selected.bottom - bottom);
      if (selected.left < left) pane.scrollLeft -= Math.ceil(left - selected.left);
      else if (selected.right > right) pane.scrollLeft += Math.ceil(selected.right - right);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [focus.row, focus.col, map.id, idPrefix]);

  useEffect(() => {
    const active = () => !!grid.current && document.activeElement === grid.current;
    const copy = (event: ClipboardEvent) => {
      if (!active() || !event.clipboardData) return;
      const { map, range, onCopied } = latest.current;
      event.clipboardData.setData('text/plain', formatClipboardBlock(map, range));
      event.preventDefault();
      onCopied(rangeCount(range));
    };
    const paste = (event: ClipboardEvent) => {
      if (!active() || !event.clipboardData) return;
      event.preventDefault();
      const { onApply, onError } = latest.current;
      try {
        const block = parseClipboardBlock(event.clipboardData.getData('text/plain'));
        onApply({ kind: 'paste', block }, 'Pasted');
      } catch (error) {
        onError(error instanceof Error ? error.message : String(error));
      }
    };
    const stopDrag = () => (dragging.current = false);
    document.addEventListener('copy', copy);
    document.addEventListener('paste', paste);
    window.addEventListener('pointerup', stopDrag);
    return () => {
      document.removeEventListener('copy', copy);
      document.removeEventListener('paste', paste);
      window.removeEventListener('pointerup', stopDrag);
    };
  }, []);

  const select = (next: Selection) => onSelectionChange(next);
  const cellFromEvent = (event: React.PointerEvent | React.MouseEvent): Cell | null => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
    if (!target) return null;
    return { row: Number(target.dataset.row), col: Number(target.dataset.col) };
  };

  const startEditing = (initial: string, selectText: boolean) =>
    setEditing({ initial, selectAll: selectText });

  const finishEditing = (text: string | null) => {
    setEditing(null);
    grid.current?.focus();
    if (text === null) return;
    const value = parseEntry(text);
    if (!Number.isFinite(value)) {
      onError('Enter a number, such as 72.5 or -4.');
      return;
    }
    const count = rangeCount(range);
    onApply({ kind: 'set', value }, count > 1 ? `Set ${count} cells` : 'Set cell');
    if (count === 1) select(moveSelection(selection, size, { rows: 1, cols: 0 }));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing || event.altKey) return;
    const mod = event.ctrlKey || event.metaKey;
    const moves: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      PageUp: [-5, 0],
      PageDown: [5, 0],
    };
    if (event.key in moves) {
      const [rows, cols] = moves[event.key];
      select(moveSelection(selection, size, { rows, cols }, { extend: event.shiftKey, jump: mod }));
    } else if (event.key === 'Home' || event.key === 'End') {
      const dir = event.key === 'Home' ? -1 : 1;
      select(
        moveSelection(
          selection,
          size,
          { rows: mod ? dir : 0, cols: dir },
          { extend: event.shiftKey, jump: true },
        ),
      );
    } else if (event.key === ' ' && event.shiftKey && !mod) {
      select({
        anchor: { row: range.top, col: 0 },
        focus: { row: range.bottom, col: size.cols - 1 },
      });
    } else if (event.key === ' ' && mod) {
      select({
        anchor: { row: 0, col: range.left },
        focus: { row: size.rows - 1, col: range.right },
      });
    } else if (mod && event.key.toLowerCase() === 'a') {
      select(selectAll(size));
    } else if (event.key === 'Escape') {
      select({ anchor: focus, focus });
    } else if (event.key === 'Enter' || event.key === 'F2') {
      startEditing(String(map.values[focus.row][focus.col]), true);
    } else if (!mod && (event.key === '+' || event.key === '=')) {
      onApply({ kind: 'offset', delta: step }, `Raised by ${step}`);
    } else if (!mod && (event.key === '-' || event.key === '_')) {
      onApply({ kind: 'offset', delta: -step }, `Lowered by ${step}`);
    } else if (!mod && NUMBER_START.test(event.key)) {
      startEditing(event.key, false);
    } else return;
    event.preventDefault();
  };

  const headerSelect = (kind: 'row' | 'col', index: number, extend: boolean) => {
    const last = { row: size.rows - 1, col: size.cols - 1 };
    if (kind === 'col') {
      const anchorCol = extend ? selection.anchor.col : index;
      select({ anchor: { row: 0, col: anchorCol }, focus: { row: last.row, col: index } });
    } else {
      const anchorRow = extend ? selection.anchor.row : index;
      select({ anchor: { row: anchorRow, col: 0 }, focus: { row: index, col: last.col } });
    }
    grid.current?.focus();
  };

  return (
    <div
      ref={grid}
      className={showDelta ? 'grid-scroll delta-mode' : 'grid-scroll'}
      tabIndex={0}
      role="grid"
      aria-label={`${map.name} table. Arrow keys move, Shift extends, Enter edits, plus and minus step by ${step} ${map.unit}.`}
      aria-rowcount={size.rows + 1}
      aria-colcount={size.cols + 1}
      aria-multiselectable="true"
      aria-activedescendant={cellId(focus.row, focus.col)}
      onKeyDown={onKeyDown}
    >
      <table className="cal-grid">
        <thead>
          <tr>
            <th
              className="corner"
              scope="col"
              title="Select the whole table"
              onClick={() => {
                select(selectAll(size));
                grid.current?.focus();
              }}
            >
              <span>{map.yAxis.unit}</span>
              <span>{map.xAxis.unit}</span>
            </th>
            {map.xAxis.values.map((value, col) => (
              <th
                key={col}
                scope="col"
                className={
                  col === focus.col
                    ? 'axis active'
                    : col >= range.left && col <= range.right
                      ? 'axis spanned'
                      : 'axis'
                }
                onClick={(event) => headerSelect('col', col, event.shiftKey)}
              >
                {formatValue(value, xDecimals)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody
          onPointerDown={(event) => {
            const cell = cellFromEvent(event);
            if (!cell || event.button !== 0) return;
            event.preventDefault();
            grid.current?.focus();
            dragging.current = true;
            select(
              event.shiftKey
                ? { anchor: selection.anchor, focus: cell }
                : { anchor: cell, focus: cell },
            );
          }}
          onPointerOver={(event) => {
            if (!dragging.current || event.buttons !== 1) return;
            const cell = cellFromEvent(event);
            if (cell && (cell.row !== focus.row || cell.col !== focus.col))
              select({ anchor: selection.anchor, focus: cell });
          }}
          onDoubleClick={(event) => {
            const cell = cellFromEvent(event);
            if (cell) startEditing(String(map.values[cell.row][cell.col]), true);
          }}
        >
          {map.values.map((row, r) => (
            <tr key={r}>
              <th
                scope="row"
                className={
                  r === focus.row
                    ? 'axis active'
                    : r >= range.top && r <= range.bottom
                      ? 'axis spanned'
                      : 'axis'
                }
                onClick={(event) => headerSelect('row', r, event.shiftKey)}
              >
                {formatValue(map.yAxis.values[r], yDecimals)}
              </th>
              {row.map((value, c) => {
                const selected = inRange(range, r, c);
                const isFocus = r === focus.row && c === focus.col;
                const isChanged = !!changed?.[r]?.[c];
                const delta = comparable ? value - baseline!.values[r][c] : 0;
                const t = heat.at(value);
                const shadows: string[] = [];
                if (selected) {
                  if (r === range.top) shadows.push('inset 0 2px 0 0 var(--sel-edge)');
                  if (r === range.bottom) shadows.push('inset 0 -2px 0 0 var(--sel-edge)');
                  if (c === range.left) shadows.push('inset 2px 0 0 0 var(--sel-edge)');
                  if (c === range.right) shadows.push('inset -2px 0 0 0 var(--sel-edge)');
                }
                const classes = ['cell'];
                if (selected) classes.push('selected');
                if (isFocus) classes.push('focus');
                if (isChanged) classes.push('changed');
                if (trace && trace.row === r && trace.col === c) classes.push('trace');
                return (
                  <td
                    key={c}
                    id={cellId(r, c)}
                    role="gridcell"
                    aria-selected={selected}
                    data-row={r}
                    data-col={c}
                    className={classes.join(' ')}
                    style={{
                      backgroundColor:
                        showDelta && comparable ? deltaColor(delta, maxDelta) : heatColor(t),
                      color: showDelta && comparable ? undefined : heatText(t),
                      boxShadow: shadows.length ? shadows.join(', ') : undefined,
                    }}
                    title={
                      isChanged && baseline
                        ? `${formatValue(value, decimals)} ${map.unit} (${comparing ? 'comparison' : 'was'} ${formatValue(baseline.values[r][c], decimals)})`
                        : undefined
                    }
                  >
                    {isFocus && editing ? (
                      <input
                        className="cell-input"
                        defaultValue={editing.initial}
                        aria-label={`New value for ${rangeCount(range) > 1 ? `${rangeCount(range)} selected cells` : 'the active cell'} in ${map.unit}`}
                        inputMode="decimal"
                        ref={(input) => {
                          if (!input || input.dataset.ready) return;
                          input.dataset.ready = 'true';
                          input.focus();
                          if (editing.selectAll) input.select();
                          else input.setSelectionRange(input.value.length, input.value.length);
                        }}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === 'Enter') finishEditing(event.currentTarget.value);
                          else if (event.key === 'Escape') finishEditing(null);
                        }}
                        onBlur={() => setEditing(null)}
                        onPointerDown={(event) => event.stopPropagation()}
                      />
                    ) : showDelta && comparable ? (
                      isChanged ? (
                        signed(delta, decimals)
                      ) : (
                        <span className="unchanged">·</span>
                      )
                    ) : (
                      formatValue(value, decimals)
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default memo(TableEditor);
