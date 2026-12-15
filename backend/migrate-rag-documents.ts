import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pool } from '/home/soul/Desktop/business-ai/backend/src/db/pool.ts';

const url = process.env.SUPABASE_URL!;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const bucket = process.env.SUPABASE_STORAGE_BUCKET!;
const root = resolve(process.env.DOCUMENT_STORAGE_DIR || './var/document-storage');

if (!url || !key || !bucket) {
  throw new Error('Supabase Storage configuration is incomplete');
}

const base = url.replace(/\/$/, '');
const allowed = new Set(['text/markdown', 'text/plain']);

function objectUrl(storageKey: string) {
  const path = storageKey.split('/').map(encodeURIComponent).join('/');
  return `${base}/storage/v1/object/${encodeURIComponent(bucket)}/${path}`;
}

function digest(data: Buffer) {
  return createHash('sha256').update(data).digest('hex');
}

async function main() {
  const result = await pool.query(`
    SELECT id, storage_key, mime_type, file_size_bytes
    FROM document_versions
    WHERE storage_key IS NOT NULL
    ORDER BY storage_key
  `);

  console.log(`Found ${result.rows.length} document versions`);

  let uploaded = 0;
  let alreadyPresent = 0;

  for (const row of result.rows) {
    if (!allowed.has(row.mime_type)) {
      throw new Error(`Unsupported MIME type for version ${row.id}`);
    }

    const localPath = resolve(root, row.storage_key);
    const localStat = await stat(localPath);

    if (!localStat.isFile()) {
      throw new Error(`Not a regular file: ${row.storage_key}`);
    }

    if (localStat.size !== Number(row.file_size_bytes)) {
      throw new Error(`Size mismatch: ${row.storage_key}`);
    }

    if (localStat.size > 10 * 1024 * 1024) {
      throw new Error(`File exceeds bucket limit: ${row.storage_key}`);
    }

    const data = await readFile(localPath);
    const localHash = digest(data);
    const target = objectUrl(row.storage_key);

    const existing = await fetch(target, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });

    if (existing.ok) {
      const cloudData = Buffer.from(await existing.arrayBuffer());

      if (digest(cloudData) !== localHash) {
        throw new Error(`Existing cloud object differs: ${row.storage_key}`);
      }

      console.log(`VERIFIED EXISTING: ${row.storage_key}`);
      alreadyPresent++;
      continue;
    }

    const errorBody = await existing.text();

    if (
      existing.status !== 404 &&
      !(existing.status === 400 && /not found/i.test(errorBody))
    ) {
      throw new Error(`Cloud lookup failed (${existing.status}): ${errorBody}`);
    }

    const upload = await fetch(target, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': row.mime_type,
        'x-upsert': 'false',
      },
      body: data,
    });

    if (!upload.ok) {
      throw new Error(
        `Upload failed (${upload.status}): ${(await upload.text()).slice(0, 300)}`
      );
    }

    const verification = await fetch(target, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });

    if (!verification.ok) {
      throw new Error(`Cloud verification failed: ${row.storage_key}`);
    }

    const cloudData = Buffer.from(await verification.arrayBuffer());

    if (
      cloudData.length !== data.length ||
      digest(cloudData) !== localHash
    ) {
      throw new Error(`Checksum verification failed: ${row.storage_key}`);
    }

    console.log(`UPLOADED + VERIFIED: ${row.storage_key}`);
    uploaded++;
  }

  console.log('\nMigration summary');
  console.log('Total:', result.rows.length);
  console.log('Uploaded:', uploaded);
  console.log('Already present and verified:', alreadyPresent);
  console.log('All files verified successfully.');
}

main()
  .catch((error) => {
    console.error('MIGRATION STOPPED:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
  });
