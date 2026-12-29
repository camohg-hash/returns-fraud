/**
 * PostgreSQL persistence layer.
 *
 * Postgres is the system of record. At start-up every store is loaded from the
 * database (`hydrateAll`). While the server runs, each store is kept in memory
 * for fast, synchronous reads, and every change is written to Postgres before
 * the response of a write request (POST / PUT / PATCH / DELETE) is sent
 * (`flush`, wired in server.ts). A restart therefore loses nothing.
 *
 * Two kinds of stores are supported:
 *   - collections: lists/maps of records that each have an id (accounts, shops,
 *     decisions ...). One table per collection: (id, data jsonb, extra columns).
 *   - values: single configuration objects (active policy, rate limit ...),
 *     kept in the `app_state` table as (key, data jsonb).
 *
 * Not persisted on purpose (short-lived by design): rate-limit token buckets,
 * QR sign-in sessions (3 minutes), sign-in challenge nonces (2 minutes),
 * cached Google certificates, SSE client connections.
 */
import pg from 'pg';
import { MIGRATIONS } from './migrations.ts';

const { Pool } = pg;

export interface PersistedCollection<T> {
  /** Table name (must exist in a migration). */
  table: string;
  /** Unique id of a record. */
  id: (value: T) => string;
  /** Names of extra (indexed) columns written next to `data`. */
  extraColumns?: string[];
  /** Values for the extra columns, in the same order. */
  extra?: (value: T) => unknown[];
  /** Records never change after they are created (skips re-comparing them). */
  immutable?: boolean;
  /** Turn a record into what is stored (for example to encrypt or drop volatile fields). */
  serialize?: (value: T) => unknown;
  /** Turn a stored value back into a record. */
  deserialize?: (data: any) => T;
  /** Current records. */
  read: () => T[];
  /** Replace the in-memory state with rows loaded from the database. */
  hydrate: (rows: T[]) => void;
  /** SQL ORDER BY used when loading (default: seq DESC, i.e. newest first). */
  orderBy?: string;
  /** Maximum rows loaded at start-up. */
  loadLimit?: number;
  /**
   * The in-memory list is only a recent cache. Rows that drop out of it stay in the database
   * (they are removed only by purgeOlderThan, i.e. the retention rule).
   */
  keepWhenTrimmed?: boolean;
}

export interface PersistedValue<T> {
  key: string;
  read: () => T | null;
  hydrate: (value: T) => void;
}

interface CollectionState {
  def: PersistedCollection<any>;
  saved: Map<string, string>; // id -> json last written
}

interface ValueState {
  def: PersistedValue<any>;
  saved: string | null;
}

const collections: CollectionState[] = [];
const values: ValueState[] = [];

let pool: pg.Pool | null = null;
let flushChain: Promise<void> = Promise.resolve();
let lastFlushError: Error | null = null;

export function getDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL is required in production.');
  }
  return 'postgres://localhost:5432/returns_fraud_dev';
}

export function isDatabaseEnabled(): boolean {
  return pool !== null;
}

export function getPool(): pg.Pool {
  if (!pool) throw new Error('Database is not initialised.');
  return pool;
}

export function registerCollection<T>(def: PersistedCollection<T>): void {
  collections.push({ def, saved: new Map() });
}

export function registerValue<T>(def: PersistedValue<T>): void {
  values.push({ def, saved: null });
}

/**
 * DATABASE_SSL=true encrypts the connection. The server certificate is checked when DATABASE_CA_CERT holds
 * the provider's CA certificate (PEM) or DATABASE_SSL_VERIFY=true (provider uses a public CA). Some hosts
 * (Heroku Postgres) use self-signed certificates, so checking cannot be switched on by default.
 */
function databaseSsl(): { rejectUnauthorized: boolean; ca?: string } | undefined {
  if (process.env.DATABASE_SSL !== 'true') return undefined;
  const ca = (process.env.DATABASE_CA_CERT ?? '').trim();
  if (ca) return { rejectUnauthorized: true, ca };
  return { rejectUnauthorized: process.env.DATABASE_SSL_VERIFY === 'true' };
}

/** Connect, run pending migrations, then load every registered store. */
export async function initDatabase(): Promise<void> {
  const url = getDatabaseUrl();
  pool = new Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    ssl: databaseSsl(),
  });
  pool.on('error', (err) => console.error('[db] idle client error:', err.message));
  try {
    await pool.query('SELECT 1');
  } catch (err) {
    pool = null;
    throw new Error(
      `Cannot connect to PostgreSQL (${redactUrl(url)}): ${(err as Error).message}. ` +
        'Start Postgres and set DATABASE_URL.'
    );
  }
  await runMigrations();
  await hydrateAll();
  const target = redactUrl(url);
  console.log(`[db] PostgreSQL ready (${target}); ${collections.length} collections, ${values.length} values loaded.`);
}

export async function closeDatabase(): Promise<void> {
  if (!pool) return;
  await flush();
  await pool.end();
  pool = null;
}

function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch {
    return 'database';
  }
}

async function runMigrations(): Promise<void> {
  const p = getPool();
  await p.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       id text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`
  );
  const done = new Set(
    (await p.query<{ id: string }>('SELECT id FROM schema_migrations')).rows.map((r) => r.id)
  );
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    const client = await p.connect();
    try {
      await client.query('BEGIN');
      await client.query(m.sql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
      await client.query('COMMIT');
      console.log(`[db] applied migration ${m.id}`);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw new Error(`Migration ${m.id} failed: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
}

async function hydrateAll(): Promise<void> {
  const p = getPool();
  for (const state of collections) {
    const { def } = state;
    const order = def.orderBy ?? 'seq DESC';
    const limit = def.loadLimit ? ` LIMIT ${Math.max(1, Math.floor(def.loadLimit))}` : '';
    const res = await p.query<{ id: string; data: unknown }>(
      `SELECT id, data FROM ${def.table} ORDER BY ${order}${limit}`
    );
    if (res.rows.length === 0) {
      // Empty table: keep the module's own defaults (first run).
      continue;
    }
    def.hydrate(res.rows.map((r) => (def.deserialize ? def.deserialize(r.data) : r.data)));
    state.saved = new Map(res.rows.map((r) => [r.id, JSON.stringify(r.data)]));
  }
  for (const state of values) {
    const res = await p.query<{ data: unknown }>('SELECT data FROM app_state WHERE key = $1', [
      state.def.key,
    ]);
    if (res.rows.length === 0) continue;
    state.def.hydrate(res.rows[0].data);
    state.saved = JSON.stringify(res.rows[0].data);
  }
}

/** Write every change made since the last flush. Safe to call at any time. */
export function flush(): Promise<void> {
  if (!pool) return Promise.resolve();
  flushChain = flushChain.then(doFlush).then(
    () => {
      lastFlushError = null;
    },
    (err: Error) => {
      lastFlushError = err;
      console.error('[db] flush failed (will retry on the next write):', err.message);
    }
  );
  return flushChain;
}

export function getLastFlushError(): Error | null {
  return lastFlushError;
}

async function doFlush(): Promise<void> {
  const p = getPool();

  // Work out what changed (no database round trip yet).
  type Plan = { state: CollectionState; upserts: Array<{ id: string; json: string; value: unknown }>; deletes: string[]; next: Map<string, string> };
  const plans: Plan[] = [];
  for (const state of collections) {
    const { def, saved } = state;
    const next = new Map<string, string>();
    const upserts: Plan['upserts'] = [];
    for (const rec of def.read()) {
      const id = def.id(rec);
      if (next.has(id)) continue;
      let json: string;
      if (def.immutable && saved.has(id)) {
        json = saved.get(id)!;
      } else {
        json = JSON.stringify(def.serialize ? def.serialize(rec) : rec);
      }
      next.set(id, json);
      if (saved.get(id) !== json) upserts.push({ id, json, value: rec });
    }
    const deletes: string[] = [];
    if (!def.keepWhenTrimmed) for (const id of saved.keys()) if (!next.has(id)) deletes.push(id);
    if (upserts.length > 0 || deletes.length > 0) plans.push({ state, upserts, deletes, next });
  }
  const valueWrites: Array<{ state: ValueState; json: string }> = [];
  for (const state of values) {
    const v = state.def.read();
    if (v === null || v === undefined) continue;
    const json = JSON.stringify(v);
    if (json !== state.saved) valueWrites.push({ state, json });
  }
  if (plans.length === 0 && valueWrites.length === 0) return;

  const client = await p.connect();
  try {
    await client.query('BEGIN');
    for (const plan of plans) {
      const { def } = plan.state;
      const extraCols = def.extraColumns ?? [];
      const cols = ['id', 'data', ...extraCols];
      const CHUNK = 200;
      for (let i = 0; i < plan.upserts.length; i += CHUNK) {
        const chunk = plan.upserts.slice(i, i + CHUNK);
        const params: unknown[] = [];
        const tuples = chunk.map((u) => {
          const extras = def.extra ? def.extra(u.value) : [];
          const row = [u.id, u.json, ...extras];
          const ph = row.map((_, k) => `$${params.length + k + 1}${k === 1 ? '::jsonb' : ''}`);
          params.push(...row);
          return `(${ph.join(',')})`;
        });
        const updates = ['data = EXCLUDED.data', ...extraCols.map((c) => `${c} = EXCLUDED.${c}`), 'updated_at = now()'];
        await client.query(
          `INSERT INTO ${def.table} (${cols.join(',')}) VALUES ${tuples.join(',')}
           ON CONFLICT (id) DO UPDATE SET ${updates.join(', ')}`,
          params
        );
      }
      if (plan.deletes.length > 0) {
        await client.query(`DELETE FROM ${def.table} WHERE id = ANY($1::text[])`, [plan.deletes]);
      }
    }
    for (const w of valueWrites) {
      await client.query(
        `INSERT INTO app_state (key, data) VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [w.state.def.key, w.json]
      );
    }
    await client.query('COMMIT');
    for (const plan of plans) plan.state.saved = plan.next;
    for (const w of valueWrites) w.state.saved = w.json;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Remove expired rows from tables that have an expires_at column. */
export async function purgeExpired(): Promise<void> {
  if (!pool) return;
  for (const table of ['revoked_tokens', 'idempotency_keys']) {
    await pool.query(`DELETE FROM ${table} WHERE expires_at < now()`).catch(() => undefined);
  }
}

/** Retention rule: delete rows whose time column is older than `days` days. Returns the number removed. */
export async function purgeOlderThan(table: string, column: string, days: number): Promise<number> {
  if (!pool || !Number.isFinite(days) || days <= 0) return 0;
  if (!/^[a-z_]+$/.test(table) || !/^[a-z_]+$/.test(column)) throw new Error('Invalid table or column name.');
  const res = await pool.query(`DELETE FROM ${table} WHERE ${column} < now() - ($1::int * interval '1 day')`, [Math.floor(days)]);
  return res.rowCount ?? 0;
}
