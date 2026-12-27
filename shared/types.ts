// Общие типы клиента и сервера

export type Modifier = 'none' | 'pass' | 'swap' | 'bet' | 'approx' | 'hint' | 'bonus'

export const MODIFIERS: { value: Modifier; label: string; short: string; help: string }[] = [
  { value: 'none', label: 'Обычный', short: '', help: '' },
  { value: 'pass', label: 'Передай вопрос', short: 'Передай', help: 'Получивший модификатор отдаёт вопрос другому игроку, отвечает тот' },
  { value: 'swap', label: 'Обмен баллами', short: 'Обмен', help: 'Ответивший верно может поменяться счётом с любым игроком' },
  { value: 'bet', label: 'Вопрос со ставкой', short: 'Ставка', help: 'Получивший модификатор делает ставку и отвечает на вопрос' },
  { value: 'approx', label: 'Приблизительный ответ', short: '≈ Ответ', help: 'Засчитываются близкие ответы' },
  { value: 'hint', label: 'С подсказкой', short: 'Подсказка', help: 'Отвечающий может взять подсказку (1 раз за игру)' },
  { value: 'bonus', label: 'Бонус / штраф баллами', short: '±Баллы', help: 'Получивший модификатор сразу получает или теряет баллы' },
]

export const MODIFIER_VALUES: string[] = MODIFIERS.map(m => m.value)

// ---------- Правила спецвопросов ----------
// Любой модификатор (встроенный или созданный админом) сводится к набору правил, движок работает только с ними.

export type Flow = 'buzz' | 'pass' | 'bet'

export interface KindRules {
  flow: Flow // кто отвечает: первый нажавший / нажавший передаёт другому / нажавший делает ставку
  multiplier: number // множитель баллов
  penalty: boolean // минус за неверный ответ
  swap: boolean // после верного ответа можно поменяться счётом
  hint: boolean // отвечающий может взять подсказку (1 раз за игру)
  approx: boolean // засчитываются близкие ответы (подсказка ведущему и игрокам)
  bonus: boolean // забравший модификатор сразу получает/теряет баллы (сумма и знак задаются у вопроса)
}

export const FLOWS: { value: Flow; label: string }[] = [
  { value: 'buzz', label: 'Первый нажавший' },
  { value: 'pass', label: 'Нажавший передаёт вопрос другому' },
  { value: 'bet', label: 'Нажавший делает ставку' },
]

export const NORMAL_RULES: KindRules = { flow: 'buzz', multiplier: 1, penalty: true, swap: false, hint: false, approx: false, bonus: false }

export const BUILTIN_RULES: Record<Modifier, KindRules> = {
  none: NORMAL_RULES,
  pass: { ...NORMAL_RULES, flow: 'pass' },
  swap: { ...NORMAL_RULES, swap: true },
  bet: { ...NORMAL_RULES, flow: 'bet' },
  approx: { ...NORMAL_RULES, approx: true },
  hint: { ...NORMAL_RULES, hint: true },
  bonus: { ...NORMAL_RULES, bonus: true },
}

/** Вид спецвопроса, созданный админом. В вопросе хранится как modifier = 'k:<id>' */
export interface CustomKind {
  id: string
  label: string
  short: string
  help: string
  rules: KindRules
}

export interface KindInfo { label: string; short: string; help: string; rules: KindRules; custom: boolean }

export const MAX_KINDS = 50
export const MULTIPLIER_MIN = 0.5
export const MULTIPLIER_MAX = 10

export const customKindId = (mod: string): string | null => mod.startsWith('k:') ? mod.slice(2) : null

/** Описание модификатора вопроса. null — обычный вопрос или вид не найден */
export function kindInfo(mod: string | undefined, kinds: CustomKind[] | undefined): KindInfo | null {
  if (!mod || mod === 'none') return null
  const cid = customKindId(mod)
  if (cid) {
    const k = kinds?.find(x => x.id === cid)
    return k ? { label: k.label, short: k.short || k.label, help: k.help, rules: k.rules, custom: true } : null
  }
  const b = MODIFIERS.find(x => x.value === mod)
  return b ? { label: b.label, short: b.short, help: b.help, rules: BUILTIN_RULES[b.value], custom: false } : null
}

export const rulesOf = (mod: string | undefined, kinds: CustomKind[] | undefined): KindRules =>
  kindInfo(mod, kinds)?.rules ?? NORMAL_RULES

/** Человекочитаемое описание правил: «ставка, ×2, без штрафа» */
export function describeRules(r: KindRules): string {
  const parts: string[] = []
  if (r.flow === 'pass') parts.push('передаётся другому')
  if (r.flow === 'bet') parts.push('ставка')
  if (r.multiplier !== 1) parts.push(`×${r.multiplier}`)
  if (!r.penalty) parts.push('без штрафа')
  if (r.swap) parts.push('обмен баллами')
  if (r.hint) parts.push('подсказка')
  if (r.approx) parts.push('≈ ответы')
  if (r.bonus) parts.push('± баллы забравшему')
  return parts.join(', ') || 'как обычный вопрос'
}

export function sanitizeRules(raw: any): KindRules {
  const m = Number(raw?.multiplier)
  return {
    flow: FLOWS.some(f => f.value === raw?.flow) ? raw.flow : 'buzz',
    multiplier: Number.isFinite(m) ? Math.min(MULTIPLIER_MAX, Math.max(MULTIPLIER_MIN, Math.round(m * 100) / 100)) : 1,
    penalty: raw?.penalty === undefined ? true : !!raw.penalty,
    swap: !!raw?.swap,
    hint: !!raw?.hint,
    approx: !!raw?.approx,
    bonus: !!raw?.bonus,
  }
}

export function sanitizeKind(raw: any, id: string): CustomKind {
  const str = (v: any, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
  return { id, label: str(raw?.label, 40), short: str(raw?.short, 16), help: str(raw?.help, 300), rules: sanitizeRules(raw?.rules) }
}

/** Очки за вопрос с учётом ставки и множителя */
export function questionValue(points: number, rules: KindRules, bet: number | null): number {
  const base = rules.flow === 'bet' && bet != null ? bet : points
  return Math.round(base * rules.multiplier)
}

export interface Question {
  id: string
  title: string
  body: string
  image: string
  audio?: string // звук к вопросу: играет на экране
  video?: string // видео к вопросу: играет на экране (вместо звука, если заданы оба)
  answer: string
  answerImage?: string // картинка к ответу
  answerAudio?: string // звук к ответу
  answerVideo?: string // видео к ответу
  points: number
  modifier: string // Modifier или 'k:<id>' вида из библиотеки
  instant?: boolean // модификатор применяется сразу, без розыгрыша «кто первый нажмёт»
  hint: string
  bonus?: number // для модификатора «± баллы»: сколько получает (>0) или теряет (<0) забравший
}

export const BONUS_MAX = 1e6
export const DEFAULT_POINTS_STEP = 100

/** Сумма бонуса/штрафа вопроса (0 — не задана) */
export function bonusOf(q: Pick<Question, 'bonus'>): number {
  const n = Math.round(Number(q.bonus))
  return Number.isFinite(n) ? Math.max(-BONUS_MAX, Math.min(BONUS_MAX, n)) : 0
}

/** В вопросе есть что показать (текст, картинка, звук или видео) */
export const hasContent = (q: Pick<Question, 'title' | 'body' | 'image' | 'audio' | 'video'>): boolean => !!(q.title.trim() || q.body.trim() || q.image || q.audio || q.video)

/** Модификатор достаётся конкретному игроку (передача, ставка, ± баллы): без розыгрыша его получает выбравший вопрос */
export const needsOwner = (r: KindRules): boolean => r.flow !== 'buzz' || r.bonus

/** У вопроса есть ответ: текст, картинка, звук или видео */
export const hasAnswer = (q: Pick<Question, 'answer' | 'answerImage' | 'answerAudio' | 'answerVideo'>): boolean => !!(q.answer.trim() || q.answerImage || q.answerAudio || q.answerVideo)

/** Загруженный файл: только наши /uploads/<имя> */
export const isUploadUrl = (v: unknown): v is string => typeof v === 'string' && /^\/uploads\/[\w-]+\.[a-z0-9]+$/.test(v)
export const isAudioUrl = (v: unknown): v is string => isUploadUrl(v) && /\.(mp3|ogg|wav|m4a|flac)$/.test(v)
export const isVideoUrl = (v: unknown): v is string => isUploadUrl(v) && /\.(mp4|webm)$/.test(v)
export const VIDEO_MAX_MB = 100
export const isImageUrl = (v: unknown): v is string => isUploadUrl(v) && /\.(jpg|png|webp|gif)$/.test(v)

export interface Theme {
  id: string
  title: string
  questions: Question[]
}

export interface Round {
  id: string
  title: string
  kind: 'normal' | 'final'
  themes: Theme[]
}

export interface GameData {
  rounds: Round[]
  kinds?: CustomKind[] // снимок используемых видов из библиотеки: игра самодостаточна для экспорта и запуска
}

export type GameStatus = 'draft' | 'published' | 'archived'

export interface GameMeta {
  id: string
  title: string
  status: GameStatus
  createdAt: number
  updatedAt: number
}

export interface Game extends GameMeta {
  data: GameData
}

export interface SessionSettings {
  lockAllOnBuzz: boolean
  showQuestionOnPhone: boolean
  showAnswerOnPhone: boolean
  allowJoin: boolean
}

export const DEFAULT_SETTINGS: SessionSettings = {
  lockAllOnBuzz: true,
  showQuestionOnPhone: true,
  showAnswerOnPhone: true,
  allowJoin: true,
}

export const MAX_ROUNDS = 10
export const SIMULTANEOUS_MS = 100
export const BUZZ_RATE_MS = 200

export function uid(len = 10): string {
  const a = 'abcdefghijkmnopqrstuvwxyz23456789'
  const limit = 256 - (256 % a.length) // без смещения по модулю
  let s = ''
  while (s.length < len) {
    const bytes = new Uint8Array(len * 2)
    globalThis.crypto.getRandomValues(bytes)
    for (const b of bytes) if (b < limit && s.length < len) s += a[b % a.length]
  }
  return s
}

export function emptyQuestion(points = DEFAULT_POINTS_STEP): Question {
  return { id: uid(), title: '', body: '', image: '', audio: '', video: '', answer: '', answerImage: '', answerAudio: '', answerVideo: '', points, modifier: 'none', hint: '' }
}

export function emptyTheme(): Theme {
  return { id: uid(), title: '', questions: [1, 2, 3, 4, 5].map(n => emptyQuestion(n * DEFAULT_POINTS_STEP)) }
}

export function emptyRound(n: number, kind: Round['kind'] = 'normal'): Round {
  if (kind === 'final') return { id: uid(), title: 'Финал', kind, themes: [{ id: uid(), title: '', questions: [emptyQuestion(0)] }] }
  return { id: uid(), title: `Раунд ${n}`, kind, themes: [emptyTheme()] }
}

/** Проверка игры перед публикацией. Возвращает список проблем. */
export function validateGame(title: string, data: GameData): string[] {
  const errs: string[] = []
  if (!title.trim()) errs.push('Нет названия игры')
  if (!data.rounds.length) errs.push('Нет ни одного раунда')
  if (data.rounds.length > MAX_ROUNDS) errs.push(`Раундов больше ${MAX_ROUNDS}`)
  const finals = data.rounds.filter(r => r.kind === 'final').length
  if (finals > 1) errs.push('Финальный раунд может быть только один')
  if (finals === 1 && data.rounds[data.rounds.length - 1]!.kind !== 'final') errs.push('Финал должен быть последним раундом')
  if (finals === data.rounds.length && finals > 0) errs.push('Кроме финала нужен хотя бы один обычный раунд')
  data.rounds.forEach((r, ri) => {
    const rn = r.title || `Раунд ${ri + 1}`
    if (!r.themes.length) errs.push(`${rn}: нет тем`)
    r.themes.forEach((t, ti) => {
      const tn = `${rn} → ${t.title || `тема ${ti + 1}`}`
      if (!t.title.trim()) errs.push(`${tn}: нет названия темы`)
      if (!t.questions.length) errs.push(`${tn}: нет вопросов`)
      t.questions.forEach((q, qi) => {
        const qn = `${tn} → вопрос ${qi + 1}`
        const info = r.kind === 'normal' ? kindInfo(q.modifier, data.kinds) : null
        // Чистый бонус/штраф может быть без вопроса: после розыгрыша модификатора клетка сразу закрывается
        const pureBonus = !!info?.rules.bonus && !hasContent(q)
        if (!pureBonus) {
          if (!hasContent(q)) errs.push(`${qn}: пустой вопрос`)
          if (!hasAnswer(q)) errs.push(`${qn}: нет ответа`)
        }
        if (r.kind === 'normal' && (!Number.isFinite(q.points) || q.points <= 0)) errs.push(`${qn}: баллы должны быть больше нуля`)
        if (r.kind === 'final' || !q.modifier || q.modifier === 'none') return
        if (!info) errs.push(`${qn}: вид спецвопроса не найден — выберите другой`)
        else {
          if (info.rules.hint && !q.hint.trim()) errs.push(`${qn}: «${info.label}» с подсказкой, но текст подсказки пуст`)
          if (info.rules.bonus && !bonusOf(q)) errs.push(`${qn}: «${info.label}» — укажите, сколько баллов получает или теряет забравший`)
        }
      })
    })
  })
  return errs
}

// ---------- Состояние сессии (то, что уходит клиентам) ----------

export type Phase = 'lobby' | 'board' | 'question' | 'final' | 'results'
// grab — разыгрывается модификатор: вопрос скрыт, кто первый нажмёт, тот его и забирает
export type QStep = 'grab' | 'open' | 'answering' | 'passing' | 'betting' | 'swapping' | 'revealed'
export type FStep = 'themes' | 'betting' | 'question' | 'judging' | 'reveal'

export interface PlayerView {
  id: string
  nick: string
  score: number
  online: boolean
  hintUsed: boolean
  rtt: number
}

export interface BuzzView {
  playerId: string
  ms: number // от открытия окна нажатий
  window: number
  simultaneous: boolean
}

export interface BoardCell {
  id: string
  points: number
  played: boolean
  mod?: string // короткая метка модификатора, только ведущему
}

export interface BoardTheme {
  title: string
  cells: BoardCell[]
}

export interface QuestionView {
  id: string
  themeTitle: string
  title: string | null
  body: string | null
  image: string | null
  audio: string | null
  video: string | null
  points: number // номинал
  value: number // сколько стоит ответ сейчас: с учётом ставки и множителя
  modifier: string
  kind: KindInfo | null
  answer: string | null
  answerImage: string | null
  answerAudio: string | null
  answerVideo: string | null
  hint: string | null
  step: QStep
  answering: string | null
  answeringSince: number | null
  chooser: string | null
  blocked: string[]
  queue: string[]
  buzzes: BuzzView[]
  bet: number | null
  betMax: number | null
  window: number
  correct: string | null
  wrongs: string[]
  grabber: string | null // кто забрал модификатор
  instant: boolean // модификатор без розыгрыша; на шаге grab это значит, что игрока назначает ведущий
  grabWindow: boolean // текущее окно — окно розыгрыша модификатора (очередь на ответ в нём не собирается)
  bonus: number | null // ± баллы модификатора (экрану и игрокам — только после розыгрыша)
}

export interface FinalView {
  step: FStep
  themes: { title: string; available: boolean }[]
  themeIdx: number | null
  question: {
    title: string | null; body: string | null; image: string | null; audio: string | null; video: string | null
    answer: string | null; answerImage: string | null; answerAudio: string | null; answerVideo: string | null
  } | null
  participants: string[]
  betsIn: string[]
  answersIn: string[]
  bets: Record<string, number> // ведущему всё; экрану только раскрытые; игроку своё
  answers: Record<string, string>
  verdicts: Record<string, boolean>
  revealed: string[]
}

export interface SessionView {
  role: 'host' | 'screen' | 'player'
  sessionId: string
  code: string
  title: string
  phase: Phase
  settings: SessionSettings
  rounds: { title: string; kind: Round['kind'] }[]
  roundIdx: number
  board: BoardTheme[]
  q: QuestionView | null
  final: FinalView | null
  players: PlayerView[]
  lastCorrect: string | null
  hostOffline: boolean
  me: string | null
  canUndo: boolean
  scoreLog: { id: string; playerId: string; delta: number; reason: string; at: number; undone: boolean }[]
  questionNo: number
  totalQuestions: number
  media: MediaCmd | null // последняя команда ведущего для звука и видео на экране
}

/** Управление звуком и видео на экране с пульта ведущего. seq растёт с каждой командой */
export interface MediaCmd { seq: number; cmd: 'play' | 'pause' | 'restart'; track: 'q' | 'a' }

export type ClientMsg =
  | { t: 'hello'; role: 'host'; sessionId: string; hostToken: string }
  | { t: 'hello'; role: 'screen'; code: string; sessionId?: string }
  | { t: 'hello'; role: 'player'; code: string; sessionId?: string; token?: string; nick?: string }
  | { t: 'ping'; c: number; rtt?: number }
  | { t: 'act'; id: string; a: string; p?: any }

export type ServerMsg =
  | { t: 'state'; s: SessionView; now: number }
  | { t: 'welcome'; token?: string; playerId?: string; sessionId?: string }
  | { t: 'pong'; c: number }
  | { t: 'error'; msg: string; fatal?: boolean }
  | { t: 'kicked' }
