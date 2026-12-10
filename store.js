import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import pg from 'pg';

const empty = () => ({ accounts: {}, rooms: {} });
const connectionString = process.env.DATABASE_URL;
const filename = resolve(process.env.POK_DATA_FILE || '.data/state.json');
const pool = connectionString ? new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000 }) : null;
let cached;
let writes = Promise.resolve();

export async function initialize() {
  if (process.env.RENDER === 'true' && !pool) throw new Error('DATABASE_URL is required on Render');
  if (pool) {
    await pool.query('CREATE TABLE IF NOT EXISTS pokdeng_state (id integer PRIMARY KEY, payload jsonb NOT NULL)');
    await pool.query('INSERT INTO pokdeng_state VALUES (1, $1) ON CONFLICT DO NOTHING', [empty()]);
  } else {
    await mkdir(dirname(filename), { recursive: true });
    try { cached = JSON.parse(await readFile(filename, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; cached = empty(); }
  }
}

export async function readState() {
  if (!pool) return cached;
  return (await pool.query('SELECT payload FROM pokdeng_state WHERE id = 1')).rows[0].payload;
}

export function updateState(apply) {
  if (pool) return updatePostgres(apply);
  const pending = writes.then(async () => {
    const draft = structuredClone(cached);
    const result = apply(draft);
    await writeFile(filename + '.tmp', JSON.stringify(draft));
    await rename(filename + '.tmp', filename);
    cached = draft;
    return result;
  });
  writes = pending.catch(() => {});
  return pending;
}

async function updatePostgres(apply) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const state = (await client.query('SELECT payload FROM pokdeng_state WHERE id = 1 FOR UPDATE')).rows[0].payload;
    const result = apply(state);
    await client.query('UPDATE pokdeng_state SET payload = $1 WHERE id = 1', [state]);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
