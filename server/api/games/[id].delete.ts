export default defineEventHandler((event) => {
  const u = requireUser(event)
  const id = getRouterParam(event, 'id')!
  loadGame(id, u.id)
  if (hasLiveSession(id)) throw createError({ statusCode: 409, statusMessage: 'Сначала завершите активную сессию этой игры' })
  db().prepare('DELETE FROM games WHERE id = ?').run(id)
  return { ok: true }
})
