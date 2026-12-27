import { createWriteStream, renameSync, rmSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { VIDEO_MAX_MB, uid } from '~~/shared/types'

const VIDEO_MAX = VIDEO_MAX_MB * 1024 * 1024
const DISK_RESERVE = 300 * 1024 * 1024 // на том же диске лежит база: видео не должно занять всё место
const UPLOAD_TIMEOUT_MS = 30 * 60_000

/** Формат по сигнатуре: MP4/MOV или WebM */
function sniff(b: Buffer): 'mp4' | 'webm' | null {
  if (b.length < 12) return null
  if (b.toString('latin1', 4, 8) === 'ftyp') return 'mp4'
  if (b.readUInt32BE(0) === 0x1A45DFA3) return 'webm'
  return null
}

// Тело запроса — сам файл, без multipart: пишем его сразу на диск, чтобы большое видео не занимало память сервера
export default defineEventHandler(async (event) => {
  requireUser(event)
  const tooBig = () => createError({ statusCode: 413, statusMessage: `Видео больше ${VIDEO_MAX_MB} МБ` })
  if (Number(getRequestHeader(event, 'content-length') || 0) > VIDEO_MAX) throw tooBig()
  const dir = join(dataDir(), 'uploads')
  const disk = statfsSync(dir)
  if (disk.bavail * disk.bsize < VIDEO_MAX + DISK_RESERVE) throw createError({ statusCode: 507, statusMessage: 'На сервере заканчивается место — видео не загрузить' })
  // По умолчанию Node обрывает запрос через 5 минут: на медленном интернете видео не успевает загрузиться
  const server = (event.node.req.socket as any).server
  if (server?.requestTimeout && server.requestTimeout < UPLOAD_TIMEOUT_MS) server.requestTimeout = UPLOAD_TIMEOUT_MS
  const id = uid(16)
  const tmp = join(dir, `${id}.part`) // недокачанный файл наружу не отдаётся
  let size = 0
  let head = Buffer.alloc(0)
  // destroyOnReturn: false — при отказе запрос остаётся целым, и клиент получает ответ с причиной
  async function* body() {
    for await (const chunk of event.node.req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += chunk.length
      if (size > VIDEO_MAX) throw tooBig()
      if (head.length < 12) head = Buffer.concat([head, chunk.subarray(0, 12)])
      yield chunk
    }
  }
  try {
    await pipeline(body, createWriteStream(tmp))
    const ext = sniff(head)
    if (!ext) throw createError({ statusCode: 400, statusMessage: 'Нужно видео MP4 или WebM' })
    renameSync(tmp, join(dir, `${id}.${ext}`))
    return { url: `/uploads/${id}.${ext}`, kind: 'video' }
  }
  catch (e: any) {
    rmSync(tmp, { force: true })
    // Клиент отменил загрузку: отвечать некому, и это не ошибка сервера
    if (e?.code === 'ECONNRESET' || e?.code === 'ERR_STREAM_PREMATURE_CLOSE') { event._handled = true; return }
    setHeader(event, 'Connection', 'close') // остаток тела не дочитываем
    throw e
  }
})
