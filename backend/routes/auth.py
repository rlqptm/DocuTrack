import secrets
import time
from fastapi import APIRouter, HTTPException

from config import logger, supabase
from schemas import (
    ChangePasswordPayload,
    LoginPayload,
    RegisterPayload,
    ResetConfirmPayload,
    ResetRequestPayload,
    ResetVerifyPayload,
    UserProfile,
)
from security import create_access_token, hash_password, send_reset_email, verify_password

router = APIRouter(prefix="/api/auth", tags=["Auth"])


@router.post("/login", response_model=UserProfile, summary="Sign in and receive a Bearer token")
def login(payload: LoginPayload):
    """Authenticate email/password credentials and return a user profile with a signed Bearer token."""
    email = payload.email.strip().lower()
    logger.info(f"[EXTERNAL:SUPABASE] Login query email={email}")
    res = supabase.table("users").select("*").eq("email", email).execute()
    user = next(iter(res.data), None)
    if not user or not verify_password(payload.password, user["password_hash"], user["password_salt"]):
        logger.warning(f"401 Unauthorized: Failed login email={email}")
        raise HTTPException(status_code=401, detail="Wrong email or password.")

    token = create_access_token(user["id"], user["email"], user["role"])
    return UserProfile(
        id=user["id"],
        uid=user["id"],
        name=user["name"],
        studentNo=user.get("student_no") or "",
        email=user["email"],
        role=user["role"],
        access_token=token,
    )


@router.post("/register", response_model=UserProfile, status_code=201, summary="Register student account")
def register(payload: RegisterPayload):
    """Create a new student account and issue a signed Bearer token."""
    email = payload.email.strip().lower()
    student_no = payload.studentNo.strip()
    if len(payload.password) < 8:
        raise HTTPException(status_code=400, detail="Use at least 8 characters.")

    existing = supabase.table("users").select("id").or_(f"email.eq.{email},student_no.eq.{student_no}").execute()
    if existing.data:
        raise HTTPException(status_code=400, detail="That email or student number already has an account.")

    pw_hash, pw_salt = hash_password(payload.password)
    res = supabase.table("users").insert({
        "name": payload.name.strip(),
        "student_no": student_no,
        "email": email,
        "role": "student",
        "password_hash": pw_hash,
        "password_salt": pw_salt,
    }).execute()
    u = next(iter(res.data), None)
    if not u:
        raise HTTPException(status_code=400, detail="Could not create account.")

    token = create_access_token(u["id"], u["email"], u["role"])
    return UserProfile(
        id=u["id"],
        uid=u["id"],
        name=u["name"],
        studentNo=u.get("student_no") or "",
        email=u["email"],
        role=u["role"],
        access_token=token,
    )


@router.post("/change-password", summary="Change account password")
def change_password(payload: ChangePasswordPayload):
    """Verify current password and update stored PBKDF2 hash."""
    res = supabase.table("users").select("*").eq("id", payload.id).execute()
    user = next(iter(res.data), None)
    if not user or not verify_password(payload.current, user["password_hash"], user["password_salt"]):
        raise HTTPException(status_code=400, detail="That password is wrong.")
    if len(payload.password) < 8:
        raise HTTPException(status_code=400, detail="Use at least 8 characters.")

    pw_hash, pw_salt = hash_password(payload.password)
    supabase.table("users").update({"password_hash": pw_hash, "password_salt": pw_salt}).eq("id", payload.id).execute()
    return {"ok": True}


@router.post("/reset/request", summary="Request password reset code")
def request_password_reset(payload: ResetRequestPayload):
    """Generate a 6-digit password reset code and send it via email."""
    email = payload.email.strip().lower()
    if not supabase.table("users").select("id").eq("email", email).execute().data:
        raise HTTPException(status_code=404, detail="No account found with that email.")
    code = f"{secrets.randbelow(1000000):06d}"
    supabase.table("password_resets").upsert({
        "email": email,
        "code": code,
        "expires_at": int(time.time()) + 600,
    }).execute()
    send_reset_email(email, code)
    return {"ok": True}


@router.post("/reset/verify", summary="Verify password reset code")
def verify_reset_code(payload: ResetVerifyPayload):
    """Check if the 6-digit verification code matches and is not expired."""
    email = payload.email.strip().lower()
    record = next(iter(supabase.table("password_resets").select("*").eq("email", email).execute().data), None)
    if not record or record["code"] != payload.code.strip():
        raise HTTPException(status_code=400, detail="Invalid verification code.")
    if int(time.time()) > record["expires_at"]:
        raise HTTPException(status_code=400, detail="That code has expired. Request a new one.")
    return {"ok": True}


@router.post("/reset/confirm", summary="Confirm reset code and set new password")
def confirm_password_reset(payload: ResetConfirmPayload):
    """Reset the user's password after verifying the 6-digit code."""
    email = payload.email.strip().lower()
    record = next(iter(supabase.table("password_resets").select("*").eq("email", email).execute().data), None)
    if not record or record["code"] != payload.code.strip() or int(time.time()) > record["expires_at"]:
        raise HTTPException(status_code=400, detail="Invalid or expired verification code.")
    if len(payload.password) < 8:
        raise HTTPException(status_code=400, detail="Use at least 8 characters.")

    pw_hash, pw_salt = hash_password(payload.password)
    supabase.table("users").update({"password_hash": pw_hash, "password_salt": pw_salt}).eq("email", email).execute()
    supabase.table("password_resets").delete().eq("email", email).execute()
    return {"ok": True}
