import { memo, useMemo, useState } from 'react';
import { Fuel, Search, Waves, X, Zap } from 'lucide-react';
import type { CalibrationMap } from '../domain';
import { heatColor, normalizer } from './palette';

const CATEGORIES = [
  { id: 'fuel', label: 'Fuel', icon: Fuel },
  { id: 'ignition', label: 'Ignition', icon: Zap },
  { id: 'airflow', label: 'Airflow', icon: Waves },
] as const;

const Thumbnail = memo(function Thumbnail({ values }: { values: number[][] }) {
  const heat = normalizer(values);
  const rows = values.length;
  const cols = values[0].length;
  return (
    <svg
      className="map-thumb"
      viewBox={`0 0 ${cols} ${rows}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {values.map((row, r) =>
        row.map((value, c) => (
          // Same orientation as the table: first Y breakpoint on the top row.
          <rect
            key={`${r}-${c}`}
            x={c}
            y={r}
            width={1.02}
            height={1.02}
            fill={heatColor(heat.at(value))}
          />
        )),
      )}
    </svg>
  );
});

interface Props {
  maps: CalibrationMap[];
  activeId: string;
  changedCounts: Record<string, number>;
  onSelect: (id: string) => void;
}

function MapLibrary({ maps, activeId, changedCounts, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle
      ? maps.filter((map) =>
          `${map.name} ${map.category} ${map.unit} ${map.description}`
            .toLowerCase()
            .includes(needle),
        )
      : maps;
  }, [maps, query]);

  return (
    <aside className="panel library" aria-label="Calibration tables">
      <div className="panel-head">
        <h2>Tables</h2>
        <span className="count">{maps.length}</span>
      </div>
      <label className="search-field">
        <Search size={14} aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter tables"
          aria-label="Filter tables"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setQuery('');
          }}
        />
        {query && (
          <button
            type="button"
            className="clear"
            onClick={() => setQuery('')}
            aria-label="Clear filter"
          >
            <X size={13} />
          </button>
        )}
      </label>
      <div className="library-groups">
        {CATEGORIES.map(({ id, label, icon: Icon }) => {
          const items = filtered.filter((map) => map.category === id);
          if (!items.length) return null;
          return (
            <section key={id} className="library-group">
              <h3>
                <Icon size={13} aria-hidden="true" />
                {label}
                <span>{items.length}</span>
              </h3>
              <ul>
                {items.map((map) => {
                  const changed = changedCounts[map.id] ?? 0;
                  const active = map.id === activeId;
                  return (
                    <li key={map.id}>
                      <button
                        type="button"
                        className={active ? 'library-item active' : 'library-item'}
                        aria-current={active ? 'true' : undefined}
                        onClick={() => onSelect(map.id)}
                      >
                        <Thumbnail values={map.values} />
                        <span className="library-text">
                          <span className="library-name">{map.name}</span>
                          <small>
                            {map.xAxis.values.length} × {map.yAxis.values.length} · {map.unit}
                          </small>
                        </span>
                        {changed > 0 && (
                          <span className="changed-badge" title={`${changed} changed cells`}>
                            {changed}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
        {!filtered.length && <p className="empty">No tables match “{query}”.</p>}
      </div>
      <p className="library-note">
        Synthetic demonstration tables for learning the editor. They are not read from a vehicle.
      </p>
    </aside>
  );
}

export default memo(MapLibrary);
