import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
export const rot13 = text => text.replace(/[a-zA-Z]/g, c => {
  const base = c <= 'Z' ? 65 : 97;
  return String.fromCharCode((c.charCodeAt(0) - base + 13) % 26 + base);
});
export const encode = value => rot13(Buffer.from(JSON.stringify(value), 'utf8').toString('base64'));
const canonical = value => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
export const fingerprint = resource => sha256(JSON.stringify(canonical(resource)));
const comparable = resource => Object.fromEntries(Object.entries(resource).filter(([key]) => !['updateTime', 'updateBy'].includes(key)));

export async function publish({ baseUrl, username, password, id, script, expected, apply = false, backup }, fetcher = fetch) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !id || !username || !password)
    throw new Error('Invalid target or missing credentials/id');
  const base = url.href.replace(/\/$/, '');
  async function envelope(response) {
    let body;
    try { body = await response.json(); } catch { throw new Error(`Non-JSON response: HTTP ${response.status}`); }
    if (!response.ok || body?.code !== 1) throw new Error(`Management request failed: HTTP ${response.status}`);
    return body.data;
  }
  const login = await fetcher(`${base}/login`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password }) });
  await envelope(login);
  const token = login.headers.get('magic-token');
  if (!token) throw new Error('Missing Magic-Token response header');
  const request = async (path, body) => envelope(await fetcher(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: { 'magic-token': token, ...(body === undefined ? {} : { 'content-type': 'text/plain;charset=UTF-8' }) }, body,
  }));
  const read = async () => {
    const value = await request(`/resource/file/${encodeURIComponent(id)}`);
    if (value?.id !== id || typeof value.script !== 'string') throw new Error('Resource identity/schema mismatch');
    return value;
  };
  const original = await read();
  const baseline = fingerprint(original);
  const report = { id, groupId: original.groupId, path: original.path, method: original.method, resourceSha256: baseline, scriptSha256: sha256(original.script) };
  if (script === undefined) {
    if (apply) throw new Error('Apply requires script');
    return { status: 'inspected', ...report };
  }
  if (expected !== baseline) throw new Error('Baseline conflict: refusing overwrite');
  const desired = { ...original, script };
  if (!apply) return { status: 'plan-only', ...report, newScriptSha256: sha256(script) };
  if (!backup) throw new Error('Apply requires a new backup file');
  writeFileSync(backup, JSON.stringify(original, null, 2), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  if (fingerprint(await read()) !== baseline) throw new Error('Concurrent edit before save: stopped');
  let uncertain = false;
  try { await request('/resource/file/api/save?auto=0', encode(desired)); } catch { uncertain = true; }
  let remote;
  try { remote = await read(); } catch { throw new Error('Save result unconfirmed; no retry/rollback performed. Keep backup.'); }
  if (fingerprint(comparable(remote)) !== fingerprint(comparable(desired)))
    throw new Error('Readback mismatch; no retry/rollback performed. Keep backup.');
  return { status: 'verified', ...report, resourceSha256: fingerprint(remote), scriptSha256: sha256(remote.script), recoveredAfterUncertainResponse: uncertain };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { id: { type: 'string' }, script: { type: 'string' }, expected: { type: 'string' }, apply: { type: 'boolean' }, backup: { type: 'string' } } });
    const result = await publish({ ...values, baseUrl: process.env.MAGIC_BASE_URL, username: process.env.MAGIC_USERNAME,
      password: process.env.MAGIC_PASSWORD, script: values.script ? readFileSync(values.script, 'utf8') : undefined });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1; }
}
