export default defineEventHandler((event) => {
  checkOrigin(event)
  destroyAuthSession(event)
  return { ok: true }
})
