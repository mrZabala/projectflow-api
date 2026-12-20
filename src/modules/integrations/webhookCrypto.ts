import crypto from 'crypto';
import { Request } from 'express';
import { GitProvider } from '../../constants/enums';

if (process.env.NODE_ENV === 'production' && !process.env.WEBHOOK_ENCRYPTION_KEY) {
  throw new Error(
    'Falta la variable de entorno obligatoria WEBHOOK_ENCRYPTION_KEY en producción.'
  );
}

function getEncryptionKey(): Buffer {
  const seed = process.env.WEBHOOK_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!seed) {
    throw new Error(
      'Falta WEBHOOK_ENCRYPTION_KEY (o JWT_SECRET en desarrollo) para cifrar secretos de webhook.'
    );
  }
  return crypto.createHash('sha256').update(seed).digest();
}

export function generateWebhookSecret(): string {
  return `pf_whsec_${crypto.randomBytes(24).toString('hex')}`;
}

export function encryptWebhookSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptWebhookSecret(stored: string): string | null {
  if (!stored.startsWith('enc:')) return null;
  const parts = stored.split(':');
  if (parts.length !== 4) return null;
  try {
    const iv = Buffer.from(parts[1], 'hex');
    const tag = Buffer.from(parts[2], 'hex');
    const data = Buffer.from(parts[3], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function safeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function verifyWebhookSignature(
  provider: GitProvider,
  req: Request,
  rawBody: Buffer,
  storedSecret: string
): boolean {
  const secret = decryptWebhookSecret(storedSecret);
  if (!secret) return false;

  if (provider === GitProvider.GITHUB) {
    const sig = String(req.headers['x-hub-signature-256'] || '');
    if (!sig.startsWith('sha256=')) return false;
    const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    return safeEqualStr(sig, expected);
  }

  if (provider === GitProvider.GITLAB) {
    const token = String(req.headers['x-gitlab-token'] || '');
    return token.length > 0 && safeEqualStr(token, secret);
  }

  if (provider === GitProvider.BITBUCKET) {
    const sig = String(req.headers['x-hub-signature'] || '');
    if (sig.startsWith('sha256=')) {
      const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      if (safeEqualStr(sig, expected)) return true;
    }
    const token = String(req.headers['x-projectflow-secret'] || req.headers['x-bitbucket-token'] || '');
    return token.length > 0 && safeEqualStr(token, secret);
  }

  // AZURE_REPOS and GENERIC
  const token = String(req.headers['x-projectflow-secret'] || '');
  return token.length > 0 && safeEqualStr(token, secret);
}
