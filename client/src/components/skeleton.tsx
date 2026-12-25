import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

/* Skeleton placeholders shaped like the content they stand in for, so async
   regions hold their layout instead of collapsing to a spinner. Blocks pulse
   opacity only; the global prefers-reduced-motion rule stills them. */

const SHOW_DELAY_MS = 150;

function useDelayedVisible(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), SHOW_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return visible;
}

interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  className?: string;
  style?: CSSProperties;
}

export function Skeleton({ width, height = 12, radius = 4, className, style }: SkeletonProps) {
  return (
    <span
      className={`skeleton${className ? ` ${className}` : ''}`}
      style={{ width, height, borderRadius: radius, ...style }}
      aria-hidden="true"
    />
  );
}

/* Anti-flicker: fast loads never paint a skeleton. Until the delay passes the
   region stays empty but announced, so screen readers still hear the label. */
export function SkeletonRegion({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const visible = useDelayedVisible();
  return (
    <div className={className} aria-busy="true">
      <span className="sr-only" role="status">
        {label}
      </span>
      {visible ? <div aria-hidden="true">{children}</div> : null}
    </div>
  );
}

function Line({ width, height = 12 }: { width: number | string; height?: number }) {
  return <Skeleton width={width} height={height} />;
}

function MeterSkeleton() {
  return (
    <div>
      <div className="skeleton-row" style={{ marginBottom: 6 }}>
        <Line width={52} height={10} />
        <Line width={86} height={10} />
      </div>
      <Skeleton height={6} radius={999} />
    </div>
  );
}

function ToolbarSkeleton({ actions = 1 }: { actions?: number }) {
  return (
    <div className="toolbar">
      <Line width={150} height={14} />
      <div className="toolbar-actions">
        {Array.from({ length: actions }, (_, index) => (
          <Skeleton key={index} width={92} height={36} radius={6} />
        ))}
      </div>
    </div>
  );
}

export function FleetSkeleton() {
  return (
    <SkeletonRegion label="Loading server status…">
      <div className="card-grid">
        {[0, 1, 2].map((card) => (
          <div key={card} className="server-card skeleton-card">
            <div className="server-card-main">
              <div className="server-card-head">
                <Line width="46%" height={16} />
                <div className="server-card-head-actions">
                  <Skeleton width={72} height={22} radius={999} />
                  <Skeleton width={32} height={32} radius={6} />
                </div>
              </div>
              <div style={{ marginTop: 8 }}>
                <Line width="62%" height={12} />
              </div>
              <div style={{ marginTop: 10 }}>
                <Line width="78%" height={12} />
              </div>
              <div className="server-meters">
                <MeterSkeleton />
                <MeterSkeleton />
                <MeterSkeleton />
              </div>
              <div className="sparkline-wrap">
                <Line width={96} height={10} />
                <Skeleton height={28} radius={6} style={{ marginTop: 6 }} />
              </div>
            </div>
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

const ROW_WIDTHS = [82, 64, 74, 56, 88, 68, 78, 60];

interface TableSkeletonProps {
  label: string;
  columns?: number[];
  rows?: number;
  toolbarActions?: number;
  sectionTitle?: boolean;
  secondTableRows?: number;
}

export function TableSkeleton({
  label,
  columns = [28, 22, 16, 34],
  rows = 6,
  toolbarActions = 1,
  sectionTitle = false,
  secondTableRows,
}: TableSkeletonProps) {
  const table = (rowCount: number, offset: number) => (
    <div className="table-scroll skeleton-table">
      <div className="skeleton-table-head">
        {columns.map((width, index) => (
          <Skeleton key={index} width={`${Math.min(width, 90)}%`} height={10} />
        ))}
      </div>
      {Array.from({ length: rowCount }, (_, row) => (
        <div key={row} className="skeleton-table-row">
          {columns.map((width, index) => (
            <Skeleton
              key={index}
              width={`${Math.min(width, ROW_WIDTHS[(row + index + offset) % ROW_WIDTHS.length])}%`}
              height={12}
            />
          ))}
        </div>
      ))}
    </div>
  );
  return (
    <SkeletonRegion label={label}>
      <ToolbarSkeleton actions={toolbarActions} />
      {sectionTitle ? (
        <div style={{ margin: '22px 0 10px' }}>
          <Line width={120} height={15} />
        </div>
      ) : null}
      {table(rows, 0)}
      {secondTableRows ? (
        <>
          <div style={{ margin: '22px 0 10px' }}>
            <Line width={96} height={15} />
          </div>
          {table(secondTableRows, 3)}
        </>
      ) : null}
    </SkeletonRegion>
  );
}

export function OverviewSkeleton() {
  return (
    <SkeletonRegion label="Loading server…">
      <div className="detail-header">
        <div className="detail-title">
          <Line width={180} height={22} />
          <Skeleton width={72} height={22} radius={999} />
        </div>
        <div style={{ marginTop: 8 }}>
          <Line width={230} height={12} />
        </div>
      </div>
      <div className="toolbar">
        <Line width={170} height={14} />
        <div className="toolbar-actions">
          <Skeleton width={92} height={36} radius={6} />
        </div>
      </div>
      <div className="overview-meters">
        <MeterSkeleton />
        <MeterSkeleton />
        <MeterSkeleton />
      </div>
      <div className="detail-list skeleton-detail-list">
        {[58, 72, 64, 44, 80, 40, 76, 70].map((width, index) => (
          <div key={index}>
            <Line width={110} height={12} />
            <Line width={`${width}%`} height={12} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function MonitoringSkeleton() {
  return (
    <SkeletonRegion label="Loading monitoring history…">
      <div className="stat-row">
        {[0, 1, 2, 3].map((index) => (
          <div key={index} className="stat-block">
            <Line width={64} height={10} />
            <div style={{ marginTop: 6 }}>
              <Line width={84} height={24} />
            </div>
            <div style={{ marginTop: 6 }}>
              <Line width="72%" height={11} />
            </div>
          </div>
        ))}
      </div>
      {[0, 1, 2].map((index) => (
        <div key={index} className="chart-panel">
          <div className="chart-head">
            <Line width={150} height={14} />
            <div className="chart-legend">
              <Line width={92} height={11} />
              <Line width={92} height={11} />
            </div>
          </div>
          <Skeleton height={index === 0 ? 190 : 140} radius={6} />
        </div>
      ))}
    </SkeletonRegion>
  );
}

export function AppListSkeleton() {
  return (
    <SkeletonRegion label="Loading apps…">
      <ToolbarSkeleton actions={2} />
      <div className="app-list">
        {[0, 1].map((index) => (
          <div key={index} className="app-card">
            <div className="app-card-title">
              <Line width={150} height={16} />
              <Skeleton width={72} height={22} radius={999} />
            </div>
            <div style={{ marginTop: 10 }}>
              <Line width="64%" height={12} />
            </div>
            <div style={{ marginTop: 8 }}>
              <Line width="48%" height={12} />
            </div>
            <div className="app-card-actions">
              <Skeleton width={84} height={34} radius={6} />
              <Skeleton width={76} height={34} radius={6} />
              <Skeleton width={76} height={34} radius={6} />
            </div>
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function DbConnectionsSkeleton() {
  return (
    <SkeletonRegion label="Loading database connections…">
      <ToolbarSkeleton actions={2} />
      <div className="db-connection-list">
        {[0, 1, 2].map((index) => (
          <div key={index} className="db-connection">
            <div className="skeleton-stack" style={{ flex: 1, minWidth: 180 }}>
              <Line width={150} height={14} />
              <Line width="52%" height={11} />
            </div>
            <Skeleton width={82} height={22} radius={999} />
            <Skeleton width={72} height={32} radius={6} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function ListSkeleton({ label, rows = 6 }: { label: string; rows?: number }) {
  return (
    <SkeletonRegion label={label}>
      <div className="skeleton-list">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className="skeleton-list-row">
            <Line width={`${ROW_WIDTHS[index % ROW_WIDTHS.length]}%`} height={12} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function LogSkeleton({ label, lines = 9 }: { label: string; lines?: number }) {
  return (
    <SkeletonRegion label={label}>
      <div className="log-output skeleton-log">
        {Array.from({ length: lines }, (_, index) => (
          <Skeleton
            key={index}
            width={`${[92, 78, 86, 64, 90, 72, 84, 58, 88][index % 9]}%`}
            height={11}
          />
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function PanelSkeleton({ label, fields = 2 }: { label: string; fields?: number }) {
  return (
    <SkeletonRegion label={label}>
      <div>
        <div className="skeleton-stack" style={{ gap: 8 }}>
          <Line width="92%" height={12} />
          <Line width="84%" height={12} />
          <Line width="58%" height={12} />
        </div>
        {Array.from({ length: fields }, (_, index) => (
          <div key={index} style={{ marginTop: 16 }}>
            <Line width={92} height={12} />
            <Skeleton height={38} radius={6} style={{ marginTop: 7 }} />
          </div>
        ))}
        <div className="skeleton-stack" style={{ marginTop: 18, gap: 14 }}>
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="skeleton-row">
              <div className="skeleton-row" style={{ justifyContent: 'flex-start', gap: 8 }}>
                <Skeleton width={16} height={16} radius={4} />
                <Line width={150} height={12} />
              </div>
              <Skeleton width={72} height={34} radius={6} />
            </div>
          ))}
        </div>
      </div>
    </SkeletonRegion>
  );
}

export function DetailListSkeleton({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <SkeletonRegion label={label}>
      <div className="detail-list skeleton-detail-list">
        {Array.from({ length: rows }, (_, index) => (
          <div key={index}>
            <Line width={110} height={12} />
            <Line width={`${ROW_WIDTHS[index % ROW_WIDTHS.length]}%`} height={12} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function AuthSkeleton() {
  return (
    <SkeletonRegion label="Loading Servup…">
      <div className="auth-box">
        <div className="skeleton-row" style={{ justifyContent: 'flex-start', gap: 8 }}>
          <Skeleton width={22} height={22} radius={6} />
          <Line width={104} height={16} />
        </div>
        <div style={{ marginTop: 22 }}>
          <Line width={140} height={20} />
        </div>
        <div className="skeleton-stack" style={{ marginTop: 12, gap: 8 }}>
          <Line width="94%" height={12} />
          <Line width="72%" height={12} />
        </div>
        <div style={{ marginTop: 20 }}>
          <Line width={76} height={12} />
          <Skeleton height={40} radius={6} style={{ marginTop: 7 }} />
        </div>
        <Skeleton height={40} radius={6} style={{ marginTop: 18 }} />
      </div>
    </SkeletonRegion>
  );
}

export function FormTableSkeleton({ label }: { label: string }) {
  return (
    <SkeletonRegion label={label}>
      <ToolbarSkeleton actions={1} />
      <div style={{ margin: '0 0 10px' }}>
        <Line width={150} height={15} />
      </div>
      <div className="settings-panel">
        <div className="skeleton-row" style={{ alignItems: 'flex-end', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <Line width={76} height={12} />
            <Skeleton height={38} radius={6} style={{ marginTop: 7 }} />
          </div>
          <div style={{ flex: 2 }}>
            <Line width={76} height={12} />
            <Skeleton height={38} radius={6} style={{ marginTop: 7 }} />
          </div>
          <Skeleton width={84} height={38} radius={6} />
        </div>
      </div>
      <div style={{ margin: '22px 0 10px' }}>
        <Line width={130} height={15} />
      </div>
      <div className="table-scroll skeleton-table">
        <div className="skeleton-table-head">
          {[70, 45, 90, 60, 55].map((width, index) => (
            <Skeleton key={index} width={`${width}%`} height={10} />
          ))}
        </div>
        {Array.from({ length: 5 }, (_, row) => (
          <div key={row} className="skeleton-table-row">
            {[72, 48, 88, 62, 52].map((width, index) => (
              <Skeleton
                key={index}
                width={`${Math.min(width, ROW_WIDTHS[(row + index) % ROW_WIDTHS.length])}%`}
                height={12}
              />
            ))}
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}
