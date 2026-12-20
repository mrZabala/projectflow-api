# ProjectFlow — Backend API

API REST multi-tenant para **ProjectFlow** (gestor ágil estilo Azure DevOps) construida con Express, TypeScript, PostgreSQL (Supabase), Zod y Swagger UI.

## Requisitos
- Node.js 20+
- Base de datos PostgreSQL / Supabase

## Configuración rápida
1. Instala dependencias:
   ```bash
   npm install
   ```
2. Copia `.env.example` a `.env` y completa tus credenciales (`DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `REFRESH_SECRET`, `WEBHOOK_ENCRYPTION_KEY`, `FRONTEND_URL`, `PUBLIC_API_URL`):
   ```bash
   cp .env.example .env
   ```
3. Ejecuta las migraciones SQL y el seed inicial de SuperAdmin:
   ```bash
   npm run migrate
   npm run seed
   ```
4. Inicia el servidor en desarrollo:
   ```bash
   npm run dev
   ```
   - API: `http://localhost:4000`
   - Swagger UI: `http://localhost:4000/api-docs`
   - Health check: `http://localhost:4000/health`

## Scripts
- `npm run dev` — Desarrollo con recarga (`tsx watch`)
- `npm run build` — Compila TypeScript a `dist/`
- `npm start` — Ejecuta el build de producción
- `npm run migrate` — Aplica migraciones pendientes en `sql/`
- `npm run seed` — Crea el usuario `SUPER_ADMIN` inicial
