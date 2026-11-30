import secrets
import time
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException

from config import logger, supabase
from schemas import RequestCreatePayload, RequestPatchPayload, RequestRecord, to_api_request, to_db_request
from security import verify_bearer_token

router = APIRouter(
    prefix="/api/requests",
    tags=["Requests (CRUD)"],
    dependencies=[Depends(verify_bearer_token)],
)


@router.get("", response_model=List[RequestRecord], summary="GET all document requests")
def list_requests(status_filter: Optional[str] = None, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Retrieve all document requests, optionally filtered by status."""
    logger.info(f"[EXTERNAL:SUPABASE] GET requests by sub={claims['sub']} filter={status_filter}")
    query = supabase.table("requests").select("*")
    if status_filter:
        query = query.eq("status", status_filter)
    return [to_api_request(r) for r in query.execute().data]


@router.get("/{request_id}", response_model=RequestRecord, summary="GET a document request by ID")
def get_request(request_id: str, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Retrieve a single document request by its tracking ID."""
    logger.info(f"[EXTERNAL:SUPABASE] GET request id={request_id} by sub={claims['sub']}")
    row = next(iter(supabase.table("requests").select("*").eq("id", request_id).execute().data), None)
    if not row:
        raise HTTPException(status_code=404, detail=f"Request '{request_id}' not found.")
    return to_api_request(row)


@router.post("", response_model=RequestRecord, status_code=201, summary="POST a new document request")
def create_request(payload: RequestCreatePayload, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Create a new document request record in Supabase."""
    req_id = payload.id or f"DT-{time.strftime('%Y')}-{secrets.token_hex(3).upper()}"
    history = payload.history or [{"status": payload.status, "at": int(time.time() * 1000)}]
    db_row = to_db_request({**payload.model_dump(), "id": req_id, "history": history})

    logger.info(f"[EXTERNAL:SUPABASE] POST request id={req_id} by sub={claims['sub']}")
    try:
        res = supabase.table("requests").insert(db_row).execute()
    except Exception as exc:
        logger.error(f"[EXTERNAL:SUPABASE] Insert failed id={req_id}: {exc}")
        raise HTTPException(status_code=400, detail=f"Could not create request: {exc}")

    created = next(iter(res.data), None)
    if not created:
        raise HTTPException(status_code=400, detail="Request was not saved.")
    return to_api_request(created)


@router.patch("/{request_id}", response_model=RequestRecord, summary="PATCH a document request")
def update_request(
    request_id: str, payload: RequestPatchPayload, claims: Dict[str, Any] = Depends(verify_bearer_token)
):
    """Partially update an existing document request (e.g., status, pickup schedule, or denial reason)."""
    existing = next(iter(supabase.table("requests").select("*").eq("id", request_id).execute().data), None)
    if not existing:
        raise HTTPException(status_code=404, detail=f"Request '{request_id}' not found.")

    updates: Dict[str, Any] = {}
    if payload.purpose is not None:
        updates["purpose"] = payload.purpose
    if payload.copies is not None:
        updates["copies"] = payload.copies
    if payload.denyReason is not None:
        updates["deny_reason"] = payload.denyReason
    if payload.pickup is not None:
        updates["pickup"] = payload.pickup
    if payload.files is not None:
        updates["files"] = payload.files
    if payload.status is not None and payload.status != existing["status"]:
        updates["status"] = payload.status
        updates["history"] = list(existing.get("history") or []) + [
            {"status": payload.status, "at": int(time.time() * 1000)}
        ]

    if not updates:
        return to_api_request(existing)

    logger.info(f"[EXTERNAL:SUPABASE] PATCH request id={request_id} by sub={claims['sub']} fields={list(updates.keys())}")
    res = supabase.table("requests").update(updates).eq("id", request_id).execute()
    return to_api_request(next(iter(res.data), existing))


@router.delete("/{request_id}", summary="DELETE a document request")
def delete_request(request_id: str, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Delete a document request from Supabase by ID."""
    logger.info(f"[EXTERNAL:SUPABASE] DELETE request id={request_id} by sub={claims['sub']}")
    if not supabase.table("requests").select("id").eq("id", request_id).execute().data:
        raise HTTPException(status_code=404, detail=f"Request '{request_id}' not found.")
    supabase.table("requests").delete().eq("id", request_id).execute()
    return {"deleted": True, "id": request_id}
