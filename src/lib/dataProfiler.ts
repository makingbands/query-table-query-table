import { ColumnSchema, executeDuckDBQuery, quoteIdentifier } from './queryTable';

export interface TopValue {
  value: string;
  count: number;
}

export interface ColumnProfile {
  name: string;
  label: string;
  type: string;
  isNumeric: boolean;
  totalRows: number;
  nullCount: number;
  nullPct: number;
  distinctCount: number;
  min?: number | string | null;
  p25?: number | null;
  median?: number | null;
  p75?: number | null;
  max?: number | string | null;
  mean?: number | null;
  topValues: TopValue[];
}

export type RelationshipKind =
  | 'correlation'
  | 'group_shift'
  | 'null_coupling'
  | 'functional_dep'
  | 'cross_table_join';

export interface DiscoveredRelationship {
  id: string;
  kind: RelationshipKind;
  title: string;
  summary: string;
  evidence: string;
  strength: number; // 0..1 normalized sorting priority only (never shown as fake score)
  columns: string[];
  sql: string;
  /** Exact [leftTable, rightTable] pair for cross-table joins (avoids fragile id splitting). */
  joinTables?: [string, string];
}

export interface SuggestedQuery {
  id: string;
  title: string;
  pattern: string;
  reason: string;
  sql: string;
}

export interface TableProfileReport {
  tableName: string;
  rowCount: number;
  columns: ColumnProfile[];
  relationships: DiscoveredRelationship[];
  suggestedQueries: SuggestedQuery[];
  profiledMs: number;
}

export interface KnownTableSummary {
  tableName: string;
  columns: { name: string; type: string; distinctValues?: string[] }[];
}

function escapeSqlLiteral(val: string): string {
  return `'${val.replace(/'/g, "''")}'`;
}

function formatNum(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  if (Number.isInteger(val) && Math.abs(val) < 1e9) return val.toLocaleString();
  return Number(val.toFixed(digits)).toLocaleString();
}

/**
 * Inspects a loaded DuckDB-Wasm table using real SQL queries to compute:
 * - Per-column profiling stats (nulls, cardinality, quantiles, top values)
 * - Numeric Pearson correlations (CORR)
 * - Group-driven numeric shifts (GROUP BY variance)
 * - Null-rate associations (IS NULL vs IS NOT NULL)
 * - Functional dependencies (parent -> child 1:1 determinism)
 * - Cross-table joinable keys (matching column names & overlapping values)
 * - Data-grounded complex query templates
 */
export async function profileTableInDuckDB(
  tableName: string,
  schema: ColumnSchema[],
  rowCount: number,
  otherTables: KnownTableSummary[] = []
): Promise<TableProfileReport> {
  const start = performance.now();
  const quoted = quoteIdentifier(tableName);

  const columns: ColumnProfile[] = [];
  const relationships: DiscoveredRelationship[] = [];
  const suggestedQueries: SuggestedQuery[] = [];

  if (rowCount === 0 || schema.length === 0) {
    return {
      tableName,
      rowCount,
      columns: [],
      relationships: [],
      suggestedQueries: [],
      profiledMs: performance.now() - start,
    };
  }

  // 1. Compute per-column statistics in DuckDB-Wasm (bounded for wide 200+ col tables)
  // Batch all summary aggregates into ONE columnar scan instead of N+1 separate queries.
  const colsToProfile = schema.slice(0, 48);
  const toNum = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : v !== null && v !== undefined ? Number(v) : null;

  const batchedSelects: string[] = [];
  const colOffsets: number[] = [];
  let cursor = 0;
  for (const col of colsToProfile) {
    const qCol = quoteIdentifier(col.name);
    colOffsets.push(cursor);
    if (col.isNumeric) {
      batchedSelects.push(
        `COUNT(*) - COUNT(${qCol})`,
        `COUNT(DISTINCT ${qCol})`,
        `MIN(${qCol})`,
        `QUANTILE_CONT(${qCol}, 0.25)`,
        `MEDIAN(${qCol})`,
        `QUANTILE_CONT(${qCol}, 0.75)`,
        `MAX(${qCol})`,
        `AVG(${qCol})`
      );
      cursor += 8;
    } else {
      batchedSelects.push(
        `COUNT(*) - COUNT(${qCol})`,
        `COUNT(DISTINCT ${qCol})`,
        `CAST(MIN(${qCol}) AS VARCHAR)`,
        `CAST(MAX(${qCol}) AS VARCHAR)`
      );
      cursor += 4;
    }
  }

  let batchedRow: (string | number | boolean | null)[] | null = null;
  if (batchedSelects.length > 0) {
    try {
      const batchRes = await executeDuckDBQuery(
        `SELECT ${batchedSelects.join(', ')} FROM ${quoted}`,
        tableName
      );
      batchedRow = batchRes.rows[0] || null;
    } catch {
      batchedRow = null;
    }
  }

  for (let idx = 0; idx < colsToProfile.length; idx++) {
    const col = colsToProfile[idx];
    const qCol = quoteIdentifier(col.name);
    const offset = colOffsets[idx];
    try {
      if (col.isNumeric) {
        let nullCount = 0;
        let distinctCount = 0;
        let minVal: number | null = null;
        let p25Val: number | null = null;
        let medVal: number | null = null;
        let p75Val: number | null = null;
        let maxVal: number | null = null;
        let meanVal: number | null = null;

        if (batchedRow) {
          nullCount = Number(batchedRow[offset] ?? 0);
          distinctCount = Number(batchedRow[offset + 1] ?? 0);
          minVal = toNum(batchedRow[offset + 2]);
          p25Val = toNum(batchedRow[offset + 3]);
          medVal = toNum(batchedRow[offset + 4]);
          p75Val = toNum(batchedRow[offset + 5]);
          maxVal = toNum(batchedRow[offset + 6]);
          meanVal = toNum(batchedRow[offset + 7]);
        } else {
          const statsRes = await executeDuckDBQuery(
            `SELECT
               COUNT(*) - COUNT(${qCol}) AS null_count,
               COUNT(DISTINCT ${qCol}) AS distinct_count,
               MIN(${qCol}) AS min_val,
               QUANTILE_CONT(${qCol}, 0.25) AS p25_val,
               MEDIAN(${qCol}) AS med_val,
               QUANTILE_CONT(${qCol}, 0.75) AS p75_val,
               MAX(${qCol}) AS max_val,
               AVG(${qCol}) AS mean_val
             FROM ${quoted}`,
            tableName
          );
          const r = statsRes.rows[0] || [];
          nullCount = Number(r[0] ?? 0);
          distinctCount = Number(r[1] ?? 0);
          minVal = toNum(r[2]);
          p25Val = toNum(r[3]);
          medVal = toNum(r[4]);
          p75Val = toNum(r[5]);
          maxVal = toNum(r[6]);
          meanVal = toNum(r[7]);
        }

        let topValues: TopValue[] = [];
        if (distinctCount > 0 && distinctCount <= 10) {
          const tvRes = await executeDuckDBQuery(
            `SELECT CAST(${qCol} AS VARCHAR) AS v, COUNT(*) AS c
             FROM ${quoted}
             WHERE ${qCol} IS NOT NULL
             GROUP BY 1
             ORDER BY c DESC, v ASC
             LIMIT 8`,
            tableName
          );
          topValues = tvRes.rows.map((tr) => ({
            value: String(tr[0] ?? ''),
            count: Number(tr[1] ?? 0),
          }));
        }

        columns.push({
          name: col.name,
          label: col.label,
          type: col.type,
          isNumeric: true,
          totalRows: rowCount,
          nullCount,
          nullPct: (nullCount / rowCount) * 100,
          distinctCount,
          min: minVal,
          p25: p25Val,
          median: medVal,
          p75: p75Val,
          max: maxVal,
          mean: meanVal,
          topValues,
        });
      } else {
        let nullCount = 0;
        let distinctCount = 0;
        let minStr: string | null = null;
        let maxStr: string | null = null;

        if (batchedRow) {
          nullCount = Number(batchedRow[offset] ?? 0);
          distinctCount = Number(batchedRow[offset + 1] ?? 0);
          minStr = batchedRow[offset + 2] !== null && batchedRow[offset + 2] !== undefined ? String(batchedRow[offset + 2]) : null;
          maxStr = batchedRow[offset + 3] !== null && batchedRow[offset + 3] !== undefined ? String(batchedRow[offset + 3]) : null;
        } else {
          const statsRes = await executeDuckDBQuery(
            `SELECT
               COUNT(*) - COUNT(${qCol}) AS null_count,
               COUNT(DISTINCT ${qCol}) AS distinct_count,
               CAST(MIN(${qCol}) AS VARCHAR) AS min_val,
               CAST(MAX(${qCol}) AS VARCHAR) AS max_val
             FROM ${quoted}`,
            tableName
          );
          const r = statsRes.rows[0] || [];
          nullCount = Number(r[0] ?? 0);
          distinctCount = Number(r[1] ?? 0);
          minStr = r[2] !== null && r[2] !== undefined ? String(r[2]) : null;
          maxStr = r[3] !== null && r[3] !== undefined ? String(r[3]) : null;
        }

        let topValues: TopValue[] = [];
        if (distinctCount > 0 && distinctCount <= Math.max(64, Math.floor(rowCount * 0.5))) {
          const tvRes = await executeDuckDBQuery(
            `SELECT CAST(${qCol} AS VARCHAR) AS v, COUNT(*) AS c
             FROM ${quoted}
             WHERE ${qCol} IS NOT NULL
             GROUP BY 1
             ORDER BY c DESC, v ASC
             LIMIT 10`,
            tableName
          );
          topValues = tvRes.rows.map((tr) => ({
            value: String(tr[0] ?? ''),
            count: Number(tr[1] ?? 0),
          }));
        }

        columns.push({
          name: col.name,
          label: col.label,
          type: col.type,
          isNumeric: false,
          totalRows: rowCount,
          nullCount,
          nullPct: (nullCount / rowCount) * 100,
          distinctCount,
          min: minStr,
          max: maxStr,
          topValues,
        });
      }
    } catch {
      // Skip individual column profiling failure gracefully
      columns.push({
        name: col.name,
        label: col.label,
        type: col.type,
        isNumeric: col.isNumeric,
        totalRows: rowCount,
        nullCount: 0,
        nullPct: 0,
        distinctCount: 0,
        topValues: [],
      });
    }
  }

  const numericCols = columns.filter((c) => c.isNumeric && c.distinctCount >= 3);
  const categoricalCols = columns.filter(
    (c) => !c.isNumeric && c.distinctCount >= 2 && c.distinctCount <= Math.min(12, Math.max(4, Math.floor(rowCount * 0.5)))
  );
  const nullableCols = columns.filter((c) => c.nullCount > 0 && c.nullCount < rowCount);
  const idLikeCol = columns.find((c) => c.distinctCount === rowCount && !c.isNumeric) || columns[0];

  // 2. Pairwise Pearson correlation across bounded numeric columns
  const corrCandidates = numericCols.slice(0, 10);
  for (let i = 0; i < corrCandidates.length; i++) {
    for (let j = i + 1; j < corrCandidates.length; j++) {
      const a = corrCandidates[i];
      const b = corrCandidates[j];
      try {
        const res = await executeDuckDBQuery(
          `SELECT CORR(${quoteIdentifier(a.name)}, ${quoteIdentifier(b.name)}) AS r,
                  COUNT(*) AS n
           FROM ${quoted}
           WHERE ${quoteIdentifier(a.name)} IS NOT NULL
             AND ${quoteIdentifier(b.name)} IS NOT NULL`,
          tableName
        );
        const rVal = res.rows[0]?.[0];
        if (typeof rVal === 'number' && Number.isFinite(rVal) && Math.abs(rVal) >= 0.45) {
          const direction = rVal < 0 ? 'inverse' : 'positive';
          const strengthWord = Math.abs(rVal) >= 0.75 ? 'Strong' : 'Moderate';
          const selectCols = [
            idLikeCol && idLikeCol.name !== a.name && idLikeCol.name !== b.name
              ? quoteIdentifier(idLikeCol.name)
              : null,
            quoteIdentifier(a.name),
            quoteIdentifier(b.name),
          ]
            .filter(Boolean)
            .join(', ');

          relationships.push({
            id: `corr-${a.name}-${b.name}`,
            kind: 'correlation',
            title: `${a.name} ↔ ${b.name}`,
            summary: `${strengthWord} ${direction} linear relationship between ${a.name} and ${b.name}.`,
            evidence: `r = ${rVal.toFixed(2)}`,
            strength: Math.min(1, Math.abs(rVal)),
            columns: [a.name, b.name],
            sql: `SELECT ${selectCols} FROM table WHERE ${quoteIdentifier(a.name)} IS NOT NULL AND ${quoteIdentifier(b.name)} IS NOT NULL ORDER BY ${quoteIdentifier(a.name)} DESC`,
          });
        }
      } catch {
        // Ignore correlation failures on incompatible numeric subtypes
      }
    }
  }

  // 3. Categorical group-to-numeric variance shifts
  for (const cat of categoricalCols.slice(0, 4)) {
    for (const num of numericCols.slice(0, 3)) {
      try {
        const res = await executeDuckDBQuery(
          `SELECT ${quoteIdentifier(cat.name)} AS grp,
                  COUNT(*) AS cnt,
                  AVG(${quoteIdentifier(num.name)}) AS avg_val
           FROM ${quoted}
           WHERE ${quoteIdentifier(cat.name)} IS NOT NULL
             AND ${quoteIdentifier(num.name)} IS NOT NULL
           GROUP BY 1
           ORDER BY avg_val DESC`,
          tableName
        );
        if (res.rows.length < 2) continue;
        const top = res.rows[0];
        const bottom = res.rows[res.rows.length - 1];
        const topAvg = Number(top[2]);
        const bottomAvg = Number(bottom[2]);
        const overallMin = typeof num.min === 'number' ? num.min : bottomAvg;
        const overallMax = typeof num.max === 'number' ? num.max : topAvg;
        const span = overallMax - overallMin;
        const diff = topAvg - bottomAvg;

        if (span > 0 && diff / span >= 0.25) {
          const ratio = bottomAvg > 0 ? topAvg / bottomAvg : null;
          const evidence =
            ratio && ratio >= 1.4
              ? `${String(top[0])}: ${formatNum(topAvg)} vs ${String(bottom[0])}: ${formatNum(bottomAvg)} (${ratio.toFixed(1)}×)`
              : `${String(top[0])}: ${formatNum(topAvg)} vs ${String(bottom[0])}: ${formatNum(bottomAvg)}`;

          relationships.push({
            id: `shift-${cat.name}-${num.name}`,
            kind: 'group_shift',
            title: `${cat.name} drives ${num.name}`,
            summary: `Average ${num.name} varies significantly across ${cat.name} groups.`,
            evidence,
            strength: Math.min(0.95, 0.4 + (diff / span) * 0.6),
            columns: [cat.name, num.name],
            sql: `SELECT ${quoteIdentifier(cat.name)}, COUNT(*) AS rows, ROUND(AVG(${quoteIdentifier(num.name)}), 2) AS avg_${num.name}, MIN(${quoteIdentifier(num.name)}) AS min_${num.name}, MAX(${quoteIdentifier(num.name)}) AS max_${num.name} FROM table GROUP BY ${quoteIdentifier(cat.name)} ORDER BY avg_${num.name} DESC`,
          });
        }
      } catch {
        // Skip group shift errors
      }
    }
  }

  // 4. Null-rate coupling (compare numeric mean & category share when nullable col IS NULL vs NOT NULL)
  for (const nul of nullableCols.slice(0, 3)) {
    const qNul = quoteIdentifier(nul.name);
    for (const num of numericCols.slice(0, 2)) {
      try {
        const res = await executeDuckDBQuery(
          `SELECT
             CASE WHEN ${qNul} IS NULL THEN 'missing' ELSE 'present' END AS state,
             COUNT(*) AS cnt,
             AVG(${quoteIdentifier(num.name)}) AS avg_val
           FROM ${quoted}
           WHERE ${quoteIdentifier(num.name)} IS NOT NULL
           GROUP BY 1`,
          tableName
        );
        if (res.rows.length === 2) {
          const missRow = res.rows.find((r) => r[0] === 'missing');
          const presRow = res.rows.find((r) => r[0] === 'present');
          if (missRow && presRow) {
            const missAvg = Number(missRow[2]);
            const presAvg = Number(presRow[2]);
            const delta = Math.abs(missAvg - presAvg);
            const denom = Math.max(1e-6, Math.abs(presAvg));
            if (delta / denom >= 0.08 || Math.abs(missAvg - presAvg) >= 1) {
              relationships.push({
                id: `null-${nul.name}-${num.name}`,
                kind: 'null_coupling',
                title: `${nul.name} nulls vs ${num.name}`,
                summary: `Rows with missing ${nul.name} average ${formatNum(missAvg)} on ${num.name}, compared to ${formatNum(presAvg)} when populated.`,
                evidence: `${nul.nullCount} nulls (${nul.nullPct.toFixed(0)}%)`,
                strength: Math.min(0.85, 0.35 + Math.min(0.5, delta / denom)),
                columns: [nul.name, num.name],
                sql: `SELECT CASE WHEN ${qNul} IS NULL THEN 'null' ELSE 'not null' END AS ${nul.name}_state, COUNT(*) AS rows, ROUND(AVG(${quoteIdentifier(num.name)}), 2) AS avg_${num.name}, ROUND(MEDIAN(${quoteIdentifier(num.name)}), 2) AS median_${num.name} FROM table GROUP BY 1`,
              });
            }
          }
        }
      } catch {
        // Skip null coupling failures
      }
    }
  }

  // 5. Functional dependencies (bounded so wide tables stay responsive)
  const fdCandidates = categoricalCols.slice(0, 8);
  for (let i = 0; i < fdCandidates.length; i++) {
    for (let j = 0; j < fdCandidates.length; j++) {
      if (i === j) continue;
      const parent = fdCandidates[i];
      const child = fdCandidates[j];
      if (parent.distinctCount <= child.distinctCount) continue;
      try {
        const res = await executeDuckDBQuery(
          `SELECT MAX(child_cnt) AS max_children
           FROM (
             SELECT ${quoteIdentifier(parent.name)},
                    COUNT(DISTINCT ${quoteIdentifier(child.name)}) AS child_cnt
             FROM ${quoted}
             WHERE ${quoteIdentifier(parent.name)} IS NOT NULL
               AND ${quoteIdentifier(child.name)} IS NOT NULL
             GROUP BY 1
           ) AS _fd`,
          tableName
        );
        if (Number(res.rows[0]?.[0]) === 1) {
          relationships.push({
            id: `fd-${parent.name}-${child.name}`,
            kind: 'functional_dep',
            title: `${parent.name} → ${child.name}`,
            summary: `Each ${parent.name} maps deterministically to exactly one ${child.name} value.`,
            evidence: `${parent.distinctCount} → ${child.distinctCount} values`,
            strength: 0.72,
            columns: [parent.name, child.name],
            sql: `SELECT ${quoteIdentifier(child.name)}, COUNT(DISTINCT ${quoteIdentifier(parent.name)}) AS ${parent.name}_count, COUNT(*) AS rows FROM table GROUP BY ${quoteIdentifier(child.name)} ORDER BY ${parent.name}_count DESC`,
          });
        }
      } catch {
        // Ignore FD check errors
      }
    }
  }

  // 6. Cross-table join discovery against other loaded tables in DuckDB-Wasm
  for (const other of otherTables) {
    if (other.tableName === tableName) continue;
    for (const myCol of columns.slice(0, 32)) {
      if (myCol.isNumeric && myCol.distinctCount > 100) continue;
      const matchCol = other.columns.find(
        (oc) => oc.name === myCol.name && oc.type === myCol.type
      );
      if (!matchCol) continue;

      try {
        const overlapRes = await executeDuckDBQuery(
          `SELECT COUNT(DISTINCT a.${quoteIdentifier(myCol.name)}) AS overlap
           FROM ${quoted} a
           INNER JOIN ${quoteIdentifier(other.tableName)} b
             ON a.${quoteIdentifier(myCol.name)} = b.${quoteIdentifier(matchCol.name)}
           WHERE a.${quoteIdentifier(myCol.name)} IS NOT NULL`,
          tableName
        );
        const overlap = Number(overlapRes.rows[0]?.[0] ?? 0);
        if (overlap > 0) {
          const otherNum = numericCols[0];
          const joinMetric = otherNum
            ? `ROUND(AVG(a.${quoteIdentifier(otherNum.name)}), 2) AS avg_${otherNum.name}, `
            : '';
          relationships.push({
            id: `join-${tableName}-${other.tableName}-${myCol.name}`,
            kind: 'cross_table_join',
            title: `Join ${tableName} & ${other.tableName} on ${myCol.name}`,
            summary: `Shared key "${myCol.name}" links ${overlap} matching value${overlap === 1 ? '' : 's'} between both tables.`,
            evidence: `${overlap} shared key${overlap === 1 ? '' : 's'}`,
            strength: 0.88,
            columns: [myCol.name],
            joinTables: [tableName, other.tableName],
            sql: `SELECT a.${quoteIdentifier(myCol.name)}, ${joinMetric}COUNT(DISTINCT a.${quoteIdentifier(idLikeCol.name)}) AS ${tableName}_rows, COUNT(*) AS matched_pairs FROM ${quoteIdentifier(tableName)} a INNER JOIN ${quoteIdentifier(other.tableName)} b ON a.${quoteIdentifier(myCol.name)} = b.${quoteIdentifier(matchCol.name)} GROUP BY 1 ORDER BY matched_pairs DESC`,
          });
        }
      } catch {
        // Ignore cross-table join failures
      }
    }
  }

  // Sort relationships by normalized strength and deduplicate
  relationships.sort((a, b) => b.strength - a.strength);
  const topRelationships = relationships.slice(0, 8);

  // 7. Synthesize data-grounded complex query templates
  const primaryCat = categoricalCols[0];
  const primaryNum = numericCols[0];
  const primaryNull = nullableCols[0];

  if (primaryCat && primaryNum) {
    suggestedQueries.push({
      id: 'window-rank',
      title: `Top 2 per ${primaryCat.name}`,
      pattern: 'Window function',
      reason: `Ranks rows inside each ${primaryCat.name} partition by highest ${primaryNum.name}.`,
      sql: `WITH ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY ${quoteIdentifier(primaryCat.name)} ORDER BY ${quoteIdentifier(primaryNum.name)} DESC) AS rn FROM table) SELECT * FROM ranked WHERE rn <= 2 ORDER BY ${quoteIdentifier(primaryCat.name)}, rn`,
    });

    const medVal = typeof primaryNum.median === 'number' ? Number(primaryNum.median.toFixed(2)) : null;
    if (medVal !== null) {
      suggestedQueries.push({
        id: 'having-above-median',
        title: `${primaryCat.name} groups above median`,
        pattern: 'GROUP BY + HAVING',
        reason: `Overall median ${primaryNum.name} is ${medVal}. Filters groups whose average exceeds it.`,
        sql: `SELECT ${quoteIdentifier(primaryCat.name)}, COUNT(*) AS rows, ROUND(AVG(${quoteIdentifier(primaryNum.name)}), 2) AS avg_${primaryNum.name} FROM table GROUP BY ${quoteIdentifier(primaryCat.name)} HAVING AVG(${quoteIdentifier(primaryNum.name)}) >= ${medVal} ORDER BY avg_${primaryNum.name} DESC`,
      });
    }
  }

  if (primaryNum && typeof primaryNum.p75 === 'number') {
    const p75 = Number(primaryNum.p75.toFixed(2));
    const nullClause = primaryNull ? ` AND ${quoteIdentifier(primaryNull.name)} IS NULL` : '';
    suggestedQueries.push({
      id: 'upper-quartile',
      title: primaryNull
        ? `Upper quartile ${primaryNum.name} with missing ${primaryNull.name}`
        : `Upper quartile ${primaryNum.name}`,
      pattern: 'Percentile filter',
      reason: `75th percentile of ${primaryNum.name} is ${p75}. Isolates the highest 25% of rows.`,
      sql: `SELECT * FROM table WHERE ${quoteIdentifier(primaryNum.name)} >= ${p75}${nullClause} ORDER BY ${quoteIdentifier(primaryNum.name)} DESC`,
    });
  }

  if (primaryNull && primaryNum) {
    suggestedQueries.push({
      id: 'cohort-null',
      title: `Compare missing vs present ${primaryNull.name}`,
      pattern: 'CASE WHEN cohort',
      reason: `${primaryNull.nullCount} of ${rowCount} rows (${primaryNull.nullPct.toFixed(0)}%) have NULL ${primaryNull.name}.`,
      sql: `SELECT CASE WHEN ${quoteIdentifier(primaryNull.name)} IS NULL THEN 'missing' ELSE 'present' END AS ${primaryNull.name}_status, COUNT(*) AS rows, ROUND(AVG(${quoteIdentifier(primaryNum.name)}), 2) AS avg_${primaryNum.name}, ROUND(MIN(${quoteIdentifier(primaryNum.name)}), 2) AS min_${primaryNum.name}, ROUND(MAX(${quoteIdentifier(primaryNum.name)}), 2) AS max_${primaryNum.name} FROM table GROUP BY 1`,
    });
  }

  if (primaryCat && primaryCat.topValues.length > 0 && primaryNum) {
    const topV = primaryCat.topValues[0];
    suggestedQueries.push({
      id: 'filtered-cte',
      title: `Share of ${primaryNum.name} in ${primaryCat.name}`,
      pattern: 'CTE + ratio',
      reason: `Computes each ${primaryCat.name}'s percentage share (largest is ${topV.value} with ${topV.count} rows).`,
      sql: `WITH totals AS (SELECT SUM(${quoteIdentifier(primaryNum.name)}) AS grand_total FROM table) SELECT ${quoteIdentifier(primaryCat.name)}, COUNT(*) AS rows, ROUND(SUM(${quoteIdentifier(primaryNum.name)}), 2) AS sum_${primaryNum.name}, ROUND(100.0 * SUM(${quoteIdentifier(primaryNum.name)}) / totals.grand_total, 1) AS pct_share FROM table, totals GROUP BY ${quoteIdentifier(primaryCat.name)}, totals.grand_total ORDER BY pct_share DESC`,
    });
  }

  if (primaryCat && columns.some((c) => !c.isNumeric && c.name !== primaryCat.name)) {
    const textCol = columns.find((c) => !c.isNumeric && c.name !== primaryCat.name && c.topValues.length > 0);
    if (textCol && textCol.topValues[0]) {
      const sample = textCol.topValues[0].value;
      suggestedQueries.push({
        id: 'pattern-like',
        title: `Search ${textCol.name} matching "${sample}"`,
        pattern: 'ILIKE + filter',
        reason: `Case-insensitive pattern match using the most frequent observed value in ${textCol.name}.`,
        sql: `SELECT * FROM table WHERE ${quoteIdentifier(textCol.name)} ILIKE ${escapeSqlLiteral(`%${sample}%`)}${primaryNull ? ` OR ${quoteIdentifier(primaryNull.name)} IS NULL` : ''}`,
      });
    }
  }

  return {
    tableName,
    rowCount,
    columns,
    relationships: topRelationships,
    suggestedQueries: suggestedQueries.slice(0, 6),
    profiledMs: performance.now() - start,
  };
}
