import time
from typing import Any, Dict
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from config import logger, supabase
from schemas import AppStatePayload, FileUploadResponse, to_api_request, to_db_request
from security import verify_bearer_token

router = APIRouter(tags=["State & Files"])

# Status changes a student may trigger on their own request (everything else is admin-only).
STUDENT_CANCELLABLE = {"Submitted", "Under review", "Action needed"}
STUDENT_BAD_FILE_STATES = {"Rejected", "Needs resubmission"}


def _file_paths(entry: Any) -> tuple:
    """Storage paths that identify an uploaded file entry (single file or multi-attachment)."""
    if not isinstance(entry, dict):
        return ()
    attachments = entry.get("attachments")
    if isinstance(attachments, list) and attachments:
        return tuple(a.get("path") for a in attachments if isinstance(a, dict))
    return (entry.get("path"),)


def merge_student_files(existing: Any, incoming: Any, current_status: str) -> Dict[str, Any]:
    """Start from the stored files and accept only real replacements of rejected files.

    The student's own state/reason values are ignored, so they cannot mark files Verified or clear a
    rejection; an unchanged upload keeps the registrar's stored state. A replaced file becomes Pending.
    """
    merged: Dict[str, Any] = dict(existing or {})
    if current_status not in STUDENT_CANCELLABLE or not isinstance(incoming, dict):
        return merged
    for qid, entry in incoming.items():
        stored = merged.get(qid)
        if stored is None:
            if isinstance(entry, dict):
                merged[qid] = {**entry, "state": "Pending", "reason": ""}
        elif (
            isinstance(entry, dict)
            and stored.get("state") in STUDENT_BAD_FILE_STATES
            and _file_paths(entry) != _file_paths(stored)
        ):
            merged[qid] = {**entry, "state": "Pending", "reason": ""}
    return merged


@router.get("/api/state", response_model=AppStatePayload, tags=["State"], summary="Load application state (authenticated)")
def get_state(claims: Dict[str, Any] = Depends(verify_bearer_token)):
    user_id = str(claims.get("sub", ""))
    is_admin = claims.get("role") == "admin"
    logger.info(f"[EXTERNAL:SUPABASE] Loading app state for sub={user_id} role={claims.get('role')}")

    catalog = supabase.table("catalog").select("*").execute().data
    req_query = supabase.table("requests").select("*")
    notif_query = supabase.table("notifs").select("*")

    if not is_admin:
        req_query = req_query.eq("uid", user_id)
        notif_query = notif_query.eq("uid", user_id)

    requests = [to_api_request(r) for r in req_query.execute().data]
    notifs = notif_query.execute().data
    pickup_res = supabase.table("pickup_settings").select("*").eq("id", 1).execute().data
    default_pickup = {"days": list(range(1, 6)), "start": "08:00", "end": "16:00", "limit": 40, "closed": [], "extra": []}
    return AppStatePayload(catalog=catalog, requests=requests, notifs=notifs, pickup=next(iter(pickup_res), default_pickup))


@router.put("/api/state", tags=["State"], summary="Save application state (authenticated)")
def save_state(state: AppStatePayload, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    user_id = str(claims.get("sub", ""))
    is_admin = claims.get("role") == "admin"
    logger.info(f"[EXTERNAL:SUPABASE] Saving app state by sub={user_id} role={claims.get('role')} requests={len(state.requests)}")

    if is_admin:
        if state.catalog:
            supabase.table("catalog").upsert(state.catalog).execute()
        if state.pickup:
            pickup_row = {k: v for k, v in state.pickup.items() if k != "id"}
            supabase.table("pickup_settings").upsert({"id": 1, **pickup_row}).execute()
        if state.notifs:
            supabase.table("notifs").upsert(state.notifs).execute()
        if state.requests:
            supabase.table("requests").upsert([to_db_request(r) for r in state.requests]).execute()
    else:
        # Students may only sync their own notifications and own requests (status may only move to Cancelled, or Action needed -> Under review after corrections)
        own_notifs = [n for n in state.notifs if str(n.get("uid", "")) == user_id]
        if own_notifs:
            supabase.table("notifs").upsert(own_notifs).execute()

        own_requests = [r for r in state.requests if str(r.get("uid", "")) == user_id]
        conflicts = []
        if own_requests:
            existing_rows = supabase.table("requests").select("*").eq("uid", user_id).execute().data
            existing_by_id = {row["id"]: row for row in existing_rows}
            for r in own_requests:
                existing = existing_by_id.get(r.get("id"))
                if existing is None:
                    # New request: server decides status, history and registrar-owned fields.
                    db_row = to_db_request(r)
                    db_row["status"] = "Submitted"
                    db_row["history"] = [{"status": "Submitted", "at": int(time.time() * 1000)}]
                    db_row["deny_reason"] = None
                    db_row["pickup"] = None
                    db_row["files"] = {
                        qid: {**f, "state": "Pending", "reason": ""} if isinstance(f, dict) else f
                        for qid, f in (db_row.get("files") or {}).items()
                    }
                    try:
                        # insert (not upsert) so an id owned by another student can never be overwritten
                        supabase.table("requests").insert(db_row).execute()
                    except Exception as exc:
                        logger.warning(f"Student sub={user_id} could not create request id={r.get('id')}: {exc}")
                        conflicts.append(r.get("id"))
                    continue

                current = existing["status"]
                requested = r.get("status")
                # File states and reasons belong to the registrar: merge only genuine replacements.
                merged_files = merge_student_files(existing.get("files"), r.get("files"), current)
                bad_files = any(
                    isinstance(f, dict) and f.get("state") in STUDENT_BAD_FILE_STATES
                    for f in merged_files.values()
                )
                new_status = current
                if requested != current:
                    if requested == "Cancelled" and current in STUDENT_CANCELLABLE:
                        new_status = "Cancelled"
                    elif requested == "Under review" and current == "Action needed" and not bad_files:
                        new_status = "Under review"
                # Never trust client-supplied history; record only server-accepted changes.
                history = list(existing.get("history") or [])
                if new_status != current:
                    history.append({"status": new_status, "at": int(time.time() * 1000)})

                # Only status, history and files may change. Purpose, copies, price, requirements,
                # denial reason, pickup and identity fields keep their stored values.
                changes = {"status": new_status, "history": history, "files": merged_files}
                if all(existing.get(k) == v for k, v in changes.items()):
                    continue
                # Compare-and-swap on status: if the registrar changed it since we read, do not overwrite.
                res = supabase.table("requests").update(changes).eq("id", existing["id"]).eq("uid", user_id).eq("status", current).execute()
                if not res.data:
                    conflicts.append(existing["id"])
        if conflicts:
            raise HTTPException(status_code=409, detail="Some requests changed on the server. Reload and try again.")

    return {"ok": True}


@router.post("/api/files", response_model=FileUploadResponse, tags=["Files"], summary="Upload file to private storage")
async def upload_file(
    path: str = Form(...),
    fileId: str = Form(...),
    file: UploadFile = File(...),
    claims: Dict[str, Any] = Depends(verify_bearer_token),
):
    clean_path = path.lstrip("/")
    if ".." in clean_path.split("/"):
        raise HTTPException(status_code=400, detail="Invalid file path.")

    user_id = str(claims.get("sub", ""))
    is_admin = claims.get("role") == "admin"
    if not is_admin and not clean_path.startswith(f"{user_id}/"):
        logger.warning(f"403 Forbidden: User sub={user_id} tried to upload to path={clean_path}")
        raise HTTPException(status_code=403, detail="You can only upload files to your own folder.")

    content = await file.read()
    logger.info(f"[EXTERNAL:SUPABASE-STORAGE] Uploading {file.filename} ({len(content)}B) to {clean_path} by sub={user_id}")
    try:
        supabase.storage.from_("docutrack-files").upload(
            path=clean_path,
            file=content,
            file_options={"content-type": file.content_type or "application/octet-stream", "upsert": "true"},
        )
    except Exception as exc:
        logger.error(f"[EXTERNAL:SUPABASE-STORAGE] Upload failed for path={clean_path}: {exc}")
        raise HTTPException(status_code=502, detail="Failed to upload file to storage.")
    return FileUploadResponse(fileId=fileId, name=file.filename or "file", size=len(content), path=clean_path)


@router.get("/api/files/url", tags=["Files"], summary="Generate temporary signed URL (owner or admin only)")
def get_signed_file_url(path: str, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    clean_path = path.lstrip("/")
    if ".." in clean_path.split("/"):
        raise HTTPException(status_code=400, detail="Invalid file path.")

    is_admin = claims.get("role") == "admin"
    user_id = str(claims.get("sub", ""))

    # Block non-admins from generating signed URLs for another student's folder
    if not is_admin and not clean_path.startswith(f"{user_id}/"):
        logger.warning(f"403 Forbidden: User sub={user_id} tried to sign URL for path={clean_path}")
        raise HTTPException(status_code=403, detail="You do not have permission to access this file.")

    logger.info(f"[EXTERNAL:SUPABASE-STORAGE] Signing URL for {clean_path} by sub={user_id}")
    try:
        res = supabase.storage.from_("docutrack-files").create_signed_url(clean_path, 300)
        signed_url = res.get("signedURL") or res.get("signedUrl")
        if not signed_url:
            raise ValueError(f"Unexpected response from Supabase: {res}")
        return {"url": signed_url}
    except Exception as exc:
        logger.error(f"[EXTERNAL:SUPABASE-STORAGE] Signed URL failed for path={clean_path}: {exc}")
        raise HTTPException(status_code=502, detail="Failed to generate file download URL.")
