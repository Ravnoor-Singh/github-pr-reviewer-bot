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
import { Card, EmptyState } from './ui';

export interface SeverityDatum {
  name: string;
  value: number;
  color: string;
}

const tooltipStyle = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 12,
  color: 'hsl(var(--foreground))',
  fontSize: 12,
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
      <Card className="p-5 lg:col-span-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h2 className="text-base font-bold">Findings trend</h2>
          <span className="text-[13px] text-muted-foreground">Stacked by severity, per day</span>
        </div>
        {trend.length === 0 ? (
          <EmptyState title="No trend data yet" description="Once reviews run, daily findings by severity will chart here." />
        ) : (
          <div className="mt-4 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trend} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip contentStyle={tooltipStyle} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="critical" name="Critical" stackId="1" stroke="#ef4444" fill="#ef4444" fillOpacity={0.55} />
                <Area type="monotone" dataKey="warning" name="Warning" stackId="1" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.5} />
                <Area type="monotone" dataKey="suggestion" name="Suggestion" stackId="1" stroke="#0ea5e9" fill="#0ea5e9" fillOpacity={0.45} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="text-base font-bold">Severity mix</h2>
        <p className="text-[13px] text-muted-foreground">All-time findings across connected repos</p>
        <div className="mt-2 h-56">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Tooltip contentStyle={tooltipStyle} />
              <Pie data={severityData} dataKey="value" nameKey="name" innerRadius={58} outerRadius={84} paddingAngle={3} strokeWidth={0}>
                {severityData.map((entry) => (
                  <Cell key={entry.name} fill={entry.color} />
                ))}
              </Pie>
              <Legend wrapperStyle={{ fontSize: 12 }} />
            </PieChart>
          </ResponsiveContainer>
        </div>
        <div className="mt-1 space-y-1.5 text-sm">
          {severityData.map((entry) => (
            <p key={entry.name} className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: entry.color }} />
              <span className="text-muted-foreground">{entry.name}</span>
              <span className="ml-auto font-bold">{formatNumber(entry.value)}</span>
            </p>
          ))}
        </div>
      </Card>
    </div>
  );
}
