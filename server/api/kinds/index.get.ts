export default defineEventHandler((event) => {
  const u = requireUser(event)
  return listKinds(u.id)
})
