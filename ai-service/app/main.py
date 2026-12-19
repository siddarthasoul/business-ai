import hmac
import json
import logging
import os
from pathlib import Path
from dotenv import dotenv_values
from contextlib import asynccontextmanager

_ai_env = Path(__file__).resolve().parents[1] / ".env"
_ai_values = dotenv_values(_ai_env)

for _key in (
    "AI_SERVICE_API_KEY",
    "QDRANT_URL",
    "QDRANT_API_KEY",
    "QDRANT_COLLECTION",
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "NVIDIA_API_KEY",
    "NVIDIA_BASE_URL",
    "NVIDIA_MODEL",
    "EMBEDDING_MODEL",
    "RERANKER_MODEL",
):
    _value = _ai_values.get(_key)
    if _value:
        os.environ.setdefault(_key, _value)

from uuid import UUID

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from app.services.ingestion_pipeline import ingest_document
from app.services.retrieval_pipeline import retrieve_chunks
from app.services.generation_service import generate_answer, stream_answer
from app.services.embedding_service import embedding_service
from app.services.vector_store import vector_store
from app.services.reranker_service import reranker_service

logger = logging.getLogger(__name__)



def validate_site_context(body: dict) -> dict:
    raw = body.get("site_context", {})

    if not isinstance(raw, dict):
        raise HTTPException(
            status_code=422,
            detail="Site context must be an object",
        )

    string_limits = {
        "site_name": 100,
        "site_description": 500,
        "tagline": 200,
        "current_page": 500,
        "current_page_title": 200,
    }

    context = {}

    for field, max_length in string_limits.items():
        value = raw.get(field)

        if value is None:
            continue

        if not isinstance(value, str) or len(value) > max_length:
            raise HTTPException(
                status_code=422,
                detail=f"Invalid site context field: {field}",
            )

        context[field] = value.strip()

    count = raw.get("published_article_count")

    if count is not None:
        if isinstance(count, bool) or not isinstance(count, int) or count < 0:
            raise HTTPException(
                status_code=422,
                detail="Invalid published article count",
            )

        context["published_article_count"] = count

    return context


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Loading Sentence Transformer...")
    await run_in_threadpool(
        embedding_service.embed_documents,
        ["startup warmup"],
    )
    logger.info("Sentence Transformer loaded successfully")

    logger.info("Loading reranker...")
    await run_in_threadpool(
        reranker_service.model.predict,
        [["startup warmup", "startup warmup"]],
    )
    logger.info("Reranker loaded successfully")

    await run_in_threadpool(vector_store.ensure_collection)

    try:
        yield
    finally:
        vector_store.close()


app = FastAPI(
    title="Business AI Service",
    version="1.0.0",
    lifespan=lifespan,
)

MAX_DOCUMENT_BYTES = 10 * 1024 * 1024


@app.get("/health")
def health():
    return {
        "success": True,
        "service": "ai-service",
        "embedding_model": embedding_service.model_name,
        "embedding_model_loaded": "model" in embedding_service.__dict__,
    }


@app.post("/internal/v1/ingest")
async def ingest(
    request: Request,
    x_ai_service_key: str = Header(default=""),
    x_knowledge_space_id: str = Header(...),
    x_document_id: str = Header(...),
    x_document_version_id: str = Header(...),
    x_document_title: str = Header(...),
    x_mime_type: str = Header(...),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY", "")

    if not expected_key or not hmac.compare_digest(
        x_ai_service_key, expected_key
    ):
        raise HTTPException(status_code=401, detail="Invalid service credential")

    try:
        UUID(x_knowledge_space_id)
        UUID(x_document_id)
        UUID(x_document_version_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid document identifiers")

    content = await request.body()

    if not content:
        raise HTTPException(status_code=400, detail="Document is empty")

    if len(content) > MAX_DOCUMENT_BYTES:
        raise HTTPException(status_code=413, detail="Document exceeds 10 MB")

    try:
        result = await run_in_threadpool(
            ingest_document,
            content=content,
            mime_type=x_mime_type,
            knowledge_space_id=x_knowledge_space_id,
            document_id=x_document_id,
            document_version_id=x_document_version_id,
            document_title=x_document_title,
        )
        return {
            "success": True,
            **result,
            "embedding_model": embedding_service.model_name,
        }
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception:
        logger.exception("Document ingestion failed")
        raise HTTPException(status_code=500, detail="Document ingestion failed")




@app.post("/internal/v1/documents/delete")
async def delete_document(
    request: Request,
    x_ai_service_key: str = Header(default=""),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY", "")

    if not expected_key or not hmac.compare_digest(
        x_ai_service_key, expected_key
    ):
        raise HTTPException(status_code=401, detail="Invalid service credential")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    try:
        knowledge_space_id = str(body["knowledge_space_id"])
        document_id = str(body["document_id"])
        UUID(knowledge_space_id)
        UUID(document_id)
    except (ValueError, KeyError, TypeError):
        raise HTTPException(status_code=400, detail="Invalid document identifiers")

    try:
        remaining = await run_in_threadpool(
            vector_store.delete_document,
            knowledge_space_id=knowledge_space_id,
            document_id=document_id,
        )
        return {
            "success": True,
            "knowledge_space_id": knowledge_space_id,
            "document_id": document_id,
            "remaining_points": remaining,
        }
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        logger.exception("Document vector deletion failed")
        raise HTTPException(status_code=500, detail="Document vector deletion failed")


@app.post("/internal/v1/retrieve")
async def retrieve(
    request: Request,
    x_ai_service_key: str = Header(default=""),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY", "")

    if not expected_key or not hmac.compare_digest(
        x_ai_service_key, expected_key
    ):
        raise HTTPException(status_code=401, detail="Invalid service credential")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid request body")

    query = body.get("query")
    knowledge_space_id = body.get("knowledge_space_id")
    limit = body.get("limit", 5)
    candidate_limit = body.get("candidate_limit", 30)
    current_version_ids = body.get("current_version_ids")

    if not isinstance(query, str) or not query.strip():
        raise HTTPException(status_code=422, detail="Query is required")

    if not isinstance(knowledge_space_id, str):
        raise HTTPException(
            status_code=422,
            detail="Knowledge space ID is required",
        )

    if (
        not isinstance(current_version_ids, list)
        or any(not isinstance(item, str) for item in current_version_ids)
    ):
        raise HTTPException(
            status_code=422,
            detail="Current version IDs must be a list of strings",
        )

    if isinstance(limit, bool) or not isinstance(limit, int):
        raise HTTPException(status_code=422, detail="Limit must be an integer")

    if isinstance(candidate_limit, bool) or not isinstance(candidate_limit, int):
        raise HTTPException(
            status_code=422,
            detail="Candidate limit must be an integer",
        )

    try:
        result = await run_in_threadpool(
            retrieve_chunks,
            query=query,
            knowledge_space_id=knowledge_space_id,
            limit=limit,
            candidate_limit=candidate_limit,
            current_version_ids=current_version_ids,
        )
        return {"success": True, **result}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception:
        raise HTTPException(status_code=500, detail="Document retrieval failed")


@app.post("/internal/v1/answer")
async def answer(
    request: Request,
    x_ai_service_key: str = Header(default=""),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY", "")

    if not expected_key or not hmac.compare_digest(
        x_ai_service_key, expected_key
    ):
        raise HTTPException(status_code=401, detail="Invalid service credential")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid request body")

    site_context = validate_site_context(body)

    query = body.get("query")
    knowledge_space_id = body.get("knowledge_space_id")
    current_version_ids = body.get("current_version_ids")
    limit = body.get("limit", 5)
    candidate_limit = body.get("candidate_limit", 30)

    if not isinstance(query, str) or not query.strip():
        raise HTTPException(status_code=422, detail="Query is required")

    if not isinstance(knowledge_space_id, str):
        raise HTTPException(status_code=422, detail="Knowledge space ID is required")

    if (
        not isinstance(current_version_ids, list)
        or any(not isinstance(item, str) for item in current_version_ids)
    ):
        raise HTTPException(status_code=422, detail="Current version IDs must be a list of strings")

    if isinstance(limit, bool) or not isinstance(limit, int):
        raise HTTPException(status_code=422, detail="Limit must be an integer")

    if isinstance(candidate_limit, bool) or not isinstance(candidate_limit, int):
        raise HTTPException(status_code=422, detail="Candidate limit must be an integer")

    try:
        retrieval = await run_in_threadpool(
            retrieve_chunks,
            query=query,
            knowledge_space_id=knowledge_space_id,
            limit=limit,
            candidate_limit=candidate_limit,
            current_version_ids=current_version_ids,
        )

        generation = await run_in_threadpool(
            generate_answer,
            query=query,
            chunks=retrieval["results"],
            site_context=site_context,
        )

        return {
            "success": True,
            **retrieval,
            **generation,
        }

    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except RuntimeError:
        logger.exception("All answer generation providers failed")
        raise HTTPException(status_code=503, detail="Answer generation unavailable")
    except Exception:
        logger.exception("Answer generation failed")
        raise HTTPException(status_code=500, detail="Answer generation failed")




@app.post("/internal/v1/answer/stream")
async def answer_stream(
    request: Request,
    x_ai_service_key: str = Header(default=""),
):
    expected_key = os.getenv("AI_SERVICE_API_KEY", "")

    if not expected_key or not hmac.compare_digest(
        x_ai_service_key, expected_key
    ):
        raise HTTPException(status_code=401, detail="Invalid service credential")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid request body")

    site_context = validate_site_context(body)
    query = body.get("query")
    knowledge_space_id = body.get("knowledge_space_id")
    current_version_ids = body.get("current_version_ids")
    limit = body.get("limit", 5)
    candidate_limit = body.get("candidate_limit", 30)

    if not isinstance(query, str) or not query.strip() or len(query) > 2000:
        raise HTTPException(
            status_code=422,
            detail="Query must contain 1–2000 characters",
        )

    if not isinstance(knowledge_space_id, str):
        raise HTTPException(
            status_code=422,
            detail="Knowledge space ID is required",
        )

    if (
        not isinstance(current_version_ids, list)
        or any(not isinstance(item, str) for item in current_version_ids)
    ):
        raise HTTPException(
            status_code=422,
            detail="Current version IDs must be a list of strings",
        )

    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 20:
        raise HTTPException(
            status_code=422,
            detail="Limit must be between 1 and 20",
        )

    if (
        isinstance(candidate_limit, bool)
        or not isinstance(candidate_limit, int)
        or not limit <= candidate_limit <= 50
    ):
        raise HTTPException(
            status_code=422,
            detail="Candidate limit must be between limit and 50",
        )

    try:
        retrieval = await run_in_threadpool(
            retrieve_chunks,
            query=query,
            knowledge_space_id=knowledge_space_id,
            limit=limit,
            candidate_limit=candidate_limit,
            current_version_ids=current_version_ids,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception:
        logger.exception("Streaming answer retrieval failed")
        raise HTTPException(
            status_code=500,
            detail="Answer retrieval failed",
        )

    if not isinstance(retrieval, dict) or not isinstance(
        retrieval.get("results"), list
    ):
        raise HTTPException(
            status_code=500,
            detail="Invalid retrieval result",
        )

    async def event_stream():
        answer_events = stream_answer(
            query=query,
            chunks=retrieval["results"],
            site_context=site_context,
        )

        try:
            sources_event = {
                "type": "sources",
                "success": True,
                **retrieval,
            }

            yield (
                "event: sources\n"
                f"data: {json.dumps(sources_event, ensure_ascii=False)}\n\n"
            )

            async for event in answer_events:
                event_type = event.get("type", "message")

                yield (
                    f"event: {event_type}\n"
                    f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
                )

        except RuntimeError:
            logger.exception("Streaming answer generation failed")
            error = {
                "type": "error",
                "message": "Answer generation failed",
            }
            yield f"event: error\ndata: {json.dumps(error)}\n\n"

        except Exception:
            logger.exception("Unexpected streaming answer failure")
            error = {
                "type": "error",
                "message": "Answer stream interrupted",
            }
            yield f"event: error\ndata: {json.dumps(error)}\n\n"

        finally:
            await answer_events.aclose()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )
