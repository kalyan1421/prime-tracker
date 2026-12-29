import { createHash, createHmac } from 'crypto';

/**
 * Signs an edit made on the public website for a person signed in here.
 *
 * Everything that decides what the request does is signed — the method, the address, the
 * body and who is asking — plus a one-time id, so a captured request cannot be sent twice.
 * The key is derived from WEBSITE_SYNC_SECRET, so a unit push (website-signature.ts) and an
 * edit are signed with different keys and there is no second secret to look after.
 *
 * Mirror of PrimeDevelopers-web apps/api/src/common/actor/tracker-admin-signature.ts, which
 * verifies it. Both test suites assert the same vector — change one side and the other's
 * test fails.
 */
export const ADMIN_SIGNATURE_HEADER = 'x-prime-admin-signature';
export const ADMIN_TIMESTAMP_HEADER = 'x-prime-admin-timestamp';
export const ADMIN_NONCE_HEADER = 'x-prime-admin-nonce';
export const ADMIN_ACTOR_HEADER = 'x-prime-admin-actor';
export const ADMIN_DIGEST_HEADER = 'x-prime-admin-digest';

const KEY_LABEL = 'prime-website-admin-v1';

/** The person the website records against the change. `manage`: may see what the public site withholds. */
export interface WebsiteActor {
  id: string;
  name: string;
  email?: string;
  manage: boolean;
}

export interface SignedParts {
  timestamp: string;
  nonce: string;
  method: string;
  /** Path plus query string, exactly as sent. */
  target: string;
  /** base64url of the actor's JSON. */
  actor: string;
  /** sha256 of the body: `bodyDigest()` for JSON, `uploadDigest()` for a file. */
  digest: string;
}

export const encodeActor = (actor: WebsiteActor) => Buffer.from(JSON.stringify(actor)).toString('base64url');

export const bodyDigest = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');

/** A multipart body is re-encoded on the way, so what is signed is what it carries. */
export const uploadDigest = (folder: string, file: Buffer) =>
  createHash('sha256').update(`${folder}\n`).update(file).digest('hex');

export function signAdmin(secret: string, parts: SignedParts): string {
  const key = createHmac('sha256', secret).update(KEY_LABEL).digest();
  const text = [parts.timestamp, parts.nonce, parts.method.toUpperCase(), parts.target, parts.actor, parts.digest].join('\n');
  return `sha256=${createHmac('sha256', key).update(text).digest('hex')}`;
}
