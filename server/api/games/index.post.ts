import type { GameData } from '~~/shared/types'
import { emptyRound, uid } from '~~/shared/types'

export default defineEventHandler(async (event) => {
  const u = requireUser(event)
  const body = await readBody<any>(event).catch(() => ({}))
  const id = uid(12)
  const now = Date.now()
  // body.import — импорт из JSON-экспорта
  const src = body?.import
  const title = String(src?.title || body?.title || 'Новая игра').slice(0, 150)
  let data: GameData = { rounds: [emptyRound(1)] }
  if (src?.data) {
    data = sanitizeGameData(src.data)
    attachKinds(data, u.id) // оставляем только используемые виды
    importKinds(data, u.id)
  }
  db().prepare('INSERT INTO games (id, owner_id, title, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, u.id, title, 'draft', JSON.stringify(data), now, now)
  return { id }
})
