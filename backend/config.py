import logging
import os
from dotenv import load_dotenv
from supabase import Client, create_client

load_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
)
logger = logging.getLogger("docutrack.api")

SUPABASE_URL = os.environ.get("SUPABASE_URL", "")
SUPABASE_KEY = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
API_SECRET_KEY = os.environ.get("API_SECRET_KEY", SUPABASE_KEY or "docutrack-dev-secret-key")

SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASS = os.environ.get("SMTP_PASS", "")
SMTP_HOST = os.environ.get("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))

if not SUPABASE_URL or not SUPABASE_KEY:
    logger.warning("SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing in environment variables.")

supabase: Client = create_client(SUPABASE_URL, SUPABASE_KEY)

TAGS_METADATA = [
    {"name": "System", "description": "Service health check and monitoring."},
    {"name": "Auth", "description": "Authentication, registration, and Bearer token issuance."},
    {"name": "Requests (CRUD)", "description": "Protected CRUD routes (**POST**, **GET**, **PATCH**, **DELETE**)."},
    {"name": "State", "description": "Full state sync endpoints for the DocuTrack PWA frontend."},
    {"name": "Files", "description": "Private Supabase Storage uploads and signed URLs."},
]
