export interface IngestionInput {
    ingestionJobId: string;
    knowledgeSpaceId: string;
    documentVersionId: string;
    documentId: string;
    documentTitle: string;
    storageKey: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    checksumSha256: string;
    signal: AbortSignal;
}

export interface IngestionChunk {
    index: number;
    text: string;
    tokenCount: number;
    pointId: string;
    metadata: Record<string, unknown>;
}

export interface IngestionResult {
    chunkCount: number;
    embeddingModel: string;
    chunks: IngestionChunk[];
}

export interface IngestionPipeline {
    process(input: IngestionInput): Promise<IngestionResult>;
}
