export default defineEventHandler((event) => {
  const u = requireUser(event)
  return loadGame(getRouterParam(event, 'id')!, u.id)
})
