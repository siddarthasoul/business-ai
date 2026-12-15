import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import { env } from '../config/env.js';
import type {
    DocumentStorage,
    StoredDocument,
} from './document-storage.js';

export class SupabaseDocumentStorage implements DocumentStorage {
    private readonly baseUrl = env.SUPABASE_URL.replace(/\/+$/, '');
    private readonly bucket = env.SUPABASE_STORAGE_BUCKET;

    private get headers(): Record<string, string> {
        return {
            apikey: env.SUPABASE_SERVICE_ROLE_KEY,
            Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        };
    }

    private objectUrl(storageKey: string): string {
        if (
            !storageKey ||
            storageKey.includes('\\') ||
            storageKey.includes('\0') ||
            storageKey.startsWith('/')
        ) {
            throw new Error('Invalid document storage key');
        }

        const segments = storageKey.split('/');

        if (segments.some(
            (segment) => !segment || segment === '.' || segment === '..',
        )) {
            throw new Error('Invalid document storage key');
        }

        const encodedKey = segments.map(encodeURIComponent).join('/');
        return `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}/${encodedKey}`;
    }

    async write(
        storageKey: string,
        source: Readable,
        maxBytes: number,
        contentType: string,
    ): Promise<StoredDocument> {
        if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
            throw new Error('Invalid maximum file size');
        }

        if (!contentType || !contentType.trim()) {
            throw new Error('Invalid document content type');
        }

        const url = this.objectUrl(storageKey);
        const hash = createHash('sha256');
        const chunks: Buffer[] = [];
        let fileSizeBytes = 0;
        let tooLarge = false;

        // Consume the complete request stream, but never buffer beyond maxBytes.
        for await (const part of source) {
            const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
            fileSizeBytes += chunk.length;

            if (fileSizeBytes > maxBytes) {
                tooLarge = true;
                continue;
            }

            if (!tooLarge) {
                hash.update(chunk);
                chunks.push(chunk);
            }
        }

        if (tooLarge) {
            throw new Error('DOCUMENT_TOO_LARGE');
        }

        if (fileSizeBytes === 0) {
            throw new Error('DOCUMENT_EMPTY');
        }

        const body = Buffer.concat(chunks, fileSizeBytes);

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                ...this.headers,
                'Content-Type': contentType,
                'x-upsert': 'false',
            },
            body,
        });

        if (!response.ok) {
            throw new Error(
                `Supabase Storage upload failed with HTTP ${response.status}`,
            );
        }

        return {
            fileSizeBytes,
            checksumSha256: hash.digest('hex'),
        };
    }

    async openReadStream(storageKey: string): Promise<Readable> {
        const response = await fetch(this.objectUrl(storageKey), {
            method: 'GET',
            headers: this.headers,
        });

        if (!response.ok) {
            throw new Error(
                `Supabase Storage download failed with HTTP ${response.status}`,
            );
        }

        if (!response.body) {
            throw new Error('Supabase Storage returned an empty response');
        }

        return Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
    }

    async delete(storageKey: string): Promise<void> {
        const url = `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucket)}`;

        const response = await fetch(url, {
            method: 'DELETE',
            headers: {
                ...this.headers,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                prefixes: [storageKey],
            }),
        });

        if (!response.ok) {
            throw new Error(
                `Supabase Storage delete failed with HTTP ${response.status}`,
            );
        }
    }
}
