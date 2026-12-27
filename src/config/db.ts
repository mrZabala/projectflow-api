import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const configuredPoolMax = Number.parseInt(process.env.DB_POOL_MAX || '', 10);
const poolMax =
  Number.isInteger(configuredPoolMax) && configuredPoolMax > 0 && configuredPoolMax <= 100
    ? configuredPoolMax
    : 15;

const connectionString = process.env.DATABASE_URL || '';
const isLocalDb = /localhost|127\.0\.0\.1/i.test(connectionString);
const useSsl =
  process.env.DB_SSL === 'true'
    ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true' }
    : process.env.DB_SSL === 'false' || isLocalDb
      ? false
      : { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true' };

export const db = new Pool({
  connectionString,
  ssl: useSsl,
  max: poolMax,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

db.on('error', (err) => {
  console.error('⚠️ Error inesperado en cliente inactivo de PostgreSQL:', err.message);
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
