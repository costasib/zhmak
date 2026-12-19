import { uid } from '~~/shared/types'

export default defineEventHandler((event) => {
  const u = requireUser(event)
  const g = loadGame(getRouterParam(event, 'id')!, u.id)
  const id = uid(12)
  const now = Date.now()
  db().prepare('INSERT INTO games (id, owner_id, title, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, u.id, `${g.title} (копия)`.slice(0, 150), 'draft', JSON.stringify(g.data), now, now)
  return { id }
})
