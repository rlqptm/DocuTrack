import secrets
import time
from uuid import uuid4
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status

from config import logger, supabase
from schemas import RequestCreatePayload, RequestPatchPayload, RequestRecord, to_api_request
from security import verify_bearer_token
from request_rules import CANCELLABLE, file_paths, student_new_request, student_changes, save_student_changes

router = APIRouter(prefix="/api/requests", tags=["Requests (CRUD)"])


def _same_student_submission(existing, payload, user_id):
    """A retry may return an existing own request, but must never change it."""
    files = existing.get("files") or {}
    return (
        str(existing.get("uid")) == user_id
        and existing.get("doc_id") == payload.docId
        and existing.get("purpose") == payload.purpose.strip()
        and existing.get("copies") == payload.copies
        and set(files) == set(payload.files)
        and all(file_paths(files[qid]) == file_paths(payload.files[qid]) for qid in files)
    )


def _require_admin(claims: Dict[str, Any]):
    if claims.get("role") != "admin":
        logger.warning(f"403 Forbidden: Non-admin user sub={claims.get('sub')} attempted admin-only action")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Registrar (admin) privileges required for this action.",
        )


@router.get("", response_model=List[RequestRecord], summary="GET requests (filtered by role)")
def list_requests(status_filter: Optional[str] = None, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Admins see all requests; students only see their own requests."""
    query = supabase.table("requests").select("*")
    if claims.get("role") != "admin":
        query = query.eq("uid", claims["sub"])
    if status_filter:
        query = query.eq("status", status_filter)
    logger.info(f"[EXTERNAL:SUPABASE] GET requests role={claims.get('role')} sub={claims['sub']}")
    return [to_api_request(r) for r in query.execute().data]


@router.get("/{request_id}", response_model=RequestRecord, summary="GET a request by ID (owner or admin)")
def get_request(request_id: str, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Retrieve a single request if the caller is the owner or an admin."""
    row = next(iter(supabase.table("requests").select("*").eq("id", request_id).execute().data), None)
    if not row:
        raise HTTPException(status_code=404, detail=f"Request '{request_id}' not found.")
    if claims.get("role") != "admin" and row["uid"] != claims["sub"]:
        logger.warning(f"403 Forbidden: User sub={claims['sub']} tried to read request id={request_id}")
        raise HTTPException(status_code=403, detail="You do not have permission to view this request.")
    return to_api_request(row)


@router.post("", response_model=RequestRecord, status_code=201, summary="POST a new document request")
def create_request(payload: RequestCreatePayload, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Create a new request. Students may only create requests under their own user ID."""
    if claims.get("role") != "admin" and payload.uid != claims["sub"]:
        logger.warning(f"403 Forbidden: Student sub={claims['sub']} tried to create request for uid={payload.uid}")
        raise HTTPException(status_code=403, detail="You can only submit requests for your own account.")

    req_id = payload.id or f"DT-{time.strftime('%Y')}-{secrets.token_hex(3).upper()}"
    is_student = claims.get("role") != "admin"
    existing = next(iter(supabase.table("requests").select("*").eq("id", req_id).execute().data), None)
    if existing:
        if is_student and _same_student_submission(existing, payload, str(claims["sub"])):
            return to_api_request(existing)
        raise HTTPException(status_code=409, detail="This request reference already exists. Reload before submitting again.")
    initial_status = "Submitted" if claims.get("role") != "admin" else (payload.status or "Submitted")
    history = [{"status": initial_status, "at": int(time.time() * 1000)}]
    db_row = {
        "id": req_id,
        "uid": payload.uid,
        "student_name": payload.studentName,
        "student_no": payload.studentNo,
        "doc_id": payload.docId,
        "type": payload.type,
        "purpose": payload.purpose,
        "copies": payload.copies,
        "price": payload.price,
        "days": payload.days,
        "reqs": payload.reqs,
        "files": payload.files,
        "status": initial_status,
        "history": history,
    }

    if claims.get("role") != "admin":
        db_row = student_new_request(supabase, {**payload.model_dump(), "id": req_id}, str(claims["sub"]))

    logger.info(f"[EXTERNAL:SUPABASE] POST request id={req_id} by sub={claims['sub']}")
    try:
        res = supabase.table("requests").insert(db_row).execute()
    except Exception as exc:
        logger.error(f"[EXTERNAL:SUPABASE] Insert failed id={req_id}: {exc}")
        # A timed-out request can have reached the database. Reusing the same ID is safe.
        existing = next(iter(supabase.table("requests").select("*").eq("id", req_id).execute().data), None)
        if is_student and existing and _same_student_submission(existing, payload, str(claims["sub"])):
            return to_api_request(existing)
        raise HTTPException(status_code=409 if existing else 503, detail="The request could not be saved. Keep your form open and try again.") from None
    created = next(iter(res.data), None)
    if not created:
        raise HTTPException(status_code=400, detail="Request was not saved.")
    if is_student:
        at = int(time.time() * 1000)
        try:
            supabase.table("notifs").insert([
                {"id": str(uuid4()), "to": "admin", "uid": None, "rid": req_id,
                 "text": f"{created['student_name']} submitted {created['type']} ({req_id}).", "at": at, "read": False},
                {"id": str(uuid4()), "to": "student", "uid": created["uid"], "rid": req_id,
                 "text": f"{created['type']} request {req_id} was submitted.", "at": at, "read": False},
            ]).execute()
        except Exception as exc:
            # The request is already committed; do not tell the client to create a duplicate.
            logger.error(f"Notification insert failed for saved request {req_id}: {exc}")
    return to_api_request(created)


@router.patch("/{request_id}", response_model=RequestRecord, summary="PATCH a request (role-restricted)")
def update_request(request_id: str, payload: RequestPatchPayload, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Admins can update any field; students can only update purpose, copies, or files on their own request."""
    existing = next(iter(supabase.table("requests").select("*").eq("id", request_id).execute().data), None)
    if not existing:
        raise HTTPException(status_code=404, detail=f"Request '{request_id}' not found.")

    is_admin = claims.get("role") == "admin"
    if not is_admin:
        # Strict ownership check: block any access to another student's record
        if str(existing.get("uid")) != str(claims.get("sub")):
            logger.warning(f"403 Forbidden: Student sub={claims.get('sub')} tried to modify request id={request_id}")
            raise HTTPException(status_code=403, detail="You cannot modify another student's request.")
        if payload.denyReason is not None:
            raise HTTPException(status_code=403, detail="Only registrar admins can change a denial reason.")
        item = payload.model_dump(exclude_unset=True)
        changes = student_changes(supabase, existing, item, str(claims["sub"]))
        if payload.purpose is not None or payload.copies is not None:
            if existing["status"] not in CANCELLABLE:
                raise HTTPException(409, "This request can no longer be edited.")
            if payload.purpose is not None:
                if not payload.purpose.strip():
                    raise HTTPException(400, "Enter a purpose for the request.")
                changes["purpose"] = payload.purpose.strip()
            if payload.copies is not None:
                changes["copies"] = payload.copies
        saved = save_student_changes(supabase, existing, changes, str(claims["sub"]))
        return to_api_request(saved)

    updates: Dict[str, Any] = {}
    if payload.purpose is not None:
        updates["purpose"] = payload.purpose
    if payload.copies is not None:
        updates["copies"] = payload.copies
    if payload.files is not None:
        updates["files"] = payload.files
    if is_admin:
        if payload.denyReason is not None:
            updates["deny_reason"] = payload.denyReason
        if payload.pickup is not None:
            updates["pickup"] = payload.pickup
        if payload.status is not None and payload.status != existing["status"]:
            updates["status"] = payload.status
            updates["history"] = list(existing.get("history") or []) + [
                {"status": payload.status, "at": int(time.time() * 1000)}
            ]

    if not updates:
        return to_api_request(existing)

    logger.info(f"[EXTERNAL:SUPABASE] PATCH request id={request_id} role={claims.get('role')} sub={claims['sub']}")
    res = supabase.table("requests").update(updates).eq("id", request_id).execute()
    return to_api_request(next(iter(res.data), existing))


@router.delete("/{request_id}", summary="DELETE a document request (admin only)")
def delete_request(request_id: str, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    """Permanently delete a request record. Restricted to registrar (admin) tokens."""
    _require_admin(claims)
    logger.info(f"[EXTERNAL:SUPABASE] DELETE request id={request_id} by admin sub={claims['sub']}")
    if not supabase.table("requests").select("id").eq("id", request_id).execute().data:
        raise HTTPException(status_code=404, detail=f"Request '{request_id}' not found.")
    supabase.table("requests").delete().eq("id", request_id).execute()
    return {"deleted": True, "id": request_id}


