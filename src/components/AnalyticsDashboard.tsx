import { toast } from '../toast';
import { useMemo, useState } from 'react';
import {
  Activity,
  Download,
  MousePointerClick,
  Search,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AuthenticatedUser, WorkspaceViewId } from '../engine/rbac';
import {
  type InteractionCategory,
  type InteractionEvent,
  useInteractionAnalytics,
} from '../hooks/useInteractionAnalytics';

interface AnalyticsDashboardProps {
  currentUser: AuthenticatedUser;
}

const VIEW_LABELS: Record<WorkspaceViewId, string> = {
  queue: 'Review Queue',
  risk_overview: 'Risk Overview',
  abuse_refund: 'Abuse & Refund Intel',
  events_hub: 'Event Hub',
  evaluator: 'Live Simulator',
  rules: 'Rules & Tests',
  audit_logs: 'Audit Logs',
  email_reports: 'Email Reports',
  merchants: 'Merchants Scale',
  batch: 'Batch CLI',
  rest_api: 'REST API',
  integration: 'RMS Integration',
  images: 'Evidence Studio',
  analytics_dashboard: 'Analytics Dashboard',
  access_control: 'Access Control',
  team: 'My Team',
  connections: 'Connections',
  admin_panel: 'Admin Panel',
};

const CATEGORY_META: Record<
  InteractionCategory,
  { label: string; textClass: string }
> = {
  navigation: { label: 'Navigation', textClass: 'text-sky-400' },
  search: { label: 'Search', textClass: 'text-emerald-400' },
  config_change: { label: 'Config Change', textClass: 'text-amber-400' },
  queue_action: { label: 'Queue Action', textClass: 'text-pink-400' },
  tenant_scope: { label: 'Merchant Scope', textClass: 'text-neutral-300' },
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatMetadataInline(metadata?: InteractionEvent['metadata']): string {
  if (!metadata) return '';
  return Object.entries(metadata)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(' · ');
}

export function AnalyticsDashboard({ currentUser }: AnalyticsDashboardProps) {
  const { events, summary, clearEvents, exportCsv } = useInteractionAnalytics(currentUser);
  const [categoryFilter, setCategoryFilter] = useState<'all' | InteractionCategory>('all');
  const [logFilter, setLogFilter] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);

  const filteredEvents = useMemo(() => {
    const q = logFilter.trim().toLowerCase();
    return events.filter((ev) => {
      if (categoryFilter !== 'all' && ev.category !== categoryFilter) return false;
      if (!q) return true;
      const viewLabel = VIEW_LABELS[ev.view] ?? ev.view;
      return (
        ev.label.toLowerCase().includes(q) ||
        ev.action.toLowerCase().includes(q) ||
        ev.actorUserId.toLowerCase().includes(q) ||
        viewLabel.toLowerCase().includes(q) ||
        formatMetadataInline(ev.metadata).toLowerCase().includes(q)
      );
    });
  }, [events, categoryFilter, logFilter]);

  const handleExportCsv = () => {
    const csv = exportCsv();
    toast.success('CSV export downloaded');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `tudu-usage-analytics-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Header & 4-KPI Summary Strip */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800">
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-white">
              Platform Usage Analytics
            </h2>
            <p className="mt-0.5 text-xs text-neutral-400">
              Live operator interaction telemetry capturing navigation clicks, search queries,
              configuration changes, and queue actions across active sessions.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={events.length === 0}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-40 whitespace-nowrap cursor-pointer transition-colors"
            >
              <Download size={13} aria-hidden="true" />
              <span>Export CSV</span>
            </button>

            {confirmClear ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    clearEvents();
                    setConfirmClear(false);
                  }}
                  className="h-8 px-3 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer"
                >
                  Confirm Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClear(false)}
                  className="h-8 px-2.5 text-xs font-medium text-neutral-400 hover:text-white whitespace-nowrap cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClear(true)}
                disabled={events.length === 0}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-300 bg-black border border-neutral-800 rounded-md hover:border-red-500/50 hover:text-red-300 disabled:opacity-40 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Clear Log</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-neutral-800">
          <div className="p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Total Logged Events</span>
              <Activity size={13} className="text-neutral-500" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">
              {summary.totalEvents}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500 font-mono tabular-nums">
              {summary.uniqueOperators} active operator{summary.uniqueOperators === 1 ? '' : 's'}
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Navigation Clicks</span>
              <MousePointerClick size={13} className="text-sky-400" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">
              {summary.navigationCount}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500 font-mono tabular-nums">
              {summary.topViews.length} distinct view{summary.topViews.length === 1 ? '' : 's'} visited
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Search Queries</span>
              <Search size={13} className="text-emerald-400" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">
              {summary.searchCount}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500 font-mono tabular-nums">
              {summary.topSearchTerms.length} unique term{summary.topSearchTerms.length === 1 ? '' : 's'}
            </div>
          </div>

          <div className="p-4">
            <div className="flex items-center justify-between text-xs text-neutral-400">
              <span>Config Changes</span>
              <SlidersHorizontal size={13} className="text-amber-400" aria-hidden="true" />
            </div>
            <div className="mt-1.5 font-mono text-2xl font-semibold text-white tabular-nums">
              {summary.configChangeCount}
            </div>
            <div className="mt-1 text-[11px] text-neutral-500 font-mono tabular-nums">
              {summary.queueActionCount} queue · {summary.tenantScopeCount} scope updates
            </div>
          </div>
        </div>
      </section>

      {/* Activity Chart & Top Views / Search Insights */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Hourly Activity & Most Visited Views */}
        <section className="lg:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 flex flex-col">
          <div className="px-5 py-3.5 flex items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-white">
                Interaction Volume (Last 6 Hours)
              </h3>
              <p className="text-[11px] text-neutral-500">
                Navigation · Search · Configuration Changes · Queue &amp; Scope Actions
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-neutral-400 font-mono">
              <span className="text-sky-400">Nav</span>
              <span className="text-emerald-400">Search</span>
              <span className="text-amber-400">Config</span>
              <span className="text-pink-400">Other</span>
            </div>
          </div>

          <div className="p-5 h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.hourlyBuckets} margin={{ top: 6, right: 8, left: -20, bottom: 0 }}>
                <CartesianGrid stroke="#262626" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="hourLabel"
                  tick={{ fill: '#a3a3a3', fontSize: 11, fontFamily: 'IBM Plex Mono, monospace' }}
                  axisLine={{ stroke: '#262626' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: '#737373', fontSize: 11, fontFamily: 'IBM Plex Mono, monospace' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(255,255,255,0.04)' }}
                  contentStyle={{
                    backgroundColor: '#0a0a0a',
                    border: '1px solid #262626',
                    borderRadius: '6px',
                    fontSize: '11px',
                    fontFamily: 'IBM Plex Mono, monospace',
                    color: '#f5f5f5',
                  }}
                />
                <Bar dataKey="navigation" name="Navigation" stackId="a" fill="#38bdf8" radius={[0, 0, 0, 0]} />
                <Bar dataKey="search" name="Search" stackId="a" fill="#34d399" radius={[0, 0, 0, 0]} />
                <Bar dataKey="config_change" name="Config" stackId="a" fill="#fbbf24" radius={[0, 0, 0, 0]} />
                <Bar dataKey="other" name="Queue/Scope" stackId="a" fill="#ec4899" radius={[2, 2, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>

          <div className="p-5 space-y-3 flex-1">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-white">Most Visited Workspace Views</h4>
              <span className="text-[11px] font-mono text-neutral-500 tabular-nums">
                {summary.navigationCount} total transitions
              </span>
            </div>

            {summary.topViews.length === 0 ? (
              <p className="text-xs text-neutral-500 py-4">
                No view transitions logged yet. Click sidebar views or use keyboard shortcuts to
                populate navigation telemetry.
              </p>
            ) : (
              <div className="space-y-2.5">
                {summary.topViews.map((item) => (
                  <div key={item.view} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-neutral-200 font-medium">
                        {VIEW_LABELS[item.view] ?? item.view}
                      </span>
                      <span className="font-mono text-neutral-400 tabular-nums">
                        {item.count} · {item.sharePct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-neutral-900 rounded-xs overflow-hidden">
                      <div
                        className="h-full bg-white"
                        style={{ width: `${Math.max(4, item.sharePct)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right: Top Search Queries + Recent Configuration Changes */}
        <section className="lg:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg divide-y divide-neutral-800 flex flex-col">
          <div className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">
                Top Search Queries
              </h3>
              <span className="text-[11px] font-mono text-neutral-500 tabular-nums">
                {summary.searchCount} logged
              </span>
            </div>

            {summary.topSearchTerms.length === 0 ? (
              <p className="text-xs text-neutral-500 py-3">
                No search queries recorded yet. Search inside Review Queue or Audit Logs to inspect
                operator lookup patterns.
              </p>
            ) : (
              <div className="divide-y divide-neutral-800/70">
                {summary.topSearchTerms.map((term) => (
                  <div
                    key={`${term.query}_${term.lastView}`}
                    className="py-2 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-neutral-100 truncate">{term.query}</div>
                      <div className="text-[11px] text-neutral-500">
                        {VIEW_LABELS[term.lastView] ?? term.lastView} · {formatTime(term.lastSearchedAt)}
                      </div>
                    </div>
                    <span className="font-mono text-emerald-400 tabular-nums shrink-0">
                      {term.count}×
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="p-5 space-y-3 flex-1">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-white">
                Recent Configuration Changes
              </h3>
              <span className="text-[11px] font-mono text-neutral-500 tabular-nums">
                {summary.configChangeCount} total
              </span>
            </div>

            {summary.recentConfigChanges.length === 0 ? (
              <p className="text-xs text-neutral-500 py-3">
                No configuration edits logged yet. Threshold, weight, or policy adjustments appear
                here automatically.
              </p>
            ) : (
              <div className="divide-y divide-neutral-800/70">
                {summary.recentConfigChanges.slice(0, 6).map((ev) => (
                  <div key={ev.id} className="py-2 space-y-0.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-neutral-100 font-medium truncate">{ev.label}</span>
                      <span className="font-mono text-[11px] text-neutral-500 shrink-0 tabular-nums">
                        {formatTime(ev.timestamp)}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-neutral-500 truncate">
                      {ev.actorUserId} · {ev.action}
                      {ev.metadata ? ` · ${formatMetadataInline(ev.metadata)}` : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Live Interaction Event Stream Table */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-black border border-neutral-800 rounded-md">
            {(
              [
                { id: 'all', label: `All (${events.length})` },
                { id: 'navigation', label: `Navigation (${summary.navigationCount})` },
                { id: 'search', label: `Search (${summary.searchCount})` },
                { id: 'config_change', label: `Config (${summary.configChangeCount})` },
                { id: 'queue_action', label: `Queue (${summary.queueActionCount})` },
                { id: 'tenant_scope', label: `Scope (${summary.tenantScopeCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-sm transition-colors whitespace-nowrap cursor-pointer ${
                  categoryFilter === tab.id
                    ? 'bg-white text-black font-semibold'
                    : 'text-neutral-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search
              size={13}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={logFilter}
              onChange={(e) => setLogFilter(e.target.value)}
              placeholder="Filter interaction log..."
              aria-label="Filter interaction log"
              className="w-full h-8 pl-8 pr-3 text-xs bg-black border border-neutral-800 rounded-md text-neutral-100 placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 pl-5 pr-3 whitespace-nowrap">Time</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Category</th>
                <th className="py-2.5 px-3 whitespace-nowrap">View</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Interaction</th>
                <th className="py-2.5 pl-3 pr-5 text-right whitespace-nowrap">Operator</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-5 text-center text-neutral-500">
                    No matching interaction events found. Navigate views, search the queue, or
                    modify rules to observe live usage entries.
                  </td>
                </tr>
              ) : (
                filteredEvents.slice(0, 100).map((ev) => {
                  const cat = CATEGORY_META[ev.category];
                  const metaLine = formatMetadataInline(ev.metadata);
                  return (
                    <tr key={ev.id} className="hover:bg-neutral-900/50 transition-colors">
                      <td className="py-2.5 pl-5 pr-3 font-mono text-neutral-400 whitespace-nowrap tabular-nums">
                        {formatTime(ev.timestamp)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`font-mono text-[11px] font-medium ${cat.textClass}`}>
                          {cat.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-neutral-300 whitespace-nowrap">
                        {VIEW_LABELS[ev.view] ?? ev.view}
                      </td>
                      <td className="py-2.5 px-3 min-w-[240px]">
                        <div className="text-neutral-100">{ev.label}</div>
                        {metaLine && (
                          <div className="text-[11px] font-mono text-neutral-500 truncate max-w-xl">
                            {metaLine}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pl-3 pr-5 text-right font-mono text-neutral-400 whitespace-nowrap">
                        {ev.actorUserId}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
