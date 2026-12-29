import { jsPDF } from 'jspdf';
import { TableProfileReport } from './dataProfiler';
import { QueryResult } from './queryTable';

export interface PitchBenchRow {
  label: string;
  durationMs: number;
  rowsPerSec: number;
}

export interface PitchPdfPayload {
  demoSql: string;
  demoResult: QueryResult | null;
  profileReport: TableProfileReport | null;
  benchRows: PitchBenchRow[];
  benchGenMs: number | null;
}

const SLIDE_W = 297; // mm (16:9 widescreen landscape)
const SLIDE_H = 167; // mm
const MARGIN = 18;
const CONTENT_W = SLIDE_W - MARGIN * 2;

const INK = '#0F172A';
const BODY = '#475569';
const MUTED = '#64748B';
const BORDER = '#E2E8F0';
const SURFACE = '#F8FAFC';
const ACCENT = '#1D4ED8';
const ACCENT_BG = '#EFF6FF';

function drawChrome(doc: jsPDF, pageNum: number, totalPages: number) {
  // Top cobalt accent hairline
  doc.setFillColor(ACCENT);
  doc.rect(0, 0, SLIDE_W, 2.2, 'F');

  // Subtle footer divider
  doc.setDrawColor(BORDER);
  doc.setLineWidth(0.25);
  doc.line(MARGIN, SLIDE_H - 13, SLIDE_W - MARGIN, SLIDE_H - 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(MUTED);
  doc.text('omnibox-sql  ·  Browser-Native SQL for HTML Tables  ·  Prepared for Microsoft', MARGIN, SLIDE_H - 7.5);
  doc.text(`${pageNum} / ${totalPages}`, SLIDE_W - MARGIN, SLIDE_H - 7.5, { align: 'right' });
}

function drawSectionHeader(doc: jsPDF, kicker: string, title: string, subtitle?: string) {
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(ACCENT);
  doc.text(kicker, MARGIN, 19);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(INK);
  const titleLines = doc.splitTextToSize(title, CONTENT_W) as string[];
  doc.text(titleLines, MARGIN, 29);

  let y = 29 + (titleLines.length - 1) * 9 + 6;
  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(BODY);
    const subLines = doc.splitTextToSize(subtitle, CONTENT_W - 20) as string[];
    doc.text(subLines, MARGIN, y + 3);
    y += subLines.length * 5.2 + 5;
  }
  return y;
}

/**
 * Generates and downloads a real 8-page 16:9 widescreen PDF presentation deck
 * directly in the browser (bypasses blocked iframe window.print()).
 */
export function exportPitchDeckPdf(payload: PitchPdfPayload): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: [SLIDE_W, SLIDE_H],
  });

  const totalSlides = 8;

  // --- SLIDE 1: Cover ---
  drawChrome(doc, 1, totalSlides);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(ACCENT);
  doc.text('Prepared for Microsoft Engineering & Product Teams', MARGIN, 38);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(34);
  doc.setTextColor(INK);
  const heroLines = doc.splitTextToSize(
    'Turn any HTML table into a local SQL engine in one attribute.',
    CONTENT_W - 25
  ) as string[];
  doc.text(heroLines, MARGIN, 54);

  const afterHeroY = 54 + heroLines.length * 13.5 + 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(12.5);
  doc.setTextColor(BODY);
  const descLines = doc.splitTextToSize(
    'omnibox-sql attaches DuckDB-Wasm to existing DOM tables with data-action="query-table" — unlocking full SQL filtering, autocomplete, relationship discovery, and zero-egress analytics entirely inside the browser.',
    CONTENT_W - 45
  ) as string[];
  doc.text(descLines, MARGIN, afterHeroY);

  // Bottom 3 pillars
  const pillarY = 122;
  doc.setDrawColor(BORDER);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, pillarY - 7, SLIDE_W - MARGIN, pillarY - 7);

  const pillars = [
    ['Zero server egress', 'Rows stay in browser memory inside a DuckDB-Wasm Web Worker.'],
    ['Full SQL standard', 'Supports WHERE, IS NULL, LIKE, GROUP BY, CTEs, JOINs, and window functions.'],
    ['Drop-in adoption', 'No framework rewrite or backend query endpoint required.'],
  ];
  const colW = (CONTENT_W - 16) / 3;
  pillars.forEach(([head, text], idx) => {
    const x = MARGIN + idx * (colW + 8);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(INK);
    doc.text(head, x, pillarY);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(MUTED);
    const lines = doc.splitTextToSize(text, colW) as string[];
    doc.text(lines, x, pillarY + 6);
  });

  // --- SLIDE 2: Problem vs Solution ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 2, totalSlides);
  const s2Y = drawSectionHeader(
    doc,
    'Why local SQL matters',
    'Web tables force teams to rebuild the same filter plumbing over and over.'
  );
  doc.setDrawColor(BORDER);
  doc.line(MARGIN, s2Y + 3, SLIDE_W - MARGIN, s2Y + 3);

  const halfW = (CONTENT_W - 16) / 2;
  const colStartY = s2Y + 14;

  // Left: Status quo
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(MUTED);
  doc.text('Status quo on enterprise web portals', MARGIN, colStartY);
  const leftItems = [
    'Every table needs bespoke filter dropdowns, null toggles, and sort endpoints.',
    'Compound queries like column1 <= 13.8 AND column2 IS NULL fail in basic search boxes.',
    'Round-tripping every filter click to an API adds latency, compute cost, and data exposure risk.',
    'Cross-column relationships stay invisible unless an analyst exports to CSV first.',
  ];
  leftItems.forEach((txt, i) => {
    const iy = colStartY + 10 + i * 20;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(BODY);
    const lines = doc.splitTextToSize(txt, halfW) as string[];
    doc.text(lines, MARGIN, iy);
    if (i < leftItems.length - 1) {
      doc.setDrawColor('#F1F5F9');
      doc.line(MARGIN, iy + 12, MARGIN + halfW, iy + 12);
    }
  });

  // Right: omnibox-sql
  const rightX = MARGIN + halfW + 16;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(ACCENT);
  doc.text('With omnibox-sql + DuckDB-Wasm', rightX, colStartY);
  const rightItems = [
    'One-time extraction reads existing <table> markup into typed columnar memory.',
    'An intelligent SQL omnibox suggests columns, quantiles, distinct values, and joins.',
    'Execution happens entirely inside the client Web Worker with zero data egress.',
    'Built-in statistical profiling highlights correlations, null shifts, and joinable keys automatically.',
  ];
  rightItems.forEach((txt, i) => {
    const iy = colStartY + 10 + i * 20;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(INK);
    const lines = doc.splitTextToSize(txt, halfW) as string[];
    doc.text(lines, rightX, iy);
    if (i < rightItems.length - 1) {
      doc.setDrawColor('#F1F5F9');
      doc.line(rightX, iy + 12, rightX + halfW, iy + 12);
    }
  });

  // --- SLIDE 3: Live SQL Result Snapshot ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 3, totalSlides);
  const metaNote = payload.demoResult
    ? `${payload.demoResult.rowCount} rows returned in ${payload.demoResult.durationMs.toFixed(2)} ms inside DuckDB-Wasm.`
    : 'Full SQL execution against in-browser columnar memory.';
  let s3Y = drawSectionHeader(
    doc,
    'Live demonstration',
    'DuckDB-Wasm SQL running directly against HTML table data',
    metaNote
  );

  // SQL box
  doc.setFillColor(SURFACE);
  doc.setDrawColor(BORDER);
  doc.roundedRect(MARGIN, s3Y, CONTENT_W, 13, 1.5, 1.5, 'FD');
  doc.setFont('courier', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(INK);
  const sqlSnippet = doc.splitTextToSize(payload.demoSql, CONTENT_W - 8)[0] || payload.demoSql;
  doc.text(sqlSnippet, MARGIN + 4, s3Y + 8);
  s3Y += 19;

  if (payload.demoResult && payload.demoResult.columns.length > 0) {
    const cols = payload.demoResult.columns.slice(0, 7);
    const cellW = CONTENT_W / cols.length;

    // Table header
    doc.setFillColor(SURFACE);
    doc.rect(MARGIN, s3Y, CONTENT_W, 8.5, 'F');
    doc.setDrawColor(BORDER);
    doc.line(MARGIN, s3Y + 8.5, SLIDE_W - MARGIN, s3Y + 8.5);
    doc.setFont('courier', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(INK);
    cols.forEach((col, cIdx) => {
      const label = col.name.slice(0, 18);
      doc.text(label, MARGIN + cIdx * cellW + 2, s3Y + 5.7);
    });
    s3Y += 8.5;

    // Up to 9 rows
    const rows = payload.demoResult.rows.slice(0, 9);
    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    rows.forEach((row) => {
      doc.setDrawColor('#F1F5F9');
      doc.line(MARGIN, s3Y + 7.5, SLIDE_W - MARGIN, s3Y + 7.5);
      cols.forEach((_, cIdx) => {
        const val = row[cIdx];
        if (val === null || val === undefined) {
          doc.setTextColor('#94A3B8');
          doc.text('null', MARGIN + cIdx * cellW + 2, s3Y + 5.2);
        } else {
          doc.setTextColor(INK);
          const s = String(val);
          const clipped = s.length > 20 ? `${s.slice(0, 19)}…` : s;
          doc.text(clipped, MARGIN + cIdx * cellW + 2, s3Y + 5.2);
        }
      });
      s3Y += 7.5;
    });
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(MUTED);
    doc.text('Execute any query in Slide 3 or the Workbench before exporting to capture live rows.', MARGIN, s3Y + 12);
  }

  // --- SLIDE 4: Discovered Relationships ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 4, totalSlides);
  const relMeta = payload.profileReport
    ? `Automatically profiled ${payload.profileReport.rowCount} rows in ${payload.profileReport.profiledMs.toFixed(0)} ms using DuckDB SQL.`
    : 'Computed deterministically with CORR, GROUP BY, null cohorts, functional dependency checks, and key overlaps.';
  const s4Y = drawSectionHeader(
    doc,
    'Explainable intelligence',
    'Surfaces real relationships directly from table statistics',
    relMeta
  );

  const rels = (payload.profileReport?.relationships ?? []).slice(0, 6);
  if (rels.length > 0) {
    const cardW = (CONTENT_W - 8) / 2;
    const cardH = 26;
    rels.forEach((rel, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = MARGIN + col * (cardW + 8);
      const y = s4Y + 2 + row * (cardH + 5);

      doc.setFillColor(SURFACE);
      doc.setDrawColor(BORDER);
      doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'FD');

      doc.setFont('courier', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(ACCENT);
      doc.text(rel.evidence, x + 4, y + 6.5);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(INK);
      doc.text(rel.title, x + 4, y + 12.5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.6);
      doc.setTextColor(BODY);
      const sumLines = doc.splitTextToSize(rel.summary, cardW - 8) as string[];
      doc.text(sumLines.slice(0, 2), x + 4, y + 18);
    });
  } else {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(MUTED);
    doc.text('Visit Slide 4 or the Workbench to profile the active table before exporting.', MARGIN, s4Y + 14);
  }

  // --- SLIDE 5: Ad-Hoc Drag-and-Drop CSV / JSON ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 5, totalSlides);
  const sDropY = drawSectionHeader(
    doc,
    'Ad-hoc data exploration',
    'Drop any CSV or JSON onto the omnibox',
    'Raw local files become portable <table data-action="query-table"> markup hydrated in DuckDB-Wasm — zero uploads.'
  );

  doc.setDrawColor(BORDER);
  doc.line(MARGIN, sDropY + 4, SLIDE_W - MARGIN, sDropY + 4);

  const dropSteps = [
    [
      '01 Parse locally',
      'Client-side CSV/TSV parser',
      'Handles RFC-4180 CSV/TSV, JSON arrays of objects, wrapped { data/rows } payloads, and line-delimited NDJSON.',
    ],
    [
      '02 Tag & hydrate',
      'Auto-typed DuckDB table',
      'Generates an HTML <table data-action="query-table" data-table-name="..."> and loads typed columns under the filename.',
    ],
    [
      '03 Explore & export',
      'Instant SQL, charts & HTML',
      'Unlocks autocomplete, cross-file JOIN discovery, SVG relationship charts, and one-click Copy HTML export.',
    ],
  ];
  const dColW = (CONTENT_W - 16) / 3;
  dropSteps.forEach(([kicker, heading, detail], idx) => {
    const x = MARGIN + idx * (dColW + 8);
    const y = sDropY + 14;
    doc.setFont('courier', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(ACCENT);
    doc.text(kicker, x, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(INK);
    doc.text(heading, x, y + 8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(BODY);
    const lines = doc.splitTextToSize(detail, dColW) as string[];
    doc.text(lines, x, y + 16);
  });

  doc.setFillColor(SURFACE);
  doc.setDrawColor(BORDER);
  doc.roundedRect(MARGIN, 118, CONTENT_W, 20, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(MUTED);
  doc.text('Supported drop formats:', MARGIN + 6, 126);
  doc.setFont('courier', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(INK);
  doc.text('.csv   ·   .tsv   ·   .json   ·   .jsonl   ·   .ndjson   (multi-file drop supported for instant JOINs)', MARGIN + 6, 133);

  // --- SLIDE 6: Live Scale Benchmark ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 6, totalSlides);
  const benchSubtitle =
    payload.benchRows.length > 0 && payload.benchGenMs !== null
      ? `Measured live on presenter device: 100,000 rows generated in ${payload.benchGenMs.toFixed(1)} ms inside DuckDB-Wasm.`
      : 'Designed for real, device-verified benchmarking of 100,000+ rows inside the browser Web Worker.';
  const s5Y = drawSectionHeader(
    doc,
    'Verifiable speed',
    '100,000-row columnar SQL benchmark',
    benchSubtitle
  );

  if (payload.benchRows.length > 0) {
    const maxMs = Math.max(1, ...payload.benchRows.map((b) => b.durationMs));
    payload.benchRows.forEach((row, idx) => {
      const y = s5Y + 8 + idx * 19;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(INK);
      doc.text(row.label, MARGIN, y + 4);

      const barX = MARGIN + 78;
      const barW = CONTENT_W - 140;
      doc.setFillColor('#F1F5F9');
      doc.roundedRect(barX, y + 0.5, barW, 5.5, 1.5, 1.5, 'F');
      doc.setFillColor(ACCENT);
      doc.roundedRect(
        barX,
        y + 0.5,
        Math.max(4, (row.durationMs / maxMs) * barW),
        5.5,
        1.5,
        1.5,
        'F'
      );

      doc.setFont('courier', 'normal');
      doc.setFontSize(8.8);
      doc.setTextColor(MUTED);
      doc.text(`${row.rowsPerSec.toLocaleString()} r/s`, SLIDE_W - MARGIN - 27, y + 4.3, {
        align: 'right',
      });
      doc.setFont('courier', 'bold');
      doc.setTextColor(INK);
      doc.text(`${row.durationMs.toFixed(2)} ms`, SLIDE_W - MARGIN, y + 4.3, {
        align: 'right',
      });
    });
  } else {
    doc.setFillColor(SURFACE);
    doc.setDrawColor(BORDER);
    doc.roundedRect(MARGIN, s5Y + 8, CONTENT_W, 46, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(INK);
    doc.text('Run the 100k benchmark live in Slide 6 to embed your measured timings here.', MARGIN + 8, s5Y + 26);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(BODY);
    doc.text(
      'Suite tests: Full COUNT(*)  ·  Range <= 13.8 & IS NULL  ·  GROUP BY region aggregate  ·  Filtered ORDER BY + LIMIT 25',
      MARGIN + 8,
      s5Y + 36
    );
  }

  // --- SLIDE 7: Microsoft Ecosystem Fit ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 7, totalSlides);
  const s6Y = drawSectionHeader(
    doc,
    'Strategic alignment',
    "Immediate fit across Microsoft's web surfaces"
  );
  const ecoItems = [
    [
      'Resource inventories, deployment logs, and RBAC tables',
      'Azure Portal & Diagnostics',
      'Slice and aggregate exported rows locally without repeated backend KQL round-trips.',
    ],
    [
      'Report tables, list views, and embedded spreadsheets',
      'Microsoft 365 & SharePoint Web',
      'Upgrade static HTML tables with a full SQL omnibox and zero server schema changes.',
    ],
    [
      'PR matrices, CI test suites, and security audit tables',
      'GitHub & Azure DevOps',
      'Filter hundreds of thousands of rows inside the browser while keeping data on the client.',
    ],
    [
      'Enterprise web apps using Fluent data grids',
      'Microsoft Edge & Fluent UI',
      'Lightweight progressive enhancement (single attribute + lazy WASM worker) with full type safety.',
    ],
  ];
  const ecoW = (CONTENT_W - 8) / 2;
  const ecoH = 42;
  ecoItems.forEach(([surf, prod, val], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = MARGIN + col * (ecoW + 8);
    const y = s6Y + 4 + row * (ecoH + 6);

    doc.setDrawColor(BORDER);
    doc.setFillColor('#FFFFFF');
    doc.roundedRect(x, y, ecoW, ecoH, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(ACCENT);
    doc.text(surf, x + 6, y + 10);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13.5);
    doc.setTextColor(INK);
    doc.text(prod, x + 6, y + 19);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.8);
    doc.setTextColor(BODY);
    const lines = doc.splitTextToSize(val, ecoW - 12) as string[];
    doc.text(lines, x + 6, y + 27.5);
  });

  // --- SLIDE 8: 3-Week Pilot Roadmap ---
  doc.addPage([SLIDE_W, SLIDE_H], 'landscape');
  drawChrome(doc, 8, totalSlides);
  const s7Y = drawSectionHeader(
    doc,
    'Proposed evaluation',
    'A low-risk 3-week technical pilot',
    'Validate real-world value on one internal table without changing a single backend API.'
  );

  doc.setDrawColor(BORDER);
  doc.line(MARGIN, s7Y + 4, SLIDE_W - MARGIN, s7Y + 4);

  const steps = [
    [
      'Week 1',
      'Single-table integration',
      'Attach data-action="query-table" to one high-traffic internal HTML table and verify schema inference on real data.',
    ],
    [
      'Week 2',
      'CSP, worker & scale audit',
      'Host DuckDB-Wasm assets on internal CDN, verify zero-egress network policies, and benchmark target row counts (100k–1M).',
    ],
    [
      'Week 3',
      'Fluent UI omnibox adapter',
      'Bind the module controller to a Fluent UI search bar with autocomplete, relationship suggestions, and CSV export.',
    ],
  ];
  const stepW = (CONTENT_W - 16) / 3;
  steps.forEach(([week, heading, detail], idx) => {
    const x = MARGIN + idx * (stepW + 8);
    const y = s7Y + 14;
    doc.setFont('courier', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(ACCENT);
    doc.text(week, x, y);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(INK);
    doc.text(heading, x, y + 8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.8);
    doc.setTextColor(BODY);
    const lines = doc.splitTextToSize(detail, stepW) as string[];
    doc.text(lines, x, y + 16);
  });

  // Drop-in code callout strip
  doc.setFillColor(ACCENT_BG);
  doc.setDrawColor('#BFDBFE');
  doc.roundedRect(MARGIN, 118, CONTENT_W, 20, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(ACCENT);
  doc.text('Drop-in adoption:', MARGIN + 6, 126);
  doc.setFont('courier', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(INK);
  doc.text('<table data-action="query-table" data-table-name="telemetry">...</table>', MARGIN + 6, 133);

  doc.save('omnibox-sql-Microsoft-Pitch-Deck.pdf');
}
