# Business AI — Data Flows

**Status:** Proposed baseline for MVP
**Related:** [System overview](system-overview.md), [Database schema](../backend/database-schema.md)

This document describes the lifecycle of business data, uploaded documents, customer questions, and booking-related questions.

## 1. Business onboarding and structured data

```mermaid
sequenceDiagram
    actor Owner
    participant UI as React frontend
    participant API as Node backend
    participant DB as PostgreSQL

    Owner->>UI: Submit business profile
    UI->>API: POST /businesses
    API->>API: Authenticate and validate
    API->>DB: Create business
    API->>DB: Create owner membership
    API-->>UI: Business workspace

    Owner->>UI: Add services, hours, contacts
    UI->>API: Update business information
    API->>API: Verify owner/admin membership
    API->>DB: Save structured business records
    API-->>UI: Updated business information
```

Structured facts should remain queryable as structured data. Do not force every price, opening hour, contact detail, or service into a PDF and then rely on semantic search to recover it.

## 2. Document upload and ingestion

### Request path

1. An authenticated business member requests an upload.
2. Node verifies the member's access to the business.
3. Node validates allowed file type and size.
4. Node writes the original file to object storage using a generated storage key.
5. Node creates a `documents` record, a new `document_versions` record, and an `ingestion_jobs` record in PostgreSQL.
6. Node returns `202 Accepted` with document/version/job identifiers and a status such as `queued`.
7. A worker claims the job and asks the Python ingestion pipeline to process that exact version.
8. Python extracts text, normalizes it, creates chunks, generates embeddings, and writes vectors to Qdrant.
9. Chunk text and citation metadata are persisted in PostgreSQL. Qdrant stores vector points and filterable IDs/metadata.
10. The worker marks the version and job as `ready` only after all required writes have succeeded.
11. The dashboard polls or receives status updates.

```mermaid
sequenceDiagram
    actor Owner
    participant UI as Frontend
    participant API as Node backend
    participant S as Object storage
    participant DB as PostgreSQL
    participant W as Ingestion worker
    participant AI as Python AI service
    participant Q as Qdrant

    Owner->>UI: Upload document
    UI->>API: POST /businesses/{id}/documents
    API->>API: Authenticate, authorize, validate
    API->>S: Store original file
    API->>DB: Create document, version, job
    API-->>UI: 202 queued + IDs

    W->>DB: Claim queued job
    W->>AI: Process version (internal request)
    AI->>S: Read original file (authorized storage key)
    AI->>AI: Parse, normalize, chunk, embed
    AI->>DB: Save chunk text and metadata
    AI->>Q: Upsert vector points
    AI-->>W: Processing result
    W->>DB: Mark version/job ready
    UI->>API: GET document status
    API-->>UI: ready / failed / processing
```

### Ingestion states

Use explicit states rather than a single boolean:

- `queued`: accepted and waiting.
- `processing`: a worker has claimed the job.
- `ready`: all required indexing work succeeded.
- `failed`: processing failed; error metadata is recorded.
- `deleting`: cleanup is in progress.
- `deleted`: source/version has been removed and derived records cleaned up.

A document can have an older ready version while a newer version is processing. Search should use only the active ready version.

### Replacement/versioning

- Never overwrite the bytes or chunk rows of a version that is already indexed.
- A replacement creates a new `document_versions` row with an incremented version number.
- Keep the previous active version searchable until the new version is ready, if product policy allows.
- Once the new version is ready, atomically update the document's active version pointer.
- Then enqueue cleanup of the old version's vectors/chunks when retention policy allows.
- If the new version fails, retain the previous active version.

### Failure and retry rules

- A retry reuses the same version and deterministic chunk/vector identifiers where possible.
- A worker lease or lock prevents two workers from processing the same job simultaneously.
- Retries must be safe if the worker crashes after writing some chunks or vectors.
- Do not mark a version ready until chunk records and vector indexing are both complete.
- If cleanup partially fails, keep retrying; do not silently leave searchable stale vectors.

## 3. Customer question and RAG answer

```mermaid
sequenceDiagram
    actor Customer
    participant UI as Chat UI
    participant API as Node backend
    participant DB as PostgreSQL
    participant AI as Python AI service
    participant Q as Qdrant
    participant LLM as LLM provider

    Customer->>UI: Ask a question
    UI->>API: POST /public/businesses/{slug}/chat
    API->>DB: Resolve published business and chat settings
    API->>DB: Create/load conversation; save user message
    API->>AI: Ask question with trusted business scope
    AI->>AI: Normalize/classify query
    AI->>Q: Vector search with business/version filters
    Q-->>AI: Matching chunk IDs and scores
    AI->>DB: Load chunk text and source metadata
    AI->>DB: Load required published structured facts
    AI->>LLM: Generate answer with grounded context
    LLM-->>AI: Draft answer
    AI->>AI: Check answer status and source references
    AI-->>API: Answer + sources + status
    API->>DB: Save assistant message and citations
    API-->>UI: Return response
    UI-->>Customer: Display answer and sources
```

### Trusted scope

The browser must not be allowed to choose an arbitrary `business_id` and thereby search that tenant's knowledge.

For public chat:
- Node resolves the business from a public slug or widget token.
- Node checks that the business is active and public chat is enabled.
- Node creates a trusted internal request containing the resolved business ID and allowed knowledge scope.
- Python authenticates the calling service and applies the business filter to every vector query.

For private dashboard testing:
- Node additionally verifies that the signed-in user is a member of the business and has permission to test its knowledge.

### Retrieval result contract

The Python service should return structured data, not only a string:

```json
{
  "answer": "Our salon opens at 10:00 AM.",
  "status": "answered",
  "sources": [
    {
      "document_id": "uuid",
      "document_version_id": "uuid",
      "chunk_id": "uuid",
      "title": "Salon information",
      "page": 2
    }
  ],
  "confidence": {
    "retrieval_score": 0.82
  }
}
```

This is an illustrative contract, not a final API schema. Do not treat vector similarity as a calibrated probability. A low retrieval score should lead to clarification or an honest “I couldn't find that information” response, not a fabricated answer.

## 4. Booking-related question (MVP behavior)

The MVP provides contact/instruction information only.

Example customer message: “Can I book a haircut tomorrow at 4 PM?”

Flow:
1. The system recognizes that this is a booking-intent question.
2. It retrieves the business's configured booking instructions and relevant service information.
3. It retrieves published booking contact channels, such as booking URL, phone, WhatsApp, or email.
4. It responds with the available instructions and contact details.
5. It explicitly avoids claiming that the requested slot is available or that an appointment was booked.

Example response:
> “To book a haircut, please use our booking page at [business booking URL] or contact us at [published phone number]. I can't check live availability or confirm appointments here.”

If booking information is missing, say so and provide only other verified public contact details.

## 5. Document deletion

1. Authorized business member requests deletion.
2. Node marks the document/version as `deleting` and prevents it from being selected for new retrieval.
3. Node enqueues a cleanup job.
4. Worker deletes Qdrant points for the relevant version.
5. Worker deletes chunk records and, according to retention policy, source file/version records.
6. Worker marks deletion complete.
7. Failed cleanup is retried and visible to operators.

The system should prioritize making deleted content unavailable to new retrieval immediately, even if physical cleanup is still pending.

## 6. Conversation flow and persistence

- Node creates a conversation scoped to one business.
- Each incoming user message is stored before or as part of processing.
- The assistant response is stored with status and source references.
- The MVP may use recent conversation turns to resolve follow-up questions, but should not treat conversation history as authoritative business knowledge.
- Do not create long-term vector memory by default.
- Define retention, deletion, and access policy before storing real customer data at scale.

## 7. Observability

Use a request/correlation ID across frontend, Node, worker, Python, PostgreSQL, and Qdrant operations.

Capture:
- Upload and ingestion duration.
- Parsing/chunking/embedding failures.
- Number of chunks indexed.
- Retrieval latency and result count.
- LLM provider, model, latency, and token usage where available.
- Answer status: answered, insufficient evidence, or error.
- Source IDs used for an answer.

Avoid logging raw document contents, API keys, or unnecessary personal data.
