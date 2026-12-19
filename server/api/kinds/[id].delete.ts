// Игры, где вид уже использован, хранят его снимок и продолжают работать
export default defineEventHandler((event) => {
  const u = requireUser(event)
  const id = getRouterParam(event, 'id')!
  db().prepare('DELETE FROM kinds WHERE owner_id = ? AND id = ?').run(u.id, id)
  return { ok: true }
})
