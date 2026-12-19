import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import type { H3Event } from 'h3'
import { db } from './db'
import { isHttps } from './net'

const COOKIE = 'zhmak_auth'
const SESSION_TTL_MS = 90 * 24 * 3600_000
const scryptAsync = promisify(scrypt) as (pw: string, salt: string, len: number) => Promise<Buffer>

export const PASSWORD_MIN = 6
export const PASSWORD_MAX = 200

// Асинхронный scrypt: не блокирует event loop и тайминг нажатий
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16).toString('hex')
  const hash = (await scryptAsync(pw, salt, 64)).toString('hex')
  return `${salt}:${hash}`
}

const DUMMY = 'a'.repeat(32) + ':' + 'b'.repeat(128)
export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  const [salt, hash] = (stored ?? DUMMY).split(':')
  if (!salt || !hash) return false
  const a = await scryptAsync(pw, salt, 64) // считаем всегда — время ответа не выдаёт наличие email
  const b = Buffer.from(hash, 'hex')
  return !!stored && a.length === b.length && timingSafeEqual(a, b)
}

export function createAuthSession(event: H3Event, userId: string) {
  const token = randomBytes(32).toString('hex')
  db().prepare('INSERT INTO auth_sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, userId, Date.now())
  setCookie(event, COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps(event), // по фактическому протоколу: в локальной сети по http вход тоже работает
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  })
}

export function destroyAuthSession(event: H3Event) {
  const token = getCookie(event, COOKIE)
  if (token) db().prepare('DELETE FROM auth_sessions WHERE token = ?').run(token)
  deleteCookie(event, COOKIE, { path: '/' })
}

export function getUser(event: H3Event): { id: string; email: string } | null {
  const token = getCookie(event, COOKIE)
  if (!token) return null
  const row = db().prepare(
    'SELECT u.id, u.email FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.created_at > ?',
  ).get(token, Date.now() - SESSION_TTL_MS) as { id: string; email: string } | undefined
  return row ?? null
}

/** CSRF: изменяющие запросы принимаем только с нашего origin */
export function checkOrigin(event: H3Event) {
  const method = event.method
  if (method === 'GET' || method === 'HEAD') return
  const origin = getRequestHeader(event, 'origin')
  if (!origin) return // не браузерный клиент или same-origin без Origin; cookie SameSite=Lax закрывает остальное
  const host = getRequestHeader(event, 'x-forwarded-host') || getRequestHeader(event, 'host')
  let originHost: string | null = null
  try { originHost = new URL(origin).host } catch { originHost = null }
  if (!originHost || originHost !== host) throw createError({ statusCode: 403, statusMessage: 'Bad origin' })
}

export function requireUser(event: H3Event) {
  checkOrigin(event)
  const user = getUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Нужно войти' })
  return user
}
