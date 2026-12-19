import { validateGame } from '~~/shared/types'

export default defineEventHandler((event) => {
  const u = requireUser(event)
  const g = loadGame(getRouterParam(event, 'id')!, u.id)
  if (g.status !== 'published') throw createError({ statusCode: 400, statusMessage: 'Запускать можно только опубликованную игру' })
  // В сессию уходит актуальная версия видов из библиотеки; снимок в игре обновляем, чтобы он не устаревал
  attachKinds(g.data, u.id)
  // вид мог измениться в библиотеке (например, появилась подсказка) — проверяем игру заново
  const errs = validateGame(g.title, g.data)
  if (errs.length) throw createError({ statusCode: 400, statusMessage: 'Игра не готова к запуску', data: { errors: errs } })
  db().prepare('UPDATE games SET data = ? WHERE id = ?').run(JSON.stringify(g.data), g.id)
  return { id: createSession(g, u.id) }
})
