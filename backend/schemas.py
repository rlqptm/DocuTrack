from typing import Any, Dict, List, Optional
from uuid import UUID
from pydantic import BaseModel, Field


class UserProfile(BaseModel):
    id: str
    uid: str
    name: str
    studentNo: Optional[str] = ""
    email: str
    role: str
    access_token: Optional[str] = None
    token_type: str = "bearer"


class LoginPayload(BaseModel):
    email: str = Field(..., example="admin@cdm.edu.ph")
    password: str = Field(..., example="admin1234")


class RegisterPayload(BaseModel):
    name: str = Field(..., example="Maria Clara")
    studentNo: str = Field(..., example="2024-00456")
    email: str = Field(..., example="maria@cdm.edu.ph")
    password: str = Field(..., min_length=8, example="securepass123")


class ChangePasswordPayload(BaseModel):
    id: str
    current: str
    password: str = Field(..., min_length=8)


class ResetRequestPayload(BaseModel):
    email: str = Field(..., example="maria@cdm.edu.ph")


class ResetVerifyPayload(BaseModel):
    email: str
    code: str = Field(..., min_length=6, max_length=6, example="123456")


class ResetConfirmPayload(BaseModel):
    email: str
    code: str = Field(..., min_length=6, max_length=6)
    password: str = Field(..., min_length=8)


class RequestCreatePayload(BaseModel):
    id: Optional[str] = Field(None, example="DT-2026-ABC123")
    uid: str = Field(..., description="Valid user UUID from users table")
    studentName: str = Field(..., example="Juan Dela Cruz")
    studentNo: str = Field(..., example="2023-00123")
    docId: str = Field(..., example="d0")
    type: str = Field(..., example="Transcript of Records (TOR)")
    purpose: str = Field(..., example="Scholarship application")
    copies: int = Field(1, ge=1, le=10)
    price: Optional[float] = 200.0
    days: Optional[int] = 7
    reqs: List[Dict[str, Any]] = Field(default_factory=list)
    files: Dict[str, Any] = Field(default_factory=dict)
    status: str = "Submitted"
    history: Optional[List[Dict[str, Any]]] = None


class RequestPatchPayload(BaseModel):
    status: Optional[str] = Field(None, example="Under review")
    purpose: Optional[str] = None
    copies: Optional[int] = Field(None, ge=1, le=10)
    denyReason: Optional[str] = None
    pickup: Optional[Dict[str, Any]] = None
    files: Optional[Dict[str, Any]] = None


class RequestRecord(BaseModel):
    id: str
    uid: str
    studentName: str
    studentNo: str
    docId: str
    type: str
    purpose: str
    copies: int
    price: Optional[float] = None
    days: Optional[int] = None
    reqs: List[Dict[str, Any]]
    files: Dict[str, Any]
    status: str
    denyReason: Optional[str] = None
    pickup: Optional[Dict[str, Any]] = None
    history: List[Dict[str, Any]]


class AppStatePayload(BaseModel):
    catalog: List[Dict[str, Any]]
    requests: List[Dict[str, Any]]
    notifs: List[Dict[str, Any]]
    pickup: Dict[str, Any]


class FileUploadResponse(BaseModel):
    fileId: str
    name: str
    size: int
    path: str


def to_api_request(row: Dict[str, Any]) -> Dict[str, Any]:
    """Convert a snake_case Supabase requests row into camelCase API JSON."""
    return {
        "id": row["id"],
        "uid": row["uid"],
        "studentName": row["student_name"],
        "studentNo": row["student_no"],
        "docId": row["doc_id"],
        "type": row["type"],
        "purpose": row["purpose"],
        "copies": row["copies"],
        "price": row.get("price"),
        "days": row.get("days"),
        "reqs": row.get("reqs", []),
        "files": row.get("files", {}),
        "status": row["status"],
        "denyReason": row.get("deny_reason"),
        "pickup": row.get("pickup"),
        "history": row.get("history", []),
    }


def to_db_request(item: Dict[str, Any]) -> Dict[str, Any]:
    """Convert a camelCase API request object into a Supabase requests row."""
    return {
        "id": item["id"],
        "uid": item["uid"],
        "student_name": item["studentName"],
        "student_no": item["studentNo"],
        "doc_id": item["docId"],
        "type": item["type"],
        "purpose": item["purpose"],
        "copies": item["copies"],
        "price": item.get("price"),
        "days": item.get("days"),
        "reqs": item["reqs"],
        "files": item["files"],
        "status": item["status"],
        "deny_reason": item.get("denyReason"),
        "pickup": item.get("pickup"),
        "history": item["history"],
    }



class NotificationReadPayload(BaseModel):
    ids: List[UUID] = Field(..., min_length=1, max_length=100)
