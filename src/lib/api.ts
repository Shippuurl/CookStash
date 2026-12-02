export const TOKEN_KEY = 'studio_auth_token'
export const SERVER_MODE_KEY = 'studio_server_mode'
export const CLOUD_URL_KEY = 'studio_cloud_url'
export const PENDING_INVITE_KEY = 'studio_pending_invite'

export type ServerMode = 'local' | 'cloud'

export function getServerMode(): ServerMode {
  return localStorage.getItem(SERVER_MODE_KEY) === 'cloud' ? 'cloud' : 'local'
}

export function getCloudUrl(): string {
  return (localStorage.getItem(CLOUD_URL_KEY) ?? '').trim().replace(/\/+$/, '')
}

export function setServerConfig(mode: ServerMode, cloudUrl: string): void {
  localStorage.setItem(SERVER_MODE_KEY, mode)
  localStorage.setItem(CLOUD_URL_KEY, cloudUrl.trim().replace(/\/+$/, ''))
}

export function getApiBase(): string {
  if (getServerMode() === 'cloud') {
    const url = getCloudUrl()
    if (url) return url
  }
  return ''
}

function tokenStorageKey(base?: string): string {
  const b = (base ?? getApiBase()).trim().replace(/\/+$/, '')
  return b ? `${TOKEN_KEY}::${b}` : TOKEN_KEY
}

export function getStoredToken(base?: string): string | null {
  return localStorage.getItem(tokenStorageKey(base))
}

export function setStoredToken(token: string, base?: string): void {
  localStorage.setItem(tokenStorageKey(base), token)
}

export function clearStoredToken(base?: string): void {
  localStorage.removeItem(tokenStorageKey(base))
}

export function resolveApiUrl(path: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(path)) return path
  const base =
    baseOverride !== undefined
      ? baseOverride.trim().replace(/\/+$/, '')
      : getApiBase()
  return base ? `${base}${path}` : path
}

export async function apiJsonAt<T>(
  baseUrl: string,
  path: string,
  options?: RequestInit,
  token?: string | null
): Promise<T> {
  const headers = new Headers(options?.headers)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const res = await fetch(resolveApiUrl(path, baseUrl), {
    ...options,
    headers,
    signal: options?.signal ?? AbortSignal.timeout(12000),
  })
  const text = await res.text()
  if (!res.ok) {
    let message = text.slice(0, 200) || `HTTP ${res.status}`
    try {
      const detail = JSON.parse(text).detail
      if (typeof detail === 'string') message = detail
    } catch {
      /* Non-JSON response */
    }
    const err = new Error(message)
    ;(err as Error & { status?: number }).status = res.status
    throw err
  }
  return JSON.parse(text) as T
}

export async function apiJson<T>(
  path: string,
  options?: RequestInit,
  token?: string | null
): Promise<T> {
  return apiJsonAt<T>(getApiBase(), path, options, token)
}
