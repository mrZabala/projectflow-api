import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, PasswordResetStatus, PermissionEffect, UserStatus } from '../../constants/enums';
import { signAccessToken, signRefreshToken, verifyRefreshToken } from '../../utils/jwt';
import { logAudit } from '../../utils/auditLogger';

const OWNER_PERMISSIONS = [
  'company.edit',
  'employee.manage',
  'project.view',
  'project.create',
  'project.edit',
  'project.delete',
  'project.manage_visibility',
  'project.manage_members',
  'project.manage_teams',
  'project.manage_permissions',
  'workitem.create',
  'workitem.edit',
  'workitem.delete',
  'workitem.move_state',
  'backlog.reorder',
  'sprint.manage',
  'board.configure',
];

async function resolveSessionPermissions(user: {
  id: string;
  account_type: AccountType | string;
  company_id: string | null;
}): Promise<string[]> {
  if (user.account_type === AccountType.SUPER_ADMIN) return ['backoffice.manage'];
  if (user.account_type === AccountType.OWNER) return OWNER_PERMISSIONS;
  if (!user.company_id) return [];

  const { rows } = await db.query<{ code: string; has_deny: boolean; has_allow: boolean }>(
    `SELECT p.code,
            BOOL_OR(rp.effect = $3) AS has_deny,
            BOOL_OR(rp.effect = $4) AS has_allow
     FROM user_role_assignments ura
     JOIN role_permissions rp ON rp.role_id = ura.role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE ura.user_id = $1
       AND ura.resource_type = 'COMPANY'
       AND ura.resource_id = $2
     GROUP BY p.code`,
    [user.id, user.company_id, PermissionEffect.DENY, PermissionEffect.ALLOW]
  );

  return rows.filter((r) => !r.has_deny && r.has_allow).map((r) => r.code);
}

const REFRESH_COOKIE_NAME = 'pf_refresh_token';

function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function issueSession(user: any, res: Response, rememberMe = true) {
  const accessToken = signAccessToken({
    sub: user.id,
    email: user.email,
    account_type: user.account_type as AccountType,
    company_id: user.company_id,
    access_level: user.access_level,
    must_change_password: user.must_change_password,
  });

  const refreshToken = signRefreshToken(user.id);
  const expiresAt = new Date(
    Date.now() + Number(process.env.REFRESH_EXPIRES_DAYS || 7) * 86400000
  );

  await db.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
    [user.id, hashToken(refreshToken), expiresAt]
  );
  await db.query(`UPDATE users SET last_accessed_at = NOW() WHERE id = $1`, [user.id]);

  const isProd = process.env.NODE_ENV === 'production';
  const sameSite = (process.env.COOKIE_SAME_SITE as 'lax' | 'strict' | 'none' | undefined) || 'lax';
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure: isProd,
    sameSite,
    ...(rememberMe ? { expires: expiresAt } : {}),
  });

  const permissions = await resolveSessionPermissions(user);

  return res.json({
    accessToken,
    user: {
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      account_type: user.account_type,
      company_id: user.company_id,
      access_level: user.access_level,
      must_change_password: user.must_change_password,
      max_companies: user.max_companies,
      max_projects_per_company: user.max_projects_per_company,
      max_employees: user.max_employees,
      permissions,
    },
  });
}

export async function login(req: Request, res: Response) {
  const { email, password, company_slug } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  let userQuery;
  if (company_slug) {
    userQuery = await db.query(
      `SELECT u.* FROM users u JOIN companies c ON c.id = u.company_id
       WHERE c.slug = $1 AND LOWER(u.email) = $2 AND u.account_type = $3`,
      [company_slug.toLowerCase().trim(), normalizedEmail, AccountType.EMPLOYEE]
    );
  } else {
    userQuery = await db.query(
      `SELECT * FROM users WHERE company_id IS NULL AND LOWER(email) = $1 AND account_type = $2`,
      [normalizedEmail, AccountType.OWNER]
    );
  }

  const user = userQuery.rows[0];
  if (!user) {
    await logAudit(db, req, {
      actorRole: company_slug ? 'EMPLOYEE' : 'OWNER',
      actorEmail: normalizedEmail,
      action: 'LOGIN_FAILED',
      entityType: 'USER',
      severity: AuditSeverity.WARNING,
      metadata: { reason: 'user_not_found', company_slug: company_slug || null },
    });
    return res.status(401).json({ message: 'Credenciales inválidas.' });
  }
  if (user.status !== UserStatus.ACTIVE) {
    return res.status(403).json({ message: 'Tu cuenta se encuentra desactivada.' });
  }

  const isMatch = await bcrypt.compare(password, user.password_hash);
  if (!isMatch) {
    await logAudit(db, req, {
      companyId: user.company_id,
      actorId: user.id,
      actorRole: user.account_type,
      actorEmail: user.email,
      action: 'LOGIN_FAILED',
      entityType: 'USER',
      entityId: user.id,
      severity: AuditSeverity.WARNING,
      metadata: { reason: 'invalid_password' },
    });
    return res.status(401).json({ message: 'Credenciales inválidas.' });
  }

  await logAudit(db, req, {
    companyId: user.company_id,
    actorId: user.id,
    actorRole: user.account_type,
    actorEmail: user.email,
    action: 'LOGIN_SUCCESS',
    entityType: 'USER',
    entityId: user.id,
    metadata: { entity_label: user.email },
  });
  return issueSession(user, res, true);
}

export async function adminLogin(req: Request, res: Response) {
  const { email, password, remember_me } = req.body;
  const normalizedEmail = email.toLowerCase().trim();

  const { rows } = await db.query(
    `SELECT * FROM users WHERE company_id IS NULL AND LOWER(email) = $1 AND account_type = $2`,
    [normalizedEmail, AccountType.SUPER_ADMIN]
  );

  const user = rows[0];
  if (!user) {
    await logAudit(db, req, {
      companyId: null,
      actorRole: 'SUPER_ADMIN',
      actorEmail: normalizedEmail,
      action: 'LOGIN_FAILED',
      entityType: 'USER',
      severity: AuditSeverity.WARNING,
      metadata: { reason: 'admin_not_found' },
    });
    return res.status(401).json({ message: 'Credenciales inválidas.' });
  }
  if (user.status !== UserStatus.ACTIVE) {
    return res.status(403).json({ message: 'Tu cuenta se encuentra desactivada.' });
  }

  const isMatch = await bcrypt.compare(password, user.password_hash);
  if (!isMatch) {
    await logAudit(db, req, {
      companyId: null,
      actorId: user.id,
      actorRole: 'SUPER_ADMIN',
      actorEmail: user.email,
      action: 'LOGIN_FAILED',
      entityType: 'USER',
      entityId: user.id,
      severity: AuditSeverity.WARNING,
      metadata: { reason: 'invalid_password' },
    });
    return res.status(401).json({ message: 'Credenciales inválidas.' });
  }

  await logAudit(db, req, {
    companyId: null,
    actorId: user.id,
    actorRole: 'SUPER_ADMIN',
    actorEmail: user.email,
    action: 'LOGIN_SUCCESS',
    entityType: 'USER',
    entityId: user.id,
    metadata: { entity_label: `BackOffice (${user.email})` },
  });
  return issueSession(user, res, remember_me ?? true);
}

export async function me(req: Request, res: Response) {
  const { rows } = await db.query(
    `SELECT id, full_name, email, account_type, company_id, access_level,
            must_change_password, max_companies, max_projects_per_company, max_employees
     FROM users WHERE id = $1`,
    [req.user!.sub]
  );
  if (rows.length === 0) return res.status(404).json({ message: 'Usuario no encontrado' });

  const user = rows[0];
  const permissions = await resolveSessionPermissions(user);
  res.json({
    ...user,
    permissions,
  });
}

export async function refresh(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE_NAME];
  if (!token) return res.status(401).json({ message: 'No refresh token' });

  try {
    const { sub } = verifyRefreshToken(token);
    const { rows } = await db.query(
      `SELECT rt.id, u.* FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1 AND rt.revoked = FALSE AND rt.expires_at > NOW() AND u.id = $2`,
      [hashToken(token), sub]
    );
    if (rows.length === 0 || rows[0].status !== UserStatus.ACTIVE) {
      return res.status(401).json({ message: 'Sesión inválida o revocada' });
    }
    const user = rows[0];

    // Rotación de refresh token: revocar el anterior y emitir uno nuevo
    const newRefreshToken = signRefreshToken(user.id);
    const expiresAt = new Date(
      Date.now() + Number(process.env.REFRESH_EXPIRES_DAYS || 7) * 86400000
    );
    await db.query(`UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1`, [user.id && rows[0].id ? rows[0].id : 0]);
    await db.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
      [user.id, hashToken(newRefreshToken), expiresAt]
    );

    const isProd = process.env.NODE_ENV === 'production';
    const sameSite = (process.env.COOKIE_SAME_SITE as 'lax' | 'strict' | 'none' | undefined) || 'lax';
    res.cookie(REFRESH_COOKIE_NAME, newRefreshToken, {
      httpOnly: true,
      secure: isProd,
      sameSite,
      expires: expiresAt,
    });

    const accessToken = signAccessToken({
      sub: user.id,
      email: user.email,
      account_type: user.account_type,
      company_id: user.company_id,
      access_level: user.access_level,
      must_change_password: user.must_change_password,
    });
    res.json({ accessToken });
  } catch {
    return res.status(401).json({ message: 'Refresh token expirado' });
  }
}

export async function logout(req: Request, res: Response) {
  const token = req.cookies?.[REFRESH_COOKIE_NAME];
  if (token) {
    await db.query(`UPDATE refresh_tokens SET revoked = TRUE WHERE token_hash = $1`, [hashToken(token)]);
  }
  const isProd = process.env.NODE_ENV === 'production';
  const sameSite = (process.env.COOKIE_SAME_SITE as 'lax' | 'strict' | 'none' | undefined) || 'lax';
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: isProd,
    sameSite,
  });
  res.json({ message: 'Sesión cerrada correctamente' });
}

export async function requestPasswordReset(req: Request, res: Response) {
  const { email, reason } = req.body;
  const normalizedEmail = email.toLowerCase().trim();
  const { rows } = await db.query(
    `SELECT id FROM users WHERE LOWER(email) = $1 AND account_type = $2 AND company_id IS NULL`,
    [normalizedEmail, AccountType.OWNER]
  );

  if (rows.length > 0) {
    await db.query(
      `INSERT INTO password_reset_requests (user_id, reason, status) VALUES ($1, $2, $3)`,
      [rows[0].id, reason || null, PasswordResetStatus.PENDING]
    );
  }
  res.json({
    message: 'Si el correo corresponde a un dueño registrado, la solicitud fue enviada al administrador.',
  });
}

export async function changeMyPassword(req: Request, res: Response) {
  const { current_password, new_password } = req.body || {};
  if (!new_password || typeof new_password !== 'string' || new_password.trim().length < 8) {
    return res.status(400).json({ message: 'La nueva contraseña debe tener al menos 8 caracteres.' });
  }

  const { rows } = await db.query(
    `SELECT id, password_hash, must_change_password FROM users WHERE id = $1`,
    [req.user!.sub]
  );
  if (rows.length === 0) {
    return res.status(404).json({ message: 'Usuario no encontrado.' });
  }

  const user = rows[0];
  if (!user.must_change_password) {
    if (!current_password || typeof current_password !== 'string') {
      return res.status(400).json({ message: 'Debes proporcionar tu contraseña actual.' });
    }
    const valid = await bcrypt.compare(current_password, user.password_hash);
    if (!valid) {
      return res.status(400).json({ message: 'La contraseña actual es incorrecta.' });
    }
  }

  const hash = await bcrypt.hash(new_password.trim(), 12);
  await db.query(
    `UPDATE users SET password_hash = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2`,
    [hash, req.user!.sub]
  );
  // Revocar todas las sesiones de refresh token anteriores
  await db.query(`UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`, [req.user!.sub]);
  res.json({ message: 'Contraseña actualizada correctamente.' });
}
