/*
 * CommonJS CSP config for next.config.js — mirrors lib/csp.ts
 * This file is required by next.config.js which is CommonJS.
 * Keep in sync with lib/csp.ts.
 */
const { createHash } = require("crypto");
const { THEME_BOOTSTRAP_SCRIPT } = require("./theme-bootstrap-script.js");

/** CSP source for the inline theme bootstrap script in app/layout.tsx. */
const THEME_BOOTSTRAP_SCRIPT_HASH = `sha256-${createHash("sha256")
  .update(THEME_BOOTSTRAP_SCRIPT)
  .digest("base64")}`;

const CSP_DIRECTIVES = {
  "default-src": ["'self'"],
  "script-src": ["'self'", "'unsafe-inline'"],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "data:", "https://api.dicebear.com", "https://stellar.expert"],
  "font-src": ["'self'", "data:"],
  "connect-src": [
    "'self'",
    "https://soroban-testnet.stellar.org",
    "https://horizon-testnet.stellar.org",
    "https://*.stellar.org",
    "https://api.dicebear.com",
    "https://*.posthog.com",
    "https://us.i.posthog.com",
    "https://us-assets.i.posthog.com",
    "wss://*.xmtp.network",
    "wss://*.xmtp.com",
    "https:",
  ],
  "frame-src": ["'self'", "https://wallet.xbull.app", "https://albedo.link"],
  "frame-ancestors": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'"],
  "object-src": ["'none'"],
  "worker-src": ["'self'", "blob:"],
  "child-src": ["'self'", "https://wallet.xbull.app", "https://albedo.link"],
  "manifest-src": ["'self'"],
  "media-src": ["'self'"],
  "prefetch-src": ["'self'"],
};

const CSP_UPGRADE_INSECURE = "upgrade-insecure-requests";

/*
 * Strict script-src (hash, no 'unsafe-inline'), sent report-only for now. The
 * enforced policy keeps 'unsafe-inline' until nonces are wired: the App Router
 * emits inline RSC scripts without a nonce, so enforcing this would block hydration.
 */
const REPORT_ONLY_SCRIPT_SRC = ["'self'", `'${THEME_BOOTSTRAP_SCRIPT_HASH}'`];

function serializeCSP(directives) {
  const parts = Object.entries(directives).map(
    ([directive, values]) => `${directive} ${values.join(" ")}`
  );
  parts.push(CSP_UPGRADE_INSECURE);
  return parts.join("; ");
}

function buildCSP() {
  return serializeCSP(CSP_DIRECTIVES);
}

function buildReportOnlyCSP() {
  return serializeCSP({ ...CSP_DIRECTIVES, "script-src": REPORT_ONLY_SCRIPT_SRC });
}

const SECURITY_HEADERS = {
  "Content-Security-Policy": buildCSP(),
  "Content-Security-Policy-Report-Only": buildReportOnlyCSP(),
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(self)",
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-DNS-Prefetch-Control": "off",
  "X-Permitted-Cross-Domain-Policies": "none",
};

module.exports = {
  CSP_DIRECTIVES,
  CSP_UPGRADE_INSECURE,
  buildCSP,
  buildReportOnlyCSP,
  REPORT_ONLY_SCRIPT_SRC,
  THEME_BOOTSTRAP_SCRIPT_HASH,
  SECURITY_HEADERS,
};
