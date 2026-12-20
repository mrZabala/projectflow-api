import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const configuredPoolMax = Number.parseInt(process.env.DB_POOL_MAX || '', 10);
const poolMax =
  Number.isInteger(configuredPoolMax) && configuredPoolMax > 0 && configuredPoolMax <= 100
    ? configuredPoolMax
    : 15;

export const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

export async function testDbConnection() {
  const client = await db.connect();
  try {
    await client.query('SELECT NOW()');
    console.log('✅ Conectado a PostgreSQL (Supabase)');
  } finally {
    client.release();
  }
}
