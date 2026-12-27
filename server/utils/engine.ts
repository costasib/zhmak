// Игровой движок: всё состояние сессии живёт здесь, клиенты только отображают
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type {
  Game, GameData, SessionSettings, Phase, QStep, FStep, SessionView, QuestionView, FinalView,
  BoardTheme, ServerMsg, Question, MediaCmd,
} from '~~/shared/types'
import { DEFAULT_SETTINGS, SIMULTANEOUS_MS, BUZZ_RATE_MS, uid, kindInfo, rulesOf, questionValue, bonusOf, hasContent, needsOwner } from '~~/shared/types'
import { db, logEvent } from './db'

// ---------- Модель ----------

interface PlayerRec { id: string; token: string; nick: string; score: number; kicked: boolean; hintUsed: boolean; joinedAt: number }
interface ScoreEv { id: string; group: string; playerId: string; delta: number; reason: string; at: number; undone: boolean; finalPid?: string; picker?: { from: string | null; to: string } }
interface BuzzRec { playerId: string; at: number; ms: number; window: number; simultaneous: boolean }

interface QState {
  id: string
  themeIdx: number
  step: QStep
  window: number
  windowOpenedAt: number
  buzzes: BuzzRec[]
  queue: string[]
  answering: string | null
  answeringSince: number | null
  chooser: string | null
  blocked: string[]
  bet: number | null
  hintShown: boolean
  correct: string | null
  wrongs: string[]
  grabber?: string | null // кто забрал модификатор (в старых сохранениях поля нет)
  grabWindow?: number | null // окно, в котором забрали модификатор: нажатия вдогонку — не очередь на ответ
  grabSkipped?: boolean // вопрос открыт без розыгрыша (решил ведущий или так задано у вопроса)
  grabAssign?: boolean // розыгрыша нет, но выбравший вопрос неизвестен: шаг grab ждёт, пока игрока назначит ведущий
  bonusGiven?: boolean // ± баллы уже начислены: при повторном назначении не начисляем снова
}

interface FState {
  roundIdx: number
  step: FStep
  themeIdx: number | null
  participants: string[]
  bets: Record<string, number>
  answers: Record<string, string>
  verdicts: Record<string, boolean>
  revealed: string[]
}

interface Persisted {
  id: string
  code: string
  gameId: string
  ownerId: string
  hostToken: string
  title: string
  data: GameData
  settings: SessionSettings
  phase: Phase
  roundIdx: number
  played: string[]
  lastCorrect: string | null
  players: PlayerRec[]
  q: QState | null
  final: FState | null
  scoreLog: ScoreEv[]
}

interface PeerLike { id: string; send: (d: string) => void; close: (code?: number, reason?: string) => void }
interface PeerMeta { peer: PeerLike; role: 'host' | 'screen' | 'player'; playerId: string | null }

interface Runtime extends Persisted {
  dataJson: string // игра не меняется во время сессии — сериализуем один раз
  peers: Map<string, PeerMeta>
  lastBuzz: Map<string, number>
  rtt: Map<string, number>
  recentActs: string[]
  hostOffline: boolean
  hostTimer: ReturnType<typeof setTimeout> | null
  lastActivity: number
  media: MediaCmd | null // не сохраняется: после перезапуска сервера звук не продолжается сам
}

const runtimes = new Map<string, Runtime>()
const peerIndex = new Map<string, Runtime>() // peer.id -> runtime

/** Все открытые соединения (в т.ч. ещё без hello): для heartbeat и лимитов */
interface PeerInfo { peer: PeerLike; lastSeen: number; tokens: number; refillAt: number }
const allPeers = new Map<string, PeerInfo>()

const LIMITS = {
  maxMsgBytes: 16_000,
  msgBurst: 40, // сообщений «впрок»
  msgPerSec: 20,
  peerTimeoutMs: 70_000, // клиент пингует раз в 5 с; фоновые вкладки браузер троттлит до раза в минуту
  peersPerSession: 200,
  activePlayers: 50,
  totalPlayers: 120, // вместе с кикнутыми
  joinsPerIpPerMin: Number(process.env.ZHMAK_JOINS_PER_MIN) || 40, // в зале у всех один IP за NAT
  badCodesPerIpPerMin: Number(process.env.ZHMAK_BAD_CODES_PER_MIN) || 30,
  idleUnloadMs: 30 * 60_000,
  autoCloseMs: 3 * 24 * 3600_000,
}

// ---------- Коды приглашения ----------

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // без 0/O, 1/I/L

function genCode(): string {
  for (let i = 0; i < 50; i++) {
    let c = ''
    for (let j = 0; j < 6; j++) c += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
    if (!db().prepare("SELECT 1 FROM sessions WHERE code = ? AND status = 'live'").get(c)) return c
  }
  throw new Error('Не удалось сгенерировать код')
}

// ---------- Хранение ----------

function toRuntime(p: Persisted): Runtime {
  // миграция старых сохранений
  p.settings = { ...DEFAULT_SETTINGS, ...p.settings }
  if (p.final && p.final.roundIdx == null) p.final.roundIdx = p.roundIdx
  return {
    ...p, dataJson: JSON.stringify(p.data), peers: new Map(), lastBuzz: new Map(), rtt: new Map(), recentActs: [],
    hostOffline: false, hostTimer: null, lastActivity: Date.now(), media: null,
  }
}

function save(rt: Runtime) {
  const { id, code, gameId, ownerId, hostToken, title, settings, phase, roundIdx, played, lastCorrect, players, q, final, scoreLog } = rt
  const rest = JSON.stringify({ id, code, gameId, ownerId, hostToken, title, settings, phase, roundIdx, played, lastCorrect, players, q, final, scoreLog })
  const json = `{"data":${rt.dataJson},${rest.slice(1)}`
  db().prepare('UPDATE sessions SET state = ?, code = ?, updated_at = ? WHERE id = ?').run(json, rt.code, Date.now(), rt.id)
}

export function createSession(game: Game, ownerId: string): string {
  const id = uid(14)
  const p: Persisted = {
    id, code: genCode(), gameId: game.id, ownerId, hostToken: randomBytes(24).toString('hex'),
    title: game.title, data: game.data, settings: { ...DEFAULT_SETTINGS },
    phase: 'lobby', roundIdx: 0, played: [], lastCorrect: null, players: [], q: null, final: null, scoreLog: [],
  }
  const now = Date.now()
  db().prepare('INSERT INTO sessions (id, game_id, owner_id, code, host_token, status, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, game.id, ownerId, p.code, p.hostToken, 'live', JSON.stringify(p), now, now)
  runtimes.set(id, toRuntime(p))
  return id
}

function loadById(id: string): Runtime | null {
  const cached = runtimes.get(id)
  if (cached) return cached
  const r = db().prepare("SELECT state FROM sessions WHERE id = ? AND status = 'live'").get(String(id)) as any
  if (!r) return null
  const rt = toRuntime(JSON.parse(r.state))
  runtimes.set(rt.id, rt)
  hostOnlineChanged(rt) // после рестарта ведущий ещё не подключён — запускаем таймер «ведущий оффлайн»
  return rt
}

function loadByCode(code: string): Runtime | null {
  const c = String(code || '').trim().toUpperCase()
  if (!/^[A-Z0-9]{4,8}$/.test(c)) return null
  for (const rt of runtimes.values()) if (rt.code === c) return rt
  const r = db().prepare("SELECT id FROM sessions WHERE code = ? AND status = 'live'").get(c) as any
  return r ? loadById(r.id) : null
}

function dropRuntime(rt: Runtime, notice: string | null) {
  for (const m of rt.peers.values()) {
    if (notice) send(m.peer, { t: 'error', msg: notice, fatal: true })
    peerIndex.delete(m.peer.id)
  }
  rt.peers.clear()
  if (rt.hostTimer) clearTimeout(rt.hostTimer)
  runtimes.delete(rt.id)
}

export function closeSession(id: string) {
  db().prepare("UPDATE sessions SET status = 'closed', updated_at = ? WHERE id = ?").run(Date.now(), id)
  const rt = runtimes.get(id)
  if (rt) dropRuntime(rt, 'Игра завершена ведущим')
}

// ---------- Утилиты ----------

function send(peer: PeerLike, msg: ServerMsg) {
  try { peer.send(JSON.stringify(msg)) } catch { /* соединение уже закрыто */ }
}

class GameError extends Error {}
const fail = (msg: string): never => { throw new GameError(msg) }

function round(rt: Runtime) { return rt.data.rounds[rt.roundIdx] }

function findQuestion(rt: Runtime, qid: string): { q: Question; themeIdx: number; qIdx: number } | null {
  const r = round(rt)
  if (!r) return null
  for (let ti = 0; ti < r.themes.length; ti++) {
    const qi = r.themes[ti]!.questions.findIndex(q => q.id === qid)
    if (qi >= 0) return { q: r.themes[ti]!.questions[qi]!, themeIdx: ti, qIdx: qi }
  }
  return null
}

function curQuestion(rt: Runtime): Question {
  if (!rt.q) fail('Нет открытого вопроса')
  return findQuestion(rt, rt.q!.id)?.q ?? fail('Вопрос не найден')
}

function findPlayer(rt: Runtime, pid: string | null | undefined): PlayerRec | null {
  return rt.players.find(x => x.id === pid && !x.kicked) ?? null
}

function player(rt: Runtime, pid: string): PlayerRec {
  return findPlayer(rt, pid) ?? fail('Игрок не найден')
}

function activePlayers(rt: Runtime) { return rt.players.filter(p => !p.kicked) }

function onlineIds(rt: Runtime): Set<string> {
  const s = new Set<string>()
  for (const m of rt.peers.values()) if (m.playerId) s.add(m.playerId)
  return s
}

function addScore(rt: Runtime, items: { playerId: string; delta: number; reason: string; finalPid?: string }[]) {
  const group = uid(8)
  const at = Date.now()
  for (const it of items) {
    if (!it.delta && !it.finalPid) continue
    const p = rt.players.find(x => x.id === it.playerId)
    if (!p) continue
    p.score += it.delta
    const ev: ScoreEv = { id: uid(8), group, playerId: it.playerId, delta: it.delta, reason: it.reason, at, undone: false, ...(it.finalPid ? { finalPid: it.finalPid } : {}) }
    rt.scoreLog.push(ev)
    logEvent(rt.id, 'score', ev)
  }
  if (rt.scoreLog.length > 500) rt.scoreLog.splice(0, rt.scoreLog.length - 500)
}

function rules(rt: Runtime, q: Question = curQuestion(rt)) { return rulesOf(q.modifier, rt.data.kinds) }

function points(rt: Runtime): number {
  const q = curQuestion(rt)
  return questionValue(q.points, rules(rt, q), rt.q!.bet)
}

function newWindow(rt: Runtime) {
  const s = rt.q!
  s.window++
  s.windowOpenedAt = Date.now()
  s.queue = []
  s.answering = null
  s.answeringSince = null
  s.step = 'open'
  if (rules(rt).flow === 'bet') s.bet = null
}

function reveal(rt: Runtime) {
  const s = rt.q!
  s.step = 'revealed'
  s.answering = null
  s.answeringSince = null
  s.queue = []
}

/**
 * Если нажимать больше некому (все игроки в игре заблокированы) — раскрываем ответ.
 * Офлайн-игроков не исключаем: телефон с погасшим экраном временно офлайн, и раскрывать ответ из-за этого рано.
 */
function revealIfExhausted(rt: Runtime) {
  const s = rt.q!
  if (s.step !== 'open' && s.step !== 'grab') return
  if (!activePlayers(rt).some(p => !s.blocked.includes(p.id))) reveal(rt)
}

function giveAnswer(rt: Runtime, pid: string) {
  const s = rt.q!
  const flow = rules(rt).flow
  s.queue = s.queue.filter(x => x !== pid)
  if (flow === 'pass' && !s.chooser) {
    s.chooser = pid
    s.step = 'passing'
    s.answering = null
    s.answeringSince = null
    return
  }
  if (flow === 'bet' && s.answering !== pid) s.bet = null // ставка принадлежит отвечающему
  s.answering = pid
  s.answeringSince = Date.now()
  s.step = flow === 'bet' && s.bet == null ? 'betting' : 'answering'
}

/** У открытого вопроса есть модификатор, который разыгрывается до показа вопроса */
function hasModifier(rt: Runtime, q: Question): boolean {
  return !!kindInfo(q.modifier, rt.data.kinds)
}

/**
 * Игрок забрал модификатор (нажал первым, пока вопрос скрыт, или ведущий отдал его вручную).
 * «± баллы» начисляются сразу, дальше вопрос (если он есть) разыгрывается по правилам модификатора:
 * передача / ставка — забравший; обычный ход — забравший отвечает, а при «± баллы» кнопки открываются всем.
 */
function grabModifier(rt: Runtime, pid: string) {
  const s = rt.q!
  const q = curQuestion(rt)
  const r = rules(rt, q)
  s.grabber = pid
  s.grabWindow = s.window
  logEvent(rt.id, 'grab', { qid: s.id, playerId: pid })
  if (r.bonus && !s.bonusGiven) {
    s.bonusGiven = true
    const b = bonusOf(q)
    addScore(rt, [{ playerId: pid, delta: b, reason: `Модификатор: ${b > 0 ? 'бонус' : 'штраф'}${q.title ? ` — ${q.title}` : ''}` }])
    if (!hasContent(q)) return reveal(rt)
    if (r.flow === 'buzz') return newWindow(rt)
  }
  giveAnswer(rt, pid)
}

/**
 * Передача и ставка без розыгрыша — вопрос одного игрока. Если он выбыл или вопрос переоткрыли,
 * нового назначает ведущий: первому нажавшему такой вопрос не достаётся. Возвращает false, если вопрос не такой.
 */
function awaitAssign(rt: Runtime): boolean {
  const s = rt.q!
  const q = curQuestion(rt)
  if (!q.instant || s.grabSkipped || rules(rt, q).flow === 'buzz') return false
  newWindow(rt)
  s.step = 'grab'
  s.grabAssign = true
  s.grabber = null
  s.chooser = null
  return true
}

/** Игрок выбывает из текущего вопроса (кик / блок ведущим) */
function dropFromQuestion(rt: Runtime, pid: string) {
  const s = rt.q
  if (!s) return
  s.queue = s.queue.filter(x => x !== pid)
  const active = (s.answering === pid && (s.step === 'answering' || s.step === 'betting')) || (s.chooser === pid && s.step === 'passing')
  if (active && awaitAssign(rt)) { /* ждём, кого назначит ведущий */ }
  else if (s.answering === pid && (s.step === 'answering' || s.step === 'betting')) newWindow(rt)
  else if (s.chooser === pid && s.step === 'passing') { s.chooser = null; newWindow(rt) }
  else if (s.correct === pid && s.step === 'swapping') reveal(rt)
  revealIfExhausted(rt)
}

function betMax(rt: Runtime, pid: string): number | null {
  const p = findPlayer(rt, pid)
  const q = rt.q ? findQuestion(rt, rt.q.id)?.q : null
  if (!p || !q) return null
  return Math.max(p.score, q.points, 1)
}

function totalNormalQuestions(data: GameData) {
  return data.rounds.filter(r => r.kind === 'normal').reduce((n, r) => n + r.themes.reduce((m, t) => m + t.questions.length, 0), 0)
}

/** Защита от устаревших команд ведущего (двойной клик, команда по старому экрану) */
function checkExpect(rt: Runtime, p: any) {
  const e = p?.expect
  if (!e) return
  const s = rt.q
  if (e.qid === null && !s) return // команда с таблицы: открытого вопроса быть не должно
  if (!s || s.id !== e.qid || (e.window !== undefined && s.window !== e.window) || (e.answering !== undefined && s.answering !== e.answering) || (e.step !== undefined && s.step !== e.step))
    fail('Состояние уже изменилось — проверьте экран')
}

// ---------- Действия ----------

function openQuestion(rt: Runtime, qid: string) {
  if (rt.phase !== 'board' && rt.phase !== 'question') fail('Сейчас нельзя открыть вопрос')
  if (round(rt)?.kind !== 'normal') fail('В финале вопросы выбираются иначе')
  const f = findQuestion(rt, qid) ?? fail('Вопрос не найден')
  if (!rt.played.includes(qid)) rt.played.push(qid)
  rt.phase = 'question'
  rt.q = {
    id: qid, themeIdx: f.themeIdx, step: 'open', window: 1, windowOpenedAt: Date.now(),
    buzzes: [], queue: [], answering: null, answeringSince: null, chooser: null, blocked: [], bet: null,
    hintShown: false, correct: null, wrongs: [], grabber: null, grabWindow: null, grabSkipped: false,
  }
  logEvent(rt.id, 'open', { qid })
  if (!hasModifier(rt, f.q)) return
  if (!f.q.instant) { rt.q.step = 'grab'; return }
  // Без розыгрыша. Личный модификатор сразу получает тот, кто выбрал вопрос; остальные действуют для всех — просто открываем кнопки
  if (!needsOwner(rules(rt, f.q))) { rt.q.grabSkipped = true; return }
  const picker = findPlayer(rt, rt.lastCorrect)
  if (picker) return grabModifier(rt, picker.id)
  rt.q.step = 'grab'
  rt.q.grabAssign = true
}

function nextQuestion(rt: Runtime) {
  const r = round(rt)
  if (!r || r.kind !== 'normal') fail('Нет следующего вопроса')
  const flat = r!.themes.flatMap(t => t.questions.map(q => q.id))
  const cur = rt.q ? flat.indexOf(rt.q.id) : -1
  for (let i = 1; i <= flat.length; i++) {
    const id = flat[(cur + i + flat.length) % flat.length]!
    if (!rt.played.includes(id)) return openQuestion(rt, id)
  }
  rt.q = null
  rt.phase = 'board'
}

/** Возвращает true, если нажатие что-то изменило */
function buzz(rt: Runtime, pid: string, window: number): boolean {
  const now = Date.now()
  const last = rt.lastBuzz.get(pid) ?? 0
  if (now - last < BUZZ_RATE_MS) return false
  rt.lastBuzz.set(pid, now)
  if (rt.phase !== 'question' || !rt.q) return false
  const s = rt.q
  if (window !== s.window) return false // устаревшее нажатие
  if (s.blocked.includes(pid)) return false
  if (s.answering === pid || s.chooser === pid || s.queue.includes(pid)) return false // идемпотентность
  if (s.step === 'revealed' || s.step === 'swapping') return false
  const q = curQuestion(rt)
  const rec: BuzzRec = { playerId: pid, at: now, ms: now - s.windowOpenedAt, window: s.window, simultaneous: false }
  if (s.step === 'grab') {
    if (s.grabAssign) return false // розыгрыша нет: игрока назначает ведущий
    s.buzzes.push(rec)
    logEvent(rt.id, 'buzz', { qid: s.id, ...rec })
    grabModifier(rt, pid)
    return true
  }
  if (s.step === 'open') {
    s.buzzes.push(rec)
    logEvent(rt.id, 'buzz', { qid: s.id, ...rec })
    giveAnswer(rt, pid)
    return true
  }
  // Кто-то уже нажал
  const first = s.buzzes.find(b => b.window === s.window)
  const simultaneous = !!first && now - first.at <= SIMULTANEOUS_MS
  // Нажатия вдогонку за розыгрышем модификатора — это попытки забрать его, а не очередь на ответ по ещё не виденному вопросу
  const grabWindow = s.grabWindow === s.window
  const queueMode = !rt.settings.lockAllOnBuzz && rules(rt, q).flow === 'buzz' && !grabWindow
  if (!simultaneous && !queueMode) return false
  if (simultaneous) {
    rec.simultaneous = true
    for (const b of s.buzzes) if (b.window === s.window && now - b.at <= SIMULTANEOUS_MS) b.simultaneous = true
  }
  s.buzzes.push(rec)
  if (queueMode) s.queue.push(pid) // в режиме «блок всех» одновременные только помечаются в журнале
  logEvent(rt.id, 'buzz', { qid: s.id, ...rec })
  return true
}

function judge(rt: Runtime, ok: boolean, p: any) {
  const s = rt.q ?? fail('Нет вопроса')
  checkExpect(rt, p)
  if (s.step !== 'answering' || !s.answering) fail('Никто не отвечает')
  const q = curQuestion(rt)
  const pid = s.answering!
  const pts = points(rt)
  const r = rules(rt, q)
  if (ok) {
    addScore(rt, [{ playerId: pid, delta: pts, reason: `Верно: ${q.title || 'вопрос'}` }])
    // «Отменить» должно вернуть и того, кто выбирал: от этого зависит, кому достанется вопрос без розыгрыша
    const ev = rt.scoreLog[rt.scoreLog.length - 1]
    if (pts && ev?.playerId === pid) ev.picker = { from: rt.lastCorrect, to: pid }
    s.correct = pid
    rt.lastCorrect = pid
    if (r.swap) {
      s.step = 'swapping'
      s.answering = null
      s.answeringSince = null
    }
    else reveal(rt)
    return
  }
  addScore(rt, [{ playerId: pid, delta: r.penalty ? -pts : 0, reason: `Неверно: ${q.title || 'вопрос'}` }])
  s.wrongs.push(pid)
  // «Передай» и «Ставка» — вопрос одного игрока
  if (r.flow !== 'buzz') return reveal(rt)
  if (!s.blocked.includes(pid)) s.blocked.push(pid)
  s.answering = null
  s.answeringSince = null
  const next = s.queue.find(x => !s.blocked.includes(x))
  if (next && !rt.settings.lockAllOnBuzz) {
    giveAnswer(rt, next)
    return
  }
  newWindow(rt)
  revealIfExhausted(rt)
}

function doPass(rt: Runtime, target: string, by: string | null) {
  const s = rt.q ?? fail('Нет вопроса')
  if (s.step !== 'passing') fail('Сейчас нельзя передать вопрос')
  if (by && s.chooser !== by) fail('Передаёт другой игрок')
  player(rt, target)
  if (target === s.chooser) fail('Нужно передать другому игроку')
  s.answering = target
  s.answeringSince = Date.now()
  s.step = 'answering'
  logEvent(rt.id, 'pass', { from: s.chooser, to: target })
}

function doBet(rt: Runtime, amount: number, by: string | null) {
  const s = rt.q ?? fail('Нет вопроса')
  if (s.step !== 'betting' || !s.answering) fail('Сейчас нельзя ставить')
  if (by && s.answering !== by) fail('Ставку делает другой игрок')
  const max = betMax(rt, s.answering!) ?? fail('Игрок не найден')
  const n = Number(amount)
  if (!Number.isInteger(n) || n < 1 || n > max) fail(`Ставка — целое число от 1 до ${max}`)
  s.bet = n
  s.step = 'answering'
  s.answeringSince = Date.now()
}

function doSwap(rt: Runtime, target: string | null, by: string | null) {
  const s = rt.q ?? fail('Нет вопроса')
  if (s.step !== 'swapping' || !s.correct) fail('Сейчас нельзя меняться')
  if (by && s.correct !== by) fail('Меняется другой игрок')
  if (target) {
    if (target === s.correct) fail('Нужно выбрать другого игрока')
    const a = player(rt, s.correct!)
    const b = player(rt, target)
    const as = a.score
    const bs = b.score
    addScore(rt, [
      { playerId: a.id, delta: bs - as, reason: `Обмен баллами с ${b.nick}` },
      { playerId: b.id, delta: as - bs, reason: `Обмен баллами с ${a.nick}` },
    ])
  }
  reveal(rt)
}

function enterFinal(rt: Runtime, idx: number) {
  rt.q = null
  rt.phase = 'final'
  if (rt.final && rt.final.roundIdx === idx) return // возвращаемся в уже начатый финал — ничего не теряем
  rt.final = {
    roundIdx: idx,
    step: 'themes', themeIdx: null,
    participants: activePlayers(rt).filter(p => p.score > 0).map(p => p.id),
    bets: {}, answers: {}, verdicts: {}, revealed: [],
  }
}

function finalOf(rt: Runtime): FState {
  if (rt.phase !== 'final' || !rt.final) fail('Сейчас не финал')
  return rt.final!
}

function hostAction(rt: Runtime, a: string, p: any): void | false {
  switch (a) {
    case 'start':
      if (rt.phase !== 'lobby') fail('Игра уже идёт')
      rt.roundIdx = 0
      if (round(rt)?.kind === 'final') enterFinal(rt, 0)
      else rt.phase = 'board'
      return
    case 'setRound': {
      const i = Number(p?.idx)
      if (!Number.isInteger(i) || !rt.data.rounds[i]) fail('Нет такого раунда')
      rt.roundIdx = i
      rt.q = null
      if (rt.data.rounds[i]!.kind === 'final') enterFinal(rt, i)
      else rt.phase = 'board'
      return
    }
    case 'open':
      checkExpect(rt, p) // второй клик по клетке не должен начислить ± баллы без розыгрыша ещё раз
      return openQuestion(rt, String(p?.qid))
    case 'next':
      checkExpect(rt, p) // двойной клик не должен проскочить вопрос
      return nextQuestion(rt)
    case 'close':
      if (rt.phase !== 'question') fail('Нет открытого вопроса')
      rt.q = null
      rt.phase = 'board'
      return
    case 'reveal': {
      const s = rt.q ?? fail('Нет вопроса')
      if (s.step === 'swapping') fail('Игрок выбирает обмен')
      return reveal(rt)
    }
    case 'correct': return judge(rt, true, p)
    case 'wrong': return judge(rt, false, p)
    case 'unblock': {
      const s = rt.q ?? fail('Нет вопроса')
      s.blocked = []
      return
    }
    case 'block': {
      const s = rt.q ?? fail('Нет вопроса')
      checkExpect(rt, p)
      const pid = String(p?.playerId)
      player(rt, pid)
      if (!s.blocked.includes(pid)) s.blocked.push(pid)
      dropFromQuestion(rt, pid)
      return
    }
    case 'unblockOne': {
      const s = rt.q ?? fail('Нет вопроса')
      s.blocked = s.blocked.filter(x => x !== String(p?.playerId))
      return
    }
    case 'setAnswering': {
      const s = rt.q ?? fail('Нет вопроса')
      checkExpect(rt, p)
      if (s.step === 'revealed' || s.step === 'swapping') fail('Вопрос уже закрыт')
      const pid = String(p?.playerId)
      player(rt, pid)
      s.blocked = s.blocked.filter(x => x !== pid)
      if (s.step === 'grab') return grabModifier(rt, pid)
      giveAnswer(rt, pid)
      return
    }
    case 'setPicker': {
      // Кто выбирает следующий вопрос (по умолчанию — последний верно ответивший)
      rt.lastCorrect = p?.playerId ? player(rt, String(p.playerId)).id : null
      return
    }
    case 'skipGrab': {
      // Не разыгрывать модификатор: вопрос открывается всем, модификатор достаётся первому нажавшему
      const s = rt.q ?? fail('Нет вопроса')
      if (s.step !== 'grab') fail('Модификатор уже разыгран')
      // «± баллы» без розыгрыша некому начислить — его можно только отдать игроку вручную
      if (rules(rt).bonus) fail('«± баллы» нужно разыграть или отдать игроку')
      s.grabSkipped = true
      newWindow(rt)
      return
    }
    case 'reopen': {
      const s = rt.q ?? fail('Нет вопроса')
      if (s.step !== 'revealed') fail('Переоткрыть можно только после раскрытия ответа')
      const q = curQuestion(rt)
      if (!hasContent(q)) fail('В этой клетке нет вопроса — переоткрывать нечего')
      s.chooser = null
      s.correct = null
      s.bet = null
      s.blocked = []
      if (awaitAssign(rt)) return
      newWindow(rt)
      if (!s.grabber && !s.grabSkipped && hasModifier(rt, q)) s.step = 'grab' // модификатор ещё никто не забрал
      return
    }
    case 'pass': return doPass(rt, String(p?.playerId), null)
    case 'bet': return doBet(rt, p?.amount, null)
    case 'swap': return doSwap(rt, p?.playerId ? String(p.playerId) : null, null)
    case 'showHint': {
      const s = rt.q ?? fail('Нет вопроса')
      if (!rules(rt).hint) fail('В этом вопросе нет подсказки')
      if (s.step === 'grab') fail('Сначала разыграйте модификатор')
      s.hintShown = true
      return
    }
    case 'adjust': {
      const d = Number(p?.delta)
      if (!Number.isInteger(d) || !d || Math.abs(d) > 1e7) fail('Некорректное число')
      player(rt, String(p?.playerId))
      addScore(rt, [{ playerId: String(p.playerId), delta: d, reason: 'Ручная правка' }])
      return
    }
    case 'setScore': {
      const v = Number(p?.value)
      if (!Number.isInteger(v) || Math.abs(v) > 1e7) fail('Некорректное число')
      const pl = player(rt, String(p?.playerId))
      if (v === pl.score) return false
      addScore(rt, [{ playerId: pl.id, delta: v - pl.score, reason: 'Установка счёта' }])
      return
    }
    case 'undo': {
      const last = [...rt.scoreLog].reverse().find(e => !e.undone)
      if (!last) fail('Нечего отменять')
      for (const e of rt.scoreLog) {
        if (e.group !== last!.group || e.undone) continue
        e.undone = true
        const pl = rt.players.find(x => x.id === e.playerId)
        if (pl) pl.score -= e.delta
        if (e.picker && rt.lastCorrect === e.picker.to) rt.lastCorrect = findPlayer(rt, e.picker.from)?.id ?? null
        // откат раскрытия в финале: игрока можно раскрыть заново
        if (e.finalPid && rt.final) {
          rt.final.revealed = rt.final.revealed.filter(x => x !== e.finalPid)
          if (!rt.final.revealed.length && rt.final.step === 'reveal') rt.final.step = 'judging'
        }
      }
      logEvent(rt.id, 'undo', { group: last!.group })
      return
    }
    case 'resetScores':
      addScore(rt, activePlayers(rt).map(pl => ({ playerId: pl.id, delta: -pl.score, reason: 'Сброс счёта' })))
      return
    case 'kick': {
      const pl = player(rt, String(p?.playerId))
      pl.kicked = true
      for (const m of [...rt.peers.values()]) {
        if (m.playerId === pl.id) { send(m.peer, { t: 'kicked' }); rt.peers.delete(m.peer.id); peerIndex.delete(m.peer.id) }
      }
      if (rt.lastCorrect === pl.id) rt.lastCorrect = null
      if (rt.q) dropFromQuestion(rt, pl.id)
      if (rt.final) {
        rt.final.participants = rt.final.participants.filter(x => x !== pl.id)
        delete rt.final.bets[pl.id]
        delete rt.final.answers[pl.id]
      }
      logEvent(rt.id, 'kick', { playerId: pl.id })
      return
    }
    case 'regenCode':
      rt.code = genCode()
      return
    case 'setting': {
      const k = String(p?.key)
      if (!Object.hasOwn(DEFAULT_SETTINGS, k)) fail('Нет такой настройки')
      rt.settings[k as keyof SessionSettings] = !!p?.value
      return
    }
    case 'end':
      rt.q = null
      rt.phase = 'results'
      return
    case 'playAgain':
      rt.phase = 'lobby'
      rt.roundIdx = 0
      rt.played = []
      rt.lastCorrect = null
      rt.q = null
      rt.final = null
      rt.scoreLog = []
      for (const pl of rt.players) { pl.score = 0; pl.hintUsed = false }
      logEvent(rt.id, 'playAgain', {})
      return
    // ----- финал -----
    case 'finalTheme': {
      const f = finalOf(rt)
      if (f.step !== 'themes') fail('Тема уже выбрана')
      const i = Number(p?.idx)
      if (!Number.isInteger(i) || !round(rt)?.themes[i]?.questions.length) fail('Нет такой темы')
      f.themeIdx = i
      f.step = 'betting'
      return
    }
    case 'finalParticipant': {
      const f = finalOf(rt)
      if (f.step !== 'themes' && f.step !== 'betting') fail('Состав финала уже не меняется')
      const pid = String(p?.playerId)
      player(rt, pid)
      if (p?.on) { if (!f.participants.includes(pid)) f.participants.push(pid) }
      else {
        f.participants = f.participants.filter(x => x !== pid)
        delete f.bets[pid]
        delete f.answers[pid]
      }
      return
    }
    case 'finalQuestion': {
      const f = finalOf(rt)
      if (f.step !== 'betting') fail('Сейчас нельзя')
      for (const pid of f.participants) if (f.bets[pid] == null) f.bets[pid] = 0
      f.step = 'question'
      return
    }
    case 'finalClose': {
      const f = finalOf(rt)
      if (f.step !== 'question') fail('Сейчас нельзя')
      f.step = 'judging'
      return
    }
    case 'finalVerdict': {
      const f = finalOf(rt)
      if (f.step !== 'judging' && f.step !== 'reveal') fail('Сейчас нельзя')
      const pid = String(p?.playerId)
      if (!f.participants.includes(pid)) fail('Игрок не участвует в финале')
      if (f.revealed.includes(pid)) fail('Результат уже показан')
      f.verdicts[pid] = !!p?.ok
      return
    }
    case 'finalReveal': {
      const f = finalOf(rt)
      if (f.step !== 'judging' && f.step !== 'reveal') fail('Сейчас нельзя')
      const pid = String(p?.playerId)
      if (!f.participants.includes(pid) || f.revealed.includes(pid)) fail('Нельзя раскрыть')
      if (f.verdicts[pid] == null) fail('Сначала отметьте верно/неверно')
      f.step = 'reveal'
      f.revealed.push(pid)
      const bet = f.bets[pid] ?? 0
      addScore(rt, [{ playerId: pid, delta: f.verdicts[pid] ? bet : -bet, reason: f.verdicts[pid] ? 'Финал: верно' : 'Финал: неверно', finalPid: pid }])
      return
    }
    case 'media': {
      // Звук и видео играют на экране: ведущий запускает, ставит на паузу или перематывает в начало
      if (rt.phase !== 'question' && rt.phase !== 'final') fail('Сейчас нет вопроса')
      const cmd = p?.cmd
      const track = p?.track
      if (cmd !== 'play' && cmd !== 'pause' && cmd !== 'restart') fail('Неизвестная команда')
      if (track !== 'q' && track !== 'a') fail('Неизвестная дорожка')
      rt.media = { seq: (rt.media?.seq ?? 0) + 1, cmd, track }
      return
    }
    default:
      fail('Неизвестное действие')
  }
}

function playerAction(rt: Runtime, pid: string, a: string, p: any): void | false {
  switch (a) {
    case 'buzz': return buzz(rt, pid, Number(p?.window)) ? undefined : false
    case 'pass': return doPass(rt, String(p?.playerId), pid)
    case 'bet': return doBet(rt, p?.amount, pid)
    case 'swap': return doSwap(rt, p?.playerId ? String(p.playerId) : null, pid)
    case 'hint': {
      const s = rt.q ?? fail('Нет вопроса')
      const q = curQuestion(rt)
      const pl = player(rt, pid)
      if (!rules(rt, q).hint) fail('В этом вопросе нет подсказки')
      if (s.answering !== pid || s.step !== 'answering') fail('Подсказку берёт отвечающий')
      if (pl.hintUsed) fail('Подсказка уже использована')
      if (s.hintShown) return false
      pl.hintUsed = true
      s.hintShown = true
      return
    }
    case 'finalBet': {
      const f = finalOf(rt)
      if (f.step !== 'betting') fail(f.step === 'themes' ? 'Сначала ведущий выберет тему' : 'Ставки уже закрыты')
      if (!f.participants.includes(pid)) fail('Вы не участвуете в финале')
      const n = Number(p?.amount)
      const max = Math.max(player(rt, pid).score, 0)
      if (!Number.isInteger(n) || n < 0 || n > max) fail(`Ставка — целое число от 0 до ${max}`)
      f.bets[pid] = n
      return
    }
    case 'finalAnswer': {
      const f = finalOf(rt)
      if (f.step !== 'question') fail('Приём ответов закрыт')
      if (!f.participants.includes(pid)) fail('Вы не участвуете в финале')
      f.answers[pid] = String(p?.text ?? '').slice(0, 300)
      return
    }
    default:
      fail('Неизвестное действие')
  }
}

// ---------- Представления ----------

function buildView(rt: Runtime, role: PeerMeta['role'], me: string | null): SessionView {
  const isHost = role === 'host'
  const r = round(rt)
  const board: BoardTheme[] = r && r.kind === 'normal'
    ? r.themes.map(t => ({
        title: t.title,
        cells: t.questions.map(q => ({ id: q.id, points: q.points, played: rt.played.includes(q.id), ...(isHost && kindInfo(q.modifier, rt.data.kinds) ? { mod: kindInfo(q.modifier, rt.data.kinds)!.short } : {}) })),
      }))
    : []

  let qv: QuestionView | null = null
  if (rt.q && rt.phase === 'question') {
    const s = rt.q
    const q = findQuestion(rt, s.id)?.q
    if (q) {
      // Пока модификатор разыгрывается, игроки и экран не видят ни вопрос, ни какой это модификатор
      const secret = s.step === 'grab' && !isHost
      const showText = !secret && (role !== 'player' || rt.settings.showQuestionOnPhone)
      const revealed = s.step === 'revealed' || s.step === 'swapping'
      const showAnswer = isHost || (revealed && (role === 'screen' || rt.settings.showAnswerOnPhone))
      const kind = secret ? null : kindInfo(q.modifier, rt.data.kinds)
      qv = {
        id: q.id,
        themeTitle: r!.themes[s.themeIdx]?.title ?? '',
        title: showText ? q.title : null,
        body: showText ? q.body : null,
        image: showText ? (q.image || null) : null,
        audio: showText ? (q.audio || null) : null,
        video: showText ? (q.video || null) : null,
        points: q.points,
        value: secret ? q.points : questionValue(q.points, rulesOf(q.modifier, rt.data.kinds), s.bet),
        modifier: secret ? 'none' : q.modifier,
        kind,
        grabber: s.grabber ?? null,
        instant: !!q.instant,
        grabWindow: s.grabWindow === s.window,
        bonus: kind?.rules.bonus ? bonusOf(q) : null,
        answer: showAnswer ? q.answer : null,
        answerImage: showAnswer ? (q.answerImage || null) : null,
        answerAudio: showAnswer ? (q.answerAudio || null) : null,
        answerVideo: showAnswer ? (q.answerVideo || null) : null,
        hint: isHost || (s.hintShown && !secret) ? (q.hint || null) : null,
        step: s.step,
        answering: s.answering,
        answeringSince: s.answeringSince,
        chooser: s.chooser,
        blocked: s.blocked,
        queue: s.queue,
        buzzes: isHost ? s.buzzes.map(b => ({ playerId: b.playerId, ms: b.ms, window: b.window, simultaneous: b.simultaneous })) : [],
        bet: s.bet,
        betMax: s.step === 'betting' && s.answering && (isHost || me === s.answering) ? betMax(rt, s.answering) : null,
        window: s.window,
        correct: s.correct,
        wrongs: s.wrongs,
      }
    }
  }

  let fv: FinalView | null = null
  if (rt.final && rt.phase === 'final' && r) {
    const f = rt.final
    const theme = f.themeIdx != null ? r.themes[f.themeIdx] : null
    const fq = theme?.questions[0]
    const qVisible = f.step !== 'themes' && f.step !== 'betting'
    const pick = <T>(rec: Record<string, T>, own: boolean): Record<string, T> => {
      if (isHost) return rec
      const out: Record<string, T> = {}
      for (const k of Object.keys(rec)) if (f.revealed.includes(k) || (own && k === me)) out[k] = rec[k]!
      return out
    }
    const hideText = role === 'player' && !rt.settings.showQuestionOnPhone
    fv = {
      step: f.step,
      themes: r.themes.map((t, i) => ({ title: t.title, available: f.themeIdx == null || f.themeIdx === i })),
      themeIdx: f.themeIdx,
      question: fq && (qVisible || isHost)
        ? {
            title: hideText ? null : fq.title,
            body: hideText ? null : fq.body,
            image: hideText ? null : (fq.image || null),
            audio: hideText ? null : (fq.audio || null),
            video: hideText ? null : (fq.video || null),
            ...(isHost || (f.step === 'reveal' && (role === 'screen' || rt.settings.showAnswerOnPhone))
              ? { answer: fq.answer, answerImage: fq.answerImage || null, answerAudio: fq.answerAudio || null, answerVideo: fq.answerVideo || null }
              : { answer: null, answerImage: null, answerAudio: null, answerVideo: null }),
          }
        : null,
      participants: f.participants,
      betsIn: Object.keys(f.bets),
      answersIn: Object.keys(f.answers),
      bets: pick(f.bets, true),
      answers: pick(f.answers, true),
      verdicts: pick(f.verdicts, false), // свой вердикт игрок узнаёт только при раскрытии
      revealed: f.revealed,
    }
  }

  const online = onlineIds(rt)
  return {
    role,
    sessionId: rt.id,
    code: rt.code,
    title: rt.title,
    phase: rt.phase,
    settings: rt.settings,
    rounds: rt.data.rounds.map(x => ({ title: x.title, kind: x.kind })),
    roundIdx: rt.roundIdx,
    board,
    q: qv,
    final: fv,
    players: activePlayers(rt).map(p => ({
      id: p.id, nick: p.nick, score: p.score, online: online.has(p.id), hintUsed: p.hintUsed, rtt: rt.rtt.get(p.id) ?? 0,
    })),
    lastCorrect: rt.lastCorrect,
    hostOffline: rt.hostOffline,
    me,
    canUndo: isHost && rt.scoreLog.some(e => !e.undone),
    scoreLog: isHost ? rt.scoreLog.slice(-40).reverse().map(e => ({ id: e.id, playerId: e.playerId, delta: e.delta, reason: e.reason, at: e.at, undone: e.undone })) : [],
    questionNo: rt.played.length,
    totalQuestions: totalNormalQuestions(rt.data),
    media: role === 'player' ? null : rt.media,
  }
}

function broadcast(rt: Runtime) {
  const now = Date.now()
  for (const m of rt.peers.values()) {
    try { send(m.peer, { t: 'state', s: buildView(rt, m.role, m.playerId), now }) }
    catch (e) { console.error('[zhmak] view error', e) } // одна ошибка не должна останавливать рассылку остальным
  }
}

// ---------- Ники ----------

// латиница, похожая на кириллицу → кириллица (для фильтра и проверки уникальности)
const HOMO: Record<string, string> = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', x: 'х', y: 'у', '0': 'о', '3': 'з', '6': 'б', ё: 'е', u: 'и', n: 'п' }
function skeleton(s: string) {
  return s.toLowerCase().replace(/[^a-zа-яё0-9]/g, '').split('').map(ch => HOMO[ch] ?? ch).join('')
}
// корни, которые ищем в любом месте ника
const BAD = ['хуй', 'хуе', 'хуя', 'хуи', 'пизд', 'пиzд', 'бляд', 'блят', 'сука', 'суки', 'сучк', 'мудак', 'мудил', 'пидор', 'пидар', 'пидр', 'залуп', 'гандон', 'шлюх', 'fuck', 'shit', 'bitch', 'cunt', 'nigger']
const BAD_SK = BAD.map(skeleton)
// корни, которые ищем только в начале слова (иначе ловят «колебания», «Глеб Алексеев»)
const BAD_START = ['еба', 'ебл', 'ёб', 'заеб', 'выеб', 'уеб', 'наеб', 'отъеб', 'съеб', 'долбоеб'].map(skeleton)
const RESERVED = ['ведущий', 'ведущая', 'host', 'admin', 'админ', 'зритель', 'screen'].map(skeleton)

function validateNick(rt: Runtime, raw: string): string {
  const nick = String(raw || '').normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu, '').replace(/\s+/g, ' ').trim()
  if (nick.length < 2 || nick.length > 20) fail('Ник: от 2 до 20 символов')
  const sk = skeleton(nick)
  if (sk.length < 1) fail('Ник должен содержать буквы или цифры')
  if (RESERVED.includes(sk)) fail('Этот ник занят')
  const words = nick.split(/[^\p{L}\p{N}]+/u).map(skeleton).filter(Boolean)
  if (BAD_SK.some(w => sk.includes(w)) || words.some(w => BAD_START.some(b => w.startsWith(b)))) fail('Выберите другой ник')
  if (activePlayers(rt).some(p => skeleton(p.nick) === sk)) fail('Такой ник уже в игре')
  return nick
}

// ---------- Подключения ----------

const badCodes = new Map<string, { n: number; until: number }>()
const joins = new Map<string, { n: number; until: number }>()

function bump(map: Map<string, { n: number; until: number }>, key: string): number {
  const now = Date.now()
  const cur = map.get(key)
  const v = cur && cur.until > now ? cur : { n: 0, until: now + 60_000 }
  v.n++
  map.set(key, v)
  return v.n
}
function count(map: Map<string, { n: number; until: number }>, key: string): number {
  const v = map.get(key)
  return v && v.until > Date.now() ? v.n : 0
}

function hostOnlineChanged(rt: Runtime) {
  const hostOn = [...rt.peers.values()].some(m => m.role === 'host')
  if (hostOn) {
    if (rt.hostTimer) { clearTimeout(rt.hostTimer); rt.hostTimer = null }
    rt.hostOffline = false
  }
  else if (!rt.hostTimer && !rt.hostOffline) {
    rt.hostTimer = setTimeout(() => {
      rt.hostTimer = null
      if (runtimes.get(rt.id) !== rt) return
      if (![...rt.peers.values()].some(m => m.role === 'host')) { rt.hostOffline = true; broadcast(rt) }
    }, 30_000)
  }
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  return x.length === y.length && timingSafeEqual(x, y)
}

export function onOpen(peer: PeerLike) {
  allPeers.set(peer.id, { peer, lastSeen: Date.now(), tokens: LIMITS.msgBurst, refillAt: Date.now() })
}

function kill(peer: PeerLike, reason: string) {
  try { peer.close(4000, reason) } catch {}
  onClose(peer)
}

export function onMessage(peer: PeerLike, ip: string, raw: string) {
  const now = Date.now()
  let info = allPeers.get(peer.id)
  if (!info) { onOpen(peer); info = allPeers.get(peer.id)! }
  info.lastSeen = now
  // токен-бакет на соединение
  info.tokens = Math.min(LIMITS.msgBurst, info.tokens + ((now - info.refillAt) / 1000) * LIMITS.msgPerSec)
  info.refillAt = now
  if (info.tokens < 1) return kill(peer, 'rate limit')
  info.tokens--
  if (raw.length > LIMITS.maxMsgBytes) return kill(peer, 'message too large')

  let msg: any
  try { msg = JSON.parse(raw) } catch { return }
  if (!msg || typeof msg !== 'object') return

  if (msg.t === 'ping') {
    send(peer, { t: 'pong', c: Number(msg.c) || 0 })
    const rt = peerIndex.get(peer.id)
    const m = rt?.peers.get(peer.id)
    if (rt && m?.playerId && Number.isFinite(msg.rtt)) rt.rtt.set(m.playerId, Math.max(0, Math.min(60_000, Math.round(msg.rtt))))
    return
  }

  if (msg.t === 'hello') {
    try { return hello(peer, ip, msg) }
    catch (e) { console.error('[zhmak] hello error', e); return send(peer, { t: 'error', msg: 'Ошибка сервера' }) }
  }

  if (msg.t === 'act') {
    const rt = peerIndex.get(peer.id)
    const m = rt?.peers.get(peer.id)
    if (!rt || !m) return send(peer, { t: 'error', msg: 'Нет подключения к игре' })
    const actId = String(msg.id || '').slice(0, 40)
    if (actId && rt.recentActs.includes(actId)) return // ретрай уже обработанного действия
    if (actId) { rt.recentActs.push(actId); if (rt.recentActs.length > 300) rt.recentActs.shift() }
    let changed = true
    try {
      if (m.role === 'host') changed = hostAction(rt, String(msg.a), msg.p) !== false
      else if (m.role === 'player' && m.playerId) changed = playerAction(rt, m.playerId, String(msg.a), msg.p) !== false
      else return
    }
    catch (e) {
      if (e instanceof GameError) return send(peer, { t: 'error', msg: e.message })
      console.error('[zhmak] action error', e)
      return send(peer, { t: 'error', msg: 'Ошибка сервера' })
    }
    if (!changed) return
    rt.lastActivity = Date.now()
    save(rt)
    broadcast(rt)
  }
}

function attach(rt: Runtime, peer: PeerLike, role: PeerMeta['role'], playerId: string | null): boolean {
  const prev = peerIndex.get(peer.id)
  if (prev && prev !== rt) { prev.peers.delete(peer.id); broadcast(prev) }
  if (!rt.peers.has(peer.id) && rt.peers.size >= LIMITS.peersPerSession) {
    send(peer, { t: 'error', msg: 'Слишком много подключений к игре', fatal: true })
    return false
  }
  rt.peers.set(peer.id, { peer, role, playerId })
  peerIndex.set(peer.id, rt)
  rt.lastActivity = Date.now()
  return true
}

function hello(peer: PeerLike, ip: string, msg: any) {
  if (msg.role === 'host') {
    const rt = loadById(String(msg.sessionId))
    if (!rt || !safeEqual(rt.hostToken, String(msg.hostToken))) return send(peer, { t: 'error', msg: 'Сессия не найдена', fatal: true })
    if (!attach(rt, peer, 'host', null)) return
    send(peer, { t: 'welcome' })
    hostOnlineChanged(rt)
    return broadcast(rt)
  }

  // Переподключение по id сессии: работает и после смены кода ведущим
  let rt: Runtime | null = null
  if (msg.sessionId) rt = loadById(String(msg.sessionId))
  if (!rt) {
    if (count(badCodes, ip) >= LIMITS.badCodesPerIpPerMin) return send(peer, { t: 'error', msg: 'Слишком много неверных кодов, подождите минуту', fatal: true })
    rt = loadByCode(msg.code)
    if (!rt) {
      bump(badCodes, ip)
      return send(peer, { t: 'error', msg: 'Игра с таким кодом не найдена', fatal: true })
    }
  }

  if (msg.role === 'screen') {
    if (!attach(rt, peer, 'screen', null)) return
    send(peer, { t: 'welcome' })
    return broadcast(rt)
  }

  if (msg.role === 'player') {
    if (msg.token) {
      const p = rt.players.find(x => safeEqual(x.token, String(msg.token)))
      if (p?.kicked) return send(peer, { t: 'kicked' })
      if (p) {
        if (!attach(rt, peer, 'player', p.id)) return
        send(peer, { t: 'welcome', token: p.token, playerId: p.id, sessionId: rt.id })
        return broadcast(rt)
      }
    }
    if (!msg.nick) return send(peer, { t: 'error', msg: 'need_nick' })
    if (!rt.settings.allowJoin) return send(peer, { t: 'error', msg: 'Ведущий закрыл вход в игру' })
    let nick: string
    try { nick = validateNick(rt, msg.nick) }
    catch (e) { return send(peer, { t: 'error', msg: (e as Error).message }) }
    if (activePlayers(rt).length >= LIMITS.activePlayers || rt.players.length >= LIMITS.totalPlayers) return send(peer, { t: 'error', msg: 'В игре максимум игроков' })
    if (bump(joins, ip) > LIMITS.joinsPerIpPerMin) return send(peer, { t: 'error', msg: 'Слишком много входов, подождите минуту' })
    const p: PlayerRec = { id: uid(8), token: randomBytes(24).toString('hex'), nick, score: 0, kicked: false, hintUsed: false, joinedAt: Date.now() }
    rt.players.push(p)
    logEvent(rt.id, 'join', { playerId: p.id, nick })
    save(rt)
    if (!attach(rt, peer, 'player', p.id)) return
    send(peer, { t: 'welcome', token: p.token, playerId: p.id, sessionId: rt.id })
    return broadcast(rt)
  }
}

export function onClose(peer: PeerLike) {
  allPeers.delete(peer.id)
  const rt = peerIndex.get(peer.id)
  if (!rt) return
  const m = rt.peers.get(peer.id)
  rt.peers.delete(peer.id)
  peerIndex.delete(peer.id)
  if (m?.role === 'host') hostOnlineChanged(rt)
  broadcast(rt)
}

// ---------- Обслуживание: heartbeat и очистка памяти ----------

const g = globalThis as any
if (g.__zhmakTimers) for (const t of g.__zhmakTimers) clearInterval(t) // HMR в dev
g.__zhmakTimers = [
  // Полуоткрытые соединения (телефон ушёл из Wi-Fi) закрываем сами
  setInterval(() => {
    const now = Date.now()
    for (const info of [...allPeers.values()]) if (now - info.lastSeen > LIMITS.peerTimeoutMs) kill(info.peer, 'timeout')
  }, 5000),
  setInterval(() => {
    const now = Date.now()
    for (const map of [badCodes, joins]) for (const [k, v] of map) if (v.until < now) map.delete(k)
    for (const rt of [...runtimes.values()]) if (!rt.peers.size && now - rt.lastActivity > LIMITS.idleUnloadMs) dropRuntime(rt, null)
    try {
      db().prepare("UPDATE sessions SET status = 'closed' WHERE status = 'live' AND updated_at < ?").run(now - LIMITS.autoCloseMs)
      db().prepare('DELETE FROM auth_sessions WHERE created_at < ?').run(now - 90 * 24 * 3600_000)
    }
    catch (e) { console.error('[zhmak] cleanup', e) }
  }, 5 * 60_000),
]
for (const t of g.__zhmakTimers) t.unref?.()
