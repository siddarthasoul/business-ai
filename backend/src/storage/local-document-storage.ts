import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, stat, unlink } from 'node:fs/promises';
import {
    dirname,
    resolve,
    relative,
    isAbsolute,
} from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { env } from '../config/env.js';
import type {
    DocumentStorage,
    StoredDocument,
} from './document-storage.js';

export class LocalDocumentStorage implements DocumentStorage {
    private readonly root = resolve(env.DOCUMENT_STORAGE_DIR);

    private resolveKey(storageKey: string): string {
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

        const filePath = resolve(this.root, storageKey);
        const pathFromRoot = relative(this.root, filePath);

        if (
            isAbsolute(pathFromRoot) ||
            pathFromRoot === '..' ||
            pathFromRoot.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
        ) {
            throw new Error('Storage key escapes storage directory');
        }

        return filePath;
    }

    async write(
        storageKey: string,
        source: Readable,
        maxBytes: number,
        _contentType: string,
    ): Promise<StoredDocument> {
        if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
            throw new Error('Invalid maximum file size');
        }

        const filePath = this.resolveKey(storageKey);
        await mkdir(dirname(filePath), { recursive: true });

        const file = await open(filePath, 'wx', 0o600);
        const hash = createHash('sha256');
        let fileSizeBytes = 0;

        const meter = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
                fileSizeBytes += chunk.length;

                if (fileSizeBytes > maxBytes) {
                    callback(new Error('DOCUMENT_TOO_LARGE'));
                    return;
                }

                hash.update(chunk);
                callback(null, chunk);
            },
        });

        const onSourceError = (error: Error) => meter.destroy(error);
        source.once('error', onSourceError);

        try {
            // Do not use pipeline() with the IncomingMessage itself:
            // pipeline can destroy its underlying HTTP socket.
            source.pipe(meter);
            await pipeline(meter, file.createWriteStream());

            if (fileSizeBytes === 0) {
                throw new Error('DOCUMENT_EMPTY');
            }

            return {
                fileSizeBytes,
                checksumSha256: hash.digest('hex'),
            };
        } catch (error) {
            source.unpipe(meter);

            if (!source.destroyed && !source.readableEnded) {
                source.resume();
            }

            try {
                await unlink(filePath);
            } catch {
                // Preserve the original write error.
            }

            throw error;
        } finally {
            source.off('error', onSourceError);
        }
    }

    async openReadStream(storageKey: string): Promise<Readable> {
        const filePath = this.resolveKey(storageKey);
        const fileInfo = await stat(filePath);

        if (!fileInfo.isFile()) {
            throw new Error('Stored document is not a regular file');
        }

        return createReadStream(filePath);
    }

    async delete(storageKey: string): Promise<void> {
        const filePath = this.resolveKey(storageKey);

        try {
            await unlink(filePath);
        } catch (error) {
            if (
                error instanceof Error &&
                'code' in error &&
                error.code === 'ENOENT'
            ) {
                return;
            }

            throw error;
        }
    }
}

export const documentStorage = new LocalDocumentStorage();
