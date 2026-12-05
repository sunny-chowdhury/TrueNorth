// Invitation links carry a bearer token. Keep it and query strings out of logs.
export function safeRequestPath(url: string) {
  return (url.split('?', 1)[0] ?? '').replace(/^(\/api\/v1\/invites\/)[^/]+/i, '$1[redacted]');
}
