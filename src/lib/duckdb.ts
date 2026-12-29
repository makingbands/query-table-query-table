import * as duckdb from '@duckdb/duckdb-wasm';

export interface DuckDBSession {
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
  version: string;
}

let sessionPromise: Promise<DuckDBSession> | null = null;

/**
 * Lazily initializes a single shared DuckDB-Wasm Web Worker instance.
 * Uses the official jsDelivr bundles paired with a Blob Worker URL so
 * the worker runs reliably across origins without copying ~75MB of WASM
 * into the application build artifact.
 */
export async function getDuckDBSession(): Promise<DuckDBSession> {
  if (!sessionPromise) {
    sessionPromise = initDuckDB().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

async function initDuckDB(): Promise<DuckDBSession> {
  const bundles = duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);

  if (!bundle.mainWorker) {
    throw new Error('DuckDB-Wasm failed to locate a compatible browser worker bundle.');
  }

  const workerUrl = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker}");`], {
      type: 'text/javascript',
    })
  );

  let worker: Worker | null = null;
  try {
    worker = new Worker(workerUrl);
    const logger = new duckdb.VoidLogger();
    const db = new duckdb.AsyncDuckDB(logger, worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    const conn = await db.connect();

    let version = duckdb.PACKAGE_VERSION;
    try {
      const vRes = await conn.query('SELECT version() AS v');
      const vRow = vRes.toArray()[0];
      if (vRow && vRow.v) {
        version = String(vRow.v);
      }
    } catch {
      // Keep package version fallback
    }

    return { db, conn, version };
  } catch (err) {
    if (worker) {
      worker.terminate();
    }
    throw err;
  } finally {
    URL.revokeObjectURL(workerUrl);
  }
}

export async function resetDuckDBSession(): Promise<void> {
  if (sessionPromise) {
    try {
      const session = await sessionPromise;
      await session.conn.close();
      await session.db.terminate();
    } catch {
      // Ignore cleanup errors on already terminated instances
    }
    sessionPromise = null;
  }
}
