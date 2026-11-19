// The Content-Security-Policy the production site is served with. It is the same string as in
// deploy/vm/Caddyfile.earnings (tests/csp.test.ts fails when they differ). `vite preview` sends it too,
// so every local preview and screenshot run is under the production policy.
export const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
