import { getConfig } from '../../config/env.js';
import { hmacSha256Base64Url, sha256Hex } from '../../utils/crypto.js';

/**
 * Customer order-tracking tokens.
 *
 * token = base64url(HMAC-SHA256(TRACKING_TOKEN_SECRET, "tracking:v1:<orderId>:<version>"))  (256-bit, unguessable)
 * Only SHA-256(token) is stored, so a database leak alone does not reveal working links.
 * The token can be re-derived (for resending emails) only with the server secret.
 * Incrementing `tracking_token_version` revokes previously issued links.
 */
export function deriveTrackingToken(orderId: string, version: number): string {
  return hmacSha256Base64Url(getConfig().security.trackingTokenSecret, `tracking:v1:${orderId}:${version}`);
}

export function hashTrackingToken(token: string): string {
  return sha256Hex(token);
}

export function trackingUrlFor(orderId: string, version: number): string {
  return `${getConfig().appUrl}/track/${deriveTrackingToken(orderId, version)}`;
}

export function isPlausibleTrackingToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
