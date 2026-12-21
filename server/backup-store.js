// Where the nightly copy goes and how it is locked (docs/GOVERNANCE.md, "The nightly copy").
//
// Any S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3) through four signed calls, written out here so the
// copy depends on no vendor's library. Every object is locked before it leaves (AES-256-GCM) with a key made from
// BACKUP_KEY, which the storage company never has; the object's own name is part of the lock, so one file can't be
// swapped for another. Plain JS: the job (server/backup.ts) and the restore script (scripts/backup/restore.mjs) share it.
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

const sha = (x) => createHash('sha256').update(x).digest('hex');
const hmac = (k, x) => createHmac('sha256', k).update(x).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** What must be set, all five, before the copy runs. BACKUP_S3_REGION is optional (Cloudflare uses "auto"). */
export const BACKUP_ENV = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_KEY_ID', 'BACKUP_S3_SECRET', 'BACKUP_KEY'];
/** Which of them are missing. Empty: the copy is on. */
export const backupMissing = (env = process.env) => BACKUP_ENV.filter((k) => !env[k]);

/**
 * Sign one S3 request (AWS Signature Version 4). Returns the headers to send.
 * @param {{ method: string, url: string, body?: Uint8Array | string, keyId: string, secret: string, region: string, now?: Date, headers?: Record<string, string> }} r
 */
export function signS3({ method, url, body = '', keyId, secret, region, now = new Date(), headers = {} }) {
  const u = new URL(url);
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const all = { ...headers, host: u.host, 'x-amz-content-sha256': sha(body), 'x-amz-date': amzDate };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const query = [...u.searchParams].map(([k, v]) => [enc(k), enc(v)]).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [method, u.pathname, query, ...names.map((k) => `${k}:${lower[k]}`), '', names.join(';'), lower['x-amz-content-sha256']].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _host, ...send } = lower; // fetch sets Host itself
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, '&');

/**
 * The bucket: put, get (null when absent), list by prefix, remove. A dropped connection or a 5xx is tried three times.
 * An error names the call and the status only, never the reply or a key.
 */
export function s3Store({ endpoint, bucket, keyId, secret, region = 'auto', fetchImpl = fetch, waitMs = 400 }) {
  const base = `${endpoint.replace(/\/+$/, '')}/${enc(bucket)}`;
  const call = async (method, path, { query = '', body, headers = {} } = {}) => {
    const url = `${base}${path}${query ? `?${query}` : ''}`;
    let why = '';
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, waitMs * i));
      try {
        const res = await fetchImpl(url, { method, headers: signS3({ method, url, body, keyId, secret, region, headers }), ...(body ? { body } : {}) });
        if (res.status < 500 && res.status !== 429) return res;
        why = `answered ${res.status}`;
      } catch { why = 'could not be reached'; }
    }
    throw new Error(`Backup storage ${why} (${method}).`);
  };
  const path = (key) => `/${key.split('/').map(enc).join('/')}`;
  const must = (res, method) => { if (!res.ok) throw new Error(`Backup storage answered ${res.status} (${method}).`); return res; };
  return {
    async put(key, bytes) { must(await call('PUT', path(key), { body: bytes, headers: { 'content-type': 'application/octet-stream' } }), 'PUT'); },
    async get(key) {
      const res = await call('GET', path(key));
      if (res.status === 404) return null;
      return Buffer.from(await must(res, 'GET').arrayBuffer());
    },
    async list(prefix) {
      const keys = [];
      let token = null;
      do {
        const q = new URLSearchParams({ 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) });
        const xml = await must(await call('GET', '', { query: q.toString().replace(/\+/g, '%20') }), 'LIST').text();
        for (const m of xml.matchAll(/<Key>([\s\S]*?)<\/Key>/g)) keys.push(unxml(m[1]));
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '') || null : null;
      } while (token);
      return keys;
    },
    async remove(key) { const res = await call('DELETE', path(key)); if (res.status !== 404) must(res, 'DELETE'); },
  };
}

/** A bucket in memory, for tests and a local practice. */
export function memoryStore() {
  const files = new Map();
  return {
    files,
    async put(key, bytes) { files.set(key, Buffer.from(bytes)); },
    async get(key) { return files.get(key) ?? null; },
    async list(prefix) { return [...files.keys()].filter((k) => k.startsWith(prefix)).sort(); },
    async remove(key) { files.delete(key); },
  };
}

const MAGIC = Buffer.from('CVB1');
/** The lock made from BACKUP_KEY. A short key is refused: it could be guessed. */
export function lockWith(secret) {
  if (!secret || secret.length < 32) throw new Error('BACKUP_KEY must be at least 32 characters.');
  const key = Buffer.from(hkdfSync('sha256', secret, 'coversight-backup', 'v1', 32));
  return {
    lock(name, plain) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(name));
      const body = Buffer.concat([c.update(gzipSync(plain)), c.final()]);
      return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
    },
    unlock(name, bytes) {
      if (!bytes.subarray(0, 4).equals(MAGIC)) throw new Error('This is not a Coversight backup file.');
      const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16)).setAAD(Buffer.from(name)).setAuthTag(bytes.subarray(16, 32));
      try { return gunzipSync(Buffer.concat([d.update(bytes.subarray(32)), d.final()])); } catch { throw new Error('A backup file did not open: the key is wrong or the file was changed.'); }
    },
  };
}
