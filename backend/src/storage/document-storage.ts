import type { Readable } from 'node:stream';

export interface StoredDocument {
    fileSizeBytes: number;
    checksumSha256: string;
}

export interface DocumentStorage {
    write(
        storageKey: string,
        source: Readable,
        maxBytes: number,
        contentType: string,
    ): Promise<StoredDocument>;

    openReadStream(storageKey: string): Promise<Readable>;

    delete(storageKey: string): Promise<void>;
}
