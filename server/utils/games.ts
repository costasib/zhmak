import type { CustomKind, Game, GameData, GameMeta } from '~~/shared/types'
import { MAX_KINDS, MODIFIER_VALUES, bonusOf, isAudioUrl, isImageUrl, isVideoUrl, sanitizeKind, uid } from '~~/shared/types'
import { db } from './db'

export function rowToMeta(r: any): GameMeta {
  return { id: r.id, title: r.title, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at }
}

export function loadGame(id: string, ownerId: string): Game {
  const r = db().prepare('SELECT * FROM games WHERE id = ? AND owner_id = ?').get(id, ownerId) as any
  if (!r) throw createError({ statusCode: 404, statusMessage: 'Игра не найдена' })
  return { ...rowToMeta(r), data: JSON.parse(r.data) as GameData }
}

export function hasLiveSession(gameId: string): boolean {
  return !!db().prepare("SELECT 1 FROM sessions WHERE game_id = ? AND status = 'live'").get(gameId)
}

/** Приводит произвольный JSON (из импорта/редактора) к корректной структуре */
export function sanitizeGameData(raw: any): GameData {
  const str = (v: any, max: number) => String(v ?? '').slice(0, max)
  // id должны быть уникальны в пределах игры: дубли из импорта ломают поиск вопросов и «сыгранные» клетки
  const seen = new Set<string>()
  const id = (v: any) => {
    let x = str(v, 40).replace(/[^\w-]/g, '')
    if (!x || seen.has(x)) x = uid()
    seen.add(x)
    return x
  }
  const rounds = Array.isArray(raw?.rounds) ? raw.rounds.slice(0, 10) : []
  const modOk = (m: any) => typeof m === 'string' && (MODIFIER_VALUES.includes(m) || /^k:[\w-]{1,40}$/.test(m))
  const kindIds = new Set<string>()
  const kinds = (Array.isArray(raw?.kinds) ? raw.kinds.slice(0, MAX_KINDS) : [])
    .map((k: any) => sanitizeKind(k, str(k?.id, 40).replace(/[^\w-]/g, '')))
    .filter((k: CustomKind) => k.id && k.label && !kindIds.has(k.id) && kindIds.add(k.id))
  return {
    kinds,
    rounds: rounds.map((r: any) => ({
      id: id(r?.id),
      title: str(r?.title, 100),
      kind: r?.kind === 'final' ? 'final' : 'normal',
      themes: (Array.isArray(r?.themes) ? r.themes.slice(0, 30) : []).map((t: any) => ({
        id: id(t?.id),
        title: str(t?.title, 150),
        questions: (Array.isArray(t?.questions) ? t.questions.slice(0, 50) : []).map((q: any) => ({
          id: id(q?.id),
          title: str(q?.title, 150),
          body: str(q?.body, 20000),
          image: isImageUrl(q?.image) ? q.image : '',
          audio: isAudioUrl(q?.audio) ? q.audio : '',
          video: isVideoUrl(q?.video) ? q.video : '',
          answer: str(q?.answer, 2000),
          answerImage: isImageUrl(q?.answerImage) ? q.answerImage : '',
          answerAudio: isAudioUrl(q?.answerAudio) ? q.answerAudio : '',
          answerVideo: isVideoUrl(q?.answerVideo) ? q.answerVideo : '',
          points: Number.isFinite(Number(q?.points)) ? Math.max(-1e6, Math.min(1e6, Math.round(Number(q.points)))) : 0,
          modifier: modOk(q?.modifier) ? q.modifier : 'none',
          hint: str(q?.hint, 2000),
          ...(q?.instant === true ? { instant: true } : {}),
          ...(bonusOf(q ?? {}) ? { bonus: bonusOf(q) } : {}),
        })),
      })),
    })),
  }
}
