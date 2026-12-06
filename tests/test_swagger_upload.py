"""HTTP/OpenAPI regression checks using in-memory tables/storage; no production writes."""
import copy
import importlib
import json
import logging
import sys
import types
import unittest
from unittest.mock import patch

from fastapi import Depends, FastAPI, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from fastapi.testclient import TestClient

from test_request_fixes import Bucket, Database

STUDENT = '00000000-0000-0000-0000-000000000001'
OTHER = '00000000-0000-0000-0000-000000000002'
ADMIN = '00000000-0000-0000-0000-000000000003'
bearer = HTTPBearer(auto_error=False)


def authenticate(credentials: HTTPAuthorizationCredentials = Depends(bearer)):
    tokens = {'student-token': {'sub': STUDENT, 'role': 'student'},
              'admin-token': {'sub': ADMIN, 'role': 'admin'}}
    if not credentials or credentials.credentials not in tokens:
        raise HTTPException(401, 'Sign in first.')
    return tokens[credentials.credentials]


config, security = types.ModuleType('config'), types.ModuleType('security')
config.logger, config.supabase = logging.getLogger('swagger-test'), None
security.verify_bearer_token = authenticate
with patch.dict(sys.modules, {'config': config, 'security': security}):
    sync = importlib.import_module('routes.sync')
    requests = importlib.import_module('routes.requests')


class Storage(Bucket):
    def upload(self, path, file, file_options):
        self.db.upload_calls += 1
        if self.db.fail_upload == self.db.upload_calls:
            raise OSError('simulated storage failure')
        return super().upload(path, file, file_options)

    def remove(self, paths):
        self.db.removed.extend(paths)
        for path in paths:
            self.db.objects.pop(path, None)


def make_app(db):
    sync.supabase = requests.supabase = db
    app = FastAPI()
    app.include_router(requests.router)
    app.include_router(sync.router)
    return app


class SwaggerUploadTests(unittest.TestCase):
    def setUp(self):
        self.db = Database()
        self.db.upload_calls, self.db.fail_upload, self.db.removed = 0, None, []
        self.db.storage = types.SimpleNamespace(from_=lambda _: Storage(self.db))
        self.requirements = [
            {'id': 'id-images', 'label': 'Valid ID (front and back)', 'required': True,
             'types': ['pdf', 'jpg', 'png'], 'maxMB': 5},
            {'id': 'clearance', 'label': 'Accomplished clearance form', 'required': True,
             'types': ['pdf', 'jpg', 'png'], 'maxMB': 5},
        ]
        self.db.rows = {
            'users': [{'id': id, 'name': 'Demo Student', 'student_no': '001', 'role': role}
                      for id, role in [(STUDENT, 'student'), (OTHER, 'student'), (ADMIN, 'admin')]],
            'catalog': [{'id': 'd0', 'name': 'TOR', 'enabled': True, 'price': 200, 'days': 7,
                         'reqs': copy.deepcopy(self.requirements)}],
            'requests': [], 'notifs': [],
        }
        self.app = make_app(self.db)
        self.client = TestClient(self.app)
        self.headers = {'Authorization': 'Bearer student-token'}
        self.data = {'docId': 'd0', 'purpose': 'Scholarship', 'copies': '1',
                     'requirementIds': json.dumps(['id-images', 'id-images', 'clearance'])}
        self.files = [('files', ('front.jpg', b'\xff\xd8\xff front', 'image/jpeg')),
                      ('files', ('back.jpg', b'\xff\xd8\xff back', 'image/jpeg')),
                      ('files', ('clearance.pdf', b'%PDF-1.7 clearance', 'application/pdf'))]

    def post(self, **kwargs):
        return self.client.post('/api/requests/upload', headers=kwargs.pop('headers', self.headers),
                                data=kwargs.pop('data', self.data), files=kwargs.pop('files', self.files), **kwargs)

    def test_openapi_exposes_file_picker_and_keeps_json_endpoint(self):
        spec = self.client.get('/openapi.json').json()
        upload = spec['paths']['/api/requests/upload']['post']
        body = upload['requestBody']['content']['multipart/form-data']['schema']
        fields = spec['components']['schemas'][body['$ref'].split('/')[-1]]['properties']
        file_schema = fields['files']
        self.assertEqual(file_schema['type'], 'array')
        self.assertEqual(file_schema['items'], {'type': 'string', 'format': 'binary'})
        self.assertIn('requirementIds', fields)
        self.assertIn('security', upload)
        self.assertIn('application/json', spec['paths']['/api/requests']['post']['requestBody']['content'])

    def test_three_files_are_grouped_and_saved_submitted(self):
        response = self.post(data={**self.data, 'status': 'Released', 'price': '0', 'uid': OTHER})
        self.assertEqual(response.status_code, 201, response.text)
        record = response.json()
        self.assertEqual(record['status'], 'Submitted')
        self.assertEqual(record['uid'], STUDENT)
        self.assertEqual(record['price'], 200)
        self.assertEqual(record['files']['id-images']['state'], 'Pending')
        self.assertEqual(len(record['files']['id-images']['attachments']), 2)
        self.assertEqual(self.db.upload_calls, 3)
        self.assertEqual(len(self.db.rows['requests']), 1)
        self.assertEqual(len(self.db.rows['notifs']), 2)
        self.assertTrue(all(path.startswith(f"{STUDENT}/{record['id']}/") for path in self.db.objects))

    def test_swagger_comma_separated_requirement_mapping_is_accepted(self):
        response = self.post(data={**self.data, 'requirementIds': 'id-images,id-images,clearance'})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(len(response.json()['files']['id-images']['attachments']), 2)

    def test_document_without_required_files_can_omit_uploads(self):
        self.db.rows['catalog'][0]['reqs'] = []
        response = self.post(files=[], data={'docId': 'd0', 'purpose': 'School', 'copies': '1'})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()['files'], {})
        self.assertEqual(self.db.upload_calls, 0)

    def test_one_id_pdf_is_accepted(self):
        files = [('files', ('id.pdf', b'%PDF-1.7 both sides', 'application/pdf')), self.files[-1]]
        response = self.post(files=files, data={**self.data, 'requirementIds': '["id-images", "clearance"]'})
        self.assertEqual(response.status_code, 201, response.text)

    def test_missing_login_has_no_storage_or_database_writes(self):
        response = self.post(headers={})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.db.upload_calls, 0)
        self.assertEqual(self.db.rows['requests'], [])

    def test_student_cannot_upload_for_another_student(self):
        self.assertEqual(self.post(data={**self.data, 'studentId': OTHER}).status_code, 403)
        self.assertEqual(self.db.upload_calls, 0)

    def test_registrar_can_submit_for_selected_student_only(self):
        headers = {'Authorization': 'Bearer admin-token'}
        self.assertEqual(self.post(headers=headers).status_code, 400)
        self.assertEqual(self.post(headers=headers, data={**self.data, 'studentId': ADMIN}).status_code, 400)
        response = self.post(headers=headers, data={**self.data, 'studentId': OTHER})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()['uid'], OTHER)
        self.assertEqual(response.json()['status'], 'Submitted')

    def test_bad_mapping_or_catalog_id_does_not_upload(self):
        for updates in [{'requirementIds': 'not json'}, {'requirementIds': '{}'},
                        {'requirementIds': '["id-images"]'},
                        {'requirementIds': '["unknown", "id-images", "clearance"]'}, {'docId': 'missing'}]:
            with self.subTest(updates=updates):
                self.assertEqual(self.post(data={**self.data, **updates}).status_code, 400)
                self.assertEqual(self.db.upload_calls, 0)

    def test_single_id_image_or_missing_clearance_does_not_upload(self):
        response = self.post(files=self.files[:1]+self.files[-1:],
                             data={**self.data, 'requirementIds': '["id-images", "clearance"]'})
        self.assertEqual(response.status_code, 400)
        response = self.post(files=self.files[:2], data={**self.data, 'requirementIds': '["id-images", "id-images"]'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.db.upload_calls, 0)

    def test_invalid_last_file_is_rejected_before_first_storage_write(self):
        self.files[-1] = ('files', ('clearance.pdf', b'not a PDF', 'application/pdf'))
        self.assertEqual(self.post().status_code, 400)
        self.assertEqual(self.db.upload_calls, 0)

    def test_size_limit_copies_and_disabled_document(self):
        self.db.rows['catalog'][0]['reqs'][-1]['maxMB'] = .000001
        self.assertEqual(self.post().status_code, 413)
        self.assertEqual(self.db.upload_calls, 0)
        self.assertEqual(self.post(data={**self.data, 'copies': '11'}).status_code, 422)
        self.db.rows['catalog'][0]['enabled'] = False
        self.assertEqual(self.post().status_code, 400)

    def test_mid_upload_failure_removes_only_new_objects(self):
        self.db.objects['existing-object'] = {'size': 10, 'mimetype': 'application/pdf'}
        self.db.fail_upload = 2
        self.assertEqual(self.post().status_code, 502)
        self.assertEqual(set(self.db.objects), {'existing-object'})
        self.assertEqual(self.db.rows['requests'], [])
        self.assertTrue(self.db.removed)

    def test_ambiguous_request_insert_failure_keeps_files(self):
        with patch.object(requests, 'create_request', side_effect=HTTPException(503, 'Try again.')):
            self.assertEqual(self.post().status_code, 503)
        self.assertEqual(len(self.db.objects), 3)
        self.assertEqual(self.db.removed, [])

    def test_json_request_creation_still_works(self):
        self.db.rows['catalog'][0]['reqs'] = []
        response = self.client.post('/api/requests', headers=self.headers,
                                    json={'uid': STUDENT, 'studentName': 'Ignored', 'studentNo': 'Ignored',
                                          'docId': 'd0', 'type': 'Ignored', 'purpose': 'School', 'copies': 1})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.json()['studentName'], 'Demo Student')


if __name__ == '__main__':
    unittest.main()
