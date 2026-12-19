export default defineEventHandler(async (event) => {
  checkOrigin(event)
  const ip = clientIp(event)
  const body = await readBody<{ email: string; password: string }>(event)
  const email = String(body?.email || '').trim().toLowerCase().slice(0, 200)
  const password = String(body?.password || '').slice(0, PASSWORD_MAX)
  if (!rateLimit(`login:${ip}`, 20, 60_000) || !rateLimit(`login-mail:${email}`, 10, 60_000))
    throw createError({ statusCode: 429, statusMessage: 'Слишком много попыток, подождите минуту' })
  const row = db().prepare('SELECT id, email, password_hash FROM users WHERE email = ?').get(email) as any
  if (!(await verifyPassword(password, row?.password_hash ?? null))) throw createError({ statusCode: 401, statusMessage: 'Неверный email или пароль' })
  resetLimit(`login-mail:${email}`)
  createAuthSession(event, row.id)
  return { id: row.id, email: row.email }
})
