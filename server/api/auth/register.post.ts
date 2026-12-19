import { randomUUID } from 'node:crypto'

export default defineEventHandler(async (event) => {
  checkOrigin(event)
  if (process.env.ZHMAK_REGISTRATION === 'closed') throw createError({ statusCode: 403, statusMessage: 'Регистрация закрыта' })
  if (!rateLimit(`reg:${clientIp(event)}`, Number(process.env.ZHMAK_REG_PER_HOUR) || 10, 3600_000)) throw createError({ statusCode: 429, statusMessage: 'Слишком много регистраций, попробуйте позже' })
  const body = await readBody<{ email: string; password: string }>(event)
  const e = String(body?.email || '').trim().toLowerCase()
  const password = String(body?.password || '')
  if (e.length > 200 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw createError({ statusCode: 400, statusMessage: 'Некорректный email' })
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) throw createError({ statusCode: 400, statusMessage: `Пароль — от ${PASSWORD_MIN} до ${PASSWORD_MAX} символов` })
  if (db().prepare('SELECT 1 FROM users WHERE email = ?').get(e)) throw createError({ statusCode: 409, statusMessage: 'Такой email уже зарегистрирован' })
  const id = randomUUID()
  db().prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)').run(id, e, await hashPassword(password), Date.now())
  createAuthSession(event, id)
  return { id, email: e }
})
