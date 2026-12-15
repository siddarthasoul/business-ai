# Business AI — System Overview

**Status:** Proposed baseline for MVP
**Scope:** Business knowledge and RAG platform only. Automated booking and autonomous agent workflows are out of scope.

## 1. Product goal

Business AI lets a business owner create a business workspace, maintain structured business information, upload knowledge documents, and make that information available through a customer-facing chat experience.

The MVP must:
- Keep each business's data isolated from every other business.
- Store authoritative business facts in PostgreSQL.
- Ingest documents and index their chunks for semantic retrieval.
- Answer customer questions using relevant business-specific context.
- Return source references for document-grounded answers.
- When a customer asks about booking, provide the business's configured booking instructions and contact channels. It must not check live availability, create, change, or confirm an appointment.

## 2. Explicit scope boundaries

### Included in MVP
- User authentication and business membership.
- Business profile, services, opening hours, contact details, and booking instructions.
- Document upload, versioning, ingestion status, and deletion.
- Text extraction, chunking, embedding, vector indexing, retrieval, and grounded answer generation.
- Customer conversations and message history.
- Basic feedback/evaluation and operational status.

### Not included in MVP
- Booking calendar or live availability.
- Creating/cancelling/rescheduling appointments.
- WhatsApp/Instagram/email integrations.
- Autonomous agent loops or tool execution.
- MCP server.
- Payments, subscriptions, and billing.
- Complex workflow automation.

A later agent may call the RAG service and separate business-operation tools. The RAG system must not pretend that an operation has happened.

## 3. Architecture style

Start with a **modular monolith for the product backend** and a **separate Python AI service**.

This is a deliberate separation by responsibility, not a collection of many small microservices.

### Components

| Component | Technology | Responsibility |
|---|---|---|
| Web frontend | React + TypeScript | Business dashboard and customer chat UI |
| Product backend | Node.js + TypeScript + Express | Authentication, authorization, business data, document lifecycle, conversations, public APIs |
| AI service | Python + FastAPI | Parsing, chunking, embedding, retrieval, prompt construction, LLM generation |
| Primary database | PostgreSQL | Source of truth for users, businesses, structured facts, document metadata, conversations, chunk text and jobs |
| Vector database | Qdrant | Embedding vectors and filterable vector-point payload |
| Queue/cache | Redis | Background job queue and short-lived cache; not the source of truth |
| Object storage | Local storage in development; S3-compatible storage later | Original uploaded files |

The backend and AI service are independently testable and communicate over private, versioned HTTP APIs. Do not expose the AI service directly to public clients.

## 4. Responsibility and ownership

### Node.js product backend owns
- Users, sessions, and business memberships.
- Authorization and tenant access decisions.
- Business profile, services, hours, contacts, and booking instructions.
- Document records, versions, upload authorization, and storage references.
- Conversation and message records.
- Public API contracts and customer-facing response shape.
- Creating and tracking ingestion jobs.
- Calling the internal AI service.

### Python AI service owns
- File parsing and text normalization.
- Chunking strategy.
- Embedding provider abstraction.
- Qdrant indexing and retrieval.
- Retrieval filtering and ranking.
- LLM provider abstraction and grounded response generation.
- AI-specific evaluation logic.

The AI service does not become the owner of business accounts or permissions. It receives a trusted, server-to-server request from the Node backend and still applies mandatory business/document filters.

### Data ownership rule

PostgreSQL is the authoritative source for business facts and application records. Qdrant is a derived search index that can be rebuilt from PostgreSQL chunk records and original documents. Redis is disposable. Original files live in object storage.

## 5. High-level component diagram

```mermaid
flowchart TD
    Owner[Business owner] --> Web[React dashboard]
    Customer[Customer] --> Chat[Customer chat UI]
    Web --> API[Node.js product API]
    Chat --> API

    API --> PG[(PostgreSQL)]
    API --> Storage[(Object storage)]
    API --> Queue[(Redis queue)]
    API --> AI[Python FastAPI AI service]

    Queue --> Worker[Python ingestion worker]
    Worker --> Storage
    Worker --> PG
    Worker --> Q[(Qdrant)]

    AI --> PG
    AI --> Q
    AI --> LLM[LLM provider]
    AI --> Emb[Embedding provider]
```

For the first implementation, the Python API and ingestion worker may run in the same deployable Python service/process group, but ingestion should execute asynchronously through a worker rather than blocking an upload request.

## 6. Main product modules

### Frontend
- Authentication pages.
- Business workspace and profile.
- Services, opening hours, contacts, and booking instructions.
- Document library and ingestion status.
- Knowledge test/chat playground for the business owner.
- Customer-facing chat widget/page.
- Conversation history and basic analytics.

### Node backend
- `auth`: login, logout, session/refresh handling.
- `users`: user profile.
- `businesses`: workspace and membership.
- `business-profile`: business details, hours, services, contact and booking information.
- `documents`: upload, list, version, delete, status.
- `conversations`: customer sessions and messages.
- `integrations/ai-service`: typed internal client for Python endpoints.

### Python AI service
- `api`: internal endpoints and request/response schemas.
- `parsing`: file-type-specific extraction.
- `chunking`: deterministic chunk creation and metadata.
- `embeddings`: embedding interface and implementations.
- `ingestion`: indexing orchestration and cleanup.
- `retrieval`: tenant-scoped vector search and ranking.
- `generation`: prompt/context assembly and answer generation.
- `providers`: LLM and embedding provider adapters.
- `evaluation`: retrieval and answer-quality test utilities.

## 7. Core request paths

### Business onboarding
1. Owner signs up through the frontend.
2. Node creates the user and business workspace.
3. Node creates the initial business membership as owner.
4. Owner adds structured business facts and booking/contact information.
5. Owner uploads documents.
6. Node stores the file and creates document/version/job records.
7. Python worker parses, chunks, embeds, and indexes the content.
8. Node exposes ingestion status to the dashboard.

### Customer question
1. Customer opens a business-specific chat.
2. Node resolves the public business slug and verifies that customer chat is enabled.
3. Node creates or resumes a conversation and stores the customer message.
4. Node obtains the authorized business context and calls the internal AI service.
5. Python searches structured context and relevant document chunks using the business scope.
6. Python generates an answer grounded in retrieved context, with source references and an answer status.
7. Node stores the assistant message and returns the response to the frontend.

### Booking-related question
1. RAG detects or classifies the question as a booking/contact request.
2. The response uses the business's stored booking instructions, booking URL, and contact channels.
3. It clearly tells the customer how to contact the business or use its external booking method.
4. No live slot check or booking mutation occurs in this MVP.

## 8. Security principles

- Every business-owned database row carries `business_id` directly or is reachable only through a business-owned parent.
- Node verifies user membership and role before private workspace operations.
- Public chat is scoped by a public business slug and must only expose information the business has chosen to publish.
- Internal AI endpoints require service authentication; never trust a client-supplied `business_id` by itself.
- Every Qdrant query includes a mandatory `business_id` filter and only searches active, indexable document versions.
- Document downloads use authorized backend routes or short-lived signed URLs.
- Validate file type, size, and content; do not trust filename extensions.
- Secrets are supplied through environment variables and are never committed.
- Log request IDs and operational metadata, but avoid logging full private documents or sensitive customer messages by default.

## 9. Reliability and consistency

- Ingestion is asynchronous. Upload success means the file was accepted, not that it is searchable.
- Document versions are immutable after processing starts. A replacement creates a new version.
- A version becomes searchable only after indexing succeeds.
- Failed ingestion is visible and retryable.
- Deletion removes the version's vectors and chunk records; cleanup must be retryable.
- Use idempotency keys or deterministic identifiers to prevent duplicate ingestion effects.
- Qdrant is rebuildable; PostgreSQL and object storage are the durable records.

## 10. Key decisions and open items

### Decisions for MVP
- One Node.js product backend and one Python AI service.
- PostgreSQL is the source of truth; Qdrant is a derived vector index.
- Store chunk text and citation metadata in PostgreSQL; store vectors and filter payload in Qdrant.
- Use a shared Qdrant collection per embedding model/version, with mandatory tenant filters, unless measured scale or isolation needs justify another collection strategy.
- Use local embeddings initially behind a provider interface.
- Use an LLM provider interface so local and hosted models can be swapped.
- No autonomous agent or booking execution in MVP.

### To decide before production
- Exact embedding model and vector dimension.
- Supported upload types and file-size limits.
- Authentication/session strategy.
- Public chat abuse protection and rate limits.
- Production object storage and deployment platform.
- Retention and privacy policy for conversation data.
