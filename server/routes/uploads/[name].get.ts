import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac',
}

export default defineEventHandler((event) => {
  const name = getRouterParam(event, 'name') || ''
  const m = /^[\w-]+\.([a-z0-9]+)$/.exec(name)
  if (!m || !MIME[m[1]!]) throw createError({ statusCode: 404 })
  const p = join(dataDir(), 'uploads', name)
  if (!existsSync(p)) throw createError({ statusCode: 404 })
  const buf = readFileSync(p)
  setHeader(event, 'Content-Type', MIME[m[1]!]!)
  setHeader(event, 'Cache-Control', 'public, max-age=31536000, immutable')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  setHeader(event, 'Accept-Ranges', 'bytes')

  // Safari (и iPhone) проигрывает звук только при поддержке запросов по частям (Range)
  const range = /^bytes=(\d*)-(\d*)$/.exec(getRequestHeader(event, 'range') || '')
  if (range && (range[1] || range[2])) {
    const size = buf.length
    let start: number
    let end: number
    if (range[1]) { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1 }
    else { start = Math.max(0, size - Number(range[2])); end = size - 1 } // bytes=-N — последние N байт
    if (start >= size || start > end) {
      setHeader(event, 'Content-Range', `bytes */${size}`)
      throw createError({ statusCode: 416 })
    }
    setResponseStatus(event, 206)
    setHeader(event, 'Content-Range', `bytes ${start}-${end}/${size}`)
    return buf.subarray(start, end + 1)
  }
  return buf
})
