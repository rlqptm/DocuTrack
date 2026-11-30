from fastapi import APIRouter, File, Form, UploadFile

from config import logger, supabase
from schemas import AppStatePayload, FileUploadResponse, to_api_request, to_db_request

router = APIRouter(prefix="/api")


@router.get("/state", response_model=AppStatePayload, tags=["State"], summary="Load full application state")
def get_state():
    """Load catalog, requests, notifications, and pickup settings for the PWA frontend."""
    logger.info("[EXTERNAL:SUPABASE] Loading full app state")
    catalog = supabase.table("catalog").select("*").execute().data
    requests = [to_api_request(r) for r in supabase.table("requests").select("*").execute().data]
    notifs = supabase.table("notifs").select("*").execute().data
    pickup_res = supabase.table("pickup_settings").select("*").eq("id", 1).execute().data
    default_pickup = {"days": list(range(1, 6)), "start": "08:00", "end": "16:00", "limit": 40, "closed": [], "extra": []}
    return AppStatePayload(catalog=catalog, requests=requests, notifs=notifs, pickup=next(iter(pickup_res), default_pickup))


@router.put("/state", tags=["State"], summary="Save full application state")
def save_state(state: AppStatePayload):
    """Upsert catalog, pickup settings, notifications, and requests from the PWA frontend."""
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


@router.post("/files", response_model=FileUploadResponse, tags=["Files"], summary="Upload file to private storage")
async def upload_file(path: str = Form(...), fileId: str = Form(...), file: UploadFile = File(...)):
    """Upload a supporting document file to the private Supabase Storage bucket."""
    content = await file.read()
    logger.info(f"[EXTERNAL:SUPABASE-STORAGE] Uploading {file.filename} ({len(content)}B) to {path}")
    supabase.storage.from_("docutrack-files").upload(
        path=path,
        file=content,
        file_options={"content-type": file.content_type or "application/octet-stream", "upsert": "true"},
    )
    return FileUploadResponse(fileId=fileId, name=file.filename or "file", size=len(content), path=path)


@router.get("/files/url", tags=["Files"], summary="Generate temporary signed URL")
def get_signed_file_url(path: str):
    """Create a 5-minute temporary signed URL to preview a private file."""
    logger.info(f"[EXTERNAL:SUPABASE-STORAGE] Signing URL for {path}")
    res = supabase.storage.from_("docutrack-files").create_signed_url(path, 300)
    return {"url": res["signedURL"]}
