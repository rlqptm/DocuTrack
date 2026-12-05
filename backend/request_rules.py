"""Student request rules shared by state sync and the request API."""
import json
import re
import time
from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import HTTPException

CANCELLABLE = {"Submitted", "Under review", "Action needed"}
BAD_FILES = {"Rejected", "Needs resubmission"}
MIME_TYPES = {"application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png"}


def file_paths(entry):
    if not isinstance(entry, dict):
        return ()
    files = entry.get("attachments", [entry])
    if not isinstance(files, list):
        return ()
    return tuple(f.get("path") for f in files if isinstance(f, dict))


def checked_files(db, entry, requirement, user_id, request_id):
    """Use stored object metadata; never trust the browser's size, state or reason."""
    if not isinstance(entry, dict):
        raise HTTPException(400, "Choose a valid uploaded file.")
    files = entry.get("attachments", [entry])
    if not isinstance(files, list) or not files or len(files) > 20:
        raise HTTPException(400, "Choose between 1 and 20 files per requirement.")
    prefix = f"{user_id}/{request_id}/{requirement['id']}/"
    checked, seen = [], set()
    allowed = {"jpg" if t == "jpeg" else t for t in requirement.get("types", ["pdf", "jpg", "png"])}
    max_size = float(requirement.get("maxMB", 5)) * 1048576
    for item in files:
        path = item.get("path") if isinstance(item, dict) else None
        if (not isinstance(path, str) or not path.startswith(prefix)
                or len(path.split("/")) != 4 or any(p in {"", ".", ".."} for p in path.split("/"))
                or "\\" in path or "%" in path or path in seen):
            raise HTTPException(400, "Each file must belong to this student, request and requirement.")
        seen.add(path)
        folder, name = path.rsplit("/", 1)
        try:
            objects = db.storage.from_("docutrack-files").list(folder, {"search": name, "limit": 100})
        except Exception:
            raise HTTPException(502, "Could not check uploaded files. Try again.") from None
        obj = next((o for o in objects if o.get("name") == name and o.get("id")), None)
        if not obj:
            raise HTTPException(400, "An uploaded file was not found. Upload it again.")
        meta = obj.get("metadata") or {}
        mime = meta.get("mimetype") or meta.get("contentType")
        size = meta.get("size")
        if (mime not in MIME_TYPES or MIME_TYPES[mime] not in allowed
                or not isinstance(size, (int, float)) or size <= 0 or size > max_size):
            raise HTTPException(400, "A file has an unsupported format or exceeds the allowed size.")
        checked.append({"fileId": name, "path": path, "size": size,
                        "name": str(item.get("name") or name)[:255]})
    # The existing UI permits two ID images or one PDF containing both sides.
    if re.search(r"front.*back", requirement.get("label", ""), re.I):
        if len(checked) < 2 and MIME_TYPES[mime] != "pdf":
            raise HTTPException(400, "Upload both ID images, or one PDF containing both sides.")
    result = dict(checked[-1], state="Pending", reason="")
    if len(checked) > 1:
        result["attachments"] = checked
    return result


def merge_student_files(db, existing, incoming, user_id):
    stored = existing.get("files") or {}
    if not isinstance(incoming, dict):
        raise HTTPException(400, "Files must be grouped by requirement.")
    requirements = {q["id"]: q for q in existing.get("reqs", [])}
    if set(incoming) - set(requirements):
        raise HTTPException(400, "Unknown file requirement. Reload the request.")
    merged = dict(stored)
    for qid, entry in incoming.items():
        old = stored.get(qid)
        # The current UI sends existing metadata with every save. Keep registrar states intact.
        if old is not None and file_paths(entry) == file_paths(old):
            continue
        if existing["status"] not in CANCELLABLE:
            raise HTTPException(409, "Files can no longer be changed on this request.")
        if old is not None and old.get("state") not in BAD_FILES:
            raise HTTPException(403, "Only returned or rejected files can be replaced.")
        merged[qid] = checked_files(db, entry, requirements[qid], user_id, existing["id"])
    return merged


def student_new_request(db, item, user_id):
    """Build authoritative requirements, fees, identity, file states and initial history."""
    request_id = item.get("id")
    if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", request_id):
        raise HTTPException(400, "Invalid request reference.")
    docs = db.table("catalog").select("*").eq("id", item.get("docId")).execute().data
    if not docs or not docs[0].get("enabled", True):
        raise HTTPException(400, "This document is not available. Choose another document.")
    users = db.table("users").select("id,name,student_no").eq("id", user_id).execute().data
    if not users:
        raise HTTPException(401, "Account not found. Sign in again.")
    doc, user = docs[0], users[0]
    copies, purpose = item.get("copies", 1), item.get("purpose", "")
    if type(copies) is not int or not 1 <= copies <= 10 or not isinstance(purpose, str) or not purpose.strip():
        raise HTTPException(400, "Enter a purpose and choose 1 to 10 copies.")
    row = {"id": request_id, "uid": user_id, "student_name": user["name"],
           "student_no": user.get("student_no") or "", "doc_id": doc["id"], "type": doc["name"],
           "purpose": purpose.strip(), "copies": copies, "price": doc.get("price"),
           "days": doc.get("days"), "reqs": doc.get("reqs") or [], "status": "Submitted",
           "deny_reason": None, "pickup": None,
           "history": [{"status": "Submitted", "at": int(time.time() * 1000)}]}
    row["files"] = merge_student_files(db, {**row, "files": {}}, item.get("files", {}), user_id)
    if any(q.get("required") and q["id"] not in row["files"] for q in row["reqs"]):
        raise HTTPException(400, "Upload all required supporting files.")
    return row


def is_overdue_pickup(request, today=None):
    """An uncollected document becomes overdue the day after pickup, in Philippine time."""
    if request.get("status") != "Ready for pickup":
        return False
    value = (request.get("pickup") or {}).get("date")
    try:
        scheduled = date.fromisoformat(value)
    except (TypeError, ValueError):
        return False
    today = today or datetime.now(ZoneInfo("Asia/Manila")).date()
    return value == scheduled.isoformat() and scheduled < today


def checked_pickup(db, existing, pickup):
    if existing["status"] != "Ready for pickup":
        raise HTTPException(409, "Only requests ready for pickup can be rescheduled.")
    value = pickup.get("date") if isinstance(pickup, dict) else None
    try:
        day = date.fromisoformat(value)
    except (ValueError, TypeError):
        raise HTTPException(400, "Choose a valid pickup date.") from None
    if value != day.isoformat() or day <= datetime.now(ZoneInfo("Asia/Manila")).date():
        raise HTTPException(400, "Choose a pickup date after today.")
    settings = db.table("pickup_settings").select("*").eq("id", 1).execute().data
    if not settings:
        raise HTTPException(503, "Pickup settings are unavailable. Contact the registrar.")
    settings = settings[0]
    weekday = (day.weekday() + 1) % 7
    if (value in (settings.get("closed") or []) or not (
            weekday in (settings.get("days") or []) or value in (settings.get("extra") or []))):
        raise HTTPException(400, "The registrar is closed on that date. Choose another day.")
    bookings = db.table("requests").select("id,pickup").eq("status", "Ready for pickup").execute().data
    count = sum(r["id"] != existing["id"] and (r.get("pickup") or {}).get("date") == value for r in bookings)
    if count >= settings["limit"]:
        raise HTTPException(409, "That pickup date is full. Choose another day.")
    return {"date": value, "auto": False, "at": int(time.time() * 1000)}


def student_changes(db, existing, incoming, user_id):
    files = merge_student_files(db, existing, incoming.get("files", existing.get("files") or {}), user_id)
    current, requested = existing["status"], incoming.get("status", existing["status"])
    status = current
    if requested != current:
        if requested == "Cancelled" and current in CANCELLABLE:
            status = "Cancelled"
        elif requested == "Under review" and current == "Action needed":
            if (any(f.get("state") in BAD_FILES for f in files.values()) or any(
                    q.get("required") and not file_paths(files.get(q["id"])) for q in existing.get("reqs", []))):
                raise HTTPException(400, "Replace all returned files before resubmitting.")
            status = "Under review"
        else:
            raise HTTPException(409, "This request changed. Reload before changing its status.")
    history = list(existing.get("history") or [])
    if status != current:
        history.append({"status": status, "at": int(time.time() * 1000)})
    changes = {"status": status, "history": history, "files": files}
    if "pickup" in incoming and incoming["pickup"] != existing.get("pickup"):
        raise HTTPException(403, "Pickup dates are managed by the registrar. Visit the Registrar's Office during office hours for an unclaimed document.")
    return changes


def save_student_changes(db, existing, changes, user_id):
    if all(existing.get(k) == v for k, v in changes.items()):
        return existing
    snapshot = {k: existing.get(k) for k in ("status", "files", "history", "pickup")}
    if "pickup" in changes:
        raise HTTPException(403, "Pickup dates are managed by the registrar.")
    query = db.table("requests").update(changes).eq("id", existing["id"]).eq("uid", user_id)
    for key, value in snapshot.items():
        query = query.is_(key, "null") if value is None else query.eq(
            key, value if key == "status" else json.dumps(value))
    result = query.execute()
    if not result.data:
        raise HTTPException(409, "This request changed or the pickup date is full. Reload and try again.")
    return result.data[0]

