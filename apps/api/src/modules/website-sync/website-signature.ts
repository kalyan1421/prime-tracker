import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Signs a push to the website: HMAC-SHA256 over `<timestamp>.<path and query>.<raw body>`.
 *
 * The path and query are signed because the query carries `force=true` (override the
 * website's mass-removal guard) and `dryRun=true`; unsigned, anyone holding a captured
 * push could replay it inside the 5-minute window with `force=true` added.
 *
 * Mirror of PrimeDevelopers-web apps/api/src/modules/tracker-sync/tracker-signature.ts,
 * which verifies it. Both test suites assert the same vector — change one side and the
 * other's test fails.
 */
export const TIMESTAMP_HEADER = 'X-Prime-Timestamp';
export const SIGNATURE_HEADER = 'X-Prime-Signature';

/** `target` is the request's path plus query string, exactly as sent: `/api/…?force=true`. */
export function sign(secret: string, timestamp: string, target: string, rawBody: string | Buffer): string {
  const mac = createHmac('sha256', secret);
  mac.update(`${timestamp}.${target}.`);
  mac.update(rawBody);
  return `sha256=${mac.digest('hex')}`;
}

/** How old, or how far ahead, a signed timestamp may be. Bounds replay of a captured request. */
const TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Checks a request the website signed with the same secret and scheme (enquiries coming the
 * other way). The signed path keeps the two directions apart: a push captured on one route
 * is not valid on the other. Returns what is wrong, or null.
 */
export function verify(
  secret: string,
  timestamp: string | undefined,
  signature: string | undefined,
  target: string,
  rawBody: string | Buffer,
  now = Date.now(),
): 'missing' | 'stale' | 'mismatch' | null {
  if (!timestamp || !signature) return 'missing';
  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(now - sentAt) > TOLERANCE_MS) return 'stale';
  const expected = Buffer.from(sign(secret, timestamp, target, rawBody));
  const given = Buffer.from(signature);
  // timingSafeEqual throws on a length mismatch rather than returning false.
  return expected.length === given.length && timingSafeEqual(expected, given) ? null : 'mismatch';
}
