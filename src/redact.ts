/**
 * Secret redaction for anything the CLI prints or stores in logs.
 */

/** Matches Grow token formats (harness access/refresh/personal, API keys). */
const TOKEN_PATTERN = /\bgrow_(hat|hrt|hpt|upk)_[A-Za-z0-9._~+/=-]+/g;

/** Matches `Bearer <value>` fragments. */
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

/**
 * Replaces every token-looking value in a string.
 *
 * @param text - Text that may contain secrets.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(BEARER_PATTERN, 'Bearer [redacted]')
    .replace(
      TOKEN_PATTERN,
      (_match, kind: string) => `grow_${kind}_[redacted]`,
    );
}

/** Object keys whose values are never printed. */
const SECRET_KEYS = new Set([
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'token',
  'secret',
  'device_code',
  'devicecode',
  'authorization',
  'password',
]);

/**
 * Deeply redacts secret-named fields and token-looking strings.
 *
 * @param value - Any JSON-like value.
 */
export function redactValue(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        SECRET_KEYS.has(key.toLowerCase()) && typeof item === 'string'
          ? '[redacted]'
          : redactValue(item),
      ]),
    );
  }
  return value;
}
