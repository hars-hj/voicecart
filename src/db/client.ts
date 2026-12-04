import postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from './schema';

export type AppDatabase = PostgresJsDatabase<typeof schema>;

export interface DbConnection {
  sql: postgres.Sql;
  db: AppDatabase;
  close: () => Promise<void>;
}

let singletonConnection: DbConnection | null = null;

export function createDbConnection(databaseUrl: string, maxConnections = 10): DbConnection {
  const sql = postgres(databaseUrl, {
    max: maxConnections,
    idle_timeout: 20,
    connect_timeout: 10
  });
  const db = drizzle(sql, { schema });
  return {
    sql,
    db,
    close: async () => {
      await sql.end({ timeout: 5 });
    }
  };
}

export function getDbConnection(databaseUrl?: string): DbConnection | null {
  const url = (databaseUrl || process.env.DATABASE_URL || '').trim();
  if (!url) return null;

  if (!singletonConnection) {
    singletonConnection = createDbConnection(url);
  }
  return singletonConnection;
}

export async function closeDbConnection(): Promise<void> {
  if (singletonConnection) {
    await singletonConnection.close();
    singletonConnection = null;
  }
}

export async function checkDbHealth(conn?: DbConnection | null): Promise<{ ok: boolean; latency_ms: number; error?: string }> {
  const active = conn ?? getDbConnection();
  if (!active) {
    return { ok: false, latency_ms: 0, error: 'DATABASE_URL is not configured' };
  }
  const t0 = Date.now();
  try {
    await active.sql`SELECT 1`;
    return { ok: true, latency_ms: Date.now() - t0 };
  } catch (err: any) {
    return {
      ok: false,
      latency_ms: Date.now() - t0,
      error: err?.message || 'Database health check failed'
    };
  }
}
