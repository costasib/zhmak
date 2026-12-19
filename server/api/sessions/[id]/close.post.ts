export default defineEventHandler((event) => {
  const u = requireUser(event)
  const id = getRouterParam(event, 'id')!
  const r = db().prepare('SELECT id FROM sessions WHERE id = ? AND owner_id = ?').get(id, u.id)
  if (!r) throw createError({ statusCode: 404, statusMessage: 'Сессия не найдена' })
  closeSession(id)
  return { ok: true }
})
