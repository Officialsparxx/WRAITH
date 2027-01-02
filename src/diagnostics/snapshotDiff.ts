// Compare two closed files without mixing examples with the reference.
// Missing observations never become zero. Timing is not a sensor value.
import {
  parseSnapshot,
  snapshotOrder,
  snapshotExampleName,
  snapshotName,
  snapshotLimit,
} from './linkSnapshot';
import { snapshotReport, type SnapshotReading, type SnapshotReport } from './snapshotReport';
import { channelInfo } from './readings';
import { nativeTable as nativeSample } from './recordingExamples';

export interface Selection {
  // Used only in memory to catch identical files even without Web Crypto.
  input: string;
  report: SnapshotReport;
  sha256: string | null;
  label: string;
}
export function selectSnapshot(
  text: string,
  sha256: string | null,
  label: string,
  example = false,
): Selection {
  return {
    input: text,
    report: snapshotReport(parseSnapshot(text, example || nativeSample.startsWith(text))),
    sha256,
    label,
  };
}
export async function openForComparison(file: File) {
  if (!snapshotName(file.name) || file.size > snapshotLimit || !file.size)
    throw new Error('Select one original .snapshot.tsv file.');
  const bytes = await file.arrayBuffer();
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const hash = globalThis.crypto?.subtle
    ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('')
    : null;
  return selectSnapshot(text, hash, file.name, snapshotExampleName(file.name));
}
export const numberText = (value: number) => String(Number(value.toFixed(4)));
export function differenceText(n: number, unit: string | null) {
  const suffix = unit === '%' ? ' pp' : unit ? ' ' + unit : '';
  const v = Number(n.toFixed(4));
  return (v > 0 ? '+' : '') + numberText(v) + suffix;
}
export const trimText = (r: SnapshotReading) =>
  r.trimAvailable === undefined
    ? ''
    : r.trimAvailable
      ? 'Trim ' + numberText(r.trimPercent!) + '%'
      : 'Trim unavailable';
export function valueText(d: SnapshotReading) {
  if (d.value !== null) return numberText(d.value) + (d.unit === '%' ? '' : ' ') + (d.unit || '');
  if (d.sensors)
    return (
      d.sensors
        .filter((x) => x.present)
        .map((s) => s.label)
        .join(' · ') || 'None flagged'
    );
  if (d.standard) return d.standard + ' · ' + d.dataHex;
  if (d.readiness)
    return (
      'MIL ' + (d.readiness.mil ? 'on' : 'off') + ' · ' + d.readiness.confirmedCount + ' confirmed'
    );
  if (d.fuel) return d.fuel.join(' / ');
  return d.dataHex;
}
export function diffSnapshots(a: Selection, b: Selection) {
  const left = a.report,
    right = b.report;
  if (left.origin !== right.origin)
    throw new Error(
      'Use two practice files together, or two saved recordings. Mixed origins are blocked.',
    );
  const rows = snapshotOrder.map((pid, index) => {
    const before = left.readings[index] ?? null;
    const after = right.readings[index] ?? null;
    if ((before && before.pid !== pid) || (after && after.pid !== pid))
      throw new Error('Unexpected PID order.');
    const paired = !!(before && after);
    const different = paired ? before.dataHex !== after.dataHex : null;
    const change =
      before?.value != null && after?.value != null ? after.value - before.value : null;
    const trimChange =
      before?.trimPercent != null && after?.trimPercent != null
        ? after.trimPercent - before.trimPercent
        : null;
    const availabilityChanged = !!(paired && before.trimAvailable !== after.trimAvailable);
    const result = !paired ? 'missing' : different ? 'changed' : 'same';
    return {
      ...channelInfo(pid),
      result,
      paired,
      before,
      after,
      change,
      trimChange,
      availabilityChanged,
      deltaUnit: change === null ? null : before!.unit === '%' ? 'percentage points' : before!.unit,
    };
  });
  const aStatus = left.readings.find((d) => d.pid === 1)?.readiness;
  const bStatus = right.readings.find((d) => d.pid === 1)?.readiness;
  const monitors =
    aStatus?.monitors && bStatus?.monitors
      ? aStatus.monitors.map((m, i) => ({
          name: m.name,
          before: m.status,
          after: bStatus.monitors![i].status,
          changed: m.status !== bStatus.monitors![i].status,
        }))
      : null;
  const paired = rows.filter((r) => r.paired).length;
  const changed = rows.filter((r) => r.result === 'changed').length;
  const summary = (s: Selection) => ({
    sha256: s.sha256,
    recorded: s.report.recorded,
    complete: s.report.complete,
    missingPidsHex: s.report.missingPidsHex,
  });
  return {
    schemaVersion: 1,
    artifactType: 'wraith-link-snapshot-comparison',
    hardwareVerified: false,
    sourceHex: '10',
    origin: left.origin,
    reference: summary(a),
    comparison: summary(b),
    sameFile: a.input === b.input,
    paired,
    changed,
    unchanged: paired - changed,
    missing: snapshotOrder.length - paired,
    monitors,
    rows,
  };
}
export type Diff = ReturnType<typeof diffSnapshots>;
export type DiffRow = Diff['rows'][number];
export function deltaText(row: DiffRow) {
  if (!row.paired) return 'No pair';
  if (row.result === 'same') return 'Unchanged';
  if (row.change === null) return 'Status changed';
  if (row.change === 0 && (row.availabilityChanged || row.trimChange)) return 'Voltage unchanged';
  return differenceText(row.change, row.unit);
}
export function comparisonCsv(diff: Diff) {
  const quote = (x: string | number | boolean | null | undefined) =>
    '"' + String(x ?? '').replaceAll('"', '""') + '"';
  const columns = [
    'origin',
    'hardware_verified',
    'source_hex',
    'pid_hex',
    'name',
    'result',
    'reference_recorded',
    'comparison_recorded',
    'reference_value',
    'comparison_value',
    'unit',
    'difference',
    'difference_unit',
    'reference_trim_percent',
    'comparison_trim_percent',
    'trim_change_pp',
    'reference_trim_available',
    'comparison_trim_available',
    'reference_mil_on',
    'comparison_mil_on',
    'reference_confirmed_count',
    'comparison_confirmed_count',
    'reference_display',
    'comparison_display',
    'reference_data_hex',
    'comparison_data_hex',
    'reference_after_echo_us',
    'comparison_after_echo_us',
    'reference_rx_hex',
    'comparison_rx_hex',
    'reference_tx_hex',
    'comparison_tx_hex',
    'reference_echo_release_us',
    'comparison_echo_release_us',
    'reference_reply_start_us',
    'comparison_reply_start_us',
    'reference_max_poll_gap_us',
    'comparison_max_poll_gap_us',
    'same_file',
    'reference_sha256',
    'comparison_sha256',
  ];
  const lines = [columns.join(',')];
  for (const r of diff.rows) {
    const a = r.before,
      b = r.after;
    lines.push(
      [
        diff.origin,
        false,
        diff.sourceHex,
        r.id,
        r.name,
        r.result,
        !!a,
        !!b,
        a?.value,
        b?.value,
        r.unit,
        r.change,
        r.deltaUnit,
        a?.trimPercent,
        b?.trimPercent,
        r.trimChange,
        a?.trimAvailable,
        b?.trimAvailable,
        a?.readiness?.mil,
        b?.readiness?.mil,
        a?.readiness?.confirmedCount,
        b?.readiness?.confirmedCount,
        a?.detail,
        b?.detail,
        a?.dataHex,
        b?.dataHex,
        a?.turnaroundUs,
        b?.turnaroundUs,
        a?.rxHex,
        b?.rxHex,
        a?.txHex,
        b?.txHex,
        a?.echoReleaseUs,
        b?.echoReleaseUs,
        a?.replyStartUs,
        b?.replyStartUs,
        a?.maxPollGapUs,
        b?.maxPollGapUs,
        diff.sameFile,
        diff.reference.sha256,
        diff.comparison.sha256,
      ]
        .map(quote)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
