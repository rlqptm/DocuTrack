from typing import Any, Dict
import time
from uuid import NAMESPACE_URL, uuid5
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool
from config import logger, supabase
from schemas import AppStatePayload, NotificationReadPayload, FileUploadResponse, to_api_request, to_db_request
from security import verify_bearer_token
from request_rules import is_overdue_pickup, student_new_request, student_changes, save_student_changes

router = APIRouter(tags=["State & Files"])

def ensure_overdue_notifications(rows):
    notifications = []
    for row in rows:
        if not is_overdue_pickup(row):
            continue
        pickup_date = row["pickup"]["date"]
        notifications.append({
            "id": str(uuid5(NAMESPACE_URL, f"docutrack:unclaimed:{row['uid']}:{row['id']}:{pickup_date}")),
            "to": "student", "uid": row["uid"], "rid": row["id"],
            "text": f"Your {row['type']} ({row['id']}) is still unclaimed. Please visit the Registrar's Office during office hours. Bring a valid ID.",
            "at": int(time.time() * 1000), "read": False,
        })
    if notifications:
        try:
            # A deterministic ID plus conflict-ignore is safe across reloads and server instances.
            supabase.table("notifs").upsert(notifications, ignore_duplicates=True).execute()
        except Exception:
            # A notification failure must not hide the request list; retry on the next load.
            logger.exception("Could not save overdue pickup reminders")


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

    request_rows = req_query.execute().data
    ensure_overdue_notifications(request_rows)
    requests = [to_api_request(r) for r in request_rows]
    notifs = notif_query.execute().data
    pickup_res = supabase.table("pickup_settings").select("*").eq("id", 1).execute().data
    default_pickup = {"days": list(range(1, 6)), "start": "08:00", "end": "16:00", "limit": 40, "closed": [], "extra": []}
    return AppStatePayload(catalog=catalog, requests=requests, notifs=notifs, pickup=next(iter(pickup_res), default_pickup))


def mark_read_ids(ids, claims):
    query = supabase.table("notifs").update({"read": True}).in_("id", ids)
    query = query.eq("to", "admin" if claims.get("role") == "admin" else "student")
    if claims.get("role") != "admin":
        query = query.eq("uid", str(claims["sub"]))
    return query.execute().data


@router.patch("/api/notifications/read", tags=["State"], summary="Mark own visible notifications as read")
def mark_notifications_read(payload: NotificationReadPayload, claims: Dict[str, Any] = Depends(verify_bearer_token)):
    rows = mark_read_ids([str(id) for id in payload.ids], claims)
    return {"read_ids": [row["id"] for row in rows]}


def save_notifications(notifications, claims):
    # Old tabs may send read=False. Never overwrite an existing read receipt.
    # Ignoring conflicts also prevents a student from replacing another recipient's notification.
    supabase.table("notifs").upsert(notifications, ignore_duplicates=True).execute()
    ids = [n["id"] for n in notifications if n.get("read") is True]
    if ids:
        mark_read_ids(ids, claims)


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
            save_notifications(state.notifs, claims)
        if state.requests:
            supabase.table("requests").upsert([to_db_request(r) for r in state.requests]).execute()
    else:
        # Students may only sync their own notifications and own requests (status may only move to Cancelled, or Action needed -> Under review after corrections)
        own_notifs = [n for n in state.notifs if str(n.get("uid", "")) == user_id and n.get("to") == "student"]
        if own_notifs:
            save_notifications(own_notifs, claims)

        own_requests = [r for r in state.requests if str(r.get("uid", "")) == user_id]
        if own_requests:
            existing_rows = supabase.table("requests").select("*").eq("uid", user_id).execute().data
            existing_by_id = {row["id"]: row for row in existing_rows}
            for item in own_requests:
                existing = existing_by_id.get(item.get("id"))
                if existing is None:
                    row = student_new_request(supabase, item, user_id)
                    try:
                        supabase.table("requests").insert(row).execute()
                    except Exception:
                        raise HTTPException(409, "The request could not be created. Reload before trying again.") from None
                else:
                    changes = student_changes(supabase, existing, item, user_id)
                    save_student_changes(supabase, existing, changes, user_id)

    return {"ok": True}


async def checked_upload_content(file: UploadFile, max_bytes: int = 10 * 1048576):
    """Check bytes before storage writes; the catalog can impose a smaller per-file limit."""
    if file.content_type not in {"application/pdf", "image/jpeg", "image/png"}:
        raise HTTPException(400, "Upload a PDF, JPG or PNG file.")
    content = await file.read(max_bytes + 1)
    if len(content) > max_bytes:
        raise HTTPException(413, "The file exceeds the allowed size.")
    if not content:
        raise HTTPException(400, "The file is empty.")
    signatures = {"application/pdf": b"%PDF-", "image/jpeg": b"\xff\xd8\xff", "image/png": b"\x89PNG\r\n\x1a\n"}
    if not content.startswith(signatures[file.content_type]):
        raise HTTPException(400, "The file contents do not match its PDF, JPG or PNG format.")
    return content


@router.post("/api/files", response_model=FileUploadResponse, tags=["Files"], summary="Upload file to private storage")
async def upload_file(
    path: str = Form(...),
    fileId: str = Form(...),
    file: UploadFile = File(..., json_schema_extra={"type": "string", "format": "binary"}),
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

    parts = clean_path.split("/")
    if len(parts) != 4 or any(p in {"", ".", ".."} for p in parts) or parts[-1] != fileId or "\\" in clean_path or "%" in clean_path:
        raise HTTPException(400, "Invalid upload path or file reference.")
    content = await checked_upload_content(file)
    logger.info(f"[EXTERNAL:SUPABASE-STORAGE] Uploading {file.filename} ({len(content)}B) to {clean_path} by sub={user_id}")
    try:
        await run_in_threadpool(
            supabase.storage.from_("docutrack-files").upload,
            path=clean_path,
            file=content,
            file_options={"content-type": file.content_type or "application/octet-stream", "upsert": "false"},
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




