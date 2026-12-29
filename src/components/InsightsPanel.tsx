import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  DiscoveredRelationship,
  RelationshipKind,
  TableProfileReport,
} from '../lib/dataProfiler';
import { quoteIdentifier } from '../lib/queryTable';

interface InsightsPanelProps {
  report: TableProfileReport | null;
  profiling: boolean;
  onRunSql: (sql: string) => void;
}

type InsightTab = 'relationships' | 'queries' | 'profiles';

const KIND_LABELS: Record<RelationshipKind, string> = {
  correlation: 'Correlation',
  group_shift: 'Group shift',
  null_coupling: 'Null association',
  functional_dep: 'Dependency',
  cross_table_join: 'Joinable key',
};

function fmtStat(val: number | string | null | undefined): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '—';
    return Number.isInteger(val) ? val.toLocaleString() : Number(val.toFixed(2)).toLocaleString();
  }
  return val;
}

export function InsightsPanel({ report, profiling, onRunSql }: InsightsPanelProps) {
  const [activeTab, setActiveTab] = useState<InsightTab>('relationships');

  const relationships = report?.relationships ?? [];
  const suggestedQueries = report?.suggestedQueries ?? [];
  const columns = report?.columns ?? [];

  const handleFilterTopValue = (colName: string, value: string, isNumeric: boolean) => {
    const literal =
      isNumeric && /^-?(?:\d+\.?\d*|\.\d+)$/.test(value)
        ? value
        : `'${value.replace(/'/g, "''")}'`;
    onRunSql(`SELECT * FROM table WHERE ${quoteIdentifier(colName)} = ${literal}`);
  };

  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
      {/* Header + Segmented View Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="text-sm font-semibold text-[#0F172A]">Data relationships &amp; query builder</h2>
          {report && !profiling && (
            <span className="font-mono text-xs text-[#64748B] tabular-nums">
              · {relationships.length} relationship{relationships.length === 1 ? '' : 's'} · {report.profiledMs.toFixed(0)} ms
            </span>
          )}
          {profiling && (
            <span className="text-xs text-[#64748B]">· Profiling in DuckDB-Wasm…</span>
          )}
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-0.5">
          <button
            type="button"
            onClick={() => setActiveTab('relationships')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'relationships'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Relationships ({relationships.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('queries')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'queries'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Query ideas ({suggestedQueries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('profiles')}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'profiles'
                ? 'bg-white text-[#0F172A] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Column profiles ({columns.length})
          </button>
        </div>
      </div>

      {/* Tab Content */}
      {profiling && !report ? (
        <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] md:grid-cols-2 md:divide-x md:divide-y-0">
          {[0, 1].map((idx) => (
            <div key={idx} className="p-5 space-y-2.5">
              <div className="h-3.5 w-36 animate-pulse rounded bg-[#E2E8F0]" />
              <div className="h-3 w-full animate-pulse rounded bg-[#F1F5F9]" />
              <div className="h-3 w-2/3 animate-pulse rounded bg-[#F1F5F9]" />
            </div>
          ))}
        </div>
      ) : activeTab === 'relationships' ? (
        relationships.length === 0 ? (
          <div className="px-5 py-8 text-center">
            <p className="text-sm font-medium text-[#334155]">
              No strong statistical relationships detected in this table yet.
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Try importing a multi-column dataset or switching to the <strong>Query ideas</strong> tab to inspect aggregates and cohorts.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] lg:grid-cols-2 lg:divide-x">
            {relationships.map((rel: DiscoveredRelationship) => (
              <div
                key={rel.id}
                className="flex flex-col justify-between gap-3 p-4 hover:bg-[#F8FAFC]/80 transition-colors"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B]">
                    <span>{KIND_LABELS[rel.kind]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono font-medium text-[#0F172A] tabular-nums">
                      {rel.evidence}
                    </span>
                  </div>
                  <p className="text-sm font-semibold text-[#0F172A]">{rel.title}</p>
                  <p className="text-[13px] leading-relaxed text-[#475569]">{rel.summary}</p>
                </div>

                <div className="flex items-center justify-between gap-3 pt-1">
                  <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[#64748B]">
                    {rel.sql}
                  </code>
                  <button
                    type="button"
                    onClick={() => onRunSql(rel.sql)}
                    className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Run query
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : activeTab === 'queries' ? (
        <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] lg:grid-cols-2 lg:divide-x">
          {suggestedQueries.map((item) => (
            <div
              key={item.id}
              className="flex flex-col justify-between gap-3 p-4 hover:bg-[#F8FAFC]/80 transition-colors"
            >
              <div className="space-y-1">
                <div className="text-xs text-[#64748B]">{item.pattern}</div>
                <p className="text-sm font-semibold text-[#0F172A]">{item.title}</p>
                <p className="text-[13px] leading-relaxed text-[#475569]">{item.reason}</p>
              </div>
              <div className="flex items-center justify-between gap-3 pt-1">
                <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[#64748B]">
                  {item.sql}
                </code>
                <button
                  type="button"
                  onClick={() => onRunSql(item.sql)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Run query
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="table-scroll overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]/50">
                <th className="px-4 py-2.5 text-xs font-semibold text-[#334155] whitespace-nowrap">Column</th>
                <th className="px-4 py-2.5 text-xs font-semibold text-[#334155] whitespace-nowrap">Type</th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-[#334155] whitespace-nowrap">Nulls</th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-[#334155] whitespace-nowrap">Distinct</th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold text-[#334155] whitespace-nowrap">Min / Median / Max</th>
                <th className="px-4 py-2.5 text-xs font-semibold text-[#334155]">Top values (click to filter)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {columns.map((col) => (
                <tr key={col.name} className="hover:bg-[#F8FAFC]">
                  <td className="px-4 py-2.5 font-mono text-xs font-semibold text-[#0F172A] whitespace-nowrap">
                    {col.label}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-[#64748B] whitespace-nowrap">
                    {col.type}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {col.nullCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => onRunSql(`SELECT * FROM table WHERE ${quoteIdentifier(col.name)} IS NULL`)}
                        className="text-[#B45309] hover:underline cursor-pointer"
                        title={`Filter rows where ${col.name} IS NULL`}
                      >
                        {col.nullCount} ({col.nullPct.toFixed(0)}%)
                      </button>
                    ) : (
                      <span className="text-[#94A3B8]">0</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-[#334155] tabular-nums whitespace-nowrap">
                    {col.distinctCount.toLocaleString()}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-[#475569] tabular-nums whitespace-nowrap">
                    {col.isNumeric
                      ? `${fmtStat(col.min)} / ${fmtStat(col.median)} / ${fmtStat(col.max)}`
                      : `${fmtStat(col.min)} → ${fmtStat(col.max)}`}
                  </td>
                  <td className="px-4 py-2.5">
                    {col.topValues.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                        {col.topValues.slice(0, 4).map((tv) => (
                          <button
                            key={tv.value}
                            type="button"
                            onClick={() => handleFilterTopValue(col.name, tv.value, col.isNumeric)}
                            className="font-mono text-[#1D4ED8] hover:underline whitespace-nowrap cursor-pointer"
                            title={`Filter WHERE ${col.name} = ${tv.value}`}
                          >
                            {tv.value} <span className="text-[#94A3B8]">({tv.count})</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-[#94A3B8]">Continuous values</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
