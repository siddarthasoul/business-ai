# Business AI

A personal AI-powered Retrieval-Augmented Generation (RAG) system for answering questions about a portfolio website and Inkline publishing platform.

The system combines a TypeScript backend, Python AI service, asynchronous workers, PostgreSQL, Redis and Qdrant to provide document ingestion, semantic retrieval and AI-generated responses grounded in stored knowledge.

> **Project status:** Docker deployment is being prepared. Production readiness is not yet verified.

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Technology Stack](#technology-stack)
4. [System Components](#system-components)
5. [Core Workflows](#core-workflows)
6. [Repository Structure](#repository-structure)
7. [External Services](#external-services)
8. [Environment Configuration](#environment-configuration)
9. [Running with Docker](#running-with-docker)
10. [Development and Testing](#development-and-testing)
11. [Storage and Persistence](#storage-and-persistence)
12. [Security](#security)
13. [Operational Commands](#operational-commands)
14. [Production Readiness](#production-readiness)
15. [Future Improvements](#future-improvements)

---

## Overview

Business AI is designed to support two knowledge domains:

### Portfolio

The system can answer questions grounded in information about:

- Professional background
- Technical skills
- Projects and experience
- Engineering knowledge
- Portfolio and contact information

### Inkline

The system can answer questions grounded in:

- Published articles
- Technical explanations
- Ideas and research
- Stored publishing content

The goal is to provide accurate, context-aware answers using retrieved knowledge rather than relying entirely on a language model's general knowledge.

---

## Architecture

The application separates HTTP request handling, AI processing and asynchronous background work.

```mermaid
flowchart TB
    U[Website / Client] --> API[Backend API]
    API --> DB[(PostgreSQL)]
    API --> R[(Redis)]
    API --> S[Supabase Storage]
    API --> AI[AI Service]

    R --> IW[Ingestion Worker]
    DB --> OW[Outbox Dispatcher]

    IW --> AI
    AI --> Q[(Qdrant)]
    AI --> LLM[Gemini / NVIDIA]

    AI --> Q
    OW --> DB
```

### Runtime services

| Service | Responsibility |
|---|---|
| Backend API | HTTP APIs, authentication, document operations and service coordination |
| AI Service | Document processing, embeddings, retrieval, reranking and generation |
| Ingestion Worker | Executes asynchronous document ingestion jobs |
| Outbox Dispatcher | Dispatches pending outbox events |

### Infrastructure dependencies

| Dependency | Purpose |
|---|---|
| PostgreSQL | Application data, documents, jobs and related records |
| Redis | Queue and worker coordination |
| Qdrant | Vector storage and semantic search |
| Supabase Storage | Document file storage |
| Gemini / NVIDIA | Language-model generation providers |

---

## Technology Stack

### Backend

- Node.js
- TypeScript
- Express 5
- PostgreSQL
- Redis
- BullMQ
- Zod
- Supabase integration

### AI Service

- Python 3.11
- FastAPI
- Uvicorn
- Sentence Transformers
- Qdrant Client
- PyPDF
- python-docx
- tiktoken
- NumPy
- HTTPX

### Infrastructure

- Docker
- Docker Compose
- PostgreSQL
- Redis
- Qdrant
- Supabase

---

## System Components

### 1. Backend API

The backend is responsible for application-level operations.

Responsibilities include:

- Handling incoming HTTP requests
- Authentication and service authorization
- Document management
- Database operations
- Queue coordination
- Communication with the AI service
- Streaming AI responses to clients
- Health and readiness checks

The backend follows a layered structure:

```text
Routes
  |
  v
Controllers / Request Handling
  |
  v
Services
  |
  v
Repositories / Integrations
  |
  v
Database and External Services
```

### 2. AI Service

The AI service is responsible for knowledge processing and generation.

Its main capabilities include:

- Document parsing
- Text extraction
- Text chunking
- Embedding generation
- Vector storage
- Semantic retrieval
- Reranking
- Context construction
- LLM generation
- Streaming responses

### 3. Ingestion Worker

The ingestion worker processes background document jobs.

It helps keep potentially expensive document-processing operations outside the API request lifecycle.

### 4. Outbox Dispatcher

The outbox dispatcher processes pending outbox events and supports reliable asynchronous event delivery.

---

## Core Workflows

### Document ingestion

```mermaid
flowchart TD
    A[Document submitted] --> B[Backend API]
    B --> C[Store document metadata]
    C --> D[Create ingestion job]
    D --> E[Redis Queue]
    E --> F[Ingestion Worker]
    F --> G[AI Service]
    G --> H[Parse document]
    H --> I[Split into chunks]
    I --> J[Generate embeddings]
    J --> K[Store vectors in Qdrant]
    K --> L[Update ingestion status]
```

The ingestion pipeline separates document submission from document processing.

### Question answering

```mermaid
flowchart TD
    A[User question] --> B[Backend API]
    B --> C[AI Service]
    C --> D[Generate query embedding]
    D --> E[Retrieve relevant vectors]
    E --> F[Optional reranking]
    F --> G[Build context]
    G --> H[LLM generation]
    H --> I[Stream answer]
    I --> J[Backend API]
    J --> K[Client]
```

The AI service uses retrieved knowledge as context for answer generation.

### Service communication

- Client communicates with the backend API.
- Backend communicates with the AI service over HTTP.
- Backend and workers communicate with PostgreSQL and Redis.
- AI service communicates with Qdrant and configured AI providers.
- Docker Compose provides internal service networking.

---

## Repository Structure

```text
business-ai/
│
├── ai-service/
│   ├── app/
│   │   ├── main.py
│   │   └── services/
│   │       ├── document_parser.py
│   │       ├── embedding_service.py
│   │       ├── generation_service.py
│   │       ├── ingestion_pipeline.py
│   │       ├── reranker_service.py
│   │       ├── retrieval_pipeline.py
│   │       ├── text_chunker.py
│   │       └── vector_store.py
│   ├── requirements.txt
│   ├── requirements-dev.txt
│   └── tests/
│
├── backend/
│   ├── migrations/
│   ├── src/
│   │   ├── config/
│   │   ├── db/
│   │   ├── integrations/
│   │   ├── middleware/
│   │   ├── modules/
│   │   ├── queues/
│   │   ├── storage/
│   │   ├── utils/
│   │   ├── workers/
│   │   ├── app.ts
│   │   └── server.ts
│   ├── tests/
│   ├── package.json
│   └── tsconfig.json
│
├── docs/
│   ├── ai-service/
│   ├── architecture/
│   ├── backend/
│   ├── decisions/
│   ├── infrastructure/
│   └── operations/
│
├── infrastructure/
│   ├── docker/
│   │   ├── backend.Dockerfile
│   │   └── ai-service.Dockerfile
│   └── compose.yaml
│
├── knowledge/
│   └── portfolio.md
│
├── scripts/
├── personal-rag-startup-commands.md
└── README.md
```

---

## External Services

The current deployment design uses managed infrastructure rather than automatically starting database and vector-database containers.

| Service | Expected configuration |
|---|---|
| PostgreSQL | Managed PostgreSQL connection |
| Redis | Managed Redis connection |
| Qdrant | Qdrant endpoint and credentials |
| Supabase | Project URL, service role key and storage bucket |
| Gemini | API key and model configuration |
| NVIDIA | API key and provider configuration |

These services must be accessible from the Docker containers.

---

## Environment Configuration

The project uses separate environment configuration for the backend and AI service.

### Backend

Configuration file:

`backend/.env`

Important configuration categories:

- Application environment and port
- Database connection
- Redis connection
- Supabase credentials and storage
- AI service URL and authentication
- CORS configuration
- AI provider and vector database settings where required

### AI Service

Configuration file:

`ai-service/.env`

Important configuration categories:

- AI service authentication
- Qdrant URL and API key
- Qdrant collection
- Gemini configuration
- NVIDIA configuration
- Embedding model
- Reranker model

### Docker networking

When running outside Docker, the backend can use:

`AI_SERVICE_URL=http://127.0.0.1:8001`

Inside Docker Compose, the backend must use the AI service's Compose DNS name:

`AI_SERVICE_URL=http://ai-service:8001`

Do not copy real credentials into Dockerfiles, source code or this README.

---

## Running with Docker

### Requirements

- Docker Engine
- Docker Compose v2
- Configured backend environment
- Configured AI service environment
- Reachable external infrastructure services

### Build and start

From the project root:

```bash
docker compose -f infrastructure/compose.yaml up --build -d
```

### Check services

```bash
docker compose -f infrastructure/compose.yaml ps
```

### Follow logs

```bash
docker compose -f infrastructure/compose.yaml logs -f
```

### Stop services

```bash
docker compose -f infrastructure/compose.yaml down
```

The Compose configuration is still being validated. These commands describe the intended deployment workflow, not a verified production deployment.

---

## Development and Testing

### Backend

Install dependencies:

```bash
cd backend
npm ci
```

Run development server:

```bash
npm run dev
```

Build:

```bash
npm run build
```

Type checking:

```bash
npm run typecheck
```

Run tests:

```bash
npm test
```

### AI Service

Create and activate a Python virtual environment:

```bash
cd ai-service
python3 -m venv .venv
source .venv/bin/activate
```

Install dependencies:

```bash
pip install -r requirements.txt
pip install -r requirements-dev.txt
```

Run the service:

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8001
```

Run tests:

```bash
pytest
```

---

## Storage and Persistence

The system uses multiple storage layers:

- PostgreSQL stores application records and job-related data.
- Redis supports queue coordination.
- Qdrant stores vector representations.
- Supabase Storage stores documents when configured.
- Local document storage is available through the backend storage implementation.

Docker uses a named volume for the backend document-storage directory.

Container replacement or recreation must not result in accidental loss of persistent data.

Backups and restore procedures must be verified before production deployment.

---

## Security

The deployment should follow these principles:

- Run containers as non-root users.
- Never bake environment files into images.
- Keep secrets out of Git.
- Keep AI service access restricted to internal networking.
- Expose only the required public application entry point.
- Use authenticated service-to-service communication.
- Validate external input.
- Use HTTPS through an appropriate reverse proxy or hosting platform.
- Apply least-privilege access to databases and storage.
- Rotate credentials if they are exposed.
- Monitor logs without recording API keys or sensitive document contents.

---

## Operational Commands

Run these commands from the project root.

| Task | Command |
|---|---|
| Start services | `docker compose -f infrastructure/compose.yaml up -d` |
| Rebuild and start | `docker compose -f infrastructure/compose.yaml up --build -d` |
| Check status | `docker compose -f infrastructure/compose.yaml ps` |
| View all logs | `docker compose -f infrastructure/compose.yaml logs -f` |
| Backend logs | `docker compose -f infrastructure/compose.yaml logs -f backend` |
| AI logs | `docker compose -f infrastructure/compose.yaml logs -f ai-service` |
| Ingestion logs | `docker compose -f infrastructure/compose.yaml logs -f ingestion-worker` |
| Outbox logs | `docker compose -f infrastructure/compose.yaml logs -f outbox-worker` |
| Stop services | `docker compose -f infrastructure/compose.yaml down` |

---

## Production Readiness

A successful image build alone does not establish production readiness.

The following areas must be validated:

- [ ] Docker Compose configuration passes validation.
- [ ] All four images build successfully.
- [ ] All four containers start successfully.
- [ ] Backend health and readiness checks work.
- [ ] AI service health check works.
- [ ] PostgreSQL connectivity works from backend and workers.
- [ ] Redis connectivity and queue processing work.
- [ ] Backend can authenticate with the AI service.
- [ ] Document ingestion completes successfully.
- [ ] Retrieval returns relevant document context.
- [ ] AI answer streaming works.
- [ ] Persistent document storage survives container recreation.
- [ ] Graceful shutdown works for all services.
- [ ] Restart and recovery behavior is tested.
- [ ] Secrets are separated and protected.
- [ ] Database migrations and rollback strategy are verified.
- [ ] Logging, monitoring and backup procedures are established.
- [ ] Public access is protected by HTTPS and appropriate network controls.

**Current status:** These checks are pending deployment and integration testing.

---

## Future Improvements

Potential improvements include:

- Automated deployment pipeline
- Automated database migration workflow
- Structured logging and monitoring
- Better operational dashboards
- Backup and restore automation
- Rate limiting and abuse protection
- Improved ingestion retry and recovery policies
- Retrieval evaluation and answer-quality testing
- Automated integration tests across all services

---

## Project Goal

Build a reliable, maintainable and secure personal RAG system that can retrieve knowledge from portfolio and Inkline content and generate useful answers grounded in that information.
