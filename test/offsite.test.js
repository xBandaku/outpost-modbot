import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signV4, uploadOffsite, s3Client } from '../src/offsite.js';

test('SigV4 matches the AWS documented example (GET /test.txt with Range)', () => {
  const h = signV4({
    method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    headers: { range: 'bytes=0-9', 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z'),
  });
  assert.equal(h.signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

function backupFolder() {
  const root = mkdtempSync(join(tmpdir(), 'modbot-off-'));
  const folder = join(root, '2026-12-01_0300');
  mkdirSync(folder);
  writeFileSync(join(folder, 'cases.json'), '{"cases":[]}');
  return folder;
}

test('S3 upload: signed PUT, then prunes only our own archives beyond keep', async (t) => {
  const objects = new Map([
    ['outpost-headbot/headbot-data-2026-11-01_0300.tar.gz', 1], ['outpost-headbot/headbot-data-2026-11-02_0300.tar.gz', 1],
    ['outpost-headbot/notes.txt', 1],
  ]);
  const seen = [];
  const srv = createServer((req, res) => {
    seen.push([req.method, req.url, req.headers.authorization?.slice(0, 40)]);
    const key = decodeURIComponent(req.url.split('?')[0].replace('/bucket/', ''));
    if (req.method === 'PUT') { req.resume(); req.on('end', () => { objects.set(key, 1); res.end(); }); return; }
    if (req.method === 'DELETE') { objects.delete(key); res.statusCode = 204; res.end(); return; }
    res.end(`<ListBucketResult>${[...objects.keys()].map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>`);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const r = await uploadOffsite(backupFolder(), { type: 's3', endpoint: `http://127.0.0.1:${srv.address().port}`, bucket: 'bucket', keep: 2 }, { env: { S3_ACCESS_KEY_ID: 'AK', S3_SECRET_ACCESS_KEY: 'SK' } });
  assert.equal(r.where, 's3://bucket/outpost-headbot/headbot-data-2026-12-01_0300.tar.gz');
  assert.equal(r.removed, 1);
  assert.deepEqual([...objects.keys()].sort(), ['outpost-headbot/headbot-data-2026-11-02_0300.tar.gz', 'outpost-headbot/headbot-data-2026-12-01_0300.tar.gz', 'outpost-headbot/notes.txt']);
  assert.match(seen[0][2], /^AWS4-HMAC-SHA256 Credential=AK\//);
  assert.throws(() => s3Client({ endpoint: 'x', bucket: 'b' }), /S3_ACCESS_KEY_ID/);
});

test('rclone upload: copyto, lsf, deletefile of the oldest; archive temp file cleaned up', async () => {
  const calls = [];
  let archivePath;
  const realExec = (await import('node:child_process')).execFile;
  const exec = (cmd, args, opts) => new Promise((resolve, reject) => {
    calls.push([cmd, ...args]);
    if (/(^|[\\/])tar(\.exe)?$/i.test(cmd)) { archivePath = args[1]; return realExec(cmd, args, (e) => (e ? reject(e) : resolve({ stdout: '' }))); }
    if (args[0] === 'lsf') return resolve({ stdout: 'headbot-data-2026-11-30_0300.tar.gz\nheadbot-data-2026-12-01_0300.tar.gz\nother.zip\n' });
    assert.equal(opts.env.RCLONE_CONFIG, '/app/rclone/rclone.conf');
    resolve({ stdout: '' });
  });
  const r = await uploadOffsite(backupFolder(), { type: 'rclone', remote: 'b2:bucket/headbot/', keep: 1 }, { env: {}, exec });
  assert.equal(r.where, 'b2:bucket/headbot/headbot-data-2026-12-01_0300.tar.gz');
  assert.deepEqual(calls.slice(1).map((c) => c.slice(0, 2).join(' ')), ['rclone copyto', 'rclone lsf', 'rclone deletefile']);
  assert.equal(calls[3][2], 'b2:bucket/headbot/headbot-data-2026-11-30_0300.tar.gz');
  assert.equal(existsSync(archivePath), false);
  await assert.rejects(uploadOffsite(backupFolder(), { type: 'rclone' }, { env: {}, exec }), /remote is not set/);
});
