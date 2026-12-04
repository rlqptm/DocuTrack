from typing import Any, Dict
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from config import logger, supabase
from schemas import AppStatePayload, FileUploadResponse, to_api_request, to_db_request
from security import verify_bearer_token

router = APIRouter(tags=["State & Files"])


@router.get("/api/state", response_model=AppStatePayload, tags=["State"], summary="Load full application state")
def get_state():
    logger.info("[EXTERNAL:SUPABASE] Loading full app state")
    catalog = supabase.table("catalog").select("*").execute().data
    requests = [to_api_request(r) for r in supabase.table("requests").select("*").execute().data]
    notifs = supabase.table("notifs").select("*").execute().data
    pickup_res = supabase.table("pickup_settings").select("*").eq("id", 1).execute().data
    default_pickup = {"days": list(range(1, 6)), "start": "08:00", "end": "16:00", "limit": 40, "closed": [], "extra": []}
    return AppStatePayload(catalog=catalog, requests=requests, notifs=notifs, pickup=next(iter(pickup_res), default_pickup))


@router.put("/api/state", tags=["State"], summary="Save full application state")
def save_state(state: AppStatePayload):
    logger.info(f"[EXTERNAL:SUPABASE] Saving app state requests={len(state.requests)}")
    if state.catalog:
        supabase.table("catalog").upsert(state.catalog).execute()
    if state.pickup:
        pickup_row = {k: v for k, v in state.pickup.items() if k != "id"}
        supabase.table("pickup_settings").upsert({"id": 1, **pickup_row}).execute()
    if state.notifs:
        supabase.table("notifs").upsert(state.notifs).execute()
    if state.requests:
        supabase.table("requests").upsert([to_db_request(r) for r in state.requests]).execute()
    return {"ok": True}


@router.post("/api/files", response_model=FileUploadResponse, tags=["Files"], summary="Upload file to private storage")
async def upload_file(path: str = Form(...), fileId: str = Form(...), file: UploadFile = File(...)):
    content = await file.read()
    logger.info(f"[EXTERNAL:SUPABASE-STORAGE] Uploading {file.filename} ({len(content)}B) to {path}")
    try:
        supabase.storage.from_("docutrack-files").upload(
            path=path,
            file=content,
            file_options={"content-type": file.content_type or "application/octet-stream", "upsert": "true"},
        )
    except Exception as exc:
        logger.error(f"[EXTERNAL:SUPABASE-STORAGE] Upload failed for path={path}: {exc}")
        raise HTTPException(status_code=502, detail=f"Supabase Storage upload error: {exc}")
    return FileUploadResponse(fileId=fileId, name=file.filename or "file", size=len(content), path=path)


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
