import fs from 'fs';
import path from 'path';
import { createDbConnection, DbConnection } from './client';

export async function runMigrations(conn?: DbConnection): Promise<void> {
  const active = conn || createDbConnection(process.env.DATABASE_URL || '');
  const ownsConn = !conn;

  try {
    const migrationsDir = path.resolve(process.cwd(), 'src/db/migrations');
    if (!fs.existsSync(migrationsDir)) {
      throw new Error(`Migrations directory not found: ${migrationsDir}`);
    }

    await active.sql`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `;

    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const existing = await active.sql<{ filename: string }[]>`
        SELECT filename FROM schema_migrations WHERE filename = ${file}
      `;
      if (existing.length > 0) {
        continue;
      }

      const fullPath = path.join(migrationsDir, file);
      const migrationSql = fs.readFileSync(fullPath, 'utf-8');
      console.log(`[DB:Migrate] Applying ${file}...`);

      await active.sql.begin(async (tx) => {
        await tx.unsafe(migrationSql);
        await tx`INSERT INTO schema_migrations (filename) VALUES (${file})`;
      });
      console.log(`[DB:Migrate] ✓ Applied ${file}`);
    }
  } finally {
    if (ownsConn) {
      await active.close();
    }
  }
}

if (require.main === module) {
  // Load .env if present
  const dotenvPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(dotenvPath)) {
    for (const line of fs.readFileSync(dotenvPath, 'utf-8').split('\n')) {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const idx = trimmed.indexOf('=');
        const k = trimmed.slice(0, idx).trim();
        const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (!process.env[k]) process.env[k] = v;
      }
    }
  }

  runMigrations()
    .then(() => {
      console.log('[DB:Migrate] All migrations up to date.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[DB:Migrate] Failed:', err);
      process.exit(1);
    });
}
