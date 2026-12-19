// Библиотека видов спецвопросов админа
import type { CustomKind, GameData } from '~~/shared/types'
import { MAX_KINDS, customKindId, sanitizeKind } from '~~/shared/types'
import { db } from './db'

export function listKinds(ownerId: string): CustomKind[] {
  const rows = db().prepare('SELECT id, data FROM kinds WHERE owner_id = ? ORDER BY created_at').all(ownerId) as any[]
  return rows.map(r => sanitizeKind(JSON.parse(r.data), r.id))
}

export function getKind(ownerId: string, id: string): CustomKind | null {
  const r = db().prepare('SELECT id, data FROM kinds WHERE owner_id = ? AND id = ?').get(ownerId, id) as any
  return r ? sanitizeKind(JSON.parse(r.data), r.id) : null
}

/** Проверка полей вида; возвращает текст ошибки или null */
export function kindError(k: CustomKind): string | null {
  if (!k.label) return 'Укажите название вида'
  return null
}

export function insertKind(ownerId: string, k: CustomKind) {
  const now = Date.now()
  db().prepare('INSERT INTO kinds (owner_id, id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(ownerId, k.id, JSON.stringify(k), now, now)
}

export function countKinds(ownerId: string): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM kinds WHERE owner_id = ?').get(ownerId) as any).n
}

function usedKindIds(data: GameData): Set<string> {
  const ids = new Set<string>()
  for (const r of data.rounds) for (const t of r.themes) for (const q of t.questions) {
    const id = customKindId(q.modifier)
    if (id) ids.add(id)
  }
  return ids
}

/**
 * Кладёт в игру снимок используемых видов: берём актуальную версию из библиотеки,
 * а если вид из неё удалён — оставляем прежний снимок (игра продолжает работать).
 */
export function attachKinds(data: GameData, ownerId: string): GameData {
  const used = usedKindIds(data)
  const lib = new Map(listKinds(ownerId).map(k => [k.id, k]))
  const embedded = new Map((data.kinds ?? []).map(k => [k.id, k]))
  data.kinds = [...used].map(id => lib.get(id) ?? embedded.get(id)).filter((k): k is CustomKind => !!k)
  return data
}

/** При импорте чужой игры добавляем её виды в библиотеку (если их там нет и есть место) */
export function importKinds(data: GameData, ownerId: string) {
  let n = countKinds(ownerId)
  for (const k of data.kinds ?? []) {
    if (n >= MAX_KINDS) break
    if (getKind(ownerId, k.id) || kindError(k)) continue
    insertKind(ownerId, k)
    n++
  }
}
