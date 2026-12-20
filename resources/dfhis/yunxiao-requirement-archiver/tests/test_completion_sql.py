"""Offline regression tests: full SQL payloads and preservation of other fields."""
import contextlib
import copy
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import update_yunxiao_completion_fields as delivery


class SqlFieldDeliveryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.sql = "-- 原始注释\r\nSELECT '退药', '$$';\r\n"
        self.file = self.root / 'patch.sql'
        self.file.write_bytes(self.sql.encode('utf-8'))
        (self.root / 'raw.json').write_text('{"id":"item"}')
        self.updates = []
        self.before = {
            'space': {'id': 'project'}, 'workitemType': {'id': 'type'},
            'assignedTo': {'id': 'dev'}, 'participants': [{'id': 'dev'}],
            'customFieldValues': [
                {'fieldName': name, 'values': [{'displayValue': text}]} for name, text in [
                    (delivery.FIELD_CLIENT_CHANGE, 'existing frontend'),
                    (delivery.FIELD_SERVER_CHANGE, 'existing backend'),
                    (delivery.FIELD_DATA_CHANGE, '无'),
                ]
            ],
        }

    def run_delivery(self, *options, truncate=False):
        state = copy.deepcopy(self.before)

        def call(name, args, request_id):
            if name in ('get_current_organization_info', 'get_current_user'):
                return {'lastOrganization': 'org', 'id': 'dev'}
            if name == 'get_work_item':
                return copy.deepcopy(state)
            if name == 'get_work_item_type_field_config':
                return [{'name': row['fieldName'], 'id': row['fieldName']}
                        for row in state['customFieldValues']]
            if name == 'get_work_item_workflow':
                return {'statuses': [{'id': 'test', 'displayName': '开发测试'}]}
            if name == 'update_work_item':
                update = args['updateWorkItemFields']
                self.updates.append(copy.deepcopy(update))
                state['status'] = {'displayName': '开发测试'}
                state['participants'] = [{'id': uid} for uid in update['participants']]
                for field in state['customFieldValues']:
                    value = update.get('customFieldValues', {}).get(field['fieldName'])
                    if value is not None:
                        field['values'] = [{'displayValue': value[:-1] if truncate else value}]
                return {'success': True}
            raise AssertionError('Unexpected network operation: ' + name)

        argv = ['update', '--requirement-dir', str(self.root), *map(str, options)]
        with patch.object(delivery, 'YunxiaoMcp') as client, \
                patch.object(delivery, 'load_dfhis_config', return_value={
                    'yunxiaoMcpUrl': 'https://offline.invalid', 'yunxiaoAccessToken': 'fake'}), \
                patch.object(sys, 'argv', argv), \
                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            client.return_value.call_tool.side_effect = call
            return delivery.main()

    def test_file_payload_is_exact_sql_and_other_fields_are_omitted(self):
        self.assertEqual(0, self.run_delivery('--data-change-file', self.file))
        self.assertEqual({delivery.FIELD_DATA_CHANGE: self.sql}, self.updates[0]['customFieldValues'])

    def test_multiple_files_have_only_sql_and_blank_line_separator(self):
        second = self.root / 'second.sql'
        second.write_text('SELECT 2;\n')
        self.assertEqual(0, self.run_delivery('--data-change-file', self.file, '--data-change-file', second))
        self.assertEqual(self.sql + '\n\nSELECT 2;\n', self.updates[0]['customFieldValues'][delivery.FIELD_DATA_CHANGE])

    def test_append_preserves_existing_sql_without_overwrite_override(self):
        self.before['customFieldValues'][2]['values'][0]['displayValue'] = 'SELECT 1;\n'
        self.assertEqual(0, self.run_delivery('--append-data-file', self.file))
        self.assertEqual('SELECT 1;\n\n\n' + self.sql,
                         self.updates[0]['customFieldValues'][delivery.FIELD_DATA_CHANGE])

    def test_replacing_existing_sql_requires_explicit_override(self):
        self.before['customFieldValues'][2]['values'][0]['displayValue'] = 'SELECT 1;'
        self.assertEqual(1, self.run_delivery('--data-change-file', self.file))
        self.assertEqual([], self.updates)
        self.assertEqual(0, self.run_delivery('--data-change-file', self.file, '--force-overwrite'))

    def test_repeated_append_does_not_duplicate_sql(self):
        self.before['customFieldValues'][2]['values'][0]['displayValue'] = self.sql
        self.assertEqual(0, self.run_delivery('--append-data-file', self.file))
        self.assertEqual(self.sql, self.updates[0]['customFieldValues'][delivery.FIELD_DATA_CHANGE])

    def test_readback_truncation_fails(self):
        self.assertEqual(1, self.run_delivery('--data-change-file', self.file, truncate=True))

    def test_empty_and_missing_files_fail_before_network(self):
        self.file.write_text('')
        for path in [self.file, self.root / 'missing.sql']:
            with self.assertRaises(SystemExit) as error:
                self.run_delivery('--data-change-file', path)
            self.assertEqual(2, error.exception.code)
        self.assertEqual([], self.updates)

    def test_client_append_uses_one_repository_per_line(self):
        self.before['customFieldValues'][0]['values'][0]['displayValue'] = 'df-web-one：feature-example'
        self.assertEqual(0, self.run_delivery('--append-client', 'df-web-two：feature-example'))
        self.assertEqual(
            'df-web-one：feature-example\ndf-web-two：feature-example',
            self.updates[0]['customFieldValues'][delivery.FIELD_CLIENT_CHANGE],
        )

    def test_multiple_current_field_values_preserve_line_separation(self):
        work_item = {'customFieldValues': [{
            'fieldName': delivery.FIELD_CLIENT_CHANGE,
            'values': [{'displayValue': 'df-web-one：feature-example'},
                       {'displayValue': 'df-web-two：feature-example'}],
        }]}
        self.assertEqual(
            'df-web-one：feature-example\ndf-web-two：feature-example',
            delivery.get_current_field_value(work_item, delivery.FIELD_CLIENT_CHANGE),
        )

    def test_ai_modified_defaults_to_yes_when_field_exists(self):
        self.before['customFieldValues'].append({'fieldName': delivery.FIELD_AI_MODIFIED, 'values': []})
        self.assertEqual(0, self.run_delivery('--append-client', 'df-web-two：feature-example'))
        self.assertEqual('是', self.updates[0]['customFieldValues'][delivery.FIELD_AI_MODIFIED])

    def test_ai_modified_can_be_overridden_or_skipped(self):
        self.before['customFieldValues'].append({'fieldName': delivery.FIELD_AI_MODIFIED, 'values': []})
        self.assertEqual(0, self.run_delivery('--append-client', 'df-web-two：feature-example', '--ai-modified', '否'))
        self.assertEqual('否', self.updates[0]['customFieldValues'][delivery.FIELD_AI_MODIFIED])

        self.updates.clear()
        self.assertEqual(0, self.run_delivery('--append-client', 'df-web-two：feature-example', '--ai-modified', ''))
        self.assertNotIn(delivery.FIELD_AI_MODIFIED, self.updates[0]['customFieldValues'])


if __name__ == '__main__':
    unittest.main()
