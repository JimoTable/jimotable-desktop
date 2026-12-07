import type { Plugin } from 'vite'
import {
  JIMO_CONTENT_SECURITY_POLICY,
  JIMO_DEV_CONTENT_SECURITY_POLICY
} from './src/shared/security/content-security-policy'

/** Dev servers only: Vite HMR needs a loopback websocket that production policy never allows. */
export function injectDevContentSecurityPolicy(): Plugin {
  return {
    name: 'jimo-dev-content-security-policy',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(JIMO_CONTENT_SECURITY_POLICY, JIMO_DEV_CONTENT_SECURITY_POLICY)
    }
  }
}
