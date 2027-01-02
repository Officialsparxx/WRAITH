import { checkTrace } from './serialTrace';

interface TraceBrief {
  id: number;
  startedAtUnixMs: number;
  commands: number;
  diagnosticCommands: number;
  responseBytes: number;
  truncated: boolean;
}
export interface TraceHistory {
  list: () => Promise<unknown>;
  clear: () => Promise<void>;
}
const valid = (n: unknown, max = Number.MAX_SAFE_INTEGER): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= max;
export function checkList(input: unknown): TraceBrief[] {
  const items = input as TraceBrief[];
  if (
    !Array.isArray(items) ||
    items.length > 8 ||
    items.some(
      (x, i) =>
        !x ||
        !valid(x.id) ||
        x.id === 0 ||
        (i > 0 && x.id >= items[i - 1].id) ||
        !valid(x.startedAtUnixMs, 8640000000000000) ||
        !valid(x.commands, 8000) ||
        !valid(x.diagnosticCommands, x.commands) ||
        !valid(x.responseBytes, 2 * 1024 * 1024) ||
        typeof x.truncated !== 'boolean',
    )
  )
    throw new Error('Invalid private ELM history.');
  return items;
}
export function checkPreview(input: unknown) {
  const v = input as { id: number; commands: number; trace: unknown };
  if (!v || !valid(v.id) || !v.id || !valid(v.commands, 8000))
    throw new Error('Invalid ELM preview.');
  const trace = checkTrace(v.trace);
  if (
    trace.provenance ||
    trace.exchanges.length > Math.min(8, v.commands) ||
    (v.commands > 0 && trace.exchanges.length === 0) ||
    trace.exchanges.reduce((sum, x) => sum + (x.response?.length ?? 0), 0) > 16384
  )
    throw new Error('Invalid ELM preview bounds.');
  return { id: v.id, commands: v.commands, trace };
}
