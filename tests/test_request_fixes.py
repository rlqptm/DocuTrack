"""Offline regression checks. No production network or credentials are used."""
import asyncio
import copy
import importlib.util
import io
import json
import logging
import sys
import types
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from fastapi import HTTPException, UploadFile
from starlette.datastructures import Headers

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
import request_rules as rules
from schemas import AppStatePayload, NotificationReadPayload, RequestCreatePayload, RequestPatchPayload


def load_route(name, filename):
    config = types.ModuleType("config")
    config.logger, config.supabase = logging.getLogger("offline-test"), None
    security = types.ModuleType("security")
    security.verify_bearer_token = lambda: {}
    with patch.dict(sys.modules, {"config": config, "security": security}):
        spec = importlib.util.spec_from_file_location(name, ROOT / "backend" / "routes" / filename)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    return module


sync = load_route("test_sync", "sync.py")
requests = load_route("test_requests", "requests.py")


class Query:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.action = db, table, [], "select"

    def select(self, *_):
        return self

    def eq(self, key, value):
        if key in {"files", "history", "pickup"} and isinstance(value, str):
            value = json.loads(value)
        self.filters.append((key, value))
        return self

    def in_(self, key, values):
        self.filters.append((key, set(values)))
        return self

    def is_(self, key, _):
        self.filters.append((key, None))
        return self

    def update(self, value):
        self.action, self.value = "update", copy.deepcopy(value)
        return self

    def insert(self, value):
        self.action, self.value = "insert", copy.deepcopy(value)
        return self

    def upsert(self, value, ignore_duplicates=False):
        self.ignore_duplicates = ignore_duplicates
        self.action, self.value = "upsert", copy.deepcopy(value)
        return self

    def execute(self):
        rows = self.db.rows.setdefault(self.table, [])
        if self.action == "update" and self.db.before_update:
            callback, self.db.before_update = self.db.before_update, None
            callback(rows)
        matched = [r for r in rows if all(r.get(k) in v if isinstance(v, set) else r.get(k) == v for k, v in self.filters)]
        if self.action == "update":
            for row in matched:
                row.update(self.value)
        elif self.action in {"insert", "upsert"}:
            values = self.value if isinstance(self.value, list) else [self.value]
            for value in values:
                old = next((r for r in rows if r["id"] == value["id"]), None)
                if old and self.action == "insert":
                    raise ValueError("duplicate id")
                if old:
                    if self.action == "upsert" and self.ignore_duplicates:
                        continue
                    old.update(value)
                else:
                    rows.append(value)
            matched = values
        return types.SimpleNamespace(data=copy.deepcopy(matched))


class Bucket:
    def __init__(self, db):
        self.db = db

    def list(self, folder, options):
        if self.db.storage_down:
            raise OSError("offline")
        return [{"id": path, "name": path.rsplit("/", 1)[1], "metadata": meta}
                for path, meta in self.db.objects.items() if path.rsplit("/", 1)[0] == folder]

    def upload(self, path, file, file_options):
        self.db.upload_options = file_options
        if path in self.db.objects and file_options.get("upsert") != "true":
            raise ValueError("already exists")
        self.db.objects[path] = {"size": len(file), "mimetype": file_options["content-type"]}


class Database:
    def __init__(self):
        self.rows, self.objects = {}, {}
        self.storage_down, self.before_update, self.rpc_result = False, None, None
        self.storage = types.SimpleNamespace(from_=lambda _: Bucket(self))

    def table(self, table):
        return Query(self, table)

    def rpc(self, name, params):
        self.rpc_call = (name, params)
        # The SQL function needs a real Postgres integration test; this checks Python delegation.
        return types.SimpleNamespace(execute=lambda: types.SimpleNamespace(data=self.rpc_result or []))


class RequestFixTests(unittest.TestCase):
    def setUp(self):
        self.db = Database()
        self.claims = {"sub": "student1", "role": "student"}
        self.q = {"id": "q1", "label": "Clearance", "required": True,
                  "types": ["pdf", "jpg", "png"], "maxMB": 5}
        self.old = {"path": "student1/R1/q1/old", "name": "old.pdf", "size": 100,
                    "state": "Rejected", "reason": "Unclear scan"}
        self.row = {"id": "R1", "uid": "student1", "student_name": "Demo", "student_no": "123",
                    "doc_id": "d1", "type": "TOR", "purpose": "School", "copies": 1, "price": 200,
                    "days": 7, "reqs": [self.q], "files": {"q1": self.old}, "status": "Action needed",
                    "history": [{"status": "Action needed", "at": 1}], "pickup": None, "deny_reason": None}
        self.db.rows = {"requests": [copy.deepcopy(self.row)], "notifs": [],
                        "users": [{"id": "student1", "name": "Demo", "student_no": "123"}],
                        "catalog": [{"id": "d1", "enabled": True, "name": "TOR", "price": 200,
                                     "days": 7, "reqs": [self.q]}],
                        "pickup_settings": [{"id": 1, "days": list(range(7)), "closed": [],
                                             "extra": [], "limit": 1}]}
        self.new = {"path": "student1/R1/q1/new", "name": "new.pdf", "state": "Verified", "size": 1}
        self.db.objects[self.new["path"]] = {"size": 1000, "mimetype": "application/pdf"}
        sync.supabase = requests.supabase = self.db

    def state(self, item):
        return AppStatePayload(catalog=[], requests=[item], notifs=[], pickup={})

    def incoming(self, **updates):
        return {**requests.to_api_request(self.row), **updates}

    def test_notification_read_only_updates_own_recipient(self):
        ids = [f"00000000-0000-0000-0000-{i:012d}" for i in range(1, 4)]
        self.db.rows["notifs"] = [
            {"id": ids[0], "uid": "student1", "to": "student", "read": False},
            {"id": ids[1], "uid": "student2", "to": "student", "read": False},
            {"id": ids[2], "uid": None, "to": "admin", "read": False},
        ]
        result = sync.mark_notifications_read(NotificationReadPayload(ids=ids), self.claims)
        self.assertEqual(result["read_ids"], [ids[0]])
        self.assertEqual([n["read"] for n in self.db.rows["notifs"]], [True, False, False])
        result = sync.mark_notifications_read(NotificationReadPayload(ids=ids), {"sub": "registrar", "role": "admin"})
        self.assertEqual(result["read_ids"], [ids[2]])
        self.assertFalse(self.db.rows["notifs"][1]["read"])

    def test_stale_state_cannot_reset_read_notification_or_replace_text(self):
        old = {"id": "00000000-0000-0000-0000-000000000001", "uid": "student1",
               "to": "student", "text": "Original", "read": True}
        self.db.rows["notifs"] = [copy.deepcopy(old)]
        state = AppStatePayload(catalog=[], requests=[], pickup={}, notifs=[{**old, "read": False, "text": "Stale"}])
        sync.save_state(state, self.claims)
        self.assertEqual(self.db.rows["notifs"], [old])

    def test_notification_reads_do_not_resave_requests(self):
        id = "00000000-0000-0000-0000-000000000001"
        self.db.rows["notifs"] = [{"id": id, "uid": "student1", "to": "student", "read": False}]
        self.db.rows["requests"] = [copy.deepcopy(self.row)]
        sync.mark_notifications_read(NotificationReadPayload(ids=[id]), self.claims)
        self.assertEqual(self.db.rows["requests"], [self.row])
        self.assertTrue(self.db.rows["notifs"][0]["read"])

    def test_empty_replacement_rejected(self):
        with self.assertRaises(HTTPException) as caught:
            rules.student_changes(self.db, self.row, {"status": "Under review", "files": {"q1": {}}}, "student1")
        self.assertEqual(caught.exception.status_code, 400)

    def test_missing_replacement_stays_rejected(self):
        with self.assertRaises(HTTPException):
            rules.student_changes(self.db, self.row, {"status": "Under review", "files": {}}, "student1")

    def test_unchanged_file_cannot_self_verify(self):
        result = rules.merge_student_files(self.db, self.row, {"q1": {**self.old, "state": "Verified"}}, "student1")
        self.assertEqual(result["q1"], self.old)

    def test_nonexistent_file_rejected(self):
        with self.assertRaises(HTTPException):
            rules.checked_files(self.db, {"path": "student1/R1/q1/missing"}, self.q, "student1", "R1")

    def test_wrong_owner_request_requirement_and_duplicate_paths_rejected(self):
        for path in ["student2/R1/q1/new", "student1/R2/q1/new", "student1/R1/q2/new", "student1/R1/q1/../x"]:
            with self.subTest(path=path), self.assertRaises(HTTPException):
                rules.checked_files(self.db, {"path": path}, self.q, "student1", "R1")
        with self.assertRaises(HTTPException):
            rules.checked_files(self.db, {"attachments": [self.new, self.new]}, self.q, "student1", "R1")

    def test_stored_size_and_type_used(self):
        saved = rules.checked_files(self.db, self.new, self.q, "student1", "R1")
        self.assertEqual((saved["state"], saved["size"], saved["reason"]), ("Pending", 1000, ""))
        for meta in [{"size": 9000000, "mimetype": "application/pdf"},
                     {"size": 1000, "mimetype": "text/html"}, {"size": 0, "mimetype": "application/pdf"}]:
            self.db.objects[self.new["path"]] = meta
            with self.assertRaises(HTTPException):
                rules.checked_files(self.db, self.new, self.q, "student1", "R1")

    def test_storage_outage_fails_closed(self):
        self.db.storage_down = True
        with self.assertRaises(HTTPException) as caught:
            rules.checked_files(self.db, self.new, self.q, "student1", "R1")
        self.assertEqual(caught.exception.status_code, 502)

    def test_front_and_back_images_or_pdf(self):
        requirement = {**self.q, "label": "Valid ID (front and back)"}
        self.db.objects[self.new["path"]]["mimetype"] = "image/jpeg"
        with self.assertRaises(HTTPException):
            rules.checked_files(self.db, self.new, requirement, "student1", "R1")
        back = {"path": "student1/R1/q1/back", "name": "back.jpg"}
        self.db.objects[back["path"]] = {"size": 200, "mimetype": "image/jpeg"}
        result = rules.checked_files(self.db, {"attachments": [self.new, back]}, requirement, "student1", "R1")
        self.assertEqual(len(result["attachments"]), 2)
        self.db.objects[self.new["path"]]["mimetype"] = "application/pdf"
        self.assertEqual(rules.checked_files(self.db, self.new, requirement, "student1", "R1")["state"], "Pending")

    def test_state_replacement_saved_as_pending_and_under_review(self):
        sync.save_state(self.state(self.incoming(status="Under review", files={"q1": self.new})), self.claims)
        saved = self.db.rows["requests"][0]
        self.assertEqual((saved["status"], saved["files"]["q1"]["state"]), ("Under review", "Pending"))
        self.assertEqual(len(saved["history"]), 2)

    def test_cancel_eligible_request(self):
        sync.save_state(self.state(self.incoming(status="Cancelled")), self.claims)
        self.assertEqual(self.db.rows["requests"][0]["status"], "Cancelled")

    def test_student_cannot_release(self):
        with self.assertRaises(HTTPException):
            sync.save_state(self.state(self.incoming(status="Released")), self.claims)
        self.assertEqual(self.db.rows["requests"][0]["status"], "Action needed")

    def test_registrar_fields_preserved(self):
        sync.save_state(self.state(self.incoming(price=0, reqs=[], studentName="Imposter", denyReason="fake")), self.claims)
        self.assertEqual(self.db.rows["requests"][0], self.row)

    def test_verified_file_cannot_be_replaced(self):
        self.row["files"]["q1"]["state"] = "Verified"
        with self.assertRaises(HTTPException):
            rules.merge_student_files(self.db, self.row, {"q1": self.new}, "student1")

    def test_closed_request_files_unchanged(self):
        self.row["status"] = "Released"
        with self.assertRaises(HTTPException):
            rules.merge_student_files(self.db, self.row, {"q1": self.new}, "student1")

    def test_patch_cannot_self_verify(self):
        saved = requests.update_request("R1", RequestPatchPayload(files={"q1": {**self.old, "state": "Verified"}}), self.claims)
        self.assertEqual(saved["files"]["q1"]["state"], "Rejected")

    def test_patch_accepts_valid_replacement(self):
        saved = requests.update_request("R1", RequestPatchPayload(status="Under review", files={"q1": self.new}), self.claims)
        self.assertEqual((saved["status"], saved["files"]["q1"]["state"]), ("Under review", "Pending"))

    def test_patch_denies_other_student(self):
        with self.assertRaises(HTTPException) as caught:
            requests.update_request("R1", RequestPatchPayload(files={}), {"sub": "student2", "role": "student"})
        self.assertEqual(caught.exception.status_code, 403)

    def test_patch_registrar_can_verify(self):
        saved = requests.update_request("R1", RequestPatchPayload(files={"q1": {**self.old, "state": "Verified"}}),
                                        {"sub": "registrar", "role": "admin"})
        self.assertEqual(saved["files"]["q1"]["state"], "Verified")

    def new_item(self):
        return self.incoming(status="Released", history=[{"status": "Released", "at": 0}], price=0,
                             files={"q1": self.new}, studentName="Imposter", reqs=[])

    def test_creation_uses_server_catalog_identity_and_states(self):
        row = rules.student_new_request(self.db, self.new_item(), "student1")
        self.assertEqual((row["status"], row["price"], row["student_name"]), ("Submitted", 200, "Demo"))
        self.assertEqual(row["files"]["q1"]["state"], "Pending")
        self.assertEqual(row["reqs"], [self.q])
        self.assertEqual(row["history"][0]["status"], "Submitted")

    def test_post_uses_same_creation_rules(self):
        self.db.rows["requests"] = []
        result = requests.create_request(RequestCreatePayload(**self.new_item()), self.claims)
        self.assertEqual((result["status"], result["files"]["q1"]["state"]), ("Submitted", "Pending"))

    def test_post_does_not_resave_an_unrelated_stale_request(self):
        old = copy.deepcopy(self.db.rows["requests"][0])
        old["status"] = "Under review"
        self.db.rows["requests"] = [old]
        item = self.new_item()
        item["id"] = "R2"
        item["files"]["q1"]["path"] = "student1/R2/q1/new"
        self.db.objects["student1/R2/q1/new"] = {"size": 1000, "mimetype": "application/pdf"}
        result = requests.create_request(RequestCreatePayload(**item), self.claims)
        self.assertEqual(result["id"], "R2")
        self.assertEqual(self.db.rows["requests"][0], old)
        self.assertEqual(len(self.db.rows["notifs"]), 2)

    def test_retrying_same_submission_does_not_duplicate_request_or_notifications(self):
        self.db.rows["requests"] = []
        payload = RequestCreatePayload(**self.new_item())
        first = requests.create_request(payload, self.claims)
        again = requests.create_request(payload, self.claims)
        self.assertEqual(first, again)
        self.assertEqual(len(self.db.rows["requests"]), 1)
        self.assertEqual(len(self.db.rows["notifs"]), 2)

    def test_existing_reference_cannot_overwrite_or_reveal_another_student(self):
        self.db.rows["requests"][0]["uid"] = "student2"
        before = copy.deepcopy(self.db.rows["requests"])
        with self.assertRaises(HTTPException) as caught:
            requests.create_request(RequestCreatePayload(**self.new_item()), self.claims)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(self.db.rows["requests"], before)

    def test_retry_cannot_replace_an_existing_request_with_changed_details(self):
        self.db.rows["requests"] = []
        requests.create_request(RequestCreatePayload(**self.new_item()), self.claims)
        item = self.new_item()
        item["purpose"] = "Different request"
        with self.assertRaises(HTTPException) as caught:
            requests.create_request(RequestCreatePayload(**item), self.claims)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(len(self.db.rows["requests"]), 1)

    def test_state_creation_uses_same_rules(self):
        self.db.rows["requests"] = []
        sync.save_state(self.state(self.new_item()), self.claims)
        self.assertEqual(self.db.rows["requests"][0]["files"]["q1"]["state"], "Pending")

    def test_missing_required_file_or_unknown_requirement_rejected(self):
        for files in [{}, {"unknown": self.new}]:
            with self.subTest(files=files), self.assertRaises(HTTPException):
                rules.student_new_request(self.db, self.incoming(files=files), "student1")

    def test_duplicate_id_does_not_overwrite_another_student(self):
        self.db.rows["requests"][0]["uid"] = "student2"
        before = copy.deepcopy(self.db.rows["requests"])
        with self.assertRaises(HTTPException) as caught:
            sync.save_state(self.state(self.new_item()), self.claims)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(self.db.rows["requests"], before)

    def test_same_status_file_review_race_returns_conflict(self):
        self.db.before_update = lambda rows: rows[0]["files"]["q1"].update(state="Verified")
        with self.assertRaises(HTTPException) as caught:
            sync.save_state(self.state(self.incoming(status="Under review", files={"q1": self.new})), self.claims)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(self.db.rows["requests"][0]["files"]["q1"]["state"], "Verified")

    def test_changed_status_race_returns_conflict(self):
        self.db.before_update = lambda rows: rows[0].update(status="Processing")
        with self.assertRaises(HTTPException) as caught:
            sync.save_state(self.state(self.incoming(status="Cancelled")), self.claims)
        self.assertEqual(caught.exception.status_code, 409)
        self.assertEqual(self.db.rows["requests"][0]["status"], "Processing")

    def pickup_day(self):
        return (datetime.now(ZoneInfo("Asia/Manila")).date() + timedelta(days=1)).isoformat()

    def test_pickup_date_and_capacity_validation(self):
        row = {**self.row, "status": "Ready for pickup"}
        chosen = self.pickup_day()
        self.assertEqual(rules.checked_pickup(self.db, row, {"date": chosen})["date"], chosen)

    def test_pickup_invalid_closed_full_or_nonready_rejected(self):
        chosen = self.pickup_day()
        row = {**self.row, "status": "Ready for pickup"}
        for value in [None, {}, {"date": "bad"}, {"date": "2020-01-01"}]:
            with self.subTest(value=value), self.assertRaises(HTTPException):
                rules.checked_pickup(self.db, row, value)
        with self.assertRaises(HTTPException):
            rules.checked_pickup(self.db, self.row, {"date": chosen})
        self.db.rows["pickup_settings"][0]["closed"] = [chosen]
        with self.assertRaises(HTTPException):
            rules.checked_pickup(self.db, row, {"date": chosen})
        self.db.rows["pickup_settings"][0]["closed"] = []
        self.db.rows["requests"].append({"id": "other", "status": "Ready for pickup", "pickup": {"date": chosen}})
        with self.assertRaises(HTTPException) as caught:
            rules.checked_pickup(self.db, row, {"date": chosen})
        self.assertEqual(caught.exception.status_code, 409)

    def test_student_cannot_reschedule_through_state_or_patch(self):
        self.row["status"] = "Ready for pickup"
        self.row["pickup"] = {"date": "2020-01-01"}
        self.db.rows["requests"] = [copy.deepcopy(self.row)]
        payload = {"date": self.pickup_day()}
        for action in [
            lambda: sync.save_state(self.state(self.incoming(pickup=payload)), self.claims),
            lambda: requests.update_request("R1", RequestPatchPayload(pickup=payload), self.claims),
        ]:
            with self.assertRaises(HTTPException) as caught:
                action()
            self.assertEqual(caught.exception.status_code, 403)
        self.assertEqual(self.db.rows["requests"][0]["pickup"], {"date": "2020-01-01"})

    def test_direct_student_save_cannot_change_pickup(self):
        row = {**self.row, "status": "Ready for pickup"}
        with self.assertRaises(HTTPException) as caught:
            rules.save_student_changes(self.db, row, {"pickup": {"date": self.pickup_day()}}, "student1")
        self.assertEqual(caught.exception.status_code, 403)

    def test_overdue_cutoff_keeps_status_ready(self):
        row = {**self.row, "status": "Ready for pickup", "pickup": {"date": "2026-12-04"}}
        self.assertFalse(rules.is_overdue_pickup(row, date(2026, 12, 4)))
        self.assertTrue(rules.is_overdue_pickup(row, date(2026, 12, 5)))
        self.assertEqual(row["status"], "Ready for pickup")
        self.assertFalse(rules.is_overdue_pickup({**row, "status": "Released"}, date(2026, 12, 5)))
        for pickup in [None, {}, {"date": "invalid"}, {"date": "2026-12-06"}]:
            self.assertFalse(rules.is_overdue_pickup({**row, "pickup": pickup}, date(2026, 12, 5)))

    def test_overdue_notification_once_and_read_receipt_survives_reload(self):
        row = {**self.row, "status": "Ready for pickup", "pickup": {"date": "2020-01-01"}}
        self.db.rows["requests"] = [copy.deepcopy(row)]
        sync.ensure_overdue_notifications([row])
        first = copy.deepcopy(self.db.rows["notifs"][0])
        self.assertEqual(first["uid"], row["uid"])
        self.assertEqual(first["rid"], row["id"])
        self.assertIn("still unclaimed", first["text"])
        self.db.rows["notifs"][0]["read"] = True
        sync.ensure_overdue_notifications([row])
        self.assertEqual(len(self.db.rows["notifs"]), 1)
        self.assertTrue(self.db.rows["notifs"][0]["read"])
        self.assertEqual(self.db.rows["notifs"][0]["at"], first["at"])
        self.assertEqual(self.db.rows["requests"], [row])

    def test_loading_state_creates_one_reminder_without_changing_request(self):
        self.row["status"] = "Ready for pickup"
        self.row["pickup"] = {"date": "2020-01-01"}
        self.db.rows["requests"] = [copy.deepcopy(self.row)]
        first = sync.get_state(self.claims)
        second = sync.get_state(self.claims)
        self.assertEqual(len(first.notifs), 1)
        self.assertEqual(len(second.notifs), 1)
        self.assertEqual(first.notifs[0]["id"], second.notifs[0]["id"])
        self.assertEqual(second.requests[0]["status"], "Ready for pickup")
        self.assertEqual(second.requests[0]["pickup"]["date"], "2020-01-01")

    def test_released_or_unscheduled_requests_have_no_overdue_notification(self):
        sync.ensure_overdue_notifications([
            {**self.row, "status": "Released", "pickup": {"date": "2020-01-01"}},
            {**self.row, "status": "Ready for pickup", "pickup": None},
        ])
        self.assertEqual(self.db.rows.get("notifs", []), [])

    def test_upload_cannot_overwrite_an_existing_file(self):
        upload = UploadFile(io.BytesIO(b"%PDF-1.7 test"), filename="new.pdf", headers=Headers({"content-type": "application/pdf"}))
        with self.assertRaises(HTTPException):
            asyncio.run(sync.upload_file(path=self.new["path"], fileId="new", file=upload, claims=self.claims))
        self.assertEqual(self.db.upload_options["upsert"], "false")
        self.assertEqual(self.db.objects[self.new["path"]]["size"], 1000)

    def test_upload_rejects_wrong_content_or_empty_file(self):
        for body in [b"", b"not a PDF"]:
            upload = UploadFile(io.BytesIO(body), filename="test.pdf", headers=Headers({"content-type": "application/pdf"}))
            with self.subTest(body=body), self.assertRaises(HTTPException) as caught:
                asyncio.run(sync.upload_file(path="student1/R1/q1/test", fileId="test", file=upload, claims=self.claims))
            self.assertEqual(caught.exception.status_code, 400)
        self.assertNotIn("student1/R1/q1/test", self.db.objects)

    def test_valid_upload_is_saved_without_overwrite(self):
        upload = UploadFile(io.BytesIO(b"%PDF-1.7 test"), filename="test.pdf", headers=Headers({"content-type": "application/pdf"}))
        saved = asyncio.run(sync.upload_file(path="student1/R1/q1/test", fileId="test", file=upload, claims=self.claims))
        self.assertEqual(saved.path, "student1/R1/q1/test")
        self.assertEqual(self.db.upload_options["upsert"], "false")


if __name__ == "__main__":
    unittest.main()


