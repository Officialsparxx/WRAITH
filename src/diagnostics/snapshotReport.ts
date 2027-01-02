import { snapshotOrder, type Snapshot } from './linkSnapshot';
import { channelInfo, decodeReading } from './readings';
import { octet } from './vpw';

export function snapshotReport(snapshot: Snapshot) {
  const { rows, complete, remaining, synthetic } = snapshot;
  const readings = rows.map((row) => ({
    index: row.index,
    ...decodeReading(row.reply),
    txHex: row.request.hex,
    rxHex: row.reply.hex,
    echoReleaseUs: row.releaseUs,
    replyStartUs: row.startUs,
    turnaroundUs: row.gapUs,
    maxPollGapUs: row.maxPollGapUs,
  }));
  const gaps = rows.map((row) => row.gapUs);
  return {
    schemaVersion: 1,
    artifactType: 'wraith-snapshot-review',
    hardwareVerified: false,
    origin: synthetic ? 'synthetic' : 'unverified-file',
    modeHex: '01',
    sourceHex: '10',
    complete,
    expected: snapshotOrder.length,
    recorded: rows.length,
    missingPidsHex: remaining.map(octet),
    minTurnaroundUs: Math.min(...gaps),
    maxTurnaroundUs: Math.max(...gaps),
    maxPollGapUs: Math.max(...rows.map((row) => row.maxPollGapUs)),
    readings,
  };
}
export type SnapshotReport = ReturnType<typeof snapshotReport>;
export type SnapshotReading = SnapshotReport['readings'][number];

export function snapshotCsv(report: SnapshotReport) {
  const escape = (v: string | number | boolean | null | undefined) =>
    '"' + String(v ?? '').replaceAll('"', '""') + '"';
  const lines = [
    'origin,hardware_verified,run,profile_position,index,pid_hex,source_hex,name,recorded,value,unit,o2_trim_available,o2_trim_percent,mil_commanded_on,confirmed_dtc_count,detail,tx_hex,rx_hex,echo_release_us,reply_start_us,turnaround_us,max_poll_gap_us',
  ];
  for (const [i, pid] of snapshotOrder.entries()) {
    const d = report.readings[i],
      channel = channelInfo(pid);
    lines.push(
      [
        report.origin,
        false,
        report.complete ? 'complete' : 'partial',
        i + 1,
        d?.index,
        channel.id,
        d ? report.sourceHex : null,
        channel.name,
        !!d,
        d?.value,
        channel.unit,
        d?.trimAvailable,
        d?.trimPercent,
        d?.readiness?.mil,
        d?.readiness?.confirmedCount,
        d?.detail,
        d?.txHex,
        d?.rxHex,
        d?.echoReleaseUs,
        d?.replyStartUs,
        d?.turnaroundUs,
        d?.maxPollGapUs,
      ]
        .map(escape)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
