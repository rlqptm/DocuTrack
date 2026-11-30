import base64
import hashlib
import hmac
import json
import secrets
import smtplib
import time
from email.message import EmailMessage
from typing import Any, Dict, Optional

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from config import API_SECRET_KEY, SMTP_HOST, SMTP_PASS, SMTP_PORT, SMTP_USER, logger

bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str, salt: Optional[str] = None) -> tuple[str, str]:
    """Hash a plaintext password using PBKDF2-HMAC-SHA256."""
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 210000)
    return dk.hex(), salt


def verify_password(password: str, stored_hash: str, salt: str) -> bool:
    """Verify a plaintext password against a stored hex hash and salt."""
    try:
        computed_hash, _ = hash_password(password, salt)
        return hmac.compare_digest(computed_hash, stored_hash)
    except ValueError:
        return False


def create_access_token(user_id: str, email: str, role: str, ttl_seconds: int = 86400) -> str:
    """Create a signed HMAC-SHA256 Bearer token."""
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "exp": int(time.time()) + ttl_seconds,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(raw).decode("utf-8").rstrip("=")
    sig = hmac.new(API_SECRET_KEY.encode("utf-8"), b64_payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{b64_payload}.{sig}"


def verify_bearer_token(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> Dict[str, Any]:
    """FastAPI dependency enforcing valid Authorization: Bearer <token> headers."""
    if not credentials or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        logger.warning("401 Unauthorized: Missing Bearer token")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Bearer token. Provide 'Authorization: Bearer <token>'.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = credentials.credentials.strip()
    try:
        b64_payload, provided_sig = token.split(".", 1)
        expected_sig = hmac.new(
            API_SECRET_KEY.encode("utf-8"), b64_payload.encode("utf-8"), hashlib.sha256
        ).hexdigest()
        if not hmac.compare_digest(provided_sig, expected_sig):
            raise ValueError("Signature mismatch")

        padded = b64_payload + "=" * (-len(b64_payload) % 4)
        claims = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if int(time.time()) > int(claims.get("exp", 0)):
            raise ValueError("Token expired")
        return claims
    except Exception as exc:
        logger.warning(f"401 Unauthorized: Invalid Bearer token ({exc})")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Bearer token.",
            headers={"WWW-Authenticate": "Bearer"},
        )


def send_reset_email(to_email: str, code: str) -> None:
    """Send a 6-digit password reset code via SMTP (or log in dev mode)."""
    if not SMTP_USER or not SMTP_PASS:
        logger.info(f"[EXTERNAL:SMTP-DEV] Reset code for {to_email}: {code}")
        return

    msg = EmailMessage()
    msg["Subject"] = "DocuTrack Password Reset Code"
    msg["From"] = f"DocuTrack <{SMTP_USER}>"
    msg["To"] = to_email
    msg.set_content(f"Your DocuTrack verification code is: {code}\n\nThis code expires in 10 minutes.")

    logger.info(f"[EXTERNAL:SMTP] Sending reset email to {to_email} via {SMTP_HOST}:{SMTP_PORT}")
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.send_message(msg)
