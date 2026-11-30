import time
import uuid
import os
from fastapi.staticfiles import StaticFiles
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from config import logger, supabase
from routes import auth, requests, sync

TAGS_METADATA = [
    {"name": "System", "description": "Service health check and monitoring."},
    {"name": "Auth", "description": "Authentication, registration, and Bearer token issuance."},
    {"name": "Requests (CRUD)", "description": "Protected CRUD routes (**POST**, **GET**, **PATCH**, **DELETE**)."},
    {"name": "State", "description": "Full state sync endpoints for the DocuTrack PWA frontend."},
    {"name": "Files", "description": "Private Supabase Storage uploads and signed URLs."},
]

app = FastAPI(
    title="DocuTrack API",
    description="Modular OpenAPI microservice connecting DocuTrack PWA to Supabase.",
    version="1.2.0",
    openapi_tags=TAGS_METADATA,
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
    swagger_ui_parameters={"displayRequestDuration": True, "persistAuthorization": True},
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def log_requests(request: Request, call_next):
    req_id = str(uuid.uuid4())[:8]
    start = time.perf_counter()
    logger.info(f"[{req_id}] --> {request.method} {request.url.path}")
    try:
        response = await call_next(request)
        ms = (time.perf_counter() - start) * 1000
        logger.info(f"[{req_id}] <-- {request.method} {request.url.path} status={response.status_code} duration={ms:.2f}ms")
        response.headers["X-Request-ID"] = req_id
        return response
    except Exception as exc:
        ms = (time.perf_counter() - start) * 1000
        logger.exception(f"[{req_id}] !! Unhandled error on {request.method} {request.url.path} ({ms:.2f}ms): {exc}")
        return JSONResponse(status_code=500, content={"detail": "Internal server error", "request_id": req_id})


@app.get("/api/health", tags=["System"], summary="Check API and Supabase connection health")
def health_check():
    """Verify server uptime and Supabase PostgreSQL connectivity."""
    logger.info("[EXTERNAL:SUPABASE] Health check query")
    supabase.table("pickup_settings").select("id").limit(1).execute()
    return {"status": "healthy", "service": "DocuTrack API", "timestamp": int(time.time())}


app.include_router(auth.router)
app.include_router(requests.router)
app.include_router(sync.router)

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC_DIR = os.path.join(BASE_DIR, "public")
if not os.path.isdir(STATIC_DIR):
    STATIC_DIR = os.path.join(BASE_DIR, "frontend")

if os.path.isdir(STATIC_DIR):
    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
