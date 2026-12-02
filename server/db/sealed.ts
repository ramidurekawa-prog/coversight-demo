// A text column whose value is encrypted at rest with CREDENTIALS_KEY (the same
// key and format as a group's Toast secret). Used for a company sign-in
// provider's configuration, which holds its client secret or private key.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import { customType } from 'drizzle-orm/pg-core';

export class SealKeyError extends Error {
  override name = 'InputError';
  constructor() {
    super('CREDENTIALS_KEY isn’t set on the server (32+ characters), so company sign-in settings can’t be stored safely.');
  }
}

export const sealKeyReady = () => (process.env.CREDENTIALS_KEY?.length ?? 0) >= 32;
const keyBytes = () => {
  if (!sealKeyReady()) throw new SealKeyError();
  return createHash('sha256').update(process.env.CREDENTIALS_KEY!).digest();
};

export function sealText(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyBytes(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

export function unsealText(sealed: string) {
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) throw new Error('bad sealed value');
  const d = createDecipheriv('aes-256-gcm', keyBytes(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
}

/** Encrypted on the way in, decrypted on the way out; the database only ever holds the sealed form. */
export const sealedText = customType<{ data: string; driverData: string }>({
  dataType: () => 'text',
  toDriver: (v) => sealText(v),
  fromDriver: (v) => unsealText(v),
});
