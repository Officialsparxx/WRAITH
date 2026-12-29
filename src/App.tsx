import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  Cable,
  Check,
  CircleAlert,
  Diff,
  FolderOpen,
  Grid2X2,
  Info,
  Layers3,
  Maximize2,
  Redo2,
  Rows2,
  SlidersHorizontal,
  Terminal,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { createDemoProject, serializeProject, type CalibrationMap, type Project } from './domain';
import { isDesktop, readProjectFile, saveArtifact, validateNativeProject } from './native';
import SessionPlanner from './SessionPlanner';
import type { ApplyProposal } from './ui/ProposalReview';
import CloseGuard from './ui/CloseGuard';
import {
  applyOperation,
  changedCells,
  canCompare,
  countChanged,
  formatValue,
  inferDecimals,
  rangeCols,
  rangeCount,
  rangeRows,
  rangeStats,
  withMapValues,
  type Cell,
  type TableOperation,
} from './editor/tableOps';
import { clampSelection, selectionRange, single, type Selection } from './editor/selection';
import TableEditor from './ui/TableEditor';
import MapLibrary from './ui/MapLibrary';
import Inspector from './ui/Inspector';
import LiveView from './ui/LiveView';
import { DiagnosticSwitch, Stop } from './diagnostics/Controls';
import DiagnosticView from './diagnostics/DiagnosticView';
import { taskLabel, useDiagnostics } from './diagnostics/useDiagnostics';
import VehicleView from './ui/VehicleView';
import FilesView from './ui/FilesView';
import { useImages } from './images/useImages';
import WraithMark from './ui/WraithMark';
import ThemeMenu from './ui/ThemeMenu';
import { useTheme } from './ui/theme';
import { downloadFile, errorText } from './ui/download';
import { useProjectHistory } from './ui/useProjectHistory';
import { heatColor } from './ui/palette';
import {
  initialSamples,
  makeSample,
  sampleCell,
  samplesToCsv,
  SAMPLE_INTERVAL,
  SAMPLE_WINDOW,
  traceable,
  type Sample,
} from './ui/simulation';

type View = 'calibrate' | 'live' | 'vehicle' | 'files' | 'sessions';
type Layout = 'split' | 'table' | 'surface';
type Notice = { id: number; text: string; kind: 'success' | 'error' | 'info' };
type EditOutcome = {
  project: Project;
  message: string;
  select?: Selection;
  focusMap?: string;
} | null;

const VIEWS = [
  { id: 'calibrate', label: 'Calibrate', icon: SlidersHorizontal },
  { id: 'live', label: 'Live data', icon: Activity },
  { id: 'vehicle', label: 'Vehicle', icon: Cable },
  { id: 'files', label: 'Files', icon: FolderOpen },
  { id: 'sessions', label: 'AI & tests', icon: Terminal },
] as const;

const LAYOUTS = [
  { id: 'split', label: 'Split', icon: Rows2 },
  { id: 'table', label: 'Table', icon: Grid2X2 },
  { id: 'surface', label: '3D', icon: Layers3 },
] as const;

const LAYOUT_KEY = 'wraith.calibrate.layout';

// Three.js is the largest dependency; load it after the table is interactive.
const MapSurface = lazy(() => import('./MapSurface'));

function initialLayout(): Layout {
  try {
    const saved = localStorage.getItem(LAYOUT_KEY);
    return saved === 'table' || saved === 'surface' ? saved : 'split';
  } catch {
    return 'split';
  }
}

/** One step of the table's own resolution, coarse enough to be useful from the keyboard. */
function defaultStep(map: CalibrationMap) {
  return 10 ** -Math.min(inferDecimals(map.values, 4), 2);
}

function exportName(project: Project) {
  const slug = project.name
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `${slug || 'wraith-project'}.wraith.json`;
}

export default function App() {
  const { history, current, revise, open, markExported, undo, redo } =
    useProjectHistory(createDemoProject);
  const { project, loaded, saved } = history.present;
  const [comparisonFile, setComparisonFile] = useState<{
    loaded: Project;
    baseline: Project;
    name: string;
  } | null>(null);
  const comparing = comparisonFile?.loaded === loaded ? comparisonFile : null;
  const baseline = comparing?.baseline ?? loaded;
  const comparison = comparing?.name ?? null;
  const dirty = project !== saved;
  const [view, setView] = useState<View>('calibrate');
  const [mapId, setMapId] = useState(project.maps[0].id);
  const map = project.maps.find((item) => item.id === mapId) ?? project.maps[0];
  const baselineMap = baseline.maps.find((item) => item.id === map.id);
  const size = { rows: map.values.length, cols: map.xAxis.values.length };
  const [selections, setSelections] = useState<Record<string, Selection>>({});
  const selection = clampSelection(
    Object.hasOwn(selections, map.id)
      ? selections[map.id]
      : single(Math.min(3, size.rows - 1), Math.min(4, size.cols - 1)),
    size,
  );
  const range = selectionRange(selection);
  const decimals = useMemo(() => inferDecimals(map.values, 4), [map.values]);
  const [steps, setSteps] = useState<Record<string, number>>({});
  const step = Object.hasOwn(steps, map.id) ? steps[map.id] : defaultStep(baselineMap ?? map);
  const [layout, setLayout] = useState<Layout>(initialLayout);
  const [theme, setTheme] = useTheme();
  const [showDelta, setShowDelta] = useState(false);
  const [resetKey, setResetKey] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [status, setStatus] = useState('Ready · offline workspace');
  const images = useImages();
  const [playing, setPlaying] = useState(false);
  const [liveMode, setLiveMode] = useState<'simulation' | 'diagnostics'>('diagnostics');
  const showCapture = useCallback(() => {
    setLiveMode('diagnostics');
    setPlaying(false);
    setView('live');
  }, []);
  const diagnostics = useDiagnostics(showCapture, () => setPlaying(false));
  // On the stacked layout the document itself scrolls. New views and new
  // recordings must start at their headings, even after a long prior view.
  useEffect(() => {
    if (window.matchMedia('(max-width: 899px)').matches) window.scrollTo(0, 0);
  }, [view, liveMode, diagnostics.captureId]);
  const sourceSwitch = (
    <DiagnosticSwitch
      mode={liveMode}
      onChange={(mode) => {
        setLiveMode(mode);
        if (mode === 'diagnostics') setPlaying(false);
      }}
      disabled={!!diagnostics.task}
    />
  );
  const [samples, setSamples] = useState<Sample[]>(initialSamples);
  const projectInput = useRef<HTMLInputElement>(null);
  const firmwareInput = useRef<HTMLInputElement>(null);
  const compareInput = useRef<HTMLInputElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const generation = useRef(0);
  const comparisonRequest = useRef(0);
  const live = useRef({ mapId: map.id, range, selection });
  live.current = { mapId: map.id, range, selection };

  const changed = useMemo(() => changedCells(map, baselineMap), [map, baselineMap]);
  const changedByMap = useMemo(() => {
    const counts: Record<string, number> = Object.create(null);
    for (const item of project.maps)
      counts[item.id] = countChanged(
        changedCells(
          item,
          baseline.maps.find((b) => b.id === item.id),
        ),
      );
    return counts;
  }, [project, baseline]);
  const mapChanged = changedByMap[map.id] ?? 0;
  const deltaActive = showDelta && mapChanged > 0;
  const totalChanged = Object.values(changedByMap).reduce((sum, count) => sum + count, 0);
  const latest = samples[samples.length - 1];
  const tracing = playing && traceable(map);
  const trace = useMemo(
    () => (tracing ? { x: latest.rpm, y: latest.map } : null),
    [tracing, latest],
  );
  const traceCell = useMemo(
    () => (tracing ? sampleCell(map, latest) : null),
    [tracing, map, latest],
  );

  const notify = useCallback(
    (text: string, kind: Notice['kind'] = 'info') => setNotice({ id: Date.now(), text, kind }),
    [],
  );
  const reportError = useCallback((message: string) => notify(message, 'error'), [notify]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), notice.kind === 'error' ? 9000 : 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, layout);
    } catch {
      /* Layout memory is optional in restricted browsers. */
    }
  }, [layout]);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(
      () =>
        setSamples((previous) => [
          ...previous.slice(-(SAMPLE_WINDOW - 1)),
          makeSample(previous[previous.length - 1].time + SAMPLE_INTERVAL),
        ]),
      SAMPLE_INTERVAL * 1000,
    );
    return () => clearInterval(timer);
  }, [playing]);

  /** Serialize edits so each one builds on the newest project, even across native validation. */
  const edit = useCallback(
    (compute: (base: Project) => EditOutcome) => {
      const targetMap = live.current.mapId;
      const revision = generation.current;
      queue.current = queue.current.then(async () => {
        if (generation.current !== revision) return;
        const base = current();
        let outcome: EditOutcome;
        try {
          outcome = compute(base);
          if (!outcome) return;
          if (isDesktop) await validateNativeProject(outcome.project);
        } catch (error) {
          reportError(errorText(error));
          return;
        }
        if (current() !== base || generation.current !== revision) {
          reportError(
            'The project changed while this edit was being validated. Review the table and apply it again.',
          );
          return;
        }
        revise(outcome.project);
        setStatus(outcome.message);
        if (outcome.focusMap) {
          setMapId(outcome.focusMap);
          setView('calibrate');
          setShowDelta(false);
        }
        const nextMap = outcome.focusMap ?? targetMap;
        const nextSelection = outcome.select;
        if (nextSelection) {
          setSelections((previous) => ({ ...previous, [nextMap]: nextSelection }));
        }
      });
    },
    [current, revise, reportError],
  );

  const applyProposal: ApplyProposal = (reviewed, proposal) => {
    edit((base) => {
      if (base !== reviewed) throw new Error('The project changed. Review the proposal again.');
      const table = base.maps.find((m) => m.id === proposal.mapId);
      if (!table) throw new Error('The proposed table is no longer present.');
      const values = table.values.map((row) => row.slice());
      const changed = proposal.changes.filter((delta) => delta.previous !== delta.value);
      if (!changed.length) return null;
      for (const { row, col, previous, value } of changed) {
        if (values[row]?.[col] !== previous)
          throw new Error('The proposed values no longer match the table.');
        values[row][col] = value;
      }
      return {
        project: withMapValues(base, table.id, values),
        message:
          'Applied proposal · ' +
          changed.length +
          ' cell' +
          (changed.length === 1 ? '' : 's') +
          ' changed',
        focusMap: table.id,
        select: single(changed[0].row, changed[0].col),
      };
    });
  };

  const applyToSelection = useCallback(
    (operation: TableOperation, label: string) => {
      const { mapId, range } = live.current;
      edit((base) => {
        const target = base.maps.find((item) => item.id === mapId);
        if (!target) throw new Error('This table is no longer in the project.');
        const result = applyOperation(target, range, operation, inferDecimals(target.values, 4));
        if (!result.changed) {
          setStatus(`${label} · no values changed`);
          return null;
        }
        return {
          project: withMapValues(base, mapId, result.values),
          message: `${label} · ${result.changed} cell${result.changed === 1 ? '' : 's'} changed`,
          select:
            operation.kind === 'paste'
              ? {
                  anchor: { row: result.range.top, col: result.range.left },
                  focus: { row: result.range.bottom, col: result.range.right },
                }
              : undefined,
        };
      });
    },
    [edit],
  );

  const setSelection = useCallback((next: Selection) => {
    const { mapId } = live.current;
    setSelections((previous) => ({ ...previous, [mapId]: next }));
  }, []);

  const selectFromSurface = useCallback(
    (cell: Cell, extend: boolean) => {
      const { selection } = live.current;
      setSelection(
        extend ? { anchor: selection.anchor, focus: cell } : { anchor: cell, focus: cell },
      );
    },
    [setSelection],
  );

  const changeStep = useCallback((next: number) => {
    const { mapId } = live.current;
    setSteps((previous) => ({ ...previous, [mapId]: next }));
  }, []);

  const copied = useCallback(
    (cells: number) =>
      setStatus(`Copied ${cells} cell${cells === 1 ? '' : 's'} as tab-separated values`),
    [],
  );

  const doUndo = useCallback(() => {
    if (undo()) {
      generation.current++;
      setStatus('Undid the last change');
    }
  }, [undo]);
  const doRedo = useCallback(() => {
    if (redo()) {
      generation.current++;
      setStatus('Redid the change');
    }
  }, [redo]);

  const openProject = useCallback(
    (next: Project, source: string) => {
      generation.current++;
      comparisonRequest.current++;
      open(next);
      setComparisonFile(null);
      setMapId(next.maps[0].id);
      setSelections({});
      setSteps({});
      setShowDelta(false);
      setStatus(source);
    },
    [open],
  );

  const importProject = useCallback(
    async (file?: File) => {
      if (!file) return;
      const before = current();
      try {
        const next = await readProjectFile(file);
        if (current() !== before)
          throw new Error(
            'The project changed while the file was loading. Import again when your current edit is complete.',
          );
        openProject(next, `Opened ${file.name}`);
        setView('calibrate');
        notify(`Opened ${next.name}. Undo returns to the previous project.`, 'success');
      } catch (error) {
        reportError(errorText(error));
      }
    },
    [current, openProject, notify, reportError],
  );

  /** Diff against another project file without changing the open project or its history. */
  const compareWith = useCallback(
    async (file?: File) => {
      if (!file) return;
      const before = current();
      const request = ++comparisonRequest.current;
      try {
        const other = await readProjectFile(file);
        if (request !== comparisonRequest.current) return;
        if (current() !== before)
          throw new Error('The open project changed. Choose the comparison file again.');
        const comparable = before.maps.filter((map) =>
          canCompare(
            map,
            other.maps.find((b) => b.id === map.id),
          ),
        );
        if (!comparable.length)
          throw new Error(
            'No compatible tables. Comparison requires matching IDs, categories, units and axis breakpoints.',
          );
        setComparisonFile({ loaded, baseline: other, name: file.name });
        setShowDelta(true);
        setView('calibrate');
        setStatus(`Comparing with ${file.name}`);
        notify(
          `Comparing with ${file.name}. ${comparable.length} of ${before.maps.length} tables have matching units and axes.`,
          'success',
        );
      } catch (error) {
        reportError(errorText(error));
      }
    },
    [current, loaded, notify, reportError],
  );

  const stopComparing = useCallback(() => {
    comparisonRequest.current++;
    setComparisonFile(null);
    setShowDelta(false);
    setStatus('Comparing with the loaded project again');
  }, []);

  const exportProject = useCallback(async () => {
    await queue.current;
    const snapshot = current();
    try {
      const text = serializeProject(snapshot);
      if (isDesktop) {
        const path = await saveArtifact('project', text);
        markExported(snapshot);
        notify('Project saved to ' + path, 'success');
        return;
      }
      downloadFile(exportName(snapshot), text, 'application/json');
      markExported(snapshot);
      notify(
        'Project download requested. Keep the JSON file to preserve these changes.',
        'success',
      );
    } catch (error) {
      reportError(errorText(error));
    }
  }, [current, markExported, notify, reportError]);

  const resetDemo = useCallback(() => {
    openProject(createDemoProject(), 'Loaded a fresh demonstration project');
    notify('Loaded a fresh demonstration project. Undo restores your previous work.', 'success');
  }, [openProject, notify]);

  const exportLog = () => {
    downloadFile('wraith-simulated-log.csv', samplesToCsv(samples), 'text/csv');
    notify('Simulated log exported. It contains generated signals, not vehicle data.', 'success');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === 's') {
        event.preventDefault();
        void exportProject();
        return;
      }
      if (mod && key === 'o') {
        event.preventDefault();
        projectInput.current?.click();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (mod && key === 'z' && !event.shiftKey) {
        event.preventDefault();
        doUndo();
      } else if (mod && (key === 'y' || (key === 'z' && event.shiftKey))) {
        event.preventDefault();
        doRedo();
      } else if (event.altKey && /^[1-5]$/.test(event.key)) {
        event.preventDefault();
        setView(VIEWS[Number(event.key) - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exportProject, doUndo, doRedo]);

  const selectMap = useCallback((id: string) => {
    setMapId(id);
    setShowDelta(false);
  }, []);

  const count = rangeCount(range);
  const stats = count > 1 ? rangeStats(map, range) : null;
  const focusValue = map.values[selection.focus.row][selection.focus.col];
  const selectionSummary = stats
    ? `${rangeCols(range)} × ${rangeRows(range)} · min ${formatValue(stats.min, decimals)} · mean ${formatValue(stats.mean, decimals)} · max ${formatValue(stats.max, decimals)} ${map.unit}`
    : `${map.xAxis.values[selection.focus.col].toLocaleString()} ${map.xAxis.unit} · ${map.yAxis.values[selection.focus.row].toLocaleString()} ${map.yAxis.unit} → ${formatValue(focusValue, decimals)} ${map.unit}`;
  const heatLow = Math.min(...map.values.flat());
  const heatHigh = Math.max(...map.values.flat());

  return (
    <div className="app">
      <nav className="rail" aria-label="Workspace">
        <div className="rail-brand" title="WRAITH · open tuning workbench">
          <WraithMark size={30} />
        </div>
        <ul>
          {VIEWS.map(({ id, label, icon: Icon }, index) => (
            <li key={id}>
              <button
                type="button"
                className={view === id ? 'rail-item active' : 'rail-item'}
                aria-current={view === id ? 'page' : undefined}
                title={`${label} (Alt+${index + 1})`}
                onClick={() => setView(id)}
              >
                <Icon size={19} strokeWidth={1.75} aria-hidden="true" />
                <span>{label}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="rail-foot">
          <ThemeMenu theme={theme} onChange={setTheme} />
          <span className="rail-version">v0.1</span>
        </div>
      </nav>

      <header className="topbar">
        <div className="project-id">
          <span className="wordmark">WRAITH</span>
          <span className="topbar-sep" aria-hidden="true" />
          <div className="project-text">
            <strong>{project.name}</strong>
            <span>
              {project.vehicle.year} {project.vehicle.make} {project.vehicle.model} ·{' '}
              {project.vehicle.engine}
            </span>
          </div>
          <span className="tag tag-sim">Synthetic demo</span>
          {dirty && (
            <span className="unsaved" title="Changes since the last import or export">
              Unsaved
            </span>
          )}
        </div>
        <div className="topbar-actions">
          <div className="button-group" role="group" aria-label="History">
            <button
              type="button"
              className="icon-button"
              onClick={doUndo}
              disabled={!history.past.length}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 size={16} />
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={doRedo}
              disabled={!history.future.length}
              aria-label="Redo"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 size={16} />
            </button>
          </div>
          <button
            type="button"
            className="button ghost"
            onClick={() => projectInput.current?.click()}
            title="Import a project (Ctrl+O)"
          >
            <Upload size={15} />
            Import
          </button>
          <button
            type="button"
            className="button primary"
            onClick={exportProject}
            title="Export the project as JSON (Ctrl+S)"
          >
            <ArrowDownToLine size={15} />
            Export
          </button>
          {diagnostics.hardware ? (
            <Stop diagnostics={diagnostics} />
          ) : (
            <button
              type="button"
              className="link-state"
              title="Open Vehicle settings. The adapter is only open during an explicit diagnostic operation."
              onClick={() => setView('vehicle')}
            >
              <i aria-hidden="true" />
              {isDesktop ? 'Adapter idle' : 'Offline preview'}
            </button>
          )}
        </div>
      </header>

      <main className={`stage stage-${view}`}>
        {view === 'calibrate' && (
          <div className="calibrate">
            <MapLibrary
              maps={project.maps}
              activeId={map.id}
              changedCounts={changedByMap}
              onSelect={selectMap}
            />
            <section className="panel workbench" aria-label={`${map.name} editor`}>
              <header className="workbench-head">
                <div className="workbench-title">
                  <span className="eyebrow">
                    {map.category} · {size.cols} × {size.rows} · {map.unit}
                  </span>
                  <h1>
                    <span className="title-text" title={map.name}>
                      {map.name}
                    </span>
                    <span className="tag tag-sim">Synthetic</span>
                  </h1>
                  <p title={map.description}>{map.description}</p>
                </div>
                <div className="workbench-tools">
                  {comparison && (
                    <span
                      className="compare-chip"
                      title={`Differences are measured against ${comparison}`}
                    >
                      <span>vs {comparison}</span>
                      <button type="button" onClick={stopComparing} aria-label="Stop comparing">
                        <X size={12} />
                      </button>
                    </span>
                  )}
                  <div className="segmented" role="group" aria-label="Layout">
                    {LAYOUTS.map(({ id, label, icon: Icon }) => (
                      <button
                        type="button"
                        key={id}
                        className={layout === id ? 'active' : ''}
                        aria-pressed={layout === id}
                        onClick={() => setLayout(id)}
                      >
                        <Icon size={14} aria-hidden="true" />
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={deltaActive ? 'toggle on' : 'toggle'}
                    aria-pressed={deltaActive}
                    disabled={!mapChanged}
                    onClick={() => setShowDelta(!deltaActive)}
                    title={
                      comparison
                        ? `Show each cell's difference from ${comparison}`
                        : "Show each cell's difference from the loaded project"
                    }
                  >
                    <Diff size={14} aria-hidden="true" />
                    Changes
                    {mapChanged > 0 && <b>{mapChanged}</b>}
                  </button>
                  {layout !== 'table' && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Reset 3D view"
                      title="Reset 3D view"
                      onClick={() => setResetKey((key) => key + 1)}
                    >
                      <Maximize2 size={15} />
                    </button>
                  )}
                </div>
              </header>
              <div className={`workbench-body layout-${layout}`}>
                {layout !== 'surface' && (
                  <div className="table-pane">
                    <TableEditor
                      map={map}
                      baseline={baselineMap}
                      changed={changed}
                      selection={selection}
                      onSelectionChange={setSelection}
                      onApply={applyToSelection}
                      onError={reportError}
                      onCopied={copied}
                      decimals={decimals}
                      step={step}
                      showDelta={deltaActive}
                      comparing={!!comparison}
                      trace={traceCell}
                    />
                  </div>
                )}
                {layout !== 'table' && (
                  <div className="surface-pane">
                    <Suspense fallback={<div className="surface-loading">Loading 3D view…</div>}>
                      <MapSurface
                        map={map}
                        range={range}
                        focus={selection.focus}
                        onSelect={selectFromSurface}
                        resetKey={resetKey}
                        decimals={decimals}
                        trace={trace}
                        theme={theme}
                      />
                    </Suspense>
                    <div className="surface-hud" aria-hidden="true">
                      <span>
                        Drag to orbit · scroll to zoom · click to select · Shift-click to extend
                      </span>
                      {tracing && (
                        <span className="trace-chip">
                          <i />
                          Simulated operating point
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
              <footer className="workbench-foot">
                <div
                  className="legend"
                  aria-label={`Color scale from ${heatLow} to ${heatHigh} ${map.unit}`}
                >
                  <span>{formatValue(heatLow, decimals)}</span>
                  <i
                    style={{
                      background: `linear-gradient(90deg, ${[0, 0.25, 0.5, 0.75, 1].map((t) => heatColor(t)).join(', ')})`,
                    }}
                  />
                  <span>
                    {formatValue(heatHigh, decimals)} {map.unit}
                  </span>
                </div>
                <span
                  className="foot-note baseline-note"
                  title={comparison ? 'Compared with ' + comparison : undefined}
                >
                  {changed ? (
                    <>
                      <span className="changed-key" aria-hidden="true" />
                      <span>
                        {comparison ? `Differs from ${comparison}` : 'Changed since load'}
                      </span>
                    </>
                  ) : comparison ? (
                    'No compatible baseline in this comparison'
                  ) : (
                    'No baseline for this table'
                  )}
                </span>
                <span className="foot-note">
                  Step {step} {map.unit}
                </span>
              </footer>
            </section>
            <Inspector
              map={map}
              baseline={baselineMap}
              changed={changed}
              selection={selection}
              decimals={decimals}
              step={step}
              onStepChange={changeStep}
              comparing={!!comparison}
              onApply={applyToSelection}
              onError={reportError}
            />
          </div>
        )}
        {view === 'live' && liveMode === 'diagnostics' && (
          <DiagnosticView
            diagnostics={diagnostics}
            sourceSwitch={sourceSwitch}
            onVehicle={() => setView('vehicle')}
          />
        )}
        {view === 'live' && liveMode === 'simulation' && (
          <LiveView
            sourceSwitch={sourceSwitch}
            samples={samples}
            playing={playing}
            onTogglePlaying={() => setPlaying((value) => !value)}
            onExport={exportLog}
            map={map}
            onOpenMap={() => setView('calibrate')}
          />
        )}
        {view === 'vehicle' && (
          <VehicleView project={project} diagnostics={diagnostics} onViewCapture={showCapture} />
        )}
        {view === 'files' && (
          <FilesView
            project={project}
            dirty={dirty}
            images={images}
            theme={theme}
            onChooseProject={() => projectInput.current?.click()}
            onImportFile={(file) => void importProject(file)}
            onExport={exportProject}
            onChooseFirmware={() => firmwareInput.current?.click()}
            onReset={resetDemo}
            comparison={comparison}
            onChooseComparison={() => compareInput.current?.click()}
            onCompareFile={(file) => void compareWith(file)}
            onStopComparing={stopComparing}
          />
        )}
        {view === 'sessions' && (
          <div className="view-scroll">
            <div className="view-inner">
              <header className="view-head">
                <div>
                  <h1>AI &amp; test sessions</h1>
                  <p>Plan a measured workflow, with an open interface for your tools.</p>
                </div>
              </header>
              <SessionPlanner
                onApplyProposal={applyProposal}
                project={project}
                capture={diagnostics.capture}
                notify={notify}
              />
            </div>
          </div>
        )}
      </main>

      <footer className="statusbar">
        <span className="status-env">
          <i className={isDesktop ? 'desktop' : ''} aria-hidden="true" />
          {isDesktop ? 'Desktop · read-only diagnostics' : 'Browser preview · offline'}
        </span>
        <span className="status-message" role="status" aria-live="polite">
          {diagnostics.task ? taskLabel[diagnostics.task] + '…' : status}
        </span>
        {view === 'calibrate' && <span className="status-selection">{selectionSummary}</span>}
        <span className="status-edits">
          {history.past.length} edit{history.past.length === 1 ? '' : 's'} · {totalChanged} changed
        </span>
      </footer>

      <input
        type="file"
        accept=".json,application/json"
        className="visually-hidden"
        ref={projectInput}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void importProject(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <input
        type="file"
        accept=".json,application/json"
        className="visually-hidden"
        ref={compareInput}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void compareWith(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <input
        type="file"
        accept=".bin,.rom,.hex,.dat,application/octet-stream"
        className="visually-hidden"
        ref={firmwareInput}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void images.inspect(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
      <CloseGuard dirty={dirty} diagnostics={diagnostics} onLogs={showCapture} notify={notify} />
      {notice && (
        <div
          key={notice.id}
          className={`toast ${notice.kind}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.kind === 'success' ? (
            <Check size={17} aria-hidden="true" />
          ) : notice.kind === 'error' ? (
            <CircleAlert size={17} aria-hidden="true" />
          ) : (
            <Info size={17} aria-hidden="true" />
          )}
          <span>{notice.text}</span>
          <button type="button" aria-label="Dismiss notification" onClick={() => setNotice(null)}>
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
