import { MAX_KINDS, sanitizeKind, uid } from '~~/shared/types'

export default defineEventHandler(async (event) => {
  const u = requireUser(event)
  const body = await readBody<any>(event).catch(() => ({}))
  if (countKinds(u.id) >= MAX_KINDS) throw createError({ statusCode: 400, statusMessage: `Видов не больше ${MAX_KINDS}` })
  const k = sanitizeKind(body, uid(8))
  const err = kindError(k)
  if (err) throw createError({ statusCode: 400, statusMessage: err })
  insertKind(u.id, k)
  return k
})
