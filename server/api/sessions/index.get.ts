export default defineEventHandler((event) => {
  const u = requireUser(event)
  const rows = db().prepare(`SELECT s.id, s.code, s.created_at, g.title FROM sessions s LEFT JOIN games g ON g.id = s.game_id
    WHERE s.owner_id = ? AND s.status = 'live' ORDER BY s.created_at DESC`).all(u.id) as any[]
  return rows.map(r => ({ id: r.id, code: r.code, title: r.title, createdAt: r.created_at }))
})
