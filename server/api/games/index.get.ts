export default defineEventHandler((event) => {
  const u = requireUser(event)
  const rows = db().prepare('SELECT id, title, status, created_at, updated_at FROM games WHERE owner_id = ? ORDER BY updated_at DESC').all(u.id)
  return rows.map(rowToMeta)
})
