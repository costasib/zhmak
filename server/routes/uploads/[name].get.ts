import { createReadStream, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { H3Event } from 'h3'

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac',
  mp4: 'video/mp4', webm: 'video/webm',
}

/** Не sendStream из h3: при обрыве связи (перемотка, закрытая вкладка) он не закрывает файл, и дескрипторы утекают */
async function sendFile(event: H3Event, path: string, range?: { start: number; end: number }) {
  event._handled = true
  try { await pipeline(createReadStream(path, range), event.node.res) }
  catch (e: any) { if (e?.code !== 'ERR_STREAM_PREMATURE_CLOSE' && e?.code !== 'ECONNRESET') console.error('[zhmak] upload read error', e) }
}

export default defineEventHandler(async (event) => {
  const name = getRouterParam(event, 'name') || ''
  const m = /^[\w-]+\.([a-z0-9]+)$/.exec(name)
  if (!m || !MIME[m[1]!]) throw createError({ statusCode: 404 })
  const p = join(dataDir(), 'uploads', name)
  if (!existsSync(p)) throw createError({ statusCode: 404 })
  // Файл отдаём потоком: видео большое, а чтение целиком задерживало бы обработку нажатий
  const size = statSync(p).size
  setHeader(event, 'Content-Type', MIME[m[1]!]!)
  setHeader(event, 'Cache-Control', 'public, max-age=31536000, immutable')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  setHeader(event, 'Accept-Ranges', 'bytes')

  // Safari (и iPhone) проигрывает звук только при поддержке запросов по частям (Range)
  const range = /^bytes=(\d*)-(\d*)$/.exec(getRequestHeader(event, 'range') || '')
  if (range && (range[1] || range[2])) {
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
    setHeader(event, 'Content-Length', end - start + 1)
    return sendFile(event, p, { start, end })
  }
  setHeader(event, 'Content-Length', size)
  return sendFile(event, p)
})
