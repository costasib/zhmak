import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { uid } from '~~/shared/types'

const MB = 1024 * 1024
const IMAGE_MAX = 5 * MB
const AUDIO_MAX = 20 * MB

type Ext = 'jpg' | 'png' | 'webp' | 'gif' | 'mp3' | 'ogg' | 'wav' | 'm4a' | 'flac'

/** Определяем формат по сигнатуре файла, а не по заявленному Content-Type */
function sniff(b: Buffer): Ext | null {
  if (b.length < 12) return null
  const ascii = (from: number, to: number) => b.subarray(from, to).toString('latin1')
  // картинки
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpg'
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'png'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp'
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif'
  // звук
  if (ascii(0, 3) === 'ID3' || (b[0] === 0xFF && (b[1]! & 0xE0) === 0xE0)) return 'mp3'
  if (ascii(0, 4) === 'OggS') return 'ogg'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav'
  if (ascii(0, 4) === 'fLaC') return 'flac'
  if (ascii(4, 8) === 'ftyp') return 'm4a' // MP4-контейнер: m4a/aac
  return null
}

const isAudio = (e: Ext) => e === 'mp3' || e === 'ogg' || e === 'wav' || e === 'm4a' || e === 'flac'

export default defineEventHandler(async (event) => {
  requireUser(event)
  const len = Number(getRequestHeader(event, 'content-length') || 0)
  if (len > AUDIO_MAX + MB) throw createError({ statusCode: 413, statusMessage: 'Файл больше 20 МБ' })
  const form = await readMultipartFormData(event)
  const f = form?.find(p => p.name === 'file')
  if (!f) throw createError({ statusCode: 400, statusMessage: 'Файл не передан' })
  const ext = sniff(f.data)
  if (!ext) throw createError({ statusCode: 400, statusMessage: 'Нужна картинка (JPG/PNG/WEBP/GIF) или звук (MP3/M4A/OGG/WAV/FLAC)' })
  if (isAudio(ext) && f.data.length > AUDIO_MAX) throw createError({ statusCode: 413, statusMessage: 'Звук больше 20 МБ' })
  if (!isAudio(ext) && f.data.length > IMAGE_MAX) throw createError({ statusCode: 413, statusMessage: 'Картинка больше 5 МБ' })
  const name = `${uid(16)}.${ext}`
  writeFileSync(join(dataDir(), 'uploads', name), f.data)
  return { url: `/uploads/${name}`, kind: isAudio(ext) ? 'audio' : 'image' }
})
