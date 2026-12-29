import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { STANDALONE_MODULE_SOURCE } from '../lib/standaloneSource';

interface ModuleDocsViewProps {
  onDownloadModule: () => void;
}

const QUICK_START_SNIPPET = `<!-- 1. Mark any existing HTML table -->
<table data-action="query-table" data-table-name="sensors">
  <thead>
    <tr>
      <th>sensor_id</th>
      <th>column1</th>
      <th>column2</th>
    </tr>
  </thead>
  <tbody>
    <tr><td>SN-01</td><td>12.4</td><td></td></tr>
    <tr><td>SN-02</td><td>19.2</td><td>Calibrated</td></tr>
    <tr><td>SN-03</td><td>13.8</td><td>NULL</td></tr>
  </tbody>
</table>

<!-- 2. Load the standalone ES module -->
<script type="module" src="./query-table.js"></script>`;

const ATTRIBUTES = [
  {
    name: 'data-action="query-table"',
    required: 'Yes',
    description: 'Marks an HTML <table> for auto-discovery by initQueryTables().',
  },
  {
    name: 'data-table-name',
    required: 'No',
    description: 'Registers the DuckDB table identifier (defaults to table id or data_table).',
  },
  {
    name: 'data-omnibox',
    required: 'No',
    description: 'CSS selector pointing to an existing <input> instead of injecting a new omnibox.',
  },
  {
    name: 'data-placeholder',
    required: 'No',
    description: 'Custom placeholder prompt for the injected SQL omnibox input.',
  },
  {
    name: 'data-page-size',
    required: 'No',
    description: 'Maximum rows written back to <tbody> per query (defaults to 500 to keep DOM fast).',
  },
  {
    name: 'data-column / data-value',
    required: 'No',
    description: 'Placed on <th> or <td> to override the SQL column name or raw typed cell value.',
  },
];

export function ModuleDocsView({ onDownloadModule }: ModuleDocsViewProps) {
  const [copiedQuick, setCopiedQuick] = useState(false);
  const [copiedSource, setCopiedSource] = useState(false);

  const copyText = async (text: string, which: 'quick' | 'source') => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === 'quick') {
        setCopiedQuick(true);
        window.setTimeout(() => setCopiedQuick(false), 1600);
      } else {
        setCopiedSource(true);
        window.setTimeout(() => setCopiedSource(false), 1600);
      }
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  return (
    <div className="space-y-8">
      <div className="max-w-2xl space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
          Drop-in module API
        </h1>
        <p className="text-[15px] leading-relaxed text-[#475569]">
          Use <code className="font-mono text-[13px] text-[#0F172A]">query-table.js</code> in any static HTML page, CMS template, or server-rendered app with zero build step. It automatically converts HTML tables into in-memory DuckDB-Wasm tables.
        </p>
      </div>

      {/* Quick Start */}
      <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#0F172A]">Quick start</h2>
          <button
            type="button"
            onClick={() => void copyText(QUICK_START_SNIPPET, 'quick')}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copiedQuick ? (
              <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copiedQuick ? 'Copied' : 'Copy HTML'}
          </button>
        </div>
        <pre className="table-scroll overflow-x-auto bg-[#0F172A] p-5 font-mono text-[12.5px] leading-relaxed text-[#E2E8F0]">
          <code>{QUICK_START_SNIPPET}</code>
        </pre>
      </section>

      {/* Attribute Reference */}
      <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#0F172A]">Supported HTML attributes</h2>
        </div>
        <div className="table-scroll overflow-x-auto">
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]/50">
                <th className="px-5 py-2.5 text-xs font-semibold text-[#334155] whitespace-nowrap">Attribute</th>
                <th className="px-5 py-2.5 text-xs font-semibold text-[#334155] whitespace-nowrap">Required</th>
                <th className="px-5 py-2.5 text-xs font-semibold text-[#334155]">Behavior</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {ATTRIBUTES.map((attr) => (
                <tr key={attr.name}>
                  <td className="px-5 py-3 font-mono text-xs font-medium text-[#0F172A] whitespace-nowrap">
                    {attr.name}
                  </td>
                  <td className="px-5 py-3 text-xs text-[#64748B] whitespace-nowrap">
                    {attr.required}
                  </td>
                  <td className="px-5 py-3 text-[13px] text-[#475569]">{attr.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Full Standalone Source */}
      <section className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#F8FAFC] px-5 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Standalone source (query-table.js)</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void copyText(STANDALONE_MODULE_SOURCE, 'source')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedSource ? (
                <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedSource ? 'Copied' : 'Copy source'}
            </button>
            <button
              type="button"
              onClick={onDownloadModule}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download .js
            </button>
          </div>
        </div>
        <pre className="table-scroll max-h-[460px] overflow-auto bg-[#0F172A] p-5 font-mono text-[12px] leading-relaxed text-[#CBD5E1]">
          <code>{STANDALONE_MODULE_SOURCE}</code>
        </pre>
      </section>
    </div>
  );
}
