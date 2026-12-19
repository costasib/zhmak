export default defineEventHandler((event) => {
  const u = requireUser(event)
  const r = db().prepare("SELECT id, host_token FROM sessions WHERE id = ? AND owner_id = ? AND status = 'live'")
    .get(getRouterParam(event, 'id')!, u.id) as any
  if (!r) throw createError({ statusCode: 404, statusMessage: 'Сессия не найдена или завершена' })
  return { id: r.id, hostToken: r.host_token }
})
