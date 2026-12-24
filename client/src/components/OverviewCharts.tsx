import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatNumber } from '../lib/format';
import type { AnalyticsTrendPoint } from '../lib/types';
import { EmptyState } from './ui';

export interface SeverityDatum {
  name: string;
  value: number;
  color: string;
}

const tooltipStyle = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 6,
  boxShadow: 'none',
  color: 'hsl(var(--foreground))',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 11,
} as const;

const axisTick = {
  fontSize: 11,
  fill: 'hsl(var(--muted-foreground))',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
} as const;

/**
 * Recharts is by far the heaviest dependency in the client, so the charts
 * live in their own component that Overview lazy-loads: stats and recent
 * reviews render first, charts stream in behind a skeleton.
 */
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
          <div className="mt-4 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                <CartesianGrid stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="date" tick={axisTick} axisLine={false} tickLine={false} />
                <YAxis tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="critical" name="Critical" stackId="1" stroke="#ef4444" strokeWidth={1.5} fill="#ef4444" fillOpacity={0.16} />
                <Area type="monotone" dataKey="warning" name="Warning" stackId="1" stroke="#f59e0b" strokeWidth={1.5} fill="#f59e0b" fillOpacity={0.16} />
                <Area type="monotone" dataKey="suggestion" name="Suggestion" stackId="1" stroke="hsl(var(--primary))" strokeWidth={1.5} fill="hsl(var(--primary))" fillOpacity={0.16} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-card p-5 text-card-foreground">
        <h2 className="text-sm font-semibold tracking-tight">Severity mix</h2>
        <p className="text-[13px] text-muted-foreground">All-time findings across connected repos</p>
        <div className="mt-2 h-56">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Tooltip contentStyle={tooltipStyle} />
              <Pie data={severityData} dataKey="value" nameKey="name" innerRadius={58} outerRadius={84} paddingAngle={1} stroke="hsl(var(--card))" strokeWidth={1}>
                {severityData.map((entry) => (
                  <Cell key={entry.name} fill={entry.color} />
                ))}
              </Pie>
              <Legend wrapperStyle={{ fontSize: 12 }} />
            </PieChart>
          </ResponsiveContainer>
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
