import { DiscoveredRelationship } from './dataProfiler';
import { executeDuckDBQuery, quoteIdentifier } from './queryTable';

export interface ScatterChartData {
  kind: 'correlation';
  xLabel: string;
  yLabel: string;
  points: { x: number; y: number; label: string }[];
  slope: number | null;
  intercept: number | null;
  r: number | null;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface GroupShiftChartData {
  kind: 'group_shift';
  groupLabel: string;
  metricLabel: string;
  groups: { name: string; count: number; avg: number; min: number; max: number }[];
  overallMin: number;
  overallMax: number;
}

export interface NullCouplingChartData {
  kind: 'null_coupling';
  nullLabel: string;
  metricLabel: string;
  cohorts: { state: 'null' | 'not_null'; label: string; count: number; avg: number; median: number; min: number; max: number }[];
  maxVal: number;
}

export interface FunctionalDepChartData {
  kind: 'functional_dep';
  parentLabel: string;
  childLabel: string;
  groups: { name: string; uniqueChildren: number; rowCount: number }[];
  maxChildren: number;
}

export interface CrossTableJoinChartData {
  kind: 'cross_table_join';
  leftTable: string;
  rightTable: string;
  joinKey: string;
  bars: { key: string; leftCount: number; rightCount: number }[];
  maxCount: number;
}

export type RelationshipChartData =
  | ScatterChartData
  | GroupShiftChartData
  | NullCouplingChartData
  | FunctionalDepChartData
  | CrossTableJoinChartData;

/**
 * Fetches exact chart-ready data for any discovered relationship directly
 * from DuckDB-Wasm (zero synthetic or pre-baked chart arrays).
 */
export async function fetchRelationshipChartData(
  tableName: string,
  rel: DiscoveredRelationship
): Promise<RelationshipChartData | null> {
  const quoted = quoteIdentifier(tableName);

  if (rel.kind === 'correlation' && rel.columns.length >= 2) {
    const [xCol, yCol] = rel.columns;
    const qX = quoteIdentifier(xCol);
    const qY = quoteIdentifier(yCol);

    const ptsRes = await executeDuckDBQuery(
      `SELECT ${qX} AS x, ${qY} AS y FROM ${quoted} WHERE ${qX} IS NOT NULL AND ${qY} IS NOT NULL LIMIT 300`,
      tableName
    );
    const regRes = await executeDuckDBQuery(
      `SELECT
         REGR_SLOPE(${qY}, ${qX}) AS slope,
         REGR_INTERCEPT(${qY}, ${qX}) AS intercept,
         CORR(${qX}, ${qY}) AS r,
         MIN(${qX}) AS x_min,
         MAX(${qX}) AS x_max,
         MIN(${qY}) AS y_min,
         MAX(${qY}) AS y_max
       FROM ${quoted}
       WHERE ${qX} IS NOT NULL AND ${qY} IS NOT NULL`,
      tableName
    );

    const points = ptsRes.rows
      .map((row, idx) => ({
        x: Number(row[0]),
        y: Number(row[1]),
        label: `Row ${idx + 1}`,
      }))
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));

    if (points.length === 0) return null;

    const rRow = regRes.rows[0] || [];
    const numOrNull = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;

    return {
      kind: 'correlation',
      xLabel: xCol,
      yLabel: yCol,
      points,
      slope: numOrNull(rRow[0]),
      intercept: numOrNull(rRow[1]),
      r: numOrNull(rRow[2]),
      xMin: numOrNull(rRow[3]) ?? Math.min(...points.map((p) => p.x)),
      xMax: numOrNull(rRow[4]) ?? Math.max(...points.map((p) => p.x)),
      yMin: numOrNull(rRow[5]) ?? Math.min(...points.map((p) => p.y)),
      yMax: numOrNull(rRow[6]) ?? Math.max(...points.map((p) => p.y)),
    };
  }

  if (rel.kind === 'group_shift' && rel.columns.length >= 2) {
    const [catCol, numCol] = rel.columns;
    const qCat = quoteIdentifier(catCol);
    const qNum = quoteIdentifier(numCol);

    const res = await executeDuckDBQuery(
      `SELECT CAST(${qCat} AS VARCHAR) AS grp,
              COUNT(*) AS cnt,
              AVG(${qNum}) AS avg_val,
              MIN(${qNum}) AS min_val,
              MAX(${qNum}) AS max_val
       FROM ${quoted}
       WHERE ${qCat} IS NOT NULL AND ${qNum} IS NOT NULL
       GROUP BY 1
       ORDER BY avg_val DESC
       LIMIT 10`,
      tableName
    );
    const groups = res.rows.map((r) => ({
      name: String(r[0] ?? ''),
      count: Number(r[1] ?? 0),
      avg: Number(r[2] ?? 0),
      min: Number(r[3] ?? 0),
      max: Number(r[4] ?? 0),
    }));
    if (groups.length === 0) return null;

    return {
      kind: 'group_shift',
      groupLabel: catCol,
      metricLabel: numCol,
      groups,
      overallMin: Math.min(...groups.map((g) => g.min)),
      overallMax: Math.max(...groups.map((g) => g.max)),
    };
  }

  if (rel.kind === 'null_coupling' && rel.columns.length >= 2) {
    const [nullCol, numCol] = rel.columns;
    const qNull = quoteIdentifier(nullCol);
    const qNum = quoteIdentifier(numCol);

    const res = await executeDuckDBQuery(
      `SELECT
         CASE WHEN ${qNull} IS NULL THEN 'null' ELSE 'not_null' END AS state,
         COUNT(*) AS cnt,
         AVG(${qNum}) AS avg_val,
         MEDIAN(${qNum}) AS med_val,
         MIN(${qNum}) AS min_val,
         MAX(${qNum}) AS max_val
       FROM ${quoted}
       WHERE ${qNum} IS NOT NULL
       GROUP BY 1`,
      tableName
    );
    const cohorts: NullCouplingChartData['cohorts'] = res.rows.map((r) => {
      const state = r[0] === 'null' ? 'null' : 'not_null';
      return {
        state,
        label: state === 'null' ? `${nullCol} IS NULL` : `${nullCol} IS NOT NULL`,
        count: Number(r[1] ?? 0),
        avg: Number(r[2] ?? 0),
        median: Number(r[3] ?? 0),
        min: Number(r[4] ?? 0),
        max: Number(r[5] ?? 0),
      };
    });
    if (cohorts.length === 0) return null;

    return {
      kind: 'null_coupling',
      nullLabel: nullCol,
      metricLabel: numCol,
      cohorts: cohorts.sort((a, b) => (a.state === 'null' ? -1 : b.state === 'null' ? 1 : 0)),
      maxVal: Math.max(1, ...cohorts.map((c) => Math.max(c.avg, c.median))),
    };
  }

  if (rel.kind === 'functional_dep' && rel.columns.length >= 2) {
    const [parentCol, childCol] = rel.columns;
    const qParent = quoteIdentifier(parentCol);
    const qChild = quoteIdentifier(childCol);

    const res = await executeDuckDBQuery(
      `SELECT CAST(${qChild} AS VARCHAR) AS grp,
              COUNT(DISTINCT ${qParent}) AS parent_cnt,
              COUNT(*) AS row_cnt
       FROM ${quoted}
       WHERE ${qChild} IS NOT NULL AND ${qParent} IS NOT NULL
       GROUP BY 1
       ORDER BY parent_cnt DESC, row_cnt DESC
       LIMIT 10`,
      tableName
    );
    const groups = res.rows.map((r) => ({
      name: String(r[0] ?? ''),
      uniqueChildren: Number(r[1] ?? 0),
      rowCount: Number(r[2] ?? 0),
    }));
    if (groups.length === 0) return null;

    return {
      kind: 'functional_dep',
      parentLabel: parentCol,
      childLabel: childCol,
      groups,
      maxChildren: Math.max(1, ...groups.map((g) => g.uniqueChildren)),
    };
  }

  if (rel.kind === 'cross_table_join' && rel.columns.length >= 1) {
    const joinKey = rel.columns[0];
    let leftTable = rel.joinTables?.[0] ?? '';
    let rightTable = rel.joinTables?.[1] ?? '';
    if (!leftTable || !rightTable) {
      const parts = rel.id.split('-');
      leftTable = parts[1] || tableName;
      rightTable = parts[2] || '';
    }
    if (!rightTable) return null;

    const qKey = quoteIdentifier(joinKey);
    const res = await executeDuckDBQuery(
      `WITH l AS (
         SELECT CAST(${qKey} AS VARCHAR) AS k, COUNT(*) AS cnt
         FROM ${quoteIdentifier(leftTable)}
         WHERE ${qKey} IS NOT NULL
         GROUP BY 1
       ),
       r AS (
         SELECT CAST(${qKey} AS VARCHAR) AS k, COUNT(*) AS cnt
         FROM ${quoteIdentifier(rightTable)}
         WHERE ${qKey} IS NOT NULL
         GROUP BY 1
       )
       SELECT l.k, l.cnt, r.cnt
       FROM l
       INNER JOIN r ON l.k = r.k
       ORDER BY (l.cnt + r.cnt) DESC
       LIMIT 10`,
      leftTable
    );
    const bars = res.rows.map((r) => ({
      key: String(r[0] ?? ''),
      leftCount: Number(r[1] ?? 0),
      rightCount: Number(r[2] ?? 0),
    }));
    if (bars.length === 0) return null;

    return {
      kind: 'cross_table_join',
      leftTable,
      rightTable,
      joinKey,
      bars,
      maxCount: Math.max(1, ...bars.flatMap((b) => [b.leftCount, b.rightCount])),
    };
  }

  return null;
}
