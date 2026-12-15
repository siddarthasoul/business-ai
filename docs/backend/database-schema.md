# Business AI — Database Schema

**Status:** Proposed logical schema for MVP
**Database:** PostgreSQL
**Purpose:** Define durable application records before implementation. This is a logical design; exact SQL types, indexes, migrations, and API contracts will be finalized during implementation.

## 1. Design principles

1. PostgreSQL is the source of truth for product and business data.
2. Every tenant-owned record is scoped to a `business_id`, directly or through a parent relationship.
3. A business can have multiple users through memberships.
4. Structured facts such as services, hours, contacts, and booking instructions are stored relationally.
5. Original files are stored in object storage; PostgreSQL stores metadata and storage keys.
6. Document versions are immutable once created.
7. Chunk text and citation metadata are stored in PostgreSQL. Embedding vectors are stored in Qdrant.
8. Conversation messages and source references are stored in PostgreSQL.
9. Redis is not a durable data store.
10. Deleting or deactivating a business/document must make its data unavailable to retrieval before background physical cleanup completes.

## 2. Entity relationship overview

```mermaid
erDiagram
    USERS ||--o{ BUSINESS_MEMBERS : joins
    BUSINESSES ||--o{ BUSINESS_MEMBERS : has
    BUSINESSES ||--|| BUSINESS_PROFILES : has
    BUSINESSES ||--o{ BUSINESS_SERVICES : offers
    BUSINESSES ||--o{ BUSINESS_HOURS : observes
    BUSINESSES ||--o{ BUSINESS_CONTACTS : publishes
    BUSINESSES ||--o{ DOCUMENTS : owns
    USERS ||--o{ DOCUMENTS : uploads
    DOCUMENTS ||--o{ DOCUMENT_VERSIONS : has
    DOCUMENT_VERSIONS ||--o{ INGESTION_JOBS : processed_by
    DOCUMENT_VERSIONS ||--o{ DOCUMENT_CHUNKS : produces
    BUSINESSES ||--o{ CONVERSATIONS : receives
    CONVERSATIONS ||--o{ MESSAGES : contains
    MESSAGES ||--o{ MESSAGE_SOURCES : cites
    DOCUMENT_CHUNKS ||--o{ MESSAGE_SOURCES : cited_by
```

## 3. Tables

### 3.1 `users`

Application identity.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `email` | CITEXT or normalized VARCHAR | Unique, required |
| `password_hash` | TEXT | Nullable only if external auth is supported |
| `display_name` | VARCHAR(120) | Required |
| `status` | VARCHAR(20) | `active`, `disabled`, `pending` |
| `email_verified_at` | TIMESTAMPTZ | Nullable |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Never store plaintext passwords. Use a suitable password hashing algorithm and rate-limit authentication endpoints.

### 3.2 `businesses`

Tenant/workspace root.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `name` | VARCHAR(180) | Required |
| `slug` | VARCHAR(100) | Unique, URL-safe |
| `status` | VARCHAR(20) | `active`, `suspended`, `deleted` |
| `public_chat_enabled` | BOOLEAN | Default false |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

A business is the tenant boundary. Every business-scoped query must use the authorized business ID.

### 3.3 `business_members`

Maps users to businesses.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `user_id` | UUID | FK to users |
| `role` | VARCHAR(20) | `owner`, `admin`, `editor`, `viewer` |
| `status` | VARCHAR(20) | `active`, `invited`, `revoked` |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Constraints:
- Unique `(business_id, user_id)`.
- Index `(user_id, status)` and `(business_id, status)`.
- Only authorized roles may modify business settings or documents.
- Do not rely on frontend role checks; enforce permissions in Node.

### 3.4 `business_profiles`

Structured public-facing business information.

| Column | Type | Rules |
|---|---|---|
| `business_id` | UUID | Primary key and FK to businesses |
| `description` | TEXT | Nullable |
| `category` | VARCHAR(100) | Nullable |
| `website_url` | TEXT | Nullable |
| `address_line_1` | VARCHAR(200) | Nullable |
| `address_line_2` | VARCHAR(200) | Nullable |
| `city` | VARCHAR(100) | Nullable |
| `region` | VARCHAR(100) | Nullable |
| `postal_code` | VARCHAR(30) | Nullable |
| `country_code` | CHAR(2) | Nullable |
| `timezone` | VARCHAR(64) | Required; valid IANA timezone |
| `locale` | VARCHAR(20) | Default `en` |
| `currency_code` | CHAR(3) | Nullable |
| `booking_instructions` | TEXT | Nullable |
| `booking_url` | TEXT | Nullable |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Only publish fields that the business owner has chosen to expose to customer chat. Validate URLs and timezone values.

### 3.5 `business_services`

Structured service/product-like offerings. This MVP table represents services offered by the business, not inventory or a booking system.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `name` | VARCHAR(180) | Required |
| `description` | TEXT | Nullable |
| `price_amount` | NUMERIC(12,2) | Nullable |
| `currency_code` | CHAR(3) | Nullable |
| `duration_minutes` | INTEGER | Nullable; positive if present |
| `is_published` | BOOLEAN | Default false |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Indexes:
- `(business_id, is_published)`.
- Unique service name per business may be added if product requirements confirm names must be unique.

Do not infer availability from a service record. `duration_minutes` is descriptive metadata only until a real booking system exists.

### 3.6 `business_hours`

Weekly opening hours.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `day_of_week` | SMALLINT | 0–6, define 0 as Monday |
| `opens_at` | TIME | Nullable for closed day |
| `closes_at` | TIME | Nullable for closed day |
| `is_closed` | BOOLEAN | Default false |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

For a simple MVP, allow one interval per weekday and unique `(business_id, day_of_week)`. If split shifts are required later, move to multiple intervals per day. Interpret hours using the business profile's timezone. Holiday exceptions are a future table.

### 3.7 `business_contacts`

Published contact channels.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `contact_type` | VARCHAR(20) | `phone`, `email`, `whatsapp`, `website`, `other` |
| `label` | VARCHAR(100) | Nullable |
| `value` | TEXT | Required |
| `is_primary` | BOOLEAN | Default false |
| `is_public` | BOOLEAN | Default false |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Only contacts with `is_public = true` may be returned by public customer chat. Enforce at most one primary contact per business if that is the chosen product rule.

### 3.8 `documents`

Logical document record, independent of individual versions.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `uploaded_by_user_id` | UUID | FK to users |
| `title` | VARCHAR(255) | Required |
| `source_type` | VARCHAR(30) | `file`, `manual_text`, future `url` |
| `status` | VARCHAR(20) | `active`, `deleting`, `deleted` |
| `active_version_id` | UUID | Nullable FK to document_versions; add FK after both tables exist |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |
| `deleted_at` | TIMESTAMPTZ | Nullable |

Indexes:
- `(business_id, status, created_at DESC)`.
- Ensure an active version belongs to the same document and business. Enforce this in application logic and, where practical, with composite foreign keys.

### 3.9 `document_versions`

Immutable source version and processing state.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `document_id` | UUID | FK to documents |
| `version_number` | INTEGER | Positive |
| `storage_key` | TEXT | Required; never use user filename as storage path |
| `original_filename` | VARCHAR(255) | Display metadata only |
| `mime_type` | VARCHAR(150) | Required |
| `file_size_bytes` | BIGINT | Positive |
| `checksum_sha256` | CHAR(64) | Required |
| `status` | VARCHAR(20) | `uploaded`, `queued`, `processing`, `ready`, `failed`, `deleting`, `deleted` |
| `extracted_char_count` | BIGINT | Nullable |
| `error_code` | VARCHAR(100) | Nullable |
| `error_message_safe` | TEXT | Nullable; no secrets or raw sensitive content |
| `created_at` | TIMESTAMPTZ | Required |
| `processed_at` | TIMESTAMPTZ | Nullable |

Constraints:
- Unique `(document_id, version_number)`.
- Index `(document_id, status)`.
- A version is immutable after creation except for lifecycle/status and processing metadata.
- A new upload creates a new version.

### 3.10 `ingestion_jobs`

Durable background work tracking.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `document_version_id` | UUID | FK to document_versions |
| `job_type` | VARCHAR(30) | Initially `ingest` or `delete_index` |
| `status` | VARCHAR(20) | `queued`, `processing`, `succeeded`, `failed`, `cancelled` |
| `attempt_count` | INTEGER | Default 0 |
| `max_attempts` | INTEGER | Default 3 |
| `available_at` | TIMESTAMPTZ | Required |
| `locked_at` | TIMESTAMPTZ | Nullable |
| `locked_by` | VARCHAR(150) | Nullable worker ID |
| `last_error_code` | VARCHAR(100) | Nullable |
| `last_error_safe` | TEXT | Nullable |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Indexes:
- `(status, available_at)` for worker polling.
- `(document_version_id, job_type, created_at DESC)`.
- Consider a partial unique index to prevent multiple simultaneously active ingest jobs for the same version.

Use a transactional outbox or equivalent reliable enqueue pattern so a database commit cannot succeed while the job is silently lost.

### 3.11 `document_chunks`

Canonical text chunks and citation metadata.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key; also used as Qdrant point ID |
| `business_id` | UUID | FK to businesses |
| `document_version_id` | UUID | FK to document_versions |
| `chunk_index` | INTEGER | Zero-based, non-negative |
| `text` | TEXT | Required |
| `token_count` | INTEGER | Nullable |
| `page_number` | INTEGER | Nullable |
| `section_title` | TEXT | Nullable |
| `content_hash` | CHAR(64) | Required |
| `created_at` | TIMESTAMPTZ | Required |

Constraints and indexes:
- Unique `(document_version_id, chunk_index)`.
- Index `(business_id, document_version_id)`.
- Composite constraints should ensure `business_id` matches the owning document/version.
- Chunk IDs must be stable for safe retries of the same version/chunk output.

Do not store embedding vectors in this table. Store the vector in Qdrant and keep the Qdrant point ID here.

### 3.12 `conversations`

One customer or dashboard-test conversation within one business.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `channel` | VARCHAR(20) | `web`, `dashboard_test` |
| `visitor_key_hash` | CHAR(64) | Nullable; hash, not raw visitor secret |
| `status` | VARCHAR(20) | `open`, `closed`, `deleted` |
| `created_at` | TIMESTAMPTZ | Required |
| `updated_at` | TIMESTAMPTZ | Required |

Indexes:
- `(business_id, created_at DESC)`.
- `(business_id, visitor_key_hash)` where needed.
- Never use an untrusted visitor key as authorization to access private business data.

### 3.13 `messages`

Conversation messages.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `conversation_id` | UUID | FK to conversations |
| `role` | VARCHAR(20) | `user`, `assistant`, `system` |
| `content` | TEXT | Required |
| `status` | VARCHAR(20) | `received`, `processing`, `completed`, `failed` |
| `intent` | VARCHAR(50) | Nullable; e.g. `general_question`, `booking_information` |
| `answer_status` | VARCHAR(30) | Nullable; `answered`, `insufficient_evidence`, `handoff_info`, `error` |
| `model_provider` | VARCHAR(80) | Nullable |
| `model_name` | VARCHAR(120) | Nullable |
| `created_at` | TIMESTAMPTZ | Required |

Indexes:
- `(conversation_id, created_at)`.
- `(business_id, created_at DESC)`.
- Ensure the conversation's business matches the message's business.

For privacy and cost control, define a retention policy before production. Do not automatically add every message to long-term vector memory.

### 3.14 `message_sources`

Source references attached to an assistant answer.

| Column | Type | Rules |
|---|---|---|
| `id` | UUID | Primary key |
| `business_id` | UUID | FK to businesses |
| `message_id` | UUID | FK to assistant message |
| `document_chunk_id` | UUID | FK to document_chunks |
| `rank` | INTEGER | Positive result order |
| `retrieval_score` | REAL | Nullable |
| `created_at` | TIMESTAMPTZ | Required |

Constraints:
- Unique `(message_id, document_chunk_id)`.
- Ensure cited chunk and message belong to the same business.
- Store source title/page snapshot if citations must remain displayable after document metadata changes.

## 4. Qdrant model

Use a Qdrant collection for a specific embedding model/version and vector dimension. A collection can contain vectors from multiple businesses, but every point must include filterable payload:

```json
{
  "business_id": "business-uuid",
  "document_id": "document-uuid",
  "document_version_id": "version-uuid",
  "chunk_id": "chunk-uuid",
  "is_active": true,
  "embedding_model": "configured-model-version"
}
```

Recommended:
- Qdrant point ID equals `document_chunks.id`.
- Create payload indexes for `business_id`, `document_version_id`, and `is_active`.
- Every search must filter by the trusted `business_id` and active version.
- Fetch canonical chunk text from PostgreSQL using returned chunk IDs.
- Do not rely on a frontend-provided filter.
- On model/dimension changes, create/rebuild a compatible collection and switch only after validation.

The `is_active` payload is a derived convenience. The authoritative active version is in PostgreSQL. Keep them synchronized and fail closed if indexing state is uncertain.

## 5. Relationships and tenant isolation

Every query path must establish tenant scope before reading or mutating data.

For private dashboard APIs:
1. Authenticate user.
2. Resolve requested business.
3. Verify active membership and role.
4. Scope all queries to that business.

For public chat:
1. Resolve business by public slug/widget identifier.
2. Check business status and `public_chat_enabled`.
3. Read only published profile/services/hours/contacts.
4. Search only that business's active knowledge.
5. Never expose private documents or dashboard-only data.

Use composite foreign keys where practical to prevent cross-business references, such as:
- `(business_id, document_id)` to a unique matching parent key.
- `(business_id, document_version_id)` to a unique matching version key.
- `(business_id, conversation_id)` to a unique matching conversation key.

PostgreSQL row-level security can be considered as defense in depth, but it does not replace application authorization. If using RLS with connection pooling, set tenant context transaction-locally and ensure it cannot leak between pooled requests.

## 6. Deletion and retention

- Soft-delete/deactivate a document before asynchronous vector cleanup.
- Exclude deleted/deleting documents and versions from all retrieval.
- Delete Qdrant points by version/business filter or explicit point IDs.
- Delete chunk rows and source files only after the cleanup policy allows it.
- Business deletion must cascade or orchestrate cleanup across PostgreSQL, Qdrant, object storage, and conversation records according to a documented retention policy.
- Do not hard-delete a user if audit/ownership records require retention; define account deletion behavior separately.

## 7. MVP implementation order

1. `users`
2. `businesses`
3. `business_members`
4. `business_profiles`
5. `business_services`
6. `business_hours`
7. `business_contacts`
8. `documents`
9. `document_versions`
10. `ingestion_jobs`
11. `document_chunks`
12. `conversations`
13. `messages`
14. `message_sources`

Create migrations in small groups and add indexes/constraints with the relevant tables. Use UUIDs generated by the application or PostgreSQL consistently.

## 8. Decisions still requiring confirmation

These do not block the logical schema, but should be confirmed before production migrations:
- Whether one user can own/manage multiple businesses (schema supports yes).
- Whether a business can have multiple opening intervals per day (MVP currently assumes one).
- Supported document formats and maximum file size.
- Whether customer chat is anonymous or requires customer accounts (MVP supports anonymous visitor sessions).
- Conversation retention period and deletion policy.
- Whether services/prices should be public by default (recommended: explicitly publish).
