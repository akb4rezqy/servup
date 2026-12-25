import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { MonitoringSkeleton } from '../components/skeleton';
import { EmptyState, ErrorState } from '../components/ui';
import { errorMessage, formatBytes, formatDateTime, formatPercent } from '../format';
import type { HistoryRange, MetricSummary, MetricsHistory } from '../types';

const RANGES: HistoryRange[] = ['1h', '6h', '24h', '7d', '30d'];

interface SeriesDef {
  key: 'cpu' | 'memory' | 'disk' | 'load' | 'rxRate' | 'txRate';
  label: string;
  color: string;
  format: (value: number) => string;
}

const PERCENT_SERIES: SeriesDef[] = [
  { key: 'cpu', label: 'CPU', color: 'var(--chart-cpu)', format: formatPercent },
  { key: 'memory', label: 'Memory', color: 'var(--chart-memory)', format: formatPercent },
  { key: 'disk', label: 'Disk', color: 'var(--chart-disk)', format: formatPercent },
];
const LOAD_SERIES: SeriesDef[] = [
  {
    key: 'load',
    label: 'Load average (1 min)',
    color: 'var(--chart-load)',
    format: (value) => value.toFixed(2),
  },
];
const NETWORK_SERIES: SeriesDef[] = [
  {
    key: 'rxRate',
    label: 'Received',
    color: 'var(--chart-rx)',
    format: (value) => `${formatBytes(value)}/s`,
  },
  {
    key: 'txRate',
    label: 'Sent',
    color: 'var(--chart-tx)',
    format: (value) => `${formatBytes(value)}/s`,
  },
];

export function Monitoring({ serverId }: { serverId: string }) {
  const [range, setRange] = useState<HistoryRange>('24h');
  const [history, setHistory] = useState<MetricsHistory | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      setHistory(await api.metricsHistory(serverId, range));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  }, [serverId, range]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div className="toolbar">
        <div className="range-picker" role="group" aria-label="History range">
          {RANGES.map((value) => (
            <button
              key={value}
              type="button"
              className={`range-btn${range === value ? ' range-btn-active' : ''}`}
              aria-pressed={range === value}
              onClick={() => setRange(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={refreshing}>
            <RefreshIcon />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {history === null && !loadError ? <MonitoringSkeleton /> : null}
      {loadError && history === null ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : null}
      {loadError && history !== null ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}

      {history !== null && history.points.length === 0 ? (
        <EmptyState title="No monitoring data yet">
          <p>
            Servup is collecting data in the background; the first samples appear within a
            minute.
          </p>
        </EmptyState>
      ) : null}

      {history !== null && history.points.length > 0 ? (
        <>
          <div className="stat-row">
            <div className="stat-block">
              <span className="stat-label">Uptime</span>
              <span className="stat-value">
                {history.uptimePercent === null ? '—' : formatPercent(history.uptimePercent)}
              </span>
              <span className="stat-detail">last {history.range}</span>
            </div>
            <SummaryStat label="CPU" summary={history.summary.cpu} />
            <SummaryStat label="Memory" summary={history.summary.memory} />
            <SummaryStat label="Disk" summary={history.summary.disk} />
          </div>

          {history.downtime.length > 0 ? (
            <div className="downtime-box">
              <h3 className="section-title">Downtime</h3>
              <ul className="downtime-list">
                {history.downtime.slice(-8).map((period) => (
                  <li key={period.from}>
                    {formatDateTime(period.from)} – {formatDateTime(period.to)} (
                    {formatDuration(Date.parse(period.to) - Date.parse(period.from))})
                  </li>
                ))}
              </ul>
              {history.downtime.length > 8 ? (
                <p className="downtime-more">
                  and {history.downtime.length - 8} earlier period
                  {history.downtime.length - 8 === 1 ? '' : 's'} in this range
                </p>
              ) : null}
            </div>
          ) : null}

          <LineChart
            title="CPU, memory and disk"
            history={history}
            series={PERCENT_SERIES}
            yMax={100}
            yFormat={(value) => `${Math.round(value)}%`}
          />
          <LineChart
            title="Load average"
            history={history}
            series={LOAD_SERIES}
            yMax="auto"
            yFormat={(value) => value.toFixed(value >= 10 ? 0 : 1)}
          />
          <LineChart
            title="Network"
            history={history}
            series={NETWORK_SERIES}
            yMax="auto"
            yFormat={(value) => `${formatBytes(value)}/s`}
          />
        </>
      ) : null}
    </div>
  );
}

function SummaryStat({ label, summary }: { label: string; summary: MetricSummary | null }) {
  return (
    <div className="stat-block">
      <span className="stat-label">{label}</span>
      <span className="stat-value">{summary ? formatPercent(summary.avg) : '—'}</span>
      <span className="stat-detail">
        {summary
          ? `avg · min ${formatPercent(summary.min)} · max ${formatPercent(summary.max)}`
          : 'no samples'}
      </span>
    </div>
  );
}

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatTick(at: number, range: HistoryRange): string {
  const date = new Date(at);
  if (range === '30d') {
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  if (range === '7d') {
    return date.toLocaleString(undefined, {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

// Smallest 1/2/5 x 10^n ceiling above the value, so auto-scaled axes land on
// round numbers instead of whatever the peak happened to be.
function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 5, 10]) {
    if (value <= step * power) return step * power;
  }
  return 10 * power;
}

interface LineChartProps {
  title: string;
  history: MetricsHistory;
  series: SeriesDef[];
  yMax: number | 'auto';
  yFormat: (value: number) => string;
}

// Hand-drawn SVG chart: no chart library, so the panel stays light. Offline
// samples and sampling gaps break the line; downtime periods are shaded.
function LineChart({ title, history, series, yMax, yFormat }: LineChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next && next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const from = Date.parse(history.from);
  const to = Date.parse(history.to);
  const points = useMemo(
    () => history.points.map((point) => ({ ...point, atMs: Date.parse(point.at) })),
    [history.points],
  );

  const height = 190;
  const padLeft = 52;
  const padRight = 10;
  const padTop = 10;
  const padBottom = 24;
  const plotWidth = Math.max(width - padLeft - padRight, 10);
  const plotHeight = height - padTop - padBottom;

  const peak = Math.max(
    0,
    ...points.flatMap((point) =>
      series.map((def) => point[def.key]).filter((v): v is number => v !== null),
    ),
  );
  const top = yMax === 'auto' ? niceCeiling(peak * 1.1) : yMax;
  const x = (at: number) => padLeft + ((at - from) / (to - from)) * plotWidth;
  const y = (value: number) => padTop + plotHeight - (value / top) * plotHeight;

  // Break the line where sampling stopped (Servup down, server added
  // mid-range). The median interval adapts to the poll cadence and to the
  // downsampled tiers, so no fixed threshold is baked in.
  const gapLimit = useMemo(() => {
    if (points.length < 3) return Number.POSITIVE_INFINITY;
    const intervals = points
      .slice(1)
      .map((point, index) => point.atMs - points[index].atMs)
      .sort((a, b) => a - b);
    const median = intervals[Math.floor(intervals.length / 2)];
    return median * 3.5;
  }, [points]);

  function seriesPath(def: SeriesDef): string {
    let path = '';
    let drawing = false;
    let previousAt = 0;
    for (const point of points) {
      const value = point.online ? point[def.key] : null;
      if (value === null || point.atMs - previousAt > gapLimit) {
        drawing = false;
      }
      if (value !== null) {
        path += `${drawing ? 'L' : 'M'}${x(point.atMs).toFixed(1)},${y(value).toFixed(1)}`;
        drawing = true;
      }
      previousAt = point.atMs;
    }
    return path;
  }

  const yTicks = yMax === 'auto' ? [0, 0.25, 0.5, 0.75, 1].map((f) => top * f) : [0, 25, 50, 75, 100];
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => from + (to - from) * f);
  const hoverPoint = hoverIndex !== null ? points[hoverIndex] : null;

  function handlePointer(event: React.PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = from + ((event.clientX - rect.left - padLeft) / plotWidth) * (to - from);
    let nearest = 0;
    let nearestDistance = Number.POSITIVE_INFINITY;
    points.forEach((point, index) => {
      const distance = Math.abs(point.atMs - at);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = index;
      }
    });
    setHoverIndex(nearest);
  }

  const latestValue = (def: SeriesDef): number | null => {
    for (let index = points.length - 1; index >= 0; index -= 1) {
      const value = points[index].online ? points[index][def.key] : null;
      if (value !== null) return value;
    }
    return null;
  };

  return (
    <section className="chart-panel">
      <div className="chart-head">
        <h3>{title}</h3>
        <div className="chart-legend">
          {series.map((def) => {
            const latest = latestValue(def);
            return (
              <span key={def.key} className="legend-item">
                <span className="legend-swatch" style={{ background: def.color }} />
                {def.label}
                {latest !== null ? <span className="legend-value">{def.format(latest)}</span> : null}
              </span>
            );
          })}
        </div>
      </div>
      <div className="chart-wrap" ref={wrapRef}>
        <svg
          className="chart"
          width={width}
          height={height}
          role="img"
          aria-label={`${title} chart, last ${history.range}`}
          onPointerMove={handlePointer}
          onPointerDown={handlePointer}
          onPointerLeave={() => setHoverIndex(null)}
        >
          {history.downtime.map((period) => {
            const start = Math.max(Date.parse(period.from), from);
            const end = Math.min(Date.parse(period.to), to);
            if (end <= start) return null;
            return (
              <rect
                key={period.from}
                className="chart-downtime"
                x={x(start)}
                y={padTop}
                width={Math.max(x(end) - x(start), 1)}
                height={plotHeight}
              />
            );
          })}
          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                className="chart-grid"
                x1={padLeft}
                x2={padLeft + plotWidth}
                y1={y(tick)}
                y2={y(tick)}
              />
              <text className="chart-axis" x={padLeft - 6} y={y(tick) + 3} textAnchor="end">
                {yFormat(tick)}
              </text>
            </g>
          ))}
          {xTicks.map((tick, index) => (
            <text
              key={tick}
              className="chart-axis"
              x={x(tick)}
              y={height - 6}
              textAnchor={index === 0 ? 'start' : index === xTicks.length - 1 ? 'end' : 'middle'}
            >
              {formatTick(tick, history.range)}
            </text>
          ))}
          {series.map((def) => (
            <path
              key={def.key}
              d={seriesPath(def)}
              fill="none"
              stroke={def.color}
              strokeWidth={1.6}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {hoverPoint ? (
            <g>
              <line
                className="chart-guide"
                x1={x(hoverPoint.atMs)}
                x2={x(hoverPoint.atMs)}
                y1={padTop}
                y2={padTop + plotHeight}
              />
              {series.map((def) => {
                const value = hoverPoint.online ? hoverPoint[def.key] : null;
                if (value === null) return null;
                return (
                  <circle
                    key={def.key}
                    cx={x(hoverPoint.atMs)}
                    cy={y(value)}
                    r={3}
                    fill={def.color}
                  />
                );
              })}
            </g>
          ) : null}
        </svg>
        {hoverPoint ? (
          <div
            className="chart-tooltip"
            style={{
              left: `${Math.min(Math.max((x(hoverPoint.atMs) / width) * 100, 12), 88)}%`,
            }}
          >
            <p className="chart-tooltip-time">{formatDateTime(hoverPoint.at)}</p>
            {hoverPoint.online ? (
              series.map((def) => {
                const value = hoverPoint[def.key];
                return (
                  <p key={def.key}>
                    <span className="legend-swatch" style={{ background: def.color }} />
                    {def.label}: {value === null ? '—' : def.format(value)}
                  </p>
                );
              })
            ) : (
              <p>Offline</p>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}
