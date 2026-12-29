import { rangeFrom, type Cell, type CellRange } from './tableOps';

/** Anchor stays where a selection started; focus is the active cell that keys move. */
export interface Selection {
  anchor: Cell;
  focus: Cell;
}

export interface GridSize {
  rows: number;
  cols: number;
}

export function single(row: number, col: number): Selection {
  return { anchor: { row, col }, focus: { row, col } };
}

export function selectionRange(selection: Selection): CellRange {
  return rangeFrom(selection.anchor, selection.focus);
}

function clamp(value: number, low: number, high: number) {
  return Math.max(low, Math.min(high, value));
}

export function clampSelection(selection: Selection, size: GridSize): Selection {
  const fit = (cell: Cell): Cell => ({
    row: clamp(cell.row, 0, size.rows - 1),
    col: clamp(cell.col, 0, size.cols - 1),
  });
  return { anchor: fit(selection.anchor), focus: fit(selection.focus) };
}

export function selectAll(size: GridSize): Selection {
  return { anchor: { row: 0, col: 0 }, focus: { row: size.rows - 1, col: size.cols - 1 } };
}

/**
 * Move the focus by a delta. `jump` moves to the table edge in that direction, and `extend`
 * keeps the anchor so the rectangle grows (Shift), otherwise the selection collapses.
 */
export function moveSelection(
  selection: Selection,
  size: GridSize,
  delta: { rows: number; cols: number },
  options: { extend?: boolean; jump?: boolean } = {},
): Selection {
  const { focus } = selection;
  const row = options.jump
    ? delta.rows < 0
      ? 0
      : delta.rows > 0
        ? size.rows - 1
        : focus.row
    : focus.row + delta.rows;
  const col = options.jump
    ? delta.cols < 0
      ? 0
      : delta.cols > 0
        ? size.cols - 1
        : focus.col
    : focus.col + delta.cols;
  const next = { row: clamp(row, 0, size.rows - 1), col: clamp(col, 0, size.cols - 1) };
  return options.extend ? { anchor: selection.anchor, focus: next } : { anchor: next, focus: next };
}

export function sameSelection(a: Selection, b: Selection): boolean {
  return (
    a.anchor.row === b.anchor.row &&
    a.anchor.col === b.anchor.col &&
    a.focus.row === b.focus.row &&
    a.focus.col === b.focus.col
  );
}
