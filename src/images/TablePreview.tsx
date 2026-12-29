import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Box, FileJson, FlaskConical, RotateCcw } from 'lucide-react';
import example from '../diagnostics/table.json';
import { rangeFrom, type Cell } from '../editor/tableOps';
import { heatColor, heatText, normalizer } from '../ui/palette';
import { downloadFile } from '../ui/download';
import { isDesktop } from '../native';
import { FilePicker } from './BackupPanel';
import type { Images } from './useImages';

const MapSurface = lazy(() => import('../MapSurface'));
const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const display = (v: number) => Number(v.toPrecision(7)).toString();

function DecodedMap({
  decoded,
  theme,
}: {
  decoded: NonNullable<Images['decoded']>;
  theme: string;
}) {
  const { preview: p, bytes } = decoded;
  const { map } = p;
  const [focus, setFocus] = useState<Cell>({ row: 0, col: 0 });
  const [reset, setReset] = useState(0);
  const palette = normalizer(map.values);
  const position = p.fileOffset + p.rowStrideBytes * focus.row + p.bytesPerCell * focus.col;
  const raw = Array.from(new Uint8Array(bytes, position, p.bytesPerCell), hex).join(' ');
  const container = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    container.current?.scrollIntoView({ block: 'start' });
  }, []);
  const selectFromSurface = (cell: Cell) => {
    setFocus(cell);
    const selected = grid.current?.querySelector<HTMLElement>(
      '[data-row="' + cell.row + '"][data-col="' + cell.col + '"]',
    );
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  return (
    <div ref={container} className="decoded-table">
      <div className="panel-head">
        <h2>
          {map.name}
          <span className="tag tag-warn">
            {decoded.example ? 'Synthetic fixture' : 'User definition · unverified'}
          </span>
        </h2>
        <div className="button-row">
          <button type="button" className="button small" onClick={() => setReset((r) => r + 1)}>
            <RotateCcw size={14} />
            Reset view
          </button>
          <button
            type="button"
            className="button small"
            onClick={() =>
              downloadFile(
                'wraith-preview.json',
                JSON.stringify(p, null, 2) + '\n',
                'application/json',
              )
            }
          >
            <ArrowDownToLine size={14} />
            Preview JSON
          </button>
        </div>
      </div>
      <div className="diag-meta">
        <span>
          {map.xAxis.values.length} × {map.yAxis.values.length} · {p.format.toUpperCase()}
        </span>
        <span>
          File offset 0x{hex(p.fileOffset)} · {p.rowStrideBytes} bytes per row
        </span>
        <span>
          Raw × {p.scale} + ({p.offset})
        </span>
      </div>
      <div className="decoded-grid">
        <div className="surface-pane">
          <Suspense fallback={<div className="surface-loading">Loading 3D view…</div>}>
            <MapSurface
              key={p.imageSha256}
              map={map}
              theme={theme}
              range={rangeFrom(focus, focus)}
              focus={focus}
              onSelect={selectFromSurface}
              resetKey={reset}
              decimals={3}
            />
          </Suspense>
        </div>
        <div className="decoded-values">
          <p>
            {map.xAxis.name} ({map.xAxis.unit}) across · {map.yAxis.name} ({map.yAxis.unit}) down
          </p>
          <div ref={grid} className="decoded-scroll">
            <table aria-label="Decoded table values">
              <thead>
                <tr>
                  <th>{map.unit}</th>
                  {map.xAxis.values.map((x, c) => (
                    <th scope="col" key={c}>
                      {x}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {map.values.map((row, r) => (
                  <tr key={r}>
                    <th scope="row">{map.yAxis.values[r]}</th>
                    {row.map((v, c) => {
                      const heat = palette.at(v);
                      return (
                        <td key={c}>
                          <button
                            type="button"
                            aria-pressed={r === focus.row && c === focus.col}
                            onClick={() => setFocus({ row: r, col: c })}
                            title={String(v)}
                            data-row={r}
                            data-col={c}
                            style={{ background: heatColor(heat), color: heatText(heat) }}
                          >
                            {display(v)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="diag-evidence" role="status">
            <strong>
              0x{hex(position)} · {raw} → {map.values[focus.row][focus.col]} {map.unit}
            </strong>
            <p>
              {map.xAxis.values[focus.col]} {map.xAxis.unit} · {map.yAxis.values[focus.row]}{' '}
              {map.yAxis.unit}
            </p>
          </div>
        </div>
      </div>
      <p className="fine-print">Definition reference · {p.reference}</p>
      <p className="fine-print">
        Image SHA-256 · <code>{p.imageSha256}</code>
      </p>
    </div>
  );
}

export default function TablePreview({ images: i, theme }: { images: Images; theme: string }) {
  return (
    <section className="panel diag-panel">
      <div className="panel-head">
        <h2>
          <Box size={17} />
          Binary table preview
        </h2>
        <span className="tag">Read only</span>
      </div>
      <p className="panel-intro">
        {isDesktop
          ? 'Select a binary above, then open a WRAITH table definition for that exact image.'
          : 'Try the synthetic table here. Use the desktop app to decode your own files.'}{' '}
        The example uses generated data and has no Riviera offsets.
      </p>
      <div className="button-row">
        {isDesktop && (
          <FilePicker
            title="Open table definition"
            json
            disabled={i.busy || !i.source}
            choose={i.decode}
          />
        )}
        <button type="button" className="button" disabled={i.busy} onClick={() => void i.decode()}>
          <FlaskConical size={15} />
          Try example table
        </button>
        <button
          type="button"
          className="button ghost"
          onClick={() =>
            downloadFile(
              'wraith-example.bin',
              new Uint8Array(example.args.bytes),
              'application/octet-stream',
            )
          }
        >
          <ArrowDownToLine size={15} />
          Example binary
        </button>
        <button
          type="button"
          className="button ghost"
          onClick={() =>
            downloadFile(
              'wraith-example.definition.json',
              JSON.stringify(example.args.definition, null, 2) + '\n',
              'application/json',
            )
          }
        >
          <FileJson size={15} />
          Example definition
        </button>
      </div>
      {i.decoded && (
        <DecodedMap
          key={JSON.stringify([
            i.decoded.preview.imageSha256,
            i.decoded.preview.fileOffset,
            i.decoded.preview.map.id,
            i.decoded.preview.map.xAxis.values.length,
            i.decoded.preview.map.yAxis.values.length,
          ])}
          decoded={i.decoded}
          theme={theme}
        />
      )}
      <p className="fine-print">
        A matching SHA-256 binds a definition to a file. Independently verify its units, scaling and
        table locations. This viewer cannot modify image bytes.
      </p>
    </section>
  );
}
