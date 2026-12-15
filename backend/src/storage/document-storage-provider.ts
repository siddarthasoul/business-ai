import type { DocumentStorage } from './document-storage.js';
import { SupabaseDocumentStorage } from './supabase-document-storage.js';

export const documentStorage: DocumentStorage =
    new SupabaseDocumentStorage();
