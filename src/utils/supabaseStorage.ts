interface StorageConfig {
  projectUrl: string;
  secretKey: string;
}

function getStorageConfig(): StorageConfig {
  const projectUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const secretKey =
    process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!projectUrl || !secretKey) {
    throw new Error('Configura SUPABASE_URL y SUPABASE_SECRET_KEY para usar almacenamiento de archivos.');
  }
  return { projectUrl, secretKey };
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
  const { projectUrl, secretKey } = getStorageConfig();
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
  const { projectUrl, secretKey } = getStorageConfig();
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
  const { projectUrl, secretKey } = getStorageConfig();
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
