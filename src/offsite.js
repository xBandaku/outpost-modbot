// Off-VPS backup copies. After the nightly local backup, the folder is packed into one .tar.gz and
// uploaded to either:
//   rclone  any rclone remote (Backblaze B2, Google Drive, OneDrive, SFTP, ...): config.backup.offsite.remote = "b2:my-bucket/headbot"
//           rclone reads its config from RCLONE_CONFIG (default /app/rclone/rclone.conf, from ./rclone/ mounted read-only)
//   s3      any S3-compatible bucket (AWS, Cloudflare R2, Backblaze B2 S3, Wasabi, MinIO): endpoint/bucket/region/prefix
//           in config, keys from .env S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY
// Only archives named headbot-data-*.tar.gz are ever deleted when pruning to `keep`.
import { createHash, createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

const run = promisify(execFile);
export const ARCHIVE_RE = /^headbot-data-\d{4}-\d{2}-\d{2}_\d{4}(-\d+)?\.tar\.gz$/;
export const OFFSITE_DEFAULTS = { enabled: false, type: 's3', keep: 30, remote: null, endpoint: null, bucket: null, region: 'auto', prefix: 'outpost-headbot/' };

const sha256 = (d) => createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => createHmac('sha256', k).update(d).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** AWS Signature V4 headers for one request. */
export function signV4({ method, url, headers = {}, body = '', accessKeyId, secretAccessKey, region, service = 's3', now = new Date() }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = headers['x-amz-content-sha256'] ?? sha256(body);
  const all = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash };
  const names = Object.keys(all).sort();
  const query = [...u.searchParams].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const path = u.pathname.split('/').map((p) => enc(decodeURIComponent(p))).join('/');
  const canonical = [method, path, query, names.map((n) => `${n}:${all[n]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`, signature };
}

export function s3Client({ endpoint, bucket, region = 'auto', accessKeyId, secretAccessKey, fetchFn = fetch }) {
  if (!endpoint || !bucket) throw new Error('backup.offsite.endpoint and backup.offsite.bucket must be set');
  if (!accessKeyId || !secretAccessKey) throw new Error('S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY are not set in .env');
  const base = `${endpoint.replace(/\/+$/, '')}/${bucket}`;
  async function req(method, key, { query = '', body } = {}) {
    const url = `${base}/${key.split('/').map(enc).join('/')}${query}`;
    const headers = signV4({ method, url, body: body ?? '', accessKeyId, secretAccessKey, region });
    delete headers.signature; delete headers.host;
    const res = await fetchFn(url, { method, headers, body, signal: AbortSignal.timeout(10 * 60e3) });
    if (!res.ok && res.status !== 204) throw new Error(`S3 ${method} ${res.status}: ${(await res.text()).slice(0, 200).replace(/\s+/g, ' ')}`);
    return res;
  }
  return {
    put: (key, body) => req('PUT', key, { body }),
    del: (key) => req('DELETE', key),
    async list(prefix) {
      const res = await req('GET', '', { query: `?list-type=2&prefix=${enc(prefix)}` });
      const xml = await res.text();
      return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
    },
  };
}

/**
 * Which tar to run. On Windows, use the built-in System32 tar (bsdtar): Git's GNU tar is often first in PATH
 * and reads "C:\..." as a remote host called "C", so archives failed with "Cannot connect to C".
 */
export function tarCommand(platform = process.platform, env = process.env) {
  return platform === 'win32' ? join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

/** Packs a backup folder into <tmp>/headbot-data-<folder>.tar.gz. */
export async function packFolder(folder, { outDir = tmpdir(), exec = run } = {}) {
  const out = join(outDir, `headbot-data-${basename(folder)}.tar.gz`);
  await exec(tarCommand(), ['-czf', out, '-C', dirname(folder), basename(folder)]);
  return out;
}

/** Uploads one local backup folder off the VPS and prunes old copies there. */
export async function uploadOffsite(folder, cfg, { env = process.env, exec = run, fetchFn = fetch } = {}) {
  const o = { ...OFFSITE_DEFAULTS, ...cfg };
  const archive = await packFolder(folder, { exec });
  const name = basename(archive);
  try {
    const bytes = statSync(archive).size;
    let removed = 0;
    if (o.type === 'rclone') {
      if (!o.remote) throw new Error('backup.offsite.remote is not set (e.g. "b2:my-bucket/headbot")');
      const remote = o.remote.replace(/\/+$/, '');
      const rcEnv = { ...env, RCLONE_CONFIG: env.RCLONE_CONFIG ?? '/app/rclone/rclone.conf' };
      await exec('rclone', ['copyto', archive, `${remote}/${name}`], { env: rcEnv, timeout: 30 * 60e3 });
      const { stdout } = await exec('rclone', ['lsf', '--files-only', remote], { env: rcEnv, timeout: 5 * 60e3 });
      const ours = stdout.split('\n').map((s) => s.trim()).filter((n) => ARCHIVE_RE.test(n)).sort();
      for (const old of ours.slice(0, Math.max(0, ours.length - o.keep))) {
        await exec('rclone', ['deletefile', `${remote}/${old}`], { env: rcEnv, timeout: 5 * 60e3 });
        removed++;
      }
      return { where: `${remote}/${name}`, bytes, removed };
    }
    if (o.type === 's3') {
      const s3 = s3Client({ ...o, accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY, fetchFn });
      const prefix = o.prefix ?? '';
      await s3.put(`${prefix}${name}`, readFileSync(archive));
      const ours = (await s3.list(prefix)).filter((k) => ARCHIVE_RE.test(k.slice(prefix.length))).sort();
      for (const old of ours.slice(0, Math.max(0, ours.length - o.keep))) { await s3.del(old); removed++; }
      return { where: `s3://${o.bucket}/${prefix}${name}`, bytes, removed };
    }
    throw new Error(`backup.offsite.type must be "rclone" or "s3", not "${o.type}"`);
  } finally {
    rmSync(archive, { force: true });
  }
}
