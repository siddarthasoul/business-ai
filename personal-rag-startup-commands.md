# Personal RAG Development — Startup Commands

Use separate terminal tabs/windows. These commands start the personal Portfolio + Inkline RAG stack.

## 0. Start infrastructure

```bash
sudo systemctl start postgresql
sudo systemctl start redis-server
docker start business-ai-qdrant
```

Check Qdrant:

```bash
curl -fsS http://localhost:6333/healthz
```

Expected: `healthz check passed`

If `docker start` says the container does not exist, stop and check the container name with:

```bash
docker ps -a
```

Do not create a second Qdrant container without checking the existing volume first.

## 1. Terminal — Python AI service (port 8001)

This safely reads only the required AI-service settings from `../backend/.env`. It does not print secret values.

```bash
cd ~/Desktop/business-ai/ai-service

.venv/bin/python - <<'PY'
import os
from pathlib import Path
from dotenv import dotenv_values
import uvicorn

env_file = Path("../backend/.env")
values = dotenv_values(env_file)

required = (
    "AI_SERVICE_API_KEY",
    "GEMINI_API_KEY",
    "NVIDIA_API_KEY",
)

missing = [key for key in required if not values.get(key)]
if missing:
    raise SystemExit("Missing required settings in Business AI backend .env: " + ", ".join(missing))

# Load only settings needed by the AI service; never print their values.
allowed = (
    "AI_SERVICE_API_KEY",
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "NVIDIA_API_KEY",
    "NVIDIA_MODEL",
    "QDRANT_URL",
    "QDRANT_COLLECTION",
    "QDRANT_API_KEY",
)

for key in allowed:
    value = values.get(key)
    if value is not None:
        os.environ[key] = value

uvicorn.run("app.main:app", host="127.0.0.1", port=8001)
PY
```

Leave this terminal running.

Health check from another terminal:

```bash
curl -fsS http://127.0.0.1:8001/health
```

## 2. Terminal — Business AI backend API (port 8002)

```bash
cd ~/Desktop/business-ai/backend
npm run dev
```

Leave this terminal running.

## 3. Terminal — Business AI outbox dispatcher

```bash
cd ~/Desktop/business-ai/backend
npm run worker:outbox
```

Leave this terminal running.

## 4. Terminal — Business AI ingestion worker

```bash
cd ~/Desktop/business-ai/backend
npm run worker:ingestion
```

Leave this terminal running.

## 5. Terminal — Inkline backend API (port 8000)

```bash
cd ~/Desktop/artical/backend
npm run dev
```

Leave this terminal running.

## 6. Quick service checks

Run these in an extra terminal:

```bash
curl -fsS http://127.0.0.1:8001/health
curl -i http://127.0.0.1:8002/health
```

The Business AI API health route may differ in this project; if `/health` returns 404, inspect its configured health route rather than assuming the API is down.

## Startup order

1. PostgreSQL, Redis, Qdrant
2. Python AI service
3. Business AI API
4. Business AI outbox dispatcher
5. Business AI ingestion worker
6. Inkline backend

## Important safety notes

- Never run `source .env` or `source backend/.env`.
- Never print or paste API keys, tokens, passwords, or full environment files.
- The Python launcher above reads selected values without displaying them.
- Keep each long-running process in its own terminal.
- Stop a process with `Ctrl+C`.
- Do not start duplicate Qdrant containers or delete Docker volumes.
- Do not start the frontend unless you are actively working on it.

## Current next task

After all services are running, verify the AI service health endpoint, then re-ingest the existing failed Portfolio document. Verify that the ingestion job completes and that `document_chunks` contains rows for the current Portfolio document version. Also verify retrieval returns the Portfolio content.
