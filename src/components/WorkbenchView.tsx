import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import { DATASETS, DatasetDefinition } from '../data/datasets';
import {
  generateQueryTableHTML,
  parseDataInput,
} from '../lib/csv';
import {
  KnownTableSummary,
  TableProfileReport,
  profileTableInDuckDB,
} from '../lib/dataProfiler';
import {
  ColumnSchema,
  PagedQueryResult,
  executeDuckDBQuery,
  executePagedDuckDBQuery,
  exportViewportNative,
  exportViewportToCSV,
  fetchViewportPage,
  loadFileIntoDuckDB,
  loadFilesBatchUnionIntoDuckDB,
  loadRowsIntoDuckDB,
  loadSyntheticLargeTableInDuckDB,
  queryResultToCSV,
  quoteIdentifier,
  sanitizeIdentifier,
} from '../lib/queryTable';
import {
  BackgroundQueryCompiler,
  QueueSnapshot,
  matchQueuedQueries,
} from '../lib/queryQueue';
import { SQLSuggestion, getSQLSuggestions } from '../lib/sqlAutocomplete';
import { InsightsPanel } from './InsightsPanel';

interface WorkbenchViewProps {
  onEngineVersion?: (version: string) => void;
}

const PAGE_SIZE = 25;

const SUGGESTION_KIND_LABEL: Record<SQLSuggestion['kind'], string> = {
  column: 'column',
  value: 'value',
  clause: 'sql',
  aggregate: 'aggregate',
  operator: 'operator',
  table: 'table',
  template: 'filter',
  queued: 'queued',
};

interface StreamTableEntry {
  id: string;
  name: string;
  tableName: string;
  schema: ColumnSchema[];
  rowCount: number;
  loadMs: number;
  fileBytes?: number;
  format: 'csv' | 'tsv' | 'json' | 'parquet' | 'synthetic';
  storageMode?: 'view' | 'table';
  sourceFileCount?: number;
  presets: { label: string; sql: string }[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function WorkbenchView({ onEngineVersion }: WorkbenchViewProps) {
  const [activeDatasetId, setActiveDatasetId] = useState<string>(DATASETS[0].id);
  const [customDatasets, setCustomDatasets] = useState<DatasetDefinition[]>([]);
  const [streamTables, setStreamTables] = useState<StreamTableEntry[]>([]);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [ingestingFile, setIngestingFile] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [customTableName, setCustomTableName] = useState('custom_data');
  const [importError, setImportError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [dropNotice, setDropNotice] = useState<string | null>(null);

  const [sqlInput, setSqlInput] = useState<string>('SELECT * FROM table');
  const [cursorPos, setCursorPos] = useState<number>(19);
  const [isInputFocused, setIsInputFocused] = useState<boolean>(false);
  const [dismissedSuggest, setDismissedSuggest] = useState<boolean>(false);
  const [highlightIdx, setHighlightIdx] = useState<number>(0);

  const [queryHistory, setQueryHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);

  const [schema, setSchema] = useState<ColumnSchema[]>([]);
  const [knownTables, setKnownTables] = useState<KnownTableSummary[]>([]);
  const [profileReport, setProfileReport] = useState<TableProfileReport | null>(null);
  const [profiling, setProfiling] = useState<boolean>(false);
  const [queueSnapshot, setQueueSnapshot] = useState<QueueSnapshot | null>(null);

  const [loadedRowCount, setLoadedRowCount] = useState<number>(0);
  const [loadDurationMs, setLoadDurationMs] = useState<number>(0);
  const [pageFetchMs, setPageFetchMs] = useState<number | null>(null);
  const [result, setResult] = useState<PagedQueryResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [running, setRunning] = useState<boolean>(false);
  const [paging, setPaging] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);
  const [copiedHtml, setCopiedHtml] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'parquet' | 'ndjson' | null>(null);
  const [page, setPage] = useState(0);
  const [sortState, setSortState] = useState<{ column: string; dir: 'ASC' | 'DESC' } | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const omniboxContainerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragCounterRef = useRef<number>(0);
  const loadSeqRef = useRef(0);
  const preloadedRef = useRef(false);
  const knownTablesRef = useRef<KnownTableSummary[]>([]);
  const compilerRef = useRef<BackgroundQueryCompiler | null>(null);
  const dropTimerRef = useRef<number | null>(null);

  const showDropNotice = useCallback((message: string, ttlMs = 7000) => {
    if (dropTimerRef.current !== null) {
      window.clearTimeout(dropTimerRef.current);
    }
    setDropNotice(message);
    dropTimerRef.current = window.setTimeout(() => {
      setDropNotice(null);
      dropTimerRef.current = null;
    }, ttlMs);
  }, []);

  useEffect(() => {
    return () => {
      if (dropTimerRef.current !== null) {
        window.clearTimeout(dropTimerRef.current);
      }
    };
  }, []);

  const activeStreamTable = useMemo<StreamTableEntry | null>(() => {
    return streamTables.find((t) => t.id === activeDatasetId) || null;
  }, [activeDatasetId, streamTables]);

  const activeDataset = useMemo<DatasetDefinition | null>(() => {
    if (activeStreamTable) return null;
    const customMatch = customDatasets.find((d) => d.id === activeDatasetId);
    if (customMatch) return customMatch;
    return DATASETS.find((d) => d.id === activeDatasetId) || DATASETS[0];
  }, [activeDatasetId, customDatasets, activeStreamTable]);

  const activeTableName = activeStreamTable?.tableName ?? activeDataset?.tableName ?? DATASETS[0].tableName;
  const activePresets = activeStreamTable?.presets ?? activeDataset?.presets ?? [];
  const activeColumnLabels = useMemo(
    () =>
      activeStreamTable
        ? activeStreamTable.schema.map((c) => ({ key: c.name, label: c.label }))
        : (activeDataset?.columns ?? []),
    [activeStreamTable, activeDataset]
  );

  const labelMap = useMemo(() => {
    return new Map(activeColumnLabels.map((c) => [c.key, c.label]));
  }, [activeColumnLabels]);

  // Initialize the slow-clock background query compiler once and yield on hidden tabs
  useEffect(() => {
    const compiler = new BackgroundQueryCompiler({ tickIntervalMs: 1500 });
    compilerRef.current = compiler;
    const unsubscribe = compiler.subscribe((snap) => {
      setQueueSnapshot(snap);
    });
    const onVisibility = () => {
      compiler.setTabHidden(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      unsubscribe();
      compiler.destroy();
      compilerRef.current = null;
    };
  }, []);

  // Automatically pause background compilation while foreground queries or profiling run
  useEffect(() => {
    compilerRef.current?.setBusy(loading || running || profiling);
  }, [loading, running, profiling]);

  // Configure candidate plan when a fresh table profile finishes
  useEffect(() => {
    if (!profileReport || profileReport.tableName !== activeTableName) return;
    compilerRef.current?.configure({
      tableName: profileReport.tableName,
      rowCount: profileReport.rowCount,
      profiles: profileReport.columns,
      otherTables: knownTablesRef.current,
      totalColumnCount: schema.length || profileReport.columns.length,
    });
  }, [profileReport, activeTableName, schema.length]);

  // Compute live context-aware SQL suggestions + token-matched full queued queries
  const queuedMatches = useMemo(() => {
    if (!isInputFocused || dismissedSuggest || !queueSnapshot || queueSnapshot.queue.length === 0) {
      return [];
    }
    return matchQueuedQueries(sqlInput, queueSnapshot.queue, {
      minOverlapTokens: 2,
      minOverlapRatio: 0.5,
      limit: 4,
    });
  }, [isInputFocused, dismissedSuggest, queueSnapshot, sqlInput]);

  const suggestions = useMemo<SQLSuggestion[]>(() => {
    if (!isInputFocused || dismissedSuggest || !profileReport) return [];
    return getSQLSuggestions(
      sqlInput,
      cursorPos,
      activeTableName,
      profileReport.columns,
      knownTables,
      queuedMatches
    );
  }, [
    isInputFocused,
    dismissedSuggest,
    profileReport,
    sqlInput,
    cursorPos,
    activeTableName,
    knownTables,
    queuedMatches,
  ]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [suggestions]);

  // Close autocomplete dropdown when clicking outside the omnibox
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (omniboxContainerRef.current && !omniboxContainerRef.current.contains(e.target as Node)) {
        setIsInputFocused(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const runQuery = useCallback(
    async (sql: string, tableOverride?: string, keepHistory = true) => {
      const targetTable = tableOverride || activeTableName;
      setRunning(true);
      setError(null);
      setPageFetchMs(null);
      setDismissedSuggest(true);
      try {
        const res = await executePagedDuckDBQuery(sql, targetTable, PAGE_SIZE, 0, labelMap);
        setResult(res);
        setPage(res.page);
        if (keepHistory && sql.trim()) {
          setQueryHistory((prev) =>
            prev[0] === sql.trim() ? prev : [sql.trim(), ...prev].slice(0, 25)
          );
          setHistoryIdx(-1);
          compilerRef.current?.recordUserQuery(sql, targetTable);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setRunning(false);
      }
    },
    [activeTableName, labelMap]
  );

  // Hydrate dataset (+ preload sibling datasets once for cross-table JOIN discovery) & run live profiling
  useEffect(() => {
    const seq = ++loadSeqRef.current;
    let cancelled = false;

    async function hydrate() {
      setLoading(true);
      setProfiling(true);
      setError(null);
      setSortState(null);
      setPage(0);
      setPageFetchMs(null);

      try {
        let summaries: KnownTableSummary[] = [];

        if (!preloadedRef.current) {
          for (const ds of DATASETS) {
            const objs = ds.rows.map((row) => {
              const obj: Record<string, string | number | boolean | null> = {};
              ds.columns.forEach((col, i) => {
                obj[col.key] = row[i] ?? null;
              });
              return obj;
            });
            const loadedOther = await loadRowsIntoDuckDB(
              ds.tableName,
              ds.columns.map((c) => ({ name: c.key, label: c.label })),
              objs
            );
            summaries.push({
              tableName: ds.tableName,
              columns: loadedOther.schema.map((s) => ({ name: s.name, type: s.type })),
            });
          }
          preloadedRef.current = true;
          knownTablesRef.current = summaries;
          if (!cancelled && seq === loadSeqRef.current) {
            setKnownTables(summaries);
          }
        } else {
          summaries = knownTablesRef.current;
        }

        let targetSchema: ColumnSchema[];
        let targetRowCount: number;
        let targetLoadMs: number;
        let targetTableName: string;

        if (activeStreamTable) {
          // Streamed / synthetic tables already reside natively inside DuckDB-Wasm memory — zero JS row copy!
          targetTableName = activeStreamTable.tableName;
          targetSchema = activeStreamTable.schema;
          targetRowCount = activeStreamTable.rowCount;
          targetLoadMs = activeStreamTable.loadMs;
        } else if (activeDataset) {
          const rowObjects = activeDataset.rows.map((row) => {
            const obj: Record<string, string | number | boolean | null> = {};
            activeDataset.columns.forEach((col, i) => {
              obj[col.key] = row[i] ?? null;
            });
            return obj;
          });
          const cols = activeDataset.columns.map((c) => ({ name: c.key, label: c.label }));
          const loaded = await loadRowsIntoDuckDB(activeDataset.tableName, cols, rowObjects);
          targetTableName = activeDataset.tableName;
          targetSchema = loaded.schema;
          targetRowCount = activeDataset.rows.length;
          targetLoadMs = loaded.loadMs;
        } else {
          return;
        }

        if (cancelled || seq !== loadSeqRef.current) return;

        // Track active table alongside built-ins for cross-table join detection
        const updatedSummaries = [
          ...summaries.filter((t) => t.tableName !== targetTableName),
          {
            tableName: targetTableName,
            columns: targetSchema.map((s) => ({ name: s.name, type: s.type })),
          },
        ];
        knownTablesRef.current = updatedSummaries;
        setKnownTables(updatedSummaries);

        setSchema(targetSchema);
        setLoadedRowCount(targetRowCount);
        setLoadDurationMs(targetLoadMs);

        const initialSql = 'SELECT * FROM table';
        setSqlInput(initialSql);
        setCursorPos(initialSql.length);

        const res = await executePagedDuckDBQuery(
          initialSql,
          targetTableName,
          PAGE_SIZE,
          0,
          labelMap
        );
        if (cancelled || seq !== loadSeqRef.current) return;

        setResult(res);
        setPage(res.page);
        setLoading(false);

        if (onEngineVersion) {
          const vRes = await executeDuckDBQuery('SELECT version() AS v', targetTableName);
          const vVal = vRes.rows[0]?.[0];
          if (vVal) onEngineVersion(String(vVal));
        }

        // Run DuckDB profiling & relationship discovery straight inside Wasm
        const report = await profileTableInDuckDB(
          targetTableName,
          targetSchema,
          targetRowCount,
          updatedSummaries
        );
        if (!cancelled && seq === loadSeqRef.current) {
          setProfileReport(report);
        }
      } catch (err) {
        if (cancelled || seq !== loadSeqRef.current) return;
        setError(
          err instanceof Error
            ? `Unable to initialize DuckDB-Wasm: ${err.message}`
            : 'Unable to initialize DuckDB-Wasm.'
        );
        setLoading(false);
      } finally {
        if (!cancelled && seq === loadSeqRef.current) {
          setProfiling(false);
        }
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [activeDataset, activeStreamTable, labelMap, onEngineVersion]);

  const applySuggestion = (s: SQLSuggestion) => {
    if (s.kind === 'queued' && s.queueId) {
      compilerRef.current?.recordSuggestionUsed(s.queueId);
    }
    const start = s.replaceStart ?? cursorPos;
    const end = s.replaceEnd ?? cursorPos;
    const before = sqlInput.slice(0, start);
    const after = sqlInput.slice(end);
    const needsSpaceAfter =
      s.kind !== 'queued' &&
      after.length === 0 &&
      !s.insertText.endsWith(' ') &&
      !s.insertText.endsWith(')');
    const nextText = `${before}${s.insertText}${needsSpaceAfter ? ' ' : ''}${after}`;
    const nextCursor = before.length + s.insertText.length + (needsSpaceAfter ? 1 : 0);

    setSqlInput(nextText);
    setCursorPos(nextCursor);
    setDismissedSuggest(s.kind === 'queued');
    setHighlightIdx(0);

    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSortState(null);
    void runQuery(sqlInput);
  };

  const handleReset = () => {
    const defaultSql = 'SELECT * FROM table';
    setSqlInput(defaultSql);
    setCursorPos(defaultSql.length);
    setSortState(null);
    void runQuery(defaultSql, undefined, false);
  };

  const handleRunSuggestedSql = (sql: string) => {
    setSqlInput(sql);
    setCursorPos(sql.length);
    setSortState(null);
    void runQuery(sql);
    inputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleSortColumn = (colName: string) => {
    const nextDir: 'ASC' | 'DESC' =
      sortState && sortState.column === colName && sortState.dir === 'ASC' ? 'DESC' : 'ASC';
    setSortState({ column: colName, dir: nextDir });

    const baseSql = sqlInput.trim().replace(/;+\s*$/, '');
    const hasGroupOrAgg = /\b(GROUP\s+BY|JOIN|COUNT\s*\(|SUM\s*\(|AVG\s*\(|MAX\s*\(|MIN\s*\()/i.test(baseSql);
    let nextSql: string;

    if (!hasGroupOrAgg && !/\bLIMIT\b/i.test(baseSql)) {
      const withoutOrder = baseSql.replace(/\s+ORDER\s+BY\s+[\s\S]*$/i, '');
      nextSql = `${withoutOrder} ORDER BY ${quoteIdentifier(colName)} ${nextDir}`;
    } else {
      nextSql = `SELECT * FROM (${baseSql}) AS _qt ORDER BY ${quoteIdentifier(colName)} ${nextDir}`;
    }

    setSqlInput(nextSql);
    setCursorPos(nextSql.length);
    void runQuery(nextSql, undefined, false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const dropdownOpen = suggestions.length > 0 && isInputFocused && !dismissedSuggest;

    if (dropdownOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const picked = suggestions[highlightIdx];
        if (picked) applySuggestion(picked);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedSuggest(true);
        return;
      }
    }

    if (e.key === 'ArrowUp' && !dropdownOpen && queryHistory.length > 0) {
      e.preventDefault();
      const next = Math.min(historyIdx + 1, queryHistory.length - 1);
      setHistoryIdx(next);
      setSqlInput(queryHistory[next]);
      setCursorPos(queryHistory[next].length);
    } else if (e.key === 'ArrowDown' && !dropdownOpen) {
      e.preventDefault();
      if (historyIdx <= 0) {
        setHistoryIdx(-1);
        setSqlInput('SELECT * FROM table');
        setCursorPos(19);
      } else {
        const next = historyIdx - 1;
        setHistoryIdx(next);
        setSqlInput(queryHistory[next]);
        setCursorPos(queryHistory[next].length);
      }
    } else if (e.key === ' ' && e.ctrlKey) {
      e.preventDefault();
      setIsInputFocused(true);
      setDismissedSuggest(false);
    }
  };

  const syncCursor = (el: HTMLInputElement | null) => {
    if (!el) return;
    setCursorPos(el.selectionStart ?? el.value.length);
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(sqlInput);
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 1600);
    } catch {
      // Clipboard API may be blocked in restricted iframes
    }
  };

  const handleCopyHtmlTable = async () => {
    try {
      let cols: { label: string }[] = result
        ? result.columns
        : activeColumnLabels.map((c) => ({ label: c.label }));
      let rows: (string | number | boolean | null)[][] = result ? result.rows : [];
      if (result?.pagedInDuckDB) {
        const sample = await fetchViewportPage(0, 250, labelMap);
        cols = sample.columns;
        rows = sample.rows;
      }
      const html = generateQueryTableHTML(activeTableName, cols, rows, 250);
      await navigator.clipboard.writeText(html);
      setCopiedHtml(true);
      window.setTimeout(() => setCopiedHtml(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted iframes
    }
  };

  const handleExport = async (format: 'csv' | 'parquet' | 'ndjson') => {
    if (!result || exportingFormat) return;
    setExportingFormat(format);
    setError(null);
    try {
      let blob: Blob;
      let ext: string = format;
      let detail = '';

      if (result.pagedInDuckDB) {
        try {
          const native = await exportViewportNative(format);
          blob = native.blob;
          ext = native.extension;
          detail = `${formatBytes(native.byteLength)} in ${native.durationMs.toFixed(0)} ms via DuckDB COPY`;
        } catch (nativeErr) {
          if (format === 'csv') {
            const streamed = await exportViewportToCSV(250000);
            blob = new Blob([streamed.csv], { type: 'text/csv;charset=utf-8' });
            detail = `${streamed.exportedRows.toLocaleString()} rows streamed`;
          } else {
            throw nativeErr;
          }
        }
      } else if (format === 'csv') {
        blob = new Blob([queryResultToCSV(result)], { type: 'text/csv;charset=utf-8' });
      } else {
        throw new Error(`Native ${format.toUpperCase()} export requires a SELECT query viewport.`);
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${activeTableName}-query.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      if (detail) {
        showDropNotice(`Exported ${activeTableName}-query.${ext} · ${detail}`, 5000);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? `${format.toUpperCase()} export failed: ${err.message}`
          : `${format.toUpperCase()} export failed.`
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const handlePageChange = async (nextPage: number) => {
    if (!result) return;
    const maxPage = Math.max(0, Math.ceil(result.rowCount / PAGE_SIZE) - 1);
    const clamped = Math.max(0, Math.min(nextPage, maxPage));
    if (clamped === page) return;

    if (!result.pagedInDuckDB) {
      setPage(clamped);
      return;
    }

    setPaging(true);
    try {
      const slice = await fetchViewportPage(clamped, PAGE_SIZE, labelMap);
      setPage(clamped);
      setPageFetchMs(slice.durationMs);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              columns: slice.columns,
              rows: slice.rows,
              page: clamped,
            }
          : prev
      );
    } catch (err) {
      setError(err instanceof Error ? `Unable to load page: ${err.message}` : 'Unable to load page.');
    } finally {
      setPaging(false);
    }
  };

  const buildDefaultPresets = (cols: { name: string }[]) => {
    const firstCol = cols[0]?.name || 'id';
    return [
      { label: 'Select all', sql: 'SELECT * FROM table' },
      { label: 'First 10 rows', sql: 'SELECT * FROM table LIMIT 10' },
      { label: 'Row count', sql: 'SELECT COUNT(*) AS total_rows FROM table' },
      {
        label: `Filter ${firstCol} IS NULL`,
        sql: `SELECT * FROM table WHERE ${quoteIdentifier(firstCol)} IS NULL`,
      },
    ];
  };

  const ingestDataText = (raw: string, fileName?: string, overrideName?: string) => {
    setImportError(null);
    setError(null);

    try {
      const parsed = parseDataInput(raw, fileName);
      if (parsed.columns.length === 0 || parsed.rows.length === 0) {
        const msg = 'Provide at least one header/key and one data row (CSV, TSV, JSON, or NDJSON).';
        setImportError(msg);
        setError(msg);
        return;
      }

      const cleanName = sanitizeIdentifier(overrideName || parsed.suggestedTableName || 'ad_hoc_table', 0);
      const dsId = `custom-${cleanName}`;

      const newDs: DatasetDefinition = {
        id: dsId,
        name: cleanName,
        tableName: cleanName,
        description: `Loaded from ${parsed.format.toUpperCase()} locally in browser (${parsed.rows.length.toLocaleString()} rows · ${parsed.columns.length} columns).`,
        columns: parsed.columns,
        rows: parsed.rows,
        presets: buildDefaultPresets(parsed.columns.map((c) => ({ name: c.key }))),
      };

      setCustomDatasets((prev) => {
        const filtered = prev.filter((d) => d.id !== dsId);
        return [...filtered, newDs];
      });
      setActiveDatasetId(dsId);
      setShowImportPanel(false);
      showDropNotice(
        `Created <table data-action="query-table" data-table-name="${cleanName}"> from ${fileName || parsed.format.toUpperCase()} · ${parsed.rows.length.toLocaleString()} rows`,
        6000
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to parse dropped file.';
      setImportError(msg);
      setError(msg);
    }
  };

  const readDroppedFile = async (file: File) => {
    setImportError(null);
    setError(null);
    setIngestingFile(true);

    try {
      const loaded = await loadFileIntoDuckDB(file);

      // Handle wrapped JSON objects like { "data": [ ... ] } gracefully on reasonable sizes
      const looksWrappedJson =
        loaded.format === 'json' &&
        loaded.rowCount === 1 &&
        file.size <= 15 * 1024 * 1024 &&
        loaded.schema.some((c) => c.type.includes('LIST') || c.type.includes('STRUCT') || c.type.includes('[]'));

      if (looksWrappedJson) {
        const text = await file.text();
        ingestDataText(text, file.name);
        return;
      }

      const id = `stream-${loaded.tableName}`;
      const entry: StreamTableEntry = {
        id,
        name: loaded.tableName,
        tableName: loaded.tableName,
        schema: loaded.schema,
        rowCount: loaded.rowCount,
        loadMs: loaded.loadMs,
        fileBytes: loaded.fileBytes,
        format: loaded.format,
        storageMode: loaded.storageMode,
        sourceFileCount: loaded.sourceFileCount,
        presets: buildDefaultPresets(loaded.schema),
      };

      setStreamTables((prev) => {
        const filtered = prev.filter((t) => t.id !== id);
        return [...filtered, entry];
      });
      setActiveDatasetId(id);
      setShowImportPanel(false);
      showDropNotice(
        `Streamed ${file.name} (${formatBytes(loaded.fileBytes)}) as ${
          loaded.storageMode === 'view' ? 'zero-copy VIEW' : 'DuckDB TABLE'
        } → ${loaded.tableName} · ${loaded.rowCount.toLocaleString()} rows in ${loaded.loadMs.toFixed(0)} ms`,
        8000
      );
    } catch (streamErr) {
      // Fall back to JS parser only for small text files (never Parquet or giant files)
      const isParquet = file.name.toLowerCase().endsWith('.parquet');
      if (!isParquet && file.size <= 15 * 1024 * 1024) {
        try {
          const text = await file.text();
          ingestDataText(text, file.name);
          return;
        } catch {
          // Surface original DuckDB stream error below
        }
      }
      const msg =
        streamErr instanceof Error
          ? `Unable to stream "${file.name}": ${streamErr.message}`
          : `Unable to stream "${file.name}".`;
      setImportError(msg);
      setError(msg);
    } finally {
      setIngestingFile(false);
    }
  };

  const handleLoadSynthetic100k = async () => {
    setImportError(null);
    setError(null);
    setIngestingFile(true);
    try {
      const loaded = await loadSyntheticLargeTableInDuckDB('telemetry_100k', 100000);
      const id = `stream-${loaded.tableName}`;
      const entry: StreamTableEntry = {
        id,
        name: 'telemetry_100k',
        tableName: loaded.tableName,
        schema: loaded.schema,
        rowCount: loaded.rowCount,
        loadMs: loaded.loadMs,
        format: 'synthetic',
        presets: [
          { label: 'Select all', sql: 'SELECT * FROM table' },
          {
            label: 'Alerts & warnings',
            sql: "SELECT * FROM table WHERE status IN ('warning', 'alert') ORDER BY temperature DESC",
          },
          {
            label: 'By region',
            sql: 'SELECT region, COUNT(*) AS rows, ROUND(AVG(temperature), 2) AS avg_temp, ROUND(AVG(humidity_pct), 2) AS avg_hum FROM table GROUP BY region ORDER BY avg_temp DESC',
          },
          {
            label: 'Missing notes',
            sql: 'SELECT * FROM table WHERE calibration_note IS NULL ORDER BY row_id DESC',
          },
        ],
      };
      setStreamTables((prev) => [...prev.filter((t) => t.id !== id), entry]);
      setActiveDatasetId(id);
      setShowImportPanel(false);
      showDropNotice(
        `Generated 100,000 rows natively inside DuckDB-Wasm in ${loaded.loadMs.toFixed(0)} ms · viewport paging keeps only 25 rows in JS memory`,
        8000
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate 100k table.');
    } finally {
      setIngestingFile(false);
    }
  };

  const ingestFileBatch = async (files: File[]) => {
    if (files.length === 0) return;
    if (files.length === 1) {
      await readDroppedFile(files[0]);
      return;
    }

    const detectFmt = (name: string) => {
      const lower = name.toLowerCase();
      if (lower.endsWith('.parquet')) return 'parquet';
      if (lower.endsWith('.tsv')) return 'tsv';
      if (lower.endsWith('.json') || lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) {
        return 'json';
      }
      return 'csv';
    };

    const grouped = new Map<string, File[]>();
    for (const f of files) {
      const fmt = detectFmt(f.name);
      const list = grouped.get(fmt) || [];
      list.push(f);
      grouped.set(fmt, list);
    }

    for (const [fmt, groupFiles] of grouped.entries()) {
      if (groupFiles.length === 1) {
        await readDroppedFile(groupFiles[0]);
        continue;
      }
      setImportError(null);
      setError(null);
      setIngestingFile(true);
      try {
        const loaded = await loadFilesBatchUnionIntoDuckDB(groupFiles);
        const id = `stream-${loaded.tableName}`;
        const entry: StreamTableEntry = {
          id,
          name: loaded.tableName,
          tableName: loaded.tableName,
          schema: loaded.schema,
          rowCount: loaded.rowCount,
          loadMs: loaded.loadMs,
          fileBytes: loaded.fileBytes,
          format: loaded.format,
          storageMode: loaded.storageMode,
          sourceFileCount: loaded.sourceFileCount ?? groupFiles.length,
          presets: buildDefaultPresets(loaded.schema),
        };
        setStreamTables((prev) => [...prev.filter((t) => t.id !== id), entry]);
        setActiveDatasetId(id);
        setShowImportPanel(false);
        showDropNotice(
          `Unioned ${groupFiles.length} ${fmt.toUpperCase()} shards (${formatBytes(loaded.fileBytes)}) as ${
            loaded.storageMode === 'view' ? 'zero-copy VIEW' : 'DuckDB TABLE'
          } → ${loaded.tableName} · ${loaded.rowCount.toLocaleString()} rows in ${loaded.loadMs.toFixed(0)} ms`,
          8500
        );
      } catch (err) {
        const msg =
          err instanceof Error
            ? `Batch union failed for ${fmt.toUpperCase()} files: ${err.message}`
            : `Batch union failed for ${fmt.toUpperCase()} files.`;
        setImportError(msg);
        setError(msg);
      } finally {
        setIngestingFile(false);
      }
    }
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    void ingestFileBatch(files);
    e.target.value = '';
  };

  const hasDraggedFiles = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types || []).includes('Files');

  const handleDragEnter = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragCounterRef.current += 1;
    setIsDraggingFile(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingFile(false);

    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0) return;

    const supported = files.filter((f) => /\.(csv|tsv|json|jsonl|ndjson|parquet|txt)$/i.test(f.name));
    if (supported.length === 0) {
      setError('Drop a .csv, .tsv, .json, .jsonl, .ndjson, or .parquet file to stream it directly into DuckDB-Wasm.');
      return;
    }

    void ingestFileBatch(supported);
  };

  const totalPages = result ? Math.max(1, Math.ceil(result.rowCount / PAGE_SIZE)) : 1;
  const currentPage = Math.min(page, totalPages - 1);
  const pageRows = result
    ? result.pagedInDuckDB
      ? result.rows
      : result.rows.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE)
    : [];

  return (
    <div className="space-y-6">
      {/* Intro Heading + Dataset Switcher */}
      <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight text-[#0F172A] sm:text-[2.25rem] sm:leading-[1.12]">
            Full SQL for any HTML table, right in the browser.
          </h1>
          <p className="text-[15px] leading-relaxed text-[#475569]">
            Attach <code className="rounded bg-[#E2E8F0]/70 px-1.5 py-0.5 text-[13px] font-medium text-[#0F172A]">data-action=&quot;query-table&quot;</code> to load DOM rows into DuckDB-Wasm once, then autocomplete columns, values, joins, and aggregates locally.
          </p>
        </div>

        {/* Segmented Dataset Switcher */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F1F5F9] p-1">
          {DATASETS.map((ds) => {
            const active = activeDatasetId === ds.id;
            return (
              <button
                key={ds.id}
                type="button"
                onClick={() => {
                  setActiveDatasetId(ds.id);
                  setShowImportPanel(false);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {ds.name}
              </button>
            );
          })}
          {customDatasets.map((ds) => {
            const active = activeDatasetId === ds.id;
            return (
              <button
                key={ds.id}
                type="button"
                onClick={() => {
                  setActiveDatasetId(ds.id);
                  setShowImportPanel(false);
                }}
                className={`rounded-md px-3 py-1.5 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#1D4ED8] shadow-xs'
                    : 'text-[#1D4ED8]/80 hover:text-[#1D4ED8]'
                }`}
              >
                {ds.name}
              </button>
            );
          })}
          {streamTables.map((st) => {
            const active = activeDatasetId === st.id;
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => {
                  setActiveDatasetId(st.id);
                  setShowImportPanel(false);
                }}
                className={`rounded-md px-3 py-1.5 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#1D4ED8] shadow-xs'
                    : 'text-[#1D4ED8]/80 hover:text-[#1D4ED8]'
                }`}
              >
                {st.name}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setShowImportPanel((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showImportPanel
                ? 'bg-white text-[#1D4ED8] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import file
          </button>
        </div>
      </div>

      {/* Collapsible Stream File / Paste Import Panel */}
      {showImportPanel && (
        <section className="rounded-xl border border-[#CBD5E1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">
                Stream CSV, TSV, JSON, NDJSON, or Parquet
              </h2>
              <p className="text-xs text-[#64748B]">
                Files register directly via DuckDB-Wasm&apos;s <code className="font-mono text-[#0F172A]">BROWSER_FILEREADER</code> handle—parsed in C++/Wasm with SQL viewport paging so huge files don&apos;t fill the JS heap.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleLoadSynthetic100k()}
                disabled={ingestingFile}
                className="rounded-md border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#1D4ED8] hover:bg-[#EFF6FF] disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                title="Generate 100,000 rows directly inside DuckDB-Wasm to test viewport paging"
              >
                {ingestingFile ? 'Loading…' : 'Test 100k rows'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".csv,.tsv,.json,.jsonl,.ndjson,.parquet,.txt"
                onChange={handleFileUpload}
                className="sr-only"
                id="qt-csv-file"
              />
              <label
                htmlFor="qt-csv-file"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F1F5F9] whitespace-nowrap shrink-0"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Choose file
              </label>
              <button
                type="button"
                onClick={() => setShowImportPanel(false)}
                className="rounded-md px-2.5 py-1.5 text-xs font-medium text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-1">
              <label htmlFor="qt-paste-area" className="text-xs font-medium text-[#334155]">
                Or paste CSV rows or JSON array
              </label>
              <textarea
                id="qt-paste-area"
                rows={4}
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                placeholder={'[{"id":1,"column1":12.4,"column2":null,"region":"west"}]\n— or —\nid,column1,column2,region\n1,12.4,,west'}
                className="w-full rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-2.5 font-mono text-xs text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </div>
            <div className="flex flex-col gap-2 sm:w-52">
              <label htmlFor="qt-custom-name" className="text-xs font-medium text-[#334155]">
                Table name
              </label>
              <input
                id="qt-custom-name"
                type="text"
                value={customTableName}
                onChange={(e) => setCustomTableName(e.target.value)}
                className="rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-xs text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
              <button
                type="button"
                onClick={() => ingestDataText(pasteText, undefined, customTableName)}
                className="rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Load into DuckDB
              </button>
            </div>
          </div>
          {importError && (
            <div className="flex items-center gap-2 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#B91C1C]">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{importError}</span>
            </div>
          )}
        </section>
      )}

      {/* Main Query Surface (Single-Elevation Container + File Drop Target) */}
      <section
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative rounded-xl border transition-colors bg-white ${
          isDraggingFile ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/20' : 'border-[#E2E8F0]'
        }`}
      >
        {/* Drag-and-Drop Overlay */}
        {isDraggingFile && (
          <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-[#1D4ED8] bg-[#EFF6FF]/92 backdrop-blur-[1px] px-6 text-center">
            <Upload className="h-7 w-7 text-[#1D4ED8]" aria-hidden="true" />
            <p className="mt-2.5 text-base font-semibold text-[#1E3A8A]">
              Drop CSV, TSV, JSON, or Parquet to stream straight into DuckDB-Wasm
            </p>
            <p className="mt-1 font-mono text-xs text-[#1D4ED8]">
              Uses BROWSER_FILEREADER handle · SQL viewport paging keeps only 25 rows in JS memory
            </p>
          </div>
        )}

        {/* Omnibox Area with Live Context-Aware Auto-Suggest */}
        <div className="border-b border-[#E2E8F0] p-4 space-y-3">
          {dropNotice && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3.5 py-2 text-xs text-[#1E3A8A]">
              <span className="font-mono">{dropNotice}</span>
              <button
                type="button"
                onClick={() => setDropNotice(null)}
                className="font-medium text-[#1D4ED8] hover:underline shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <div ref={omniboxContainerRef} className="relative">
            <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex flex-1 items-center gap-2.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-2.5 focus-within:border-[#1D4ED8] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#1D4ED8]/15 transition-colors">
                <Search className="h-4 w-4 shrink-0 text-[#64748B]" aria-hidden="true" />
                <input
                  ref={inputRef}
                  type="text"
                  value={sqlInput}
                  onChange={(e) => {
                    setSqlInput(e.target.value);
                    setCursorPos(e.target.selectionStart ?? e.target.value.length);
                    setDismissedSuggest(false);
                  }}
                  onFocus={(e) => {
                    setIsInputFocused(true);
                    setDismissedSuggest(false);
                    syncCursor(e.currentTarget);
                  }}
                  onClick={(e) => syncCursor(e.currentTarget)}
                  onKeyUp={(e) => {
                    if (
                      e.key === 'ArrowLeft' ||
                      e.key === 'ArrowRight' ||
                      e.key === 'Home' ||
                      e.key === 'End'
                    ) {
                      syncCursor(e.currentTarget);
                    }
                  }}
                  onKeyDown={handleKeyDown}
                  spellCheck={false}
                  autoComplete="off"
                  role="combobox"
                  aria-expanded={suggestions.length > 0 && isInputFocused && !dismissedSuggest}
                  aria-controls="qt-sql-suggestions"
                  aria-label="SQL query omnibox"
                  placeholder="SELECT * FROM table WHERE column1 <= 13.8 AND column2 IS NULL"
                  className="w-full min-w-0 bg-transparent font-mono text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  disabled={loading || running}
                  className="rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {running ? 'Running…' : 'Run SQL'}
                </button>
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={loading || running}
                  title="Reset query to SELECT * FROM table"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-2.5 text-xs font-medium text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reset
                </button>
              </div>
            </form>

            {/* Auto-Suggest Dropdown */}
            {suggestions.length > 0 && isInputFocused && !dismissedSuggest && (
              <div
                id="qt-sql-suggestions"
                role="listbox"
                aria-label="SQL suggestions"
                className="absolute left-0 right-0 sm:right-44 z-30 mt-1.5 overflow-hidden rounded-lg border border-[#CBD5E1] bg-white shadow-lg"
              >
                <ul className="max-h-72 overflow-y-auto divide-y divide-[#F1F5F9]">
                  {suggestions.map((s, idx) => {
                    const active = idx === highlightIdx;
                    return (
                      <li key={s.id} role="option" aria-selected={active}>
                        <button
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applySuggestion(s);
                          }}
                          onMouseEnter={() => setHighlightIdx(idx)}
                          className={`flex w-full items-center justify-between gap-4 px-3.5 py-2 text-left transition-colors cursor-pointer ${
                            active ? 'bg-[#EFF6FF] text-[#1E3A8A]' : 'hover:bg-[#F8FAFC] text-[#0F172A]'
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`font-mono text-[12.5px] font-medium truncate ${
                                  s.kind === 'queued' ? 'text-[#1E3A8A]' : ''
                                }`}
                              >
                                {s.label}
                              </span>
                              <span className="text-[11px] text-[#64748B] shrink-0">
                                {SUGGESTION_KIND_LABEL[s.kind]}
                              </span>
                            </div>
                            {s.kind === 'queued' && s.matchedTokens && s.matchedTokens.length > 0 && (
                              <p className="font-mono text-[10.5px] text-[#64748B] truncate">
                                matched: {s.matchedTokens.join(', ')}
                              </p>
                            )}
                          </div>
                          <span className="font-mono text-[11px] text-[#64748B] truncate shrink-0 max-w-[40%]">
                            {s.detail}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-1.5 text-[11px] text-[#64748B]">
                  <span className="font-mono tabular-nums">
                    {queueSnapshot && queueSnapshot.queueSize > 0
                      ? `${activeTableName} · ${queueSnapshot.queueSize} queued · ${queueSnapshot.prunedCount} pruned`
                      : `Context suggestions from ${activeTableName} profile`}
                  </span>
                  <span className="font-mono">↑↓ · Tab accept · Esc close</span>
                </div>
              </div>
            )}
          </div>

          {/* Preset Query Buttons + Drop Hint */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <span className="text-xs text-[#64748B]">Try:</span>
              {activePresets.map((preset) => {
                const isCurrent = sqlInput.trim() === preset.sql.trim();
                return (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleRunSuggestedSql(preset.sql)}
                    disabled={loading}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isCurrent
                        ? 'border-[#93C5FD] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#CBD5E1] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <span className="hidden sm:inline text-xs text-[#64748B] whitespace-nowrap shrink-0">
              Drop <code className="font-mono text-[#475569]">.csv</code>, <code className="font-mono text-[#475569]">.json</code>, or <code className="font-mono text-[#475569]">.parquet</code> onto the omnibox
            </span>
          </div>

          {/* SQL Error Alert */}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs text-[#991B1B]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]" aria-hidden="true" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="font-semibold">SQL query error</p>
                <p className="font-mono break-words leading-relaxed">{error}</p>
              </div>
            </div>
          )}
        </div>

        {/* Unboxed Metadata & Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2E8F0] bg-[#F8FAFC]/60 px-4 py-2.5 text-xs text-[#64748B]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
            <span className="font-medium text-[#0F172A]">{activeTableName}</span>
            <span aria-hidden="true">·</span>
            <span>
              {loading
                ? 'Loading DuckDB-Wasm…'
                : `${loadedRowCount.toLocaleString()} loaded (${loadDurationMs.toFixed(0)} ms)`}
            </span>
            {activeStreamTable?.fileBytes !== undefined && !loading && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {formatBytes(activeStreamTable.fileBytes)}{' '}
                  {activeStreamTable.storageMode === 'view' ? 'zero-copy view' : 'table'}
                  {activeStreamTable.sourceFileCount && activeStreamTable.sourceFileCount > 1
                    ? ` (${activeStreamTable.sourceFileCount} files unioned)`
                    : ''}
                </span>
              </>
            )}
            {result && !loading && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#0F172A]">
                  {result.rowCount.toLocaleString()} matched
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {(pageFetchMs ?? result.durationMs).toFixed(2)} ms
                </span>
                {result.pagedInDuckDB && result.rowCount > PAGE_SIZE && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      viewport {pageRows.length}/{result.rowCount.toLocaleString()} in JS
                    </span>
                  </>
                )}
              </>
            )}
            {result?.rewrittenAlias && !loading && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-sans text-[#475569]">
                  alias <code className="font-mono text-[#0F172A]">table</code> →{' '}
                  <code className="font-mono text-[#0F172A]">{activeTableName}</code>
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyHtmlTable}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[#475569] hover:bg-[#E2E8F0]/60 hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title='Copy <table data-action="query-table"> markup'
            >
              {copiedHtml ? (
                <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedHtml ? 'Copied HTML' : 'Copy HTML'}
            </button>
            <button
              type="button"
              onClick={handleCopySql}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[#475569] hover:bg-[#E2E8F0]/60 hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedSql ? (
                <Check className="h-3.5 w-3.5 text-[#16A34A]" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {copiedSql ? 'Copied' : 'Copy SQL'}
            </button>
            <div className="flex items-center gap-0.5 rounded-md border border-[#E2E8F0] bg-white p-0.5">
              <span className="inline-flex items-center gap-1 px-1.5 text-[11px] text-[#64748B]">
                <Download className="h-3 w-3" aria-hidden="true" />
              </span>
              {(['csv', 'parquet', 'ndjson'] as const).map((fmt) => {
                const label = fmt === 'parquet' ? 'Parquet' : fmt.toUpperCase();
                const isBusy = exportingFormat === fmt;
                const disabled = !result || result.rowCount === 0 || (fmt !== 'csv' && !result.pagedInDuckDB) || exportingFormat !== null;
                return (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => void handleExport(fmt)}
                    disabled={disabled}
                    title={`Export via DuckDB COPY TO (${label}${fmt === 'parquet' ? ', ZSTD' : ''})`}
                    className="rounded px-2 py-0.5 text-[11px] font-medium text-[#475569] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isBusy ? '…' : label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Real HTML Table */}
        <div className="table-scroll overflow-x-auto">
          <table
            data-action="query-table"
            data-table-name={activeTableName}
            className="w-full border-collapse text-left text-[13px]"
          >
            <thead>
              <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]">
                {(result?.columns ?? schema).map((col) => {
                  const isSorted = sortState?.column === col.name;
                  return (
                    <th
                      key={col.name}
                      scope="col"
                      className={`px-4 py-2.5 font-medium text-[#334155] whitespace-nowrap select-none ${
                        col.isNumeric ? 'text-right' : 'text-left'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSortColumn(col.name)}
                        className={`group inline-flex items-center gap-1.5 hover:text-[#0F172A] transition-colors cursor-pointer ${
                          col.isNumeric ? 'flex-row-reverse' : ''
                        }`}
                      >
                        <span className="font-mono text-xs font-semibold">{col.label}</span>
                        <span className="font-mono text-[11px] font-normal text-[#94A3B8]">
                          {col.type}
                        </span>
                        {isSorted ? (
                          sortState.dir === 'ASC' ? (
                            <ArrowUp className="h-3 w-3 text-[#1D4ED8]" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3 text-[#1D4ED8]" aria-hidden="true" />
                          )
                        ) : (
                          <ArrowUpDown
                            className="h-3 w-3 text-[#CBD5E1] opacity-0 group-hover:opacity-100 transition-opacity"
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {loading ? (
                Array.from({ length: 8 }).map((_, idx) => (
                  <tr key={idx} className="h-10">
                    {activeColumnLabels.map((col) => (
                      <td key={col.key} className="px-4 py-2.5">
                        <div className="h-3.5 w-20 animate-pulse rounded bg-[#E2E8F0]" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : result && pageRows.length > 0 ? (
                pageRows.map((row, rIdx) => (
                  <tr
                    key={`${currentPage}-${rIdx}`}
                    className={`h-10 hover:bg-[#F8FAFC] transition-colors ${paging ? 'opacity-60' : ''}`}
                  >
                    {result.columns.map((col, cIdx) => {
                      const val = row[cIdx];
                      if (val === null || val === undefined) {
                        return (
                          <td
                            key={col.name}
                            data-null="true"
                            className={`px-4 py-2 font-mono text-xs italic text-[#94A3B8] whitespace-nowrap ${
                              col.isNumeric ? 'text-right' : 'text-left'
                            }`}
                          >
                            null
                          </td>
                        );
                      }
                      return (
                        <td
                          key={col.name}
                          className={`px-4 py-2 text-[#0F172A] whitespace-nowrap ${
                            col.isNumeric
                              ? 'text-right font-mono tabular-nums text-[12.5px]'
                              : 'text-left'
                          }`}
                        >
                          {String(val)}
                        </td>
                      );
                    })}
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={Math.max(1, (result?.columns ?? activeColumnLabels).length)}
                    className="px-4 py-12 text-center"
                  >
                    <p className="text-sm font-medium text-[#334155]">
                      No rows matched your SQL query.
                    </p>
                    <p className="mt-1 text-xs text-[#64748B]">
                      Adjust your <code className="font-mono">WHERE</code> predicate or reset to show all loaded rows.
                    </p>
                    <button
                      type="button"
                      onClick={handleReset}
                      className="mt-4 rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      Reset query
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Schema + Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E2E8F0] px-4 py-3 text-xs text-[#64748B]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium text-[#475569]">Schema:</span>
            {schema.map((col, idx) => (
              <span key={col.name} className="font-mono">
                <span className="text-[#0F172A]">{col.name}</span>{' '}
                <span className="text-[#94A3B8]">{col.type}</span>
                {idx < schema.length - 1 && (
                  <span className="ml-2 text-[#CBD5E1]" aria-hidden="true">
                    ·
                  </span>
                )}
              </span>
            ))}
          </div>

          {result && result.rowCount > PAGE_SIZE && (
            <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
              <span>
                Page {(currentPage + 1).toLocaleString()} of {totalPages.toLocaleString()}
              </span>
              <button
                type="button"
                onClick={() => void handlePageChange(0)}
                disabled={currentPage === 0 || paging}
                className="rounded border border-[#CBD5E1] px-1.5 py-0.5 text-[11px] text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                title="First page"
              >
                First
              </button>
              <button
                type="button"
                onClick={() => void handlePageChange(currentPage - 1)}
                disabled={currentPage === 0 || paging}
                aria-label="Previous page"
                className="rounded border border-[#CBD5E1] p-1 text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => void handlePageChange(currentPage + 1)}
                disabled={currentPage >= totalPages - 1 || paging}
                aria-label="Next page"
                className="rounded border border-[#CBD5E1] p-1 text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => void handlePageChange(totalPages - 1)}
                disabled={currentPage >= totalPages - 1 || paging}
                className="rounded border border-[#CBD5E1] px-1.5 py-0.5 text-[11px] text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-40 cursor-pointer"
                title="Last page"
              >
                Last
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Discovered Data Relationships, Complex Query Ideas, Background Queue & Column Profiles */}
      <InsightsPanel
        report={profileReport}
        profiling={profiling}
        onRunSql={handleRunSuggestedSql}
        queueSnapshot={queueSnapshot}
        onQueuePauseToggle={() => {
          const c = compilerRef.current;
          if (!c || !queueSnapshot) return;
          if (queueSnapshot.status === 'paused') c.resume();
          else c.pause();
        }}
        onQueueStep={() => {
          void compilerRef.current?.stepOnce();
        }}
        onQueueClear={() => {
          compilerRef.current?.clear();
        }}
        onQueueIntervalChange={(ms) => {
          compilerRef.current?.setTickInterval(ms);
        }}
      />
    </div>
  );
}
