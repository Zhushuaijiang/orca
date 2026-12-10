import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publish, fingerprint, encode, rot13 } from './publish.mjs';

test('Chinese UTF-8 encoding roundtrip', () => {
  const data = { script: 'return "包装单位";' };
  assert.deepEqual(JSON.parse(Buffer.from(rot13(encode(data)), 'base64').toString('utf8')), data);
});

for (const scenario of ['inspect', 'plan', 'stale', 'apply', 'lost-response', 'changed-config', 'concurrent']) {
  test(scenario, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oapi-skill-test-'));
    try {
      let remote = { id: 'test-id', groupId: 'g1', path: '/test', method: 'POST', script: 'old', parameters: [{ name: 'message' }], options: ['preserve'], updateTime: 1 };
      const original = structuredClone(remote);
      let saves = 0, reads = 0;
      const fakeFetch = async (url, options) => {
        const ok = data => new Response(JSON.stringify({ code: 1, data }));
        if (url.endsWith('/login')) return new Response(JSON.stringify({ code: 1 }), { headers: { 'Magic-Token': 'test-token' } });
        assert.equal(options.headers['magic-token'], 'test-token');
        if (url.includes('/resource/file/api/save')) {
          saves++;
          remote = JSON.parse(Buffer.from(rot13(options.body), 'base64').toString('utf8'));
          remote.updateTime++;
          if (scenario === 'changed-config') { remote.options = ['third-party']; throw new Error('lost'); }
          if (scenario === 'lost-response') throw new Error('lost');
          return ok('test-id');
        }
        assert.ok(url.endsWith('/resource/file/test-id'));
        if (++reads === 2 && scenario === 'concurrent') remote.options = ['concurrent'];
        return ok(remote);
      };
      const options = { baseUrl: 'http://mock.invalid/magic/web', username: 'test', password: 'test', id: remote.id,
        script: scenario === 'inspect' ? undefined : 'return "新脚本";', expected: scenario === 'stale' ? 'wrong' : fingerprint(remote),
        apply: ['apply', 'lost-response', 'changed-config', 'concurrent'].includes(scenario), backup: join(dir, 'backup.json') };
      if (['stale', 'changed-config', 'concurrent'].includes(scenario)) {
        await assert.rejects(publish(options, fakeFetch), /Baseline conflict|Readback mismatch|Concurrent edit/);
      } else {
        const result = await publish(options, fakeFetch);
        assert.equal(result.status, scenario === 'inspect' ? 'inspected' : scenario === 'plan' ? 'plan-only' : 'verified');
        assert.deepEqual(remote.options, original.options);
        assert.deepEqual(remote.parameters, original.parameters);
      }
      assert.equal(saves, ['apply', 'lost-response', 'changed-config'].includes(scenario) ? 1 : 0);
    } finally { rmSync(dir, { recursive: true }); }
  });
}
