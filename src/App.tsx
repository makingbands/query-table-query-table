import { useCallback, useState } from 'react';
import { WorkbenchView } from './components/WorkbenchView';
import { RawHtmlDemoView } from './components/RawHtmlDemoView';
import { BenchmarksView } from './components/BenchmarksView';
import { ModuleDocsView } from './components/ModuleDocsView';
import { PresentationView } from './components/PresentationView';
import { STANDALONE_MODULE_SOURCE } from './lib/standaloneSource';

type ViewTab = 'workbench' | 'demo' | 'benchmarks' | 'api' | 'pitch';

const NAV_ITEMS: { id: ViewTab; label: string }[] = [
  { id: 'workbench', label: 'Workbench' },
  { id: 'demo', label: 'Live HTML' },
  { id: 'benchmarks', label: 'Benchmarks' },
  { id: 'api', label: 'Module API' },
  { id: 'pitch', label: 'Pitch deck' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ViewTab>('workbench');
  const [engineVersion, setEngineVersion] = useState<string>('');

  const handleDownloadModule = useCallback(() => {
    const blob = new Blob([STANDALONE_MODULE_SOURCE], {
      type: 'text/javascript;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'omnibox-sql.js';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      {/* Strict 3-zone top bar contract */}
      <header className="print:hidden sticky top-0 z-20 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-[1280px] items-center justify-between gap-8 px-6">
          {/* Zone 1: Single text wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('workbench')}
            className="font-display text-lg font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 cursor-pointer"
          >
            omnibox-sql
          </button>

          {/* Zone 2: Clean single-line text navigation links */}
          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-6">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'text-[#0F172A]' : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[19px] h-[2px] bg-[#1D4ED8]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single primary action */}
          <button
            type="button"
            onClick={handleDownloadModule}
            className="rounded-lg bg-[#0F172A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E293B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Download module
          </button>
        </div>

        {/* Mobile navigation row */}
        <nav
          aria-label="Mobile navigation"
          className="flex md:hidden items-center gap-5 overflow-x-auto border-t border-[#F1F5F9] px-6 py-2.5"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  active ? 'text-[#1D4ED8] font-semibold' : 'text-[#64748B]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1280px] flex-1 px-6 py-8 sm:py-10 print:p-0">
        {activeTab === 'workbench' && (
          <WorkbenchView onEngineVersion={setEngineVersion} />
        )}
        {activeTab === 'demo' && <RawHtmlDemoView />}
        {activeTab === 'benchmarks' && <BenchmarksView />}
        {activeTab === 'api' && (
          <ModuleDocsView onDownloadModule={handleDownloadModule} />
        )}
        {activeTab === 'pitch' && (
          <PresentationView
            onOpenWorkbench={() => setActiveTab('workbench')}
            onOpenDocs={() => setActiveTab('api')}
          />
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="print:hidden border-t border-[#E2E8F0] bg-white">
        <div className="mx-auto flex max-w-[1280px] flex-wrap items-center justify-between gap-4 px-6 py-5 text-xs text-[#64748B]">
          <span>
            omnibox-sql · Runs locally in the browser with DuckDB-Wasm{engineVersion ? ` (${engineVersion})` : ''}
          </span>
          <button
            type="button"
            onClick={() => setActiveTab('api')}
            className="font-medium text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer"
          >
            View standalone module source
          </button>
        </div>
      </footer>
    </div>
  );
}
