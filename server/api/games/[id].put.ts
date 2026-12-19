import { validateGame } from '~~/shared/types'

export default defineEventHandler(async (event) => {
  const u = requireUser(event)
  const id = getRouterParam(event, 'id')!
  const game = loadGame(id, u.id)
  const body = await readBody<any>(event)
  const title = body.title !== undefined ? String(body.title).slice(0, 150) : game.title
  const data = attachKinds(body.data !== undefined ? sanitizeGameData(body.data) : game.data, u.id)
  let status = body.status ?? game.status
  if (!['draft', 'published', 'archived'].includes(status)) status = game.status
  if (status === 'published') {
    const errs = validateGame(title, data)
    if (errs.length) {
      // Правка опубликованной игры, которая сломала валидацию, — тихо возвращаем в черновик
      if (body.status === undefined) status = 'draft'
      else throw createError({ statusCode: 400, statusMessage: 'Игра не готова к публикации', data: { errors: errs } })
    }
  }
  db().prepare('UPDATE games SET title = ?, data = ?, status = ?, updated_at = ? WHERE id = ?')
    .run(title, JSON.stringify(data), status, Date.now(), id)
  return loadGame(id, u.id)
})
