import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { Client } from 'pg';

dotenv.config();

async function migrate() {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Falta DIRECT_URL o DATABASE_URL en las variables de entorno.');
  }

  const isLocalDb = /localhost|127\.0\.0\.1/i.test(connectionString);
  const useSsl =
    process.env.DB_SSL === 'true'
      ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true' }
      : process.env.DB_SSL === 'false' || isLocalDb
        ? false
        : { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true' };

  const client = new Client({
    connectionString,
    ssl: useSsl,
  });

  await client.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename VARCHAR(255) PRIMARY KEY,
        executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const appliedRes = await client.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations`
    );
    const applied = new Set(appliedRes.rows.map((r) => r.filename));

    const sqlDir = path.resolve(__dirname, '../../sql');
    if (!fs.existsSync(sqlDir)) {
      console.log('No se encontró el directorio backend/sql.');
      return;
    }

    const files = fs
      .readdirSync(sqlDir)
      .filter((f) => f.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    let executedCount = 0;
    for (const file of files) {
      if (applied.has(file)) {
        console.log(`↷ Omitida (ya aplicada): ${file}`);
        continue;
      }

      const fullPath = path.join(sqlDir, file);
      const sql = fs.readFileSync(fullPath, 'utf8');
      console.log(`→ Aplicando: ${file}...`);

      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(`INSERT INTO schema_migrations (filename) VALUES ($1)`, [file]);
        await client.query('COMMIT');
        executedCount++;
        console.log(`✅ Aplicada: ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        console.error(`❌ Error aplicando ${file}:`, err);
        throw err;
      }
    }

    console.log(
      executedCount === 0
        ? '✅ Base de datos al día. No hay migraciones pendientes.'
        : `✅ Migraciones completadas (${executedCount} aplicadas).`
    );
  } finally {
    await client.end();
  }
}

migrate().catch((err) => {
  console.error('❌ Falló la ejecución de migraciones:', err);
  process.exit(1);
});
