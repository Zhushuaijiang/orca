import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import py_compile
import subprocess
import tarfile
import tempfile
import unittest
from urllib.parse import urlsplit, parse_qs

ROOT = Path(__file__).resolve().parents[1]
def module(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / 'scripts' / (name + '.py'))
    value = importlib.util.module_from_spec(spec); spec.loader.exec_module(value); return value
stage = module('stage_sources'); code = module('verify_code_objects'); switcher = module('switch_containers')
OLD, NEW = 'sha256:' + 'a' * 64, 'sha256:' + 'b' * 64


def snapshot(service):
    name = switcher.SITES['df5178'][service]
    return {'Id': 'old-' + service, 'Name': '/' + name, 'Image': OLD,
            'Config': {'Env': ['HOSPITAL=synthetic', 'SECRET=synthetic'], 'Image': OLD},
            'HostConfig': {'ReadonlyRootfs': True},
            'State': {'Running': True, 'Health': {'Status': 'healthy'}},
            'NetworkSettings': {'Networks': {'site-net': {'Aliases': [service, name], 'IPAddress': '172.20.0.2', 'IPAMConfig': None}}}}


def plan(services=('api', 'web')):
    targets = [{'service': s, 'container': switcher.SITES['df5178'][s], 'image': NEW, 'before': snapshot(s), **({'http': {'port': 8000, 'paths': ['/health', '/ready']}} if s == 'api' else {})} for s in services]
    value = {'dockerDaemonId':'daemon-test', 'site': 'df5178', 'releaseId': 'synthetic-test', 'sourceCommit': 'c' * 40, 'targets': targets,
             'protected': [snapshot('etl')], 'batchGate': {'container': 'test-pg', 'database': 'test', 'user': 'postgres', 'schema': 'medqc'}}
    value['preflight'] = {'beforeEngineRevision':'e'*64,'candidateEngineRevision':'e'*64,'passed': True, 'expiresAt': 2000000000, 'sourceCommit': value['sourceCommit'],
                          'targets': {t['service']: {'image': t['image'], 'baselineId': t['before']['Id']} for t in targets}, 'planDigest': switcher.digest(value)}
    return value


class FakeDocker:
    def __init__(self, fail_create=0, fail_ready=False, busy=False):
        self.rows = {snapshot(s)['Id']: snapshot(s) for s in switcher.SITES['df5178']}
        self.calls = []; self.creates = 0; self.fail_create = fail_create; self.fail_ready = fail_ready; self.busy = busy
    def inspect(self, name):
        if name == NEW: return {'Id': NEW}
        for row in self.rows.values():
            if row['Id'] == name or row['Name'].lstrip('/') == name: return copy.deepcopy(row)
        raise KeyError(name)
    def row(self, name): return self.rows[self.inspect(name)['Id']]
    def gate(self, _):
        if self.busy: raise RuntimeError('active batches')
    def cli(self, *args):
        self.calls.append(('cli', args))
        if args[0] == 'info': return 'daemon-test'
    def ready(self, target):
        row = self.row(target['container'])
        if self.fail_ready and row['Image'] == NEW:
            self.fail_ready = False; raise RuntimeError('failed candidate readiness')
        assert row['State']['Running']
    def call(self, method, raw, body=None, missing=False):
        self.calls.append((method, raw, copy.deepcopy(body)))
        url = urlsplit(raw); parts = url.path.split('/'); query = parse_qs(url.query)
        if method == 'GET':
            try: return self.inspect(parts[2])
            except KeyError:
                if missing: return None
                raise
        if parts[1] == 'networks':
            row = self.row(body['Container']); networks = row['NetworkSettings']['Networks']
            if parts[3] == 'disconnect': networks.pop(parts[2], None)
            else: networks[parts[2]] = copy.deepcopy(body['EndpointConfig'])
            return None
        if parts[2] == 'create':
            self.creates += 1
            if self.creates == self.fail_create: raise RuntimeError('create failed')
            ident = 'new-' + str(self.creates)
            config = {k: v for k, v in body.items() if k not in ('HostConfig', 'NetworkingConfig')}
            self.rows[ident] = {'Id': ident, 'Name': '/' + query['name'][0], 'Image': body['Image'], 'Config': config,
                                'HostConfig': copy.deepcopy(body['HostConfig']), 'State': {'Running': False, 'Health': {'Status': 'healthy'}},
                                'NetworkSettings': {'Networks': copy.deepcopy(body['NetworkingConfig']['EndpointsConfig'])}}
            return {'Id': ident}
        row = self.row(parts[2])
        if parts[3] == 'stop': row['State']['Running'] = False
        if parts[3] == 'start': row['State']['Running'] = True
        if parts[3] == 'rename': row['Name'] = '/' + query['name'][0]


class ReleaseHelpersTest(unittest.TestCase):
    def test_stage_uses_commit_and_excludes_dirty_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / 'repo'; repo.mkdir()
            def git(*args): return subprocess.check_output(['git', '-C', str(repo), *args], stderr=subprocess.DEVNULL).decode().strip()
            git('init'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'test')
            path = repo / 'qc-server/app/sample.py'; path.parent.mkdir(parents=True); path.write_text('x=1\n')
            git('add', '.'); git('commit', '-m', 'base'); base = git('rev-parse', 'HEAD')
            path.write_text('x=2\n'); git('commit', '-am', 'candidate'); path.write_text('SECRET_DIRTY_BYTES\n')
            out = Path(tmp) / 'stage'; manifest = stage.stage(repo, 'HEAD', out, ['qc-server/app'], baseline=base)
            self.assertEqual((out / 'source/qc-server/app/sample.py').read_text(), 'x=2\n')
            with tarfile.open(out / 'sources.tar.gz') as archive:
                self.assertEqual(archive.extractfile('qc-server/app/sample.py').read(), b'x=2\n')
            self.assertEqual(len(manifest['files']), 1)
            path.unlink(); git('commit', '-am', 'remove')
            with self.assertRaisesRegex(ValueError, 'removal review'):
                stage.stage(repo, 'HEAD', Path(tmp) / 'deleted', ['qc-server/app'], baseline=base)
    def test_unsafe_paths_and_secret_profiles_rejected(self):
        for value in ('../outside', '/tmp/absolute', 'app/.env', 'app/.env.prod', 'app/node_modules/x', 'app/._x'):
            with self.assertRaises(ValueError): stage.safe_path(value)
    def test_bytecode_compares_code_and_fails_on_wrong_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            runtime = Path(tmp) / 'app/sample.py'; runtime.parent.mkdir(); source = Path(tmp) / 'candidate.py'
            source.write_text('value={"one","two"}\n'); runtime.write_bytes(source.read_bytes())
            py_compile.compile(str(runtime), cfile=str(runtime)+'c', dfile=str(runtime), doraise=True); runtime.unlink()
            item = {'source': str(source), 'runtime': str(runtime), 'sha256': hashlib.sha256(source.read_bytes()).hexdigest()}
            self.assertEqual(code.verify([item])['codeObjectsVerified'], 1)
            source.write_text('value=3\n'); item['sha256'] = hashlib.sha256(source.read_bytes()).hexdigest()
            with self.assertRaisesRegex(ValueError, 'differs'): code.verify([item])
    def test_plan_rejects_other_environment_and_stale_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'plan.json'; value = plan(); path.write_text(json.dumps(value))
            switcher.load_plan(path, now=1)
            with self.assertRaisesRegex(ValueError, 'expired'): switcher.load_plan(path, now=2000000001)
            value['targets'][0]['container'] = 'qc-server'; path.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError, 'selected site'): switcher.load_plan(path, now=1)
    def test_plan_rejects_changed_candidate_after_preflight(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'plan.json'; value = plan(); value['targets'][0]['image'] = 'sha256:'+'d'*64; path.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError, 'exact plan'): switcher.load_plan(path, now=1)
    def test_success_preserves_config_aliases_and_no_synthesized_static_ip(self):
        docker = FakeDocker(); result = switcher.switch(plan(), docker)
        self.assertEqual(len(result['services']), 2)
        self.assertEqual(docker.inspect(switcher.SITES['df5178']['api'])['Config']['Env'], snapshot('api')['Config']['Env'])
        creates = [c[2] for c in docker.calls if c[0] == 'POST' and c[1].startswith('/containers/create')]
        self.assertNotIn('IPAMConfig', creates[0]['NetworkingConfig']['EndpointsConfig']['site-net'])
        self.assertNotIn('IPAddress', creates[0]['NetworkingConfig']['EndpointsConfig']['site-net'])
        self.assertEqual(docker.inspect('old-api')['Name'], '/'+switcher.SITES['df5178']['api']+'.rollback-synthetic-test')
    def test_create_failure_restores_old_container_even_without_new_id(self):
        docker = FakeDocker(fail_create=1)
        with self.assertRaisesRegex(RuntimeError, 'original containers restored'): switcher.switch(plan(), docker)
        old = docker.inspect(switcher.SITES['df5178']['api'])
        self.assertEqual(old['Id'], 'old-api'); self.assertTrue(old['State']['Running']); self.assertIn('site-net', old['NetworkSettings']['Networks'])
    def test_second_create_failure_rolls_back_all_completed_services(self):
        docker = FakeDocker(fail_create=2)
        with self.assertRaisesRegex(RuntimeError, 'original containers restored'): switcher.switch(plan(), docker)
        for s in ('api','web'):
            old = docker.inspect(switcher.SITES['df5178'][s]); self.assertEqual(old['Id'], 'old-'+s); self.assertTrue(old['State']['Running'])
    def test_health_failure_restores_old_and_keeps_failed_candidate(self):
        docker = FakeDocker(fail_ready=True)
        with self.assertRaisesRegex(RuntimeError, 'original containers restored'): switcher.switch(plan(), docker)
        self.assertEqual(docker.inspect(switcher.SITES['df5178']['api'])['Id'], 'old-api')
        self.assertTrue(any('.failed-' in r['Name'] for r in docker.rows.values()))
    def test_active_batch_or_changed_baseline_never_stops_service(self):
        for docker in (FakeDocker(busy=True), FakeDocker()):
            if not docker.busy: docker.rows['old-api']['Config']['Env'].append('CHANGED=yes')
            with self.assertRaises(RuntimeError): switcher.switch(plan(), docker)
            self.assertFalse(any(c[0] == 'POST' and '/stop' in c[1] for c in docker.calls))
    def test_engine_revision_change_requires_coupled_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'plan.json'; value = plan(); value['preflight']['candidateEngineRevision'] = 'f'*64; path.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError, 'coupled maintenance'): switcher.load_plan(path, now=1)
    def test_wrong_daemon_never_mutates(self):
        value = plan(); value['dockerDaemonId'] = 'different-daemon'; docker = FakeDocker()
        with self.assertRaisesRegex(RuntimeError, 'Wrong Docker daemon'): switcher.switch(value, docker)
        self.assertFalse(any(c[0] == 'POST' for c in docker.calls))
    def test_web_before_upstream_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'plan.json'; value = plan(('web','api')); path.write_text(json.dumps(value))
            with self.assertRaisesRegex(ValueError, 'after its upstream'): switcher.load_plan(path, now=1)
    def test_journal_contains_recovery_ids_without_environment_values(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'switch-journal.json'; docker = FakeDocker(fail_create=1)
            with self.assertRaises(RuntimeError): switcher.switch(plan(), docker, path)
            value = json.loads(path.read_text()); self.assertEqual(value['status'], 'rolled-back')
            self.assertEqual(value['steps'][0]['phase'], 'restored')
            self.assertNotIn('SECRET', path.read_text()); self.assertEqual(path.stat().st_mode & 0o777, 0o600)
    def test_journal_write_error_after_stop_does_not_prevent_rollback(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            calls = [0]
            def fsync(_):
                calls[0] += 1
                if calls[0] >= 3: raise OSError('synthetic full filesystem')
            docker = FakeDocker()
            with patch.object(switcher.os, 'fsync', fsync):
                with self.assertRaisesRegex(RuntimeError, 'original containers restored'):
                    switcher.switch(plan(), docker, Path(tmp) / 'switch-journal.json')
            old = docker.inspect(switcher.SITES['df5178']['api']); self.assertEqual(old['Id'], 'old-api'); self.assertTrue(old['State']['Running'])
    def test_dry_run_does_not_use_docker(self):
        with tempfile.TemporaryDirectory() as tmp:
            import time
            path = Path(tmp) / 'plan.json'; value = plan(); value['preflight']['expiresAt'] = time.time()+60; path.write_text(json.dumps(value))
            result = subprocess.run(['python3', str(ROOT/'scripts/switch_containers.py'), str(path)], text=True, capture_output=True, env={'PATH': '/usr/bin:/bin'})
            self.assertEqual(result.returncode, 0, result.stderr); self.assertTrue(json.loads(result.stdout)['dryRun'])


if __name__ == '__main__': unittest.main()
