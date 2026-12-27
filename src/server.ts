import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { app } from './app';
import { db, testDbConnection } from './config/db';

dotenv.config();

const requiredEnvVars = ['DATABASE_URL', 'JWT_SECRET', 'REFRESH_SECRET'];
for (const key of requiredEnvVars) {
  if (!process.env[key]) {
    console.error(`❌ Variable de entorno crítica faltante: ${key}`);
    process.exit(1);
  }
}

const PORT = Number(process.env.PORT || 4000);

async function ensureEnterpriseV2Schema() {
  try {
    const sqlPath = path.resolve(__dirname, '../sql/024_productivity_roadmap_budget_pulse.sql');
    if (fs.existsSync(sqlPath)) {
      const sql = fs.readFileSync(sqlPath, 'utf8');
      await db.query(sql);
    }
  } catch (err: any) {
    console.warn('⚠️ Aviso al asegurar esquema 024:', err?.message);
  }
}

async function bootstrap() {
  await testDbConnection();
  await ensureEnterpriseV2Schema();
  const server = app.listen(PORT, () => {
    console.log(`🚀 API corriendo en http://localhost:${PORT}`);
    if (process.env.NODE_ENV !== 'production') {
      console.log(`📚 Swagger UI en http://localhost:${PORT}/api-docs`);
    }
  });

  // Limpieza periódica de refresh tokens expirados o revocados cada 6 horas
  const cleanupTimer = setInterval(async () => {
    try {
      await db.query(
        `DELETE FROM refresh_tokens WHERE expires_at < NOW() OR (revoked = TRUE AND expires_at < NOW() - INTERVAL '7 days')`
      );
    } catch (err: any) {
      console.warn('⚠️ Error limpiando refresh_tokens:', err?.message);
    }
  }, 6 * 60 * 60 * 1000);
  cleanupTimer.unref();

  const shutdown = (signal: string) => {
    console.log(`🛑 Recibido ${signal}, cerrando servidor ordenadamente...`);
    clearInterval(cleanupTimer);
    server.close(async () => {
      try {
        await db.end();
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('❌ Error fatal al iniciar el servidor:', err);
  process.exit(1);
});
