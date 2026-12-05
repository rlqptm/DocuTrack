# DocuTrack — Colegio de Montalban

Document request, tracking, and pickup scheduling Progressive Web App (PWA) built with a **Vanilla HTML/CSS/JavaScript** frontend, a modular **Python FastAPI** microservice backend (with **OpenAPI** documentation), and **Supabase** (PostgreSQL + Private Storage).

## Project Structure

```text
DocuTrack/
├── backend/
│   ├── main.py              # FastAPI app initialization, request/error logging middleware & router mounting
│   ├── config.py            # Environment variables (.env), structured logger & Supabase client
│   ├── security.py          # PBKDF2-SHA256 password hashing, SMTP helper & Bearer token (401) auth
│   ├── schemas.py           # Typed Pydantic OpenAPI schemas & database/API row mappers
│   ├── routes/
│   │   ├── __init__.py      # Routes package initializer
│   │   ├── auth.py          # /api/auth/* (login, register, password change & email reset)
│   │   ├── requests.py      # /api/requests (Bearer-protected POST, GET, PATCH, DELETE)
│   │   └── sync.py          # /api/state & /api/files/* (PWA state sync & private storage)
│   ├── requirements.txt     # Python dependencies
│   ├── schema.sql           # Supabase PostgreSQL tables & Row-Level Security (RLS) setup
│   ├── .env.example         # Environment variable template
│   └── .env                 # Local secrets (excluded from Git)
├── frontend/
│   ├── index.html           # Entry point
│   ├── app.css              # Design system & responsive layouts
│   ├── app.js               # Frontend application & API adapter
│   ├── sw.js                # Service Worker for offline/PWA support
│   ├── manifest.webmanifest # PWA manifest
│   └── icons/               # App logos & Colegio de Montalban seal
├── .gitignore
└── README.md
```

## 1. Supabase Setup

1. Create a new project at [Supabase](https://supabase.com/).
2. Open **SQL Editor → New query**, paste the contents of `backend/schema.sql`, and click **Run**.
3. Go to **Storage → New bucket**, create a **Private** bucket named `docutrack-files` (leave **Public bucket** toggled OFF).
4. Go to **Project Settings → API** and copy your **Project URL** and **`service_role` secret key**.

## 2. Backend Setup (FastAPI Microservice)

Open a terminal inside the `backend/` folder:

```bash
cd backend
python3 -m venv venv
source venv/bin/activate        # On Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Create your `.env` file from the template and fill in your Supabase credentials:

```bash
cp .env.example .env
```

Start the FastAPI server:

```bash
uvicorn main:app --reload --port 8000
```

* **API Server:** `http://localhost:8000`
* **Health Check:** `http://localhost:8000/api/health`
* **Interactive OpenAPI Docs (Swagger UI):** `http://localhost:8000/docs`
* **ReDoc Documentation:** `http://localhost:8000/redoc`
* **OpenAPI JSON Schema:** `http://localhost:8000/openapi.json`

### Creating a Registrar (Admin) Account

Public sign-up always registers users as `student`. To create a hashed Registrar account, run this command inside `backend/`:

```bash
./venv/bin/python -c '
from security import hash_password
from config import supabase

h, s = hash_password("admin1234")
supabase.table("users").upsert({
    "name": "Registrar Admin",
    "student_no": "ADMIN-001",
    "email": "admin@cdm.edu.ph",
    "role": "admin",
    "password_hash": h,
    "password_salt": s
}, on_conflict="email").execute()
print("Registrar account created!")
'
```

## 3. Frontend Setup (PWA)

1. Open `frontend/app.js` and ensure `API_BASE` points to your running FastAPI server:
   ```javascript
   const API_BASE = 'http://localhost:8000';
   ```
2. Open a second terminal inside the `frontend/` folder:
   ```bash
   cd frontend
   python3 -m http.server 4177
   ```
3. Open **`http://localhost:4177`** in your browser.

## 4. Testing Protected CRUD Routes & OpenAPI (`/docs`)

All `/api/requests` CRUD endpoints (`POST`, `GET`, `PATCH`, `DELETE`) require a valid `Authorization: Bearer <token>` header and return **`401 Unauthorized`** if the token is missing or invalid:

1. Open **`http://localhost:8000/docs`**.
2. Execute **`POST /api/auth/login`** with valid credentials and copy the returned `access_token`.
3. Click the **Authorize** button at the top right of `/docs`, paste the `access_token`, and click **Authorize**.
4. Test **`POST /api/requests`**, **`GET /api/requests`**, **`PATCH /api/requests/{request_id}`**, and **`DELETE /api/requests/{request_id}`** directly in Swagger UI while monitoring structured request logs in your terminal.


## Unclaimed pickups

The flow stays Ready for pickup → Released. From the day after the assigned pickup date (Asia/Manila), an uncollected request shows an Unclaimed notice. Students should visit the Registrar's Office during office hours with a valid ID. Students cannot reschedule; only the registrar records release after handing over the document. Existing pickup links show request details.

One overdue notification per request/pickup date is generated when a student or registrar next loads application state. This is an in-app reminder, not a scheduled background email or push service. Reloading does not duplicate it or reset its read receipt. No database migration or additional request status is required. Registrar schedule changes leave already-overdue pickup dates intact.
