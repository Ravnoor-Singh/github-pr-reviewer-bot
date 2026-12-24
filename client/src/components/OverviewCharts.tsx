import { useMemo, useState } from 'react';
import { formatNumber } from '../lib/format';
import type { AnalyticsTrendPoint } from '../lib/types';
import { EmptyState } from './ui';

export interface SeverityDatum {
  name: string;
  value: number;
  color: string;
}

/**
 * Hand-rolled SVG charts. Recharts (+ d3) cost ~114 kB gzip for two simple
 * visuals; these stacked-area and donut renderers are ~2 kB, need no
 * dependency, and match the flat hairline design system exactly.
 */
const SERIES = [
  { key: 'critical', name: 'Critical', color: '#ef4444' },
  { key: 'warning', name: 'Warning', color: '#f59e0b' },
  { key: 'suggestion', name: 'Suggestion', color: 'hsl(var(--primary))' },
] as const;

const W = 640;
const H = 288;
const PAD = { top: 10, right: 8, bottom: 24, left: 30 };

function TrendChart({ trend }: { trend: AnalyticsTrendPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const { paths, max, ticks } = useMemo(() => {
    const totals = trend.map((p) => p.critical + p.warning + p.suggestion);
    const peak = Math.max(1, ...totals);
    const niceMax = Math.ceil(peak / 4) * 4;
    const iw = W - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const x = (i: number) => PAD.left + (trend.length === 1 ? iw / 2 : (i / (trend.length - 1)) * iw);
    const y = (v: number) => PAD.top + ih - (v / niceMax) * ih;
    let base = trend.map(() => 0);
    const built = SERIES.map((s) => {
      const top = trend.map((p, i) => (base[i] ?? 0) + p[s.key]);
      const line = top.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
      const bottom = base
        .map((_, i) => `L${x(trend.length - 1 - i).toFixed(1)},${y(base[trend.length - 1 - i] ?? 0).toFixed(1)}`)
        .join(' ');
      base = top;
      return { ...s, d: `${line} ${bottom} Z`, line };
    });
    return { paths: built, max: niceMax, ticks: [0, niceMax / 2, niceMax].map((v) => ({ v, y: y(v) })) };
  }, [trend]);

  const iw = W - PAD.left - PAD.right;
  const hoverPoint = hover !== null ? trend[hover] : undefined;
  const hoverX = hover !== null ? PAD.left + (trend.length === 1 ? iw / 2 : (hover / (trend.length - 1)) * iw) : 0;

  return (
    <div className="relative mt-4">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-72 w-full"
        role="img"
        aria-label={`Findings trend, peak ${max} per day`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - rect.left) / rect.width) * W;
          const i = Math.round(((px - PAD.left) / iw) * (trend.length - 1));
          setHover(Math.max(0, Math.min(trend.length - 1, i)));
        }}
      >
        {ticks.map((t) => (
          <g key={t.v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={t.y} y2={t.y} stroke="hsl(var(--border))" strokeWidth="1" />
            <text x={PAD.left - 6} y={t.y + 3} textAnchor="end" fontSize="11" fill="hsl(var(--muted-foreground))" fontFamily="ui-monospace, monospace">
              {t.v}
            </text>
          </g>
        ))}
        {paths.map((p) => (
          <g key={p.key}>
            <path d={p.d} fill={p.color} fillOpacity="0.16" />
            <path d={p.line} fill="none" stroke={p.color} strokeWidth="1.5" />
          </g>
        ))}
        {hover !== null && (
          <line x1={hoverX} x2={hoverX} y1={PAD.top} y2={H - PAD.bottom} stroke="hsl(var(--muted-foreground))" strokeWidth="1" strokeDasharray="3 3" />
        )}
        {trend.map((p, i) =>
          i % Math.ceil(trend.length / 7) === 0 || i === trend.length - 1 ? (
            <text
              key={p.date}
              x={PAD.left + (trend.length === 1 ? iw / 2 : (i / (trend.length - 1)) * iw)}
              y={H - 6}
              textAnchor="middle"
              fontSize="11"
              fill="hsl(var(--muted-foreground))"
              fontFamily="ui-monospace, monospace"
            >
              {p.date}
            </text>
          ) : null,
        )}
      </svg>
      {hoverPoint && (
        <div
          className="pointer-events-none absolute top-0 rounded-md border border-border bg-card px-2.5 py-1.5 font-mono text-[11px] text-card-foreground"
          style={{ left: `${Math.min(82, Math.max(2, (hoverX / W) * 100))}%` }}
        >
          <p className="text-muted-foreground">{hoverPoint.date}</p>
          {SERIES.map((s) => (
            <p key={s.key}>
              {s.name}: {hoverPoint[s.key]}
            </p>
          ))}
        </div>
      )}
      <div className="mt-1 flex gap-4 text-xs text-muted-foreground">
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

function Donut({ data }: { data: SeverityDatum[] }) {
  const total = data.reduce((sum, d) => sum + d.value, 0);
  const r = 71;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <svg viewBox="0 0 200 200" className="mx-auto h-56 w-56" role="img" aria-label={`Severity mix, ${total} findings`}>
      {total === 0 ? (
        <circle cx="100" cy="100" r={r} fill="none" stroke="hsl(var(--border))" strokeWidth="26" />
      ) : (
        data.map((d) => {
          const frac = d.value / total;
          const dash = Math.max(0, frac * c - 2);
          const el = (
            <circle
              key={d.name}
              cx="100"
              cy="100"
              r={r}
              fill="none"
              stroke={d.color}
              strokeWidth="26"
              strokeDasharray={`${dash} ${c - dash}`}
              strokeDashoffset={-offset * c}
              transform="rotate(-90 100 100)"
            />
          );
          offset += frac;
          return el;
        })
      )}
      <text x="100" y="96" textAnchor="middle" fontSize="22" fontWeight="600" fill="hsl(var(--foreground))" fontFamily="ui-monospace, monospace">
        {formatNumber(total)}
      </text>
      <text x="100" y="114" textAnchor="middle" fontSize="11" fill="hsl(var(--muted-foreground))">
        findings
      </text>
    </svg>
  );
}

export function OverviewCharts({
  trend,
  severityData,
}: {
  trend: AnalyticsTrendPoint[];
  severityData: SeverityDatum[];
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <section className="rounded-lg border border-border bg-card p-5 text-card-foreground lg:col-span-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-sm font-semibold tracking-tight">Findings trend</h2>
          <span className="text-[13px] text-muted-foreground">Stacked by severity, per day</span>
        </div>
        {trend.length === 0 ? (
          <EmptyState title="No trend data yet" description="Once reviews run, daily findings by severity will chart here." />
        ) : (
          <TrendChart trend={trend} />
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-5 text-card-foreground">
        <h2 className="text-sm font-semibold tracking-tight">Severity mix</h2>
        <p className="text-[13px] text-muted-foreground">All-time findings across connected repos</p>
        <div className="mt-2">
          <Donut data={severityData} />
        </div>
        <div className="mt-1 divide-y divide-border text-sm">
          {severityData.map((entry) => (
            <p key={entry.name} className="flex items-center gap-2 py-1.5">
              <span className="h-2 w-2 rounded-[2px]" style={{ backgroundColor: entry.color }} />
              <span className="text-muted-foreground">{entry.name}</span>
              <span className="ml-auto font-mono text-[13px]">{formatNumber(entry.value)}</span>
            </p>
          ))}
        </div>
      </section>
    </div>
  );
}
