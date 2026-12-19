import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { uid } from '~~/shared/types'

/** Определяем формат по сигнатуре файла, а не по заявленному Content-Type */
function sniff(b: Buffer): 'jpg' | 'png' | 'webp' | 'gif' | null {
  if (b.length < 12) return null
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpg'
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'png'
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  if (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a') return 'gif'
  return null
}

export default defineEventHandler(async (event) => {
  requireUser(event)
  const len = Number(getRequestHeader(event, 'content-length') || 0)
  if (len > 6 * 1024 * 1024) throw createError({ statusCode: 413, statusMessage: 'Картинка больше 5 МБ' })
  const form = await readMultipartFormData(event)
  const f = form?.find(p => p.name === 'file')
  if (!f) throw createError({ statusCode: 400, statusMessage: 'Файл не передан' })
  if (f.data.length > 5 * 1024 * 1024) throw createError({ statusCode: 413, statusMessage: 'Картинка больше 5 МБ' })
  const ext = sniff(f.data)
  if (!ext) throw createError({ statusCode: 400, statusMessage: 'Нужна картинка JPG/PNG/WEBP/GIF' })
  const name = `${uid(16)}.${ext}`
  writeFileSync(join(dataDir(), 'uploads', name), f.data)
  return { url: `/uploads/${name}` }
})
