import { useEffect, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  DiscoveredRelationship,
  RelationshipKind,
  TableProfileReport,
} from '../lib/dataProfiler';
import {
  RelationshipChartData,
  fetchRelationshipChartData,
} from '../lib/relationshipChart';
import { quoteIdentifier } from '../lib/queryTable';
import { RelationshipChart } from './RelationshipChart';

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
  const [selectedRelId, setSelectedRelId] = useState<string | null>(null);
  const [chartData, setChartData] = useState<RelationshipChartData | null>(null);
  const [chartLoading, setChartLoading] = useState<boolean>(false);

  const relationships = report?.relationships ?? [];
  const suggestedQueries = report?.suggestedQueries ?? [];
  const columns = report?.columns ?? [];

  // Auto-select strongest relationship whenever report changes
  useEffect(() => {
    if (relationships.length === 0) {
      setSelectedRelId(null);
      setChartData(null);
      return;
    }
    setSelectedRelId((prev) =>
      prev && relationships.some((r) => r.id === prev) ? prev : relationships[0].id
    );
  }, [relationships]);

  const selectedRel: DiscoveredRelationship | null =
    relationships.find((r) => r.id === selectedRelId) || relationships[0] || null;

  // Fetch exact DuckDB visualization data for the selected relationship
  useEffect(() => {
    if (!report || !selectedRel || activeTab !== 'relationships') return;
    let cancelled = false;
    setChartLoading(true);
    fetchRelationshipChartData(report.tableName, selectedRel)
      .then((data) => {
        if (!cancelled) setChartData(data);
      })
      .catch(() => {
        if (!cancelled) setChartData(null);
      })
      .finally(() => {
        if (!cancelled) setChartLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [report, selectedRel, activeTab]);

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
        <div className="grid grid-cols-1 divide-y divide-[#F1F5F9] md:grid-cols-12 md:divide-x md:divide-y-0">
          <div className="md:col-span-5 p-5 space-y-3">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="h-3.5 w-36 animate-pulse rounded bg-[#E2E8F0]" />
                <div className="h-3 w-full animate-pulse rounded bg-[#F1F5F9]" />
              </div>
            ))}
          </div>
          <div className="md:col-span-7 p-5">
            <div className="h-52 w-full animate-pulse rounded-lg bg-[#F1F5F9]" />
          </div>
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
          <div className="grid grid-cols-1 divide-y divide-[#E2E8F0] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            {/* Left: Selectable relationship list */}
            <div className="lg:col-span-5 divide-y divide-[#F1F5F9] max-h-[420px] overflow-y-auto">
              {relationships.map((rel) => {
                const isSelected = selectedRel?.id === rel.id;
                return (
                  <button
                    key={rel.id}
                    type="button"
                    onClick={() => setSelectedRelId(rel.id)}
                    className={`block w-full p-4 text-left transition-colors cursor-pointer ${
                      isSelected ? 'bg-[#EFF6FF]/70' : 'hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#64748B]">
                      <span>{KIND_LABELS[rel.kind]}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={`font-mono font-medium tabular-nums ${
                          isSelected ? 'text-[#1D4ED8]' : 'text-[#0F172A]'
                        }`}
                      >
                        {rel.evidence}
                      </span>
                    </div>
                    <p
                      className={`mt-1 text-sm font-semibold ${
                        isSelected ? 'text-[#1E3A8A]' : 'text-[#0F172A]'
                      }`}
                    >
                      {rel.title}
                    </p>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#475569]">
                      {rel.summary}
                    </p>
                  </button>
                );
              })}
            </div>

            {/* Right: Live DuckDB visualization */}
            <div className="lg:col-span-7 flex flex-col justify-between p-5 space-y-4">
              {selectedRel && (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2 text-xs text-[#64748B]">
                        <span>{KIND_LABELS[selectedRel.kind]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono font-semibold text-[#1D4ED8] tabular-nums">
                          {selectedRel.evidence}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-[#0F172A]">
                        {selectedRel.title}
                      </h3>
                    </div>

                    <button
                      type="button"
                      onClick={() => onRunSql(selectedRel.sql)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] hover:border-[#93C5FD] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Run query
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex-1 flex flex-col justify-center">
                    {chartLoading ? (
                      <div className="h-52 w-full animate-pulse rounded-lg bg-[#F1F5F9]" />
                    ) : chartData ? (
                      <RelationshipChart data={chartData} onFilterSql={onRunSql} />
                    ) : (
                      <div className="rounded-lg bg-[#F8FAFC] px-4 py-10 text-center text-xs text-[#64748B]">
                        Chart preview unavailable for this relationship. Click <strong>Run query</strong> to inspect rows directly.
                      </div>
                    )}
                  </div>

                  <div className="border-t border-[#F1F5F9] pt-3">
                    <code className="block truncate font-mono text-[11px] text-[#64748B]">
                      {selectedRel.sql}
                    </code>
                  </div>
                </>
              )}
            </div>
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
