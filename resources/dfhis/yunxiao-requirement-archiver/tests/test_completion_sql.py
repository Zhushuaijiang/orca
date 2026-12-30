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

    def run_delivery(self, *options, truncate=False, current_user_id='dev'):
        state = copy.deepcopy(self.before)
        self.last_stdout = ''
        self.last_stderr = ''

        def call(name, args, request_id):
            if name in ('get_current_organization_info', 'get_current_user'):
                return {'lastOrganization': 'org', 'id': current_user_id}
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
                if 'assignedTo' in update:
                    state['assignedTo'] = {'id': update['assignedTo']}
                state['participants'] = [{'id': uid} for uid in update['participants']]
                for field in state['customFieldValues']:
                    value = update.get('customFieldValues', {}).get(field['fieldName'])
                    if value is not None:
                        field['values'] = [{'displayValue': value[:-1] if truncate else value}]
                return {'success': True}
            raise AssertionError('Unexpected network operation: ' + name)

        argv = ['update', '--requirement-dir', str(self.root), *map(str, options)]
        out_buf = io.StringIO()
        err_buf = io.StringIO()
        with patch.object(delivery, 'YunxiaoMcp') as client, \
                patch.object(delivery, 'load_dfhis_config', return_value={
                    'yunxiaoMcpUrl': 'https://offline.invalid', 'yunxiaoAccessToken': 'fake'}), \
                patch.object(sys, 'argv', argv), \
                contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
            client.return_value.call_tool.side_effect = call
            rc = delivery.main()
        self.last_stdout = out_buf.getvalue()
        self.last_stderr = err_buf.getvalue()
        return rc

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

    def test_devtest_reassign_different_assignee_blocked_zero_write(self):
        self.before['status'] = {'displayName': '开发测试'}
        self.before['assignedTo'] = {'id': 'orig_dev'}
        self.before['participants'] = [{'id': 'orig_dev'}]
        rc = self.run_delivery('--handoff-assignee', 'other_dev', current_user_id='token_user')
        self.assertEqual(1, rc)
        self.assertEqual([], self.updates)
        self.assertIn('开发测试', self.last_stderr)
        self.assertIn('orig_dev', self.last_stderr)
        self.assertIn('--allow-reassign-in-devtest', self.last_stderr)

    def test_devtest_reassign_same_assignee_allowed(self):
        self.before['status'] = {'displayName': '开发测试'}
        self.before['assignedTo'] = {'id': 'orig_dev'}
        self.before['participants'] = [{'id': 'orig_dev'}]
        rc = self.run_delivery('--handoff-assignee', 'orig_dev', current_user_id='token_user')
        self.assertEqual(0, rc)
        self.assertEqual('orig_dev', self.updates[0]['assignedTo'])
        self.assertEqual(['orig_dev'], self.updates[0]['participants'])

    def test_devtest_no_handoff_preserves_assignee_and_excludes_current_user(self):
        self.before['status'] = {'displayName': '开发测试'}
        self.before['assignedTo'] = {'id': 'orig_dev'}
        self.before['participants'] = [{'id': 'orig_dev'}]
        rc = self.run_delivery(
            '--append-client', 'df-web-two：feature-example',
            current_user_id='token_user',
        )
        self.assertEqual(0, rc)
        self.assertNotIn('assignedTo', self.updates[0])
        self.assertEqual(['orig_dev'], self.updates[0]['participants'])
        self.assertNotIn('token_user', self.updates[0]['participants'])

        self.updates.clear()
        rc2 = self.run_delivery(
            '--participant', 'extra_user',
            current_user_id='token_user',
        )
        self.assertEqual(0, rc2)
        self.assertNotIn('assignedTo', self.updates[0])
        self.assertEqual(['extra_user', 'orig_dev'], self.updates[0]['participants'])
        self.assertNotIn('token_user', self.updates[0]['participants'])

    def test_devtest_reassign_allowed_with_explicit_override_flag(self):
        self.before['status'] = {'name': '开发测试'}
        self.before['assignedTo'] = {'id': 'orig_dev'}
        self.before['participants'] = [{'id': 'orig_dev'}]
        rc = self.run_delivery(
            '--handoff-assignee', 'new_dev',
            '--allow-reassign-in-devtest',
            current_user_id='token_user',
        )
        self.assertEqual(0, rc)
        self.assertEqual('new_dev', self.updates[0]['assignedTo'])
        self.assertEqual(['new_dev'], self.updates[0]['participants'])

    def test_non_devtest_transition_into_devtest_keeps_reassign_logic(self):
        self.before['status'] = {'displayName': '开发中'}
        self.before['assignedTo'] = {'id': 'orig_dev'}
        self.before['participants'] = [{'id': 'orig_dev'}]
        rc = self.run_delivery('--handoff-assignee', 'new_dev', current_user_id='token_user')
        self.assertEqual(0, rc)
        self.assertEqual('new_dev', self.updates[0]['assignedTo'])
        self.assertEqual(['new_dev'], self.updates[0]['participants'])

        self.updates.clear()
        self.before['status'] = {'name': '待修复'}
        rc2 = self.run_delivery('--append-client', 'df-web-two：feature-example', current_user_id='token_user')
        self.assertEqual(0, rc2)
        self.assertNotIn('assignedTo', self.updates[0])
        self.assertEqual(['orig_dev', 'token_user'], self.updates[0]['participants'])


if __name__ == '__main__':
    unittest.main()
