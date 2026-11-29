/**
 * Where the API lives.
 *
 * The API is same-origin on every deployed (non-localhost) host that Vercel proxies
 * for it: the rewrites in `vercel.json` send `/api`, `/shipments`, `/upload`,
 * `/payments`, `/notifications`, `/statuses` and `/health` on to the backend, and the
 * browser sees one origin - which is what the CSP's `connect-src 'self'` requires.
 *
 * `VITE_FORCE_EXTERNAL_API=true` is **incompatible with the shipped CSP**: it points
 * every request at the external origin and the browser then blocks all of them.
 * `scripts/assertSameOriginApi.mjs` fails the build rather than letting that ship;
 * `test/security/api_config.test.mjs` proves the guard fires. Do not set it - see
 * `docs/DEPLOYMENT.md` §2.
 */
const env = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env : {}
const ENV_API_BASE_URL = String(env.VITE_API_URL || '').trim()
const FORCE_EXTERNAL_API = env.VITE_FORCE_EXTERNAL_API === 'true'

const LOCAL_DEV_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  '::1',
])

const shouldUseSameOriginApi = () => {
  if (FORCE_EXTERNAL_API) {
    return false
  }

  if (typeof window === 'undefined' || !window.location) {
    return false
  }

  const hostname = (window.location.hostname || '').toLowerCase()
  if (!hostname) {
    return false
  }
  return !LOCAL_DEV_HOSTS.has(hostname)
}

export const API_BASE_URL = shouldUseSameOriginApi() ? '' : ENV_API_BASE_URL
