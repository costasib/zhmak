import { sanitizeKind } from '~~/shared/types'

export default defineEventHandler(async (event) => {
  const u = requireUser(event)
  const id = getRouterParam(event, 'id')!
  if (!getKind(u.id, id)) throw createError({ statusCode: 404, statusMessage: 'Вид не найден' })
  const k = sanitizeKind(await readBody<any>(event), id)
  const err = kindError(k)
  if (err) throw createError({ statusCode: 400, statusMessage: err })
  db().prepare('UPDATE kinds SET data = ?, updated_at = ? WHERE owner_id = ? AND id = ?').run(JSON.stringify(k), Date.now(), u.id, id)
  return k
})
