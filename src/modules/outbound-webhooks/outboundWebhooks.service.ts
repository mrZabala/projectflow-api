import { lookup } from 'dns/promises';
import { isIP } from 'net';
import { db } from '../../config/db';
import { decryptWebhookSecret, encryptWebhookSecret } from '../integrations/webhookCrypto';

export type OutboundWebhookProvider = 'SLACK' | 'DISCORD' | 'TEAMS' | 'GENERIC';
export type OutboundWebhookEvent =
  | 'CRITICAL_BLOCKER'
  | 'PR_MERGED'
  | 'CEREMONY_STARTED'
  | 'SPRINT_AT_RISK'
  | 'BLOCKER_NUDGE';

interface StoredWebhook {
  id: string;
  provider: OutboundWebhookProvider;
  target_url: string;
  events: OutboundWebhookEvent[];
}

function isPrivateIPv4(address: string) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => part < 0 || part > 255)) return true;
  const [a, b, c] = parts;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 88 && c === 99) || (b === 0 && c === 2))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPublicAddress(address: string) {
  const family = isIP(address);
  if (family === 4) return !isPrivateIPv4(address);
  if (family !== 6) return false;
  const normalized = address.toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    return isIP(mapped) === 4 && !isPrivateIPv4(mapped);
  }
  return normalized.startsWith('2') && !normalized.startsWith('2001:db8:') && !normalized.startsWith('2001:0000:');
}

export async function validateOutboundUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('URL de webhook inválida.');
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.port && url.port !== '443'
  ) {
    throw new Error('El webhook debe usar HTTPS público y no puede incluir credenciales ni puertos alternativos.');
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    ['localhost', 'metadata.google.internal'].includes(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.test')
  ) {
    throw new Error('No se permiten destinos locales o privados.');
  }
  if (isIP(hostname)) {
    if (!isPublicAddress(hostname)) throw new Error('No se permiten direcciones IP privadas.');
    throw new Error('Usa un nombre de dominio HTTPS en lugar de una dirección IP literal.');
  }
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (addresses.length === 0 || addresses.some((entry) => !isPublicAddress(entry.address))) {
    throw new Error('El dominio debe resolver exclusivamente a direcciones públicas.');
  }
  return url;
}

function formatPayload(provider: OutboundWebhookProvider, eventType: string, payload: Record<string, unknown>) {
  const text = `[ProjectFlow] ${eventType}: ${JSON.stringify(payload)}`;
  if (provider === 'SLACK') return { text };
  if (provider === 'DISCORD') return { content: text };
  if (provider === 'TEAMS') {
    return {
      '@type': 'MessageCard',
      '@context': 'https://schema.org/extensions',
      summary: `ProjectFlow ${eventType}`,
      title: `ProjectFlow · ${eventType}`,
      text,
    };
  }
  return { event: eventType, payload, source: 'ProjectFlow' };
}

async function postWebhook(webhook: StoredWebhook, eventType: string, payload: Record<string, unknown>) {
  const targetUrl = decryptWebhookSecret(webhook.target_url);
  if (!targetUrl) throw new Error(`Webhook ${webhook.id} no tiene una URL válida cifrada.`);
  const url = await validateOutboundUrl(targetUrl);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(formatPayload(webhook.provider, eventType, payload)),
      signal: controller.signal,
      redirect: 'manual',
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(`Webhook ${webhook.id} intentó redirigir la solicitud.`);
    }
    if (!response.ok) throw new Error(`Webhook ${webhook.id} respondió HTTP ${response.status}.`);
  } finally {
    clearTimeout(timeout);
  }
}

export async function dispatchOutboundWebhook(
  companyId: string,
  projectId: string | null,
  eventType: OutboundWebhookEvent,
  payload: Record<string, unknown>
) {
  try {
    const { rows } = await db.query<StoredWebhook>(
      `SELECT id, provider, target_url, events
       FROM outbound_webhooks
       WHERE company_id = $1 AND is_enabled = TRUE
         AND (project_id IS NULL OR project_id = $2)
         AND $3 = ANY(events)`,
      [companyId, projectId, eventType]
    );
    for (const webhook of rows) {
      setImmediate(() => {
        void postWebhook(webhook, eventType, payload).catch((error: unknown) => {
          console.error(`[outboundWebhook] Delivery failed for webhook ${webhook.id}:`, error);
        });
      });
    }
  } catch (error) {
    console.error(`[outboundWebhook] Could not queue ${eventType} for company ${companyId}:`, error);
  }
}

export async function sendWebhookTest(webhook: StoredWebhook) {
  await postWebhook(webhook, 'TEST', {
    message: 'Prueba de conexión desde ProjectFlow.',
    sent_at: new Date().toISOString(),
  });
}

export function encryptOutboundUrl(url: string) {
  return encryptWebhookSecret(url);
}

export function decryptOutboundUrl(url: string) {
  return decryptWebhookSecret(url);
}
