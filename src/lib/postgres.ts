import { Pool } from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { enqueueClock } from './push';
import type { Store } from './api';
import type { Mode, State } from './model';
import { changes, metadata, pack, unpack, type RecordRow } from './records';
let pool: Pool | undefined;
export function databasePool() {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL manquant');
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      // Keeping connections between two clock-ins avoids a new TLS handshake each time.
      idleTimeoutMillis: 60000,
      connectionTimeoutMillis: 8000,
      // A connection cut without notice must fail quickly and be replaced, never freeze a clock-in.
      query_timeout: 10000,
      keepAlive: true,
    });
    pool.on('error', () => console.error('Postgres: connexion inactive perdue.'));
    if (process.env.VERCEL) attachDatabasePool(pool);
  }
  return pool;
}
export function createPostgresStore(db: Pool): Store {
  return {
    async revision(mode) {
      const r = await db.query('SELECT revision FROM app_state WHERE mode = $1', [mode]);
      return r.rows[0]?.revision ?? null;
    },
    async read(mode: Mode, kinds) {
      // One statement, hence one consistent snapshot and one round trip. The tablet only asks for
      // the collections it needs, with the shifts of the last two months.
      const r = await db.query(
        `SELECT s.revision, s.data, COALESCE((
           SELECT json_agg(json_build_object('kind', r.kind, 'id', r.id, 'data', r.data) ORDER BY r.recorded_order)
           FROM app_records r WHERE r.mode = s.mode AND ($2::text[] IS NULL OR (
             r.kind = ANY($2::text[]) AND (
               r.kind <> 'shifts' OR r.data->>'endedAt' IS NULL OR r.data->>'startedAt' >= $3)))
         ), '[]'::json) AS records
         FROM app_state s WHERE s.mode = $1`,
        [mode, kinds ?? null, new Date(Date.now() - 62 * 86400000).toISOString()],
      );
      if (!r.rowCount) return null;
      return {
        revision: r.rows[0].revision,
        state: unpack(
          JSON.stringify(r.rows[0].data),
          (r.rows[0].records as { kind: string; id: string; data: unknown }[]).map((x) => ({
            ...x,
            data: JSON.stringify(x.data),
          })) as RecordRow[],
        ),
      };
    },
    async insert(mode: Mode, state: State) {
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const result = await client.query(
          'INSERT INTO app_state(mode,revision,data,token) VALUES ($1,0,$2,$3) ON CONFLICT(mode) DO NOTHING',
          [mode, metadata(state), crypto.randomUUID()],
        );
        if (result.rowCount) {
          for (const row of pack(state))
            await client.query('INSERT INTO app_records(mode,kind,id,data) VALUES ($1,$2,$3,$4)', [
              mode,
              row.kind,
              row.id,
              row.data,
            ]);
        }
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    async update(mode, revision, state, previous, action, inTransaction) {
      const diff = changes(previous, state);
      const client = await db.connect();
      let broken = false;
      try {
        await client.query('BEGIN');
        // The revision is the lock: `previous` was read at this revision, so it is still exact.
        const claimed = await client.query(
          'UPDATE app_state SET revision = revision + 1, data = $1, token = $2 WHERE mode = $3 AND revision = $4',
          [metadata(state), crypto.randomUUID(), mode, revision],
        );
        if (!claimed.rowCount) {
          await client.query('ROLLBACK');
          return false;
        }
        if (diff.put.length)
          await client.query(
            `INSERT INTO app_records(mode,kind,id,data)
             SELECT $1, x.kind, x.id, x.data::jsonb
             FROM unnest($2::text[],$3::text[],$4::text[]) WITH ORDINALITY AS x(kind,id,data,n) ORDER BY x.n
             ON CONFLICT(mode,kind,id) DO UPDATE SET data = EXCLUDED.data`,
            [mode, diff.put.map((r) => r.kind), diff.put.map((r) => r.id), diff.put.map((r) => r.data)],
          );
        if (diff.remove.length)
          await client.query(
            `DELETE FROM app_records r USING unnest($2::text[],$3::text[]) AS x(kind,id)
             WHERE r.mode = $1 AND r.kind = x.kind AND r.id = x.id`,
            [mode, diff.remove.map((r) => r.kind), diff.remove.map((r) => r.id)],
          );
        await enqueueClock(client, state, action);
        if (inTransaction) await inTransaction(client);
        await client.query('COMMIT');
        return true;
      } catch (e) {
        broken = e instanceof Error && /timeout|terminated/i.test(e.message);
        if (!broken) await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release(broken);
      }
    },
    async failures(key) {
      const r = await db.query('SELECT count,until FROM clock_attempts WHERE id = $1', [key]);
      return r.rowCount ? { count: r.rows[0].count, until: Number(r.rows[0].until) } : null;
    },
    async fail(key) {
      const now = Date.now();
      await db.query(
        'INSERT INTO clock_attempts(id,count,until) VALUES ($1,1,$2) ON CONFLICT(id) DO UPDATE SET count = CASE WHEN clock_attempts.until > $3 THEN clock_attempts.count+1 ELSE 1 END, until = CASE WHEN clock_attempts.until > $3 THEN clock_attempts.until ELSE EXCLUDED.until END',
        [key, now + 900000, now],
      );
    },
    async resetFailures(key) {
      await db.query('DELETE FROM clock_attempts WHERE id = $1', [key]);
    },
  };
}
export function postgresStore() {
  return createPostgresStore(databasePool());
}
