import fs from 'fs/promises';
import path from 'path';

interface StorageConfig {
  projectUrl: string;
  secretKey: string;
}

function getStorageConfig(): StorageConfig | null {
  const projectUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const secretKey =
    process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!projectUrl || !secretKey) {
    return null;
  }
  return { projectUrl, secretKey };
}

function getLocalStorageRoot(): string {
  return process.env.LOCAL_STORAGE_DIR?.trim() || path.resolve(process.cwd(), 'uploads');
}

function resolveLocalPath(bucket: string, objectPath: string): string {
  const root = getLocalStorageRoot();
  const safeParts = [bucket, ...objectPath.split('/')].map((p) =>
    p.replace(/[^a-zA-Z0-9._-]/g, '_')
  );
  const fullPath = path.resolve(root, ...safeParts);
  if (!fullPath.startsWith(path.resolve(root))) {
    throw new Error('Ruta de archivo inválida.');
  }
  return fullPath;
}

function encodeObjectPath(objectPath: string) {
  return objectPath.split('/').map(encodeURIComponent).join('/');
}

function getResumableEndpoint(projectUrl: string) {
  const url = new URL(projectUrl);
  if (url.hostname.endsWith('.supabase.co') && !url.hostname.endsWith('.storage.supabase.co')) {
    url.hostname = url.hostname.replace(/\.supabase\.co$/, '.storage.supabase.co');
  }
  return `${url.origin}/storage/v1/upload/resumable`;
}

async function assertStorageResponse(response: Response, action: string) {
  if (response.ok) return;
  const detail = (await response.text()).slice(0, 300);
  throw new Error(`Supabase Storage ${action} falló (${response.status}): ${detail}`);
}

async function uploadResumableObject(
  bucket: string,
  objectPath: string,
  file: Buffer,
  contentType: string,
  projectUrl: string,
  secretKey: string
) {
  const endpoint = getResumableEndpoint(projectUrl);
  const metadata = [
    ['bucketName', bucket],
    ['objectName', objectPath],
    ['contentType', contentType],
    ['cacheControl', '3600'],
    ['metadata', JSON.stringify({})],
  ]
    .map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`)
    .join(',');
  const headers = {
    apikey: secretKey,
    Authorization: `Bearer ${secretKey}`,
    'Tus-Resumable': '1.0.0',
    'Upload-Length': String(file.byteLength),
    'Upload-Metadata': metadata,
    'x-upsert': 'false',
  };
  const creation = await fetch(endpoint, { method: 'POST', headers });
  await assertStorageResponse(creation, 'resumable upload creation');
  const location = creation.headers.get('Location');
  if (!location) throw new Error('Supabase Storage no devolvió la URL para continuar la carga reanudable.');
  const uploadUrl = new URL(location, endpoint).toString();
  const chunkSize = 6 * 1024 * 1024;
  let offset = 0;
  let retries = 0;

  while (offset < file.byteLength) {
    const chunkEnd = Math.min(offset + chunkSize, file.byteLength);
    let response: Response;
    try {
      response = await fetch(uploadUrl, {
        method: 'PATCH',
        headers: {
          apikey: secretKey,
          Authorization: `Bearer ${secretKey}`,
          'Tus-Resumable': '1.0.0',
          'Upload-Offset': String(offset),
          'Content-Type': 'application/offset+octet-stream',
        },
        body: new Uint8Array(file.subarray(offset, chunkEnd)),
      });
    } catch (error) {
      const status = await fetch(uploadUrl, {
        method: 'HEAD',
        headers: {
          apikey: secretKey,
          Authorization: `Bearer ${secretKey}`,
          'Tus-Resumable': '1.0.0',
        },
      });
      await assertStorageResponse(status, 'resumable upload status check');
      const receivedOffset = Number(status.headers.get('Upload-Offset'));
      if (
        !Number.isInteger(receivedOffset) ||
        receivedOffset < offset ||
        receivedOffset > file.byteLength
      ) {
        throw new Error('Supabase Storage devolvió un offset de carga reanudable inválido.');
      }
      if (receivedOffset === offset) {
        if (retries >= 2) throw error;
        retries++;
        await new Promise((resolve) => setTimeout(resolve, retries * 500));
        continue;
      }
      offset = receivedOffset;
      retries = 0;
      continue;
    }

    if (!response.ok) {
      if (response.status === 409) {
        const status = await fetch(uploadUrl, {
          method: 'HEAD',
          headers: {
            apikey: secretKey,
            Authorization: `Bearer ${secretKey}`,
            'Tus-Resumable': '1.0.0',
          },
        });
        await assertStorageResponse(status, 'resumable upload status check');
        const receivedOffset = Number(status.headers.get('Upload-Offset'));
        if (Number.isInteger(receivedOffset) && receivedOffset > offset && receivedOffset <= file.byteLength) {
          offset = receivedOffset;
          continue;
        }
      }
      await assertStorageResponse(response, 'resumable upload chunk');
    }
    const receivedOffset = Number(response.headers.get('Upload-Offset'));
    if (!Number.isInteger(receivedOffset) || receivedOffset <= offset || receivedOffset > chunkEnd) {
      throw new Error('Supabase Storage devolvió un offset de carga reanudable inválido.');
    }
    offset = receivedOffset;
    retries = 0;
  }
}

export async function uploadPrivateObject(
  bucket: string,
  objectPath: string,
  file: Buffer,
  contentType: string
) {
  const cfg = getStorageConfig();
  if (!cfg) {
    const target = resolveLocalPath(bucket, objectPath);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file);
    await fs.writeFile(`${target}.meta.json`, JSON.stringify({ contentType }), 'utf8');
    return;
  }
  const { projectUrl, secretKey } = cfg;
  if (file.byteLength > 6 * 1024 * 1024) {
    await uploadResumableObject(bucket, objectPath, file, contentType, projectUrl, secretKey);
    return;
  }
  const response = await fetch(
    `${projectUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`,
    {
      method: 'POST',
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': contentType,
        'x-upsert': 'false',
      },
      body: new Uint8Array(file),
    }
  );
  await assertStorageResponse(response, 'upload');
}

export async function downloadPrivateObject(bucket: string, objectPath: string) {
  const cfg = getStorageConfig();
  if (!cfg) {
    const target = resolveLocalPath(bucket, objectPath);
    const file = await fs.readFile(target);
    let contentType = 'application/octet-stream';
    try {
      const meta = JSON.parse(await fs.readFile(`${target}.meta.json`, 'utf8'));
      if (meta?.contentType) contentType = String(meta.contentType);
    } catch {
      // ignore missing meta
    }
    return { contentType, file };
  }
  const { projectUrl, secretKey } = cfg;
  const response = await fetch(
    `${projectUrl}/storage/v1/object/authenticated/${encodeURIComponent(bucket)}/${encodeObjectPath(objectPath)}`,
    {
      headers: {
        apikey: secretKey,
        Authorization: `Bearer ${secretKey}`,
      },
    }
  );
  await assertStorageResponse(response, 'download');
  return {
    contentType: response.headers.get('content-type') || 'application/octet-stream',
    file: Buffer.from(await response.arrayBuffer()),
  };
}

export async function deletePrivateObject(bucket: string, objectPath: string) {
  const cfg = getStorageConfig();
  if (!cfg) {
    const target = resolveLocalPath(bucket, objectPath);
    await fs.rm(target, { force: true });
    await fs.rm(`${target}.meta.json`, { force: true });
    return;
  }
  const { projectUrl, secretKey } = cfg;
  const response = await fetch(`${projectUrl}/storage/v1/object/${encodeURIComponent(bucket)}`, {
    method: 'DELETE',
    headers: {
      apikey: secretKey,
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ prefixes: [objectPath] }),
  });
  await assertStorageResponse(response, 'delete');
}
