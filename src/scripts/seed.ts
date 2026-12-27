import dotenv from 'dotenv';
import bcrypt from 'bcryptjs';
import { db } from '../config/db';
import { AccessLevel, AccountType, UserStatus } from '../constants/enums';

dotenv.config();

async function seed() {
  const name = process.env.SEED_ADMIN_NAME || 'Eliezer Peña';
  const email = (process.env.SEED_ADMIN_EMAIL || 'admin@tamoenwork.app').toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.length < 12) {
    throw new Error('SEED_ADMIN_PASSWORD es obligatorio y debe tener al menos 12 caracteres.');
  }

  const existing = await db.query(
    `SELECT id FROM users WHERE LOWER(email) = $1 AND account_type = $2`,
    [email, AccountType.SUPER_ADMIN]
  );

  if (existing.rows.length > 0) {
    console.log('ℹ️ SuperAdmin ya existe:', email);
    process.exit(0);
  }

  const hash = await bcrypt.hash(password, 12);
  await db.query(
    `INSERT INTO users (full_name, email, password_hash, account_type, access_level, status)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [name, email, hash, AccountType.SUPER_ADMIN, AccessLevel.BASIC, UserStatus.ACTIVE]
  );

  console.log('✅ SuperAdmin creado:', email);
  process.exit(0);
}

seed().catch((err) => {
  console.error('❌ Error en seed:', err);
  process.exit(1);
});
