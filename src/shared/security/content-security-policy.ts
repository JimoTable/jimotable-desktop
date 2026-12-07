/**
 * Production policy shared by the Electron renderer and the LAN web build. The literal `<meta>`
 * tags in `src/renderer/index.html` and `src/renderer/web-index.html` must match this string
 * exactly; the LAN Fastify server sends it as a response header (headers and meta are intersected).
 *
 * - `script-src 'self'`: no inline/eval scripts; Vite dev serves modules from its own origin.
 * - `style-src 'unsafe-inline'`: Arco Design and Vue emit runtime <style> tags and style attributes.
 * - `img-src data: blob:`: inline SVG data URIs and exported-file previews stay usable.
 * - `connect-src 'self'`: production traffic is same-origin; Vite HMR uses the dev-only policy.
 */
export const JIMO_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "form-action 'none'"
].join('; ')

/** Injected only by the Vite dev servers (`apply: 'serve'`); never shipped in production HTML. */
export const JIMO_DEV_CONTENT_SECURITY_POLICY = JIMO_CONTENT_SECURITY_POLICY.replace(
  "connect-src 'self'",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:*"
)

/**
 * Fastify response header. `frame-ancestors` is ignored in a <meta> element, so anti-framing is
 * only enforced here (alongside the legacy X-Frame-Options header).
 */
export const JIMO_HTTP_CONTENT_SECURITY_POLICY = `${JIMO_CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`

export const JIMO_CONTENT_SECURITY_POLICY_META_TAG = `<meta http-equiv="Content-Security-Policy" content="${JIMO_CONTENT_SECURITY_POLICY}" />`
