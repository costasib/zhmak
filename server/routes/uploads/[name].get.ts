import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }

export default defineEventHandler((event) => {
  const name = getRouterParam(event, 'name') || ''
  if (!/^[\w-]+\.(jpg|png|webp|gif)$/.test(name)) throw createError({ statusCode: 404 })
  const p = join(dataDir(), 'uploads', name)
  if (!existsSync(p)) throw createError({ statusCode: 404 })
  setHeader(event, 'Content-Type', MIME[name.split('.').pop()!]!)
  setHeader(event, 'Cache-Control', 'public, max-age=31536000, immutable')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return readFileSync(p)
})
