import type { H3Event } from 'h3'

/** Доверять X-Forwarded-* только если сервер стоит за своим прокси (Caddy в docker-compose) */
export const trustProxy = () => process.env.TRUST_PROXY === '1'

export function clientIp(event: H3Event): string {
  return getRequestIP(event, { xForwardedFor: trustProxy() }) || 'unknown'
}

export function isHttps(event: H3Event): boolean {
  return getRequestProtocol(event, { xForwardedProto: trustProxy() }) === 'https'
}

/** Простой лимитер «N событий в окно» по ключу */
const buckets = new Map<string, { n: number; until: number }>()
export function rateLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now()
  const b = buckets.get(key)
  const v = b && b.until > now ? b : { n: 0, until: now + windowMs }
  v.n++
  buckets.set(key, v)
  if (buckets.size > 10_000) for (const [k, x] of buckets) if (x.until < now) buckets.delete(k)
  return v.n <= max
}
export function resetLimit(key: string) { buckets.delete(key) }
