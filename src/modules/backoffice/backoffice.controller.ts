import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { db } from '../../config/db';
import { AccountType, AuditSeverity, PasswordResetStatus, UserStatus } from '../../constants/enums';
import { paginationQuerySchema, buildPaginatedResponse } from '../../utils/pagination';
import { logAudit } from '../../utils/auditLogger';

export async function listOwners(req: Request, res: Response) {
  const { page, limit, search } = paginationQuerySchema.parse(req.query);
  const offset = (page - 1) * limit;
  const searchPattern = `%${search}%`;

  const countQuery = await db.query(
    `SELECT COUNT(*)::int AS total FROM users
     WHERE account_type = $1 AND (full_name ILIKE $2 OR email ILIKE $2)`,
    [AccountType.OWNER, searchPattern]
  );

  const { rows } = await db.query(
    `SELECT u.id, u.full_name, u.email, u.status, u.access_level,
            u.max_companies, u.max_projects_per_company, u.max_employees,
            u.last_accessed_at, u.created_at,
            (SELECT COUNT(*)::int FROM companies c WHERE c.owner_id = u.id) AS current_companies
     FROM users u
     WHERE u.account_type = $1 AND (u.full_name ILIKE $2 OR u.email ILIKE $2)
     ORDER BY u.created_at DESC
     LIMIT $3 OFFSET $4`,
    [AccountType.OWNER, searchPattern, limit, offset]
  );

  res.json(buildPaginatedResponse(rows, countQuery.rows[0].total, page, limit));
}

export async function createOwner(req: Request, res: Response) {
  const {
    full_name,
    email,
    password,
    max_companies,
    max_projects_per_company,
    max_employees,
    company_name,
    company_slug,
    email_domain,
  } = req.body;

  const passwordHash = await bcrypt.hash(password, 12);
  const client = await db.connect();

  try {
    await client.query('BEGIN');

    const ownerRes = await client.query(
      `INSERT INTO users (full_name, email, password_hash, account_type, company_id, access_level, max_companies, max_projects_per_company, max_employees, must_change_password)
       VALUES ($1, LOWER($2), $3, $4, NULL, 'BASIC', $5, $6, $7, TRUE)
       RETURNING id, full_name, email, status, max_companies, max_projects_per_company, max_employees, created_at`,
      [full_name, email, passwordHash, AccountType.OWNER, max_companies, max_projects_per_company, max_employees]
    );
    const owner = ownerRes.rows[0];

    const companyRes = await client.query(
      `INSERT INTO companies (owner_id, name, slug, email_domain)
       VALUES ($1, $2, LOWER($3), LOWER($4))
       RETURNING id, name, slug, email_domain, status, created_at`,
      [owner.id, company_name, company_slug, email_domain]
    );

    await client.query('COMMIT');
    await logAudit(db, req, {
      companyId: companyRes.rows[0].id,
      action: 'OWNER_CREATED',
      entityType: 'USER',
      entityId: owner.id,
      after: {
        email: owner.email,
        full_name: owner.full_name,
        company_slug: companyRes.rows[0].slug,
        max_companies,
        max_projects_per_company,
        max_employees,
      },
      metadata: { entity_label: `${owner.full_name} (${companyRes.rows[0].name})` },
    });
    return res.status(201).json({
      message: 'Dueño y primera empresa creados correctamente.',
      data: { ...owner, current_companies: 1, company: companyRes.rows[0] },
    });
  } catch (err: any) {
    await client.query('ROLLBACK');
    if (err?.code === '23505') {
      const constraint = String(err?.constraint || '').toLowerCase();
      if (constraint.includes('slug')) {
        return res.status(409).json({
          message: 'Ya existe una empresa registrada con ese slug.',
        });
      }
      if (constraint.includes('email')) {
        return res.status(409).json({
          message: 'Ya existe un usuario global registrado con ese correo electrónico.',
        });
      }
      return res.status(409).json({
        message: 'Ya existe un dueño con ese correo o una empresa con ese slug.',
      });
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updateOwner(req: Request, res: Response) {
  const { ownerId } = req.params;
  const { full_name, max_companies, max_projects_per_company, max_employees } = req.body;

  const { rows } = await db.query(
    `UPDATE users
     SET full_name = COALESCE($1, full_name),
         max_companies = COALESCE($2, max_companies),
         max_projects_per_company = COALESCE($3, max_projects_per_company),
         max_employees = COALESCE($4, max_employees),
         updated_at = NOW()
     WHERE id = $5 AND account_type = $6
     RETURNING id, full_name, email, status, max_companies, max_projects_per_company, max_employees`,
    [full_name ?? null, max_companies ?? null, max_projects_per_company ?? null, max_employees ?? null, ownerId, AccountType.OWNER]
  );

  if (rows.length === 0) return res.status(404).json({ message: 'Dueño no encontrado' });
  res.json({ message: 'Dueño actualizado', data: rows[0] });
}

export async function toggleOwnerStatus(req: Request, res: Response) {
  const { ownerId } = req.params;
  const { status } = req.body;

  const { rows } = await db.query(
    `UPDATE users SET status = $1, updated_at = NOW()
     WHERE id = $2 AND account_type = $3
     RETURNING id, full_name, status`,
    [status, ownerId, AccountType.OWNER]
  );
  if (rows.length === 0) return res.status(404).json({ message: 'Dueño no encontrado' });

  if (status === UserStatus.DISABLED) {
    await db.query('UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1', [ownerId]);
  }
  await logAudit(db, req, {
    companyId: null,
    action: status === UserStatus.DISABLED ? 'OWNER_DISABLED' : 'OWNER_ENABLED',
    entityType: 'USER',
    entityId: ownerId,
    after: { status },
    severity: status === UserStatus.DISABLED ? AuditSeverity.CRITICAL : AuditSeverity.WARNING,
    metadata: { entity_label: rows[0].full_name },
  });
  res.json({ message: `Estado actualizado a ${status}`, data: rows[0] });
}

export async function deleteOwner(req: Request, res: Response) {
  const { ownerId } = req.params;
  const { rowCount } = await db.query(
    `DELETE FROM users WHERE id = $1 AND account_type = $2`,
    [ownerId, AccountType.OWNER]
  );
  if (!rowCount) return res.status(404).json({ message: 'Dueño no encontrado' });
  res.json({ message: 'Dueño eliminado correctamente' });
}

export async function createCompanyForOwner(req: Request, res: Response) {
  const { ownerId } = req.params;
  const { name, slug, email_domain, description } = req.body;

  const ownerRes = await db.query(
    `SELECT max_companies, (SELECT COUNT(*)::int FROM companies WHERE owner_id = $1) AS current_companies
     FROM users WHERE id = $1 AND account_type = $2`,
    [ownerId, AccountType.OWNER]
  );
  if (ownerRes.rows.length === 0) return res.status(404).json({ message: 'Dueño no encontrado' });

  const { max_companies, current_companies } = ownerRes.rows[0];
  if (current_companies >= max_companies) {
    return res.status(400).json({ message: `El dueño ya alcanzó su límite de ${max_companies} empresa(s).` });
  }

  try {
    const { rows } = await db.query(
      `INSERT INTO companies (owner_id, name, slug, email_domain, description)
       VALUES ($1, $2, LOWER($3), LOWER($4), $5)
       RETURNING *`,
      [ownerId, name, slug, email_domain, description || null]
    );
    await logAudit(db, req, {
      companyId: rows[0].id,
      action: 'COMPANY_CREATED',
      entityType: 'COMPANY',
      entityId: rows[0].id,
      after: { name: rows[0].name, slug: rows[0].slug, email_domain: rows[0].email_domain },
      metadata: { entity_label: rows[0].name },
    });
    return res.status(201).json({ message: 'Empresa creada correctamente', data: rows[0] });
  } catch (err: any) {
    if (err?.code === '23505') {
      return res.status(409).json({ message: 'Ya existe una empresa con ese slug.' });
    }
    throw err;
  }
}

export async function listCompanies(req: Request, res: Response) {
  const { page, limit, search } = paginationQuerySchema.parse(req.query);
  const offset = (page - 1) * limit;
  const searchPattern = `%${search}%`;

  const countQuery = await db.query(
    `SELECT COUNT(*)::int AS total FROM companies c
     JOIN users u ON u.id = c.owner_id
     WHERE c.name ILIKE $1 OR c.slug ILIKE $1 OR u.full_name ILIKE $1`,
    [searchPattern]
  );

  const { rows } = await db.query(
    `SELECT c.id, c.name, c.slug, c.email_domain, c.description, c.status, c.created_at,
            u.full_name AS owner_name, u.email AS owner_email
     FROM companies c
     JOIN users u ON u.id = c.owner_id
     WHERE c.name ILIKE $1 OR c.slug ILIKE $1 OR u.full_name ILIKE $1
     ORDER BY c.created_at DESC
     LIMIT $2 OFFSET $3`,
    [searchPattern, limit, offset]
  );

  res.json(buildPaginatedResponse(rows, countQuery.rows[0].total, page, limit));
}

export async function listPasswordResets(req: Request, res: Response) {
  const { page, limit } = paginationQuerySchema.parse(req.query);
  const offset = (page - 1) * limit;

  const countQuery = await db.query(`SELECT COUNT(*)::int AS total FROM password_reset_requests`);
  const { rows } = await db.query(
    `SELECT pr.id, pr.reason, pr.status, pr.created_at, pr.resolved_at,
            u.id AS user_id, u.full_name, u.email
     FROM password_reset_requests pr
     JOIN users u ON u.id = pr.user_id
     ORDER BY CASE WHEN pr.status = 'PENDING' THEN 0 ELSE 1 END, pr.created_at DESC
     LIMIT $1 OFFSET $2`,
    [limit, offset]
  );

  res.json(buildPaginatedResponse(rows, countQuery.rows[0].total, page, limit));
}

export async function resolvePasswordReset(req: Request, res: Response) {
  const { requestId } = req.params;
  const { temporary_password } = req.body;
  const superAdminId = req.user!.sub;

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const reqRes = await client.query(`SELECT id, user_id FROM password_reset_requests WHERE id = $1`, [requestId]);
    if (reqRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Solicitud no encontrada' });
    }
    const { user_id } = reqRes.rows[0];
    const hash = await bcrypt.hash(temporary_password, 12);

    await client.query(
      `UPDATE users SET password_hash = $1, must_change_password = TRUE, updated_at = NOW() WHERE id = $2`,
      [hash, user_id]
    );
    await client.query(`UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1`, [user_id]);
    await client.query(
      `UPDATE password_reset_requests SET status = $1, resolved_by = $2, resolved_at = NOW() WHERE id = $3`,
      [PasswordResetStatus.RESOLVED, superAdminId, requestId]
    );

    await client.query('COMMIT');
    await logAudit(db, req, {
      companyId: null,
      action: 'PASSWORD_RESET_RESOLVED',
      entityType: 'USER',
      entityId: user_id,
      severity: AuditSeverity.CRITICAL,
      after: { status: PasswordResetStatus.RESOLVED, must_change_password: true },
      metadata: { entity_label: `Reset request #${requestId.slice(0, 8)}` },
    });
    res.json({ message: 'Contraseña temporal asignada y sesiones revocadas' });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
