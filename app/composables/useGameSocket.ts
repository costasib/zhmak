import type { ServerMsg, SessionView } from '~~/shared/types'
import { uid } from '~~/shared/types'

type Hello = Record<string, unknown> & { role: 'host' | 'screen' | 'player' }

const PING_MS = 5000
const PONG_TIMEOUT_MS = 12_000

/**
 * WebSocket-подключение к сессии с автопереподключением, пингом (RTT),
 * детектом «мёртвого» соединения и повтором hello после восстановления связи.
 */
export function useGameSocket(getHello: () => Hello | null) {
  const state = shallowRef<SessionView | null>(null)
  const connected = ref(false)
  const error = ref<string | null>(null)
  const fatal = ref<string | null>(null)
  const kicked = ref(false)
  const skew = ref(0) // serverNow - clientNow
  const rtt = ref(0)
  let ws: WebSocket | null = null
  let retry = 0
  let lastPong = 0
  let pingSentAt = 0
  let awaitingPong = false
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let errTimer: ReturnType<typeof setTimeout> | null = null
  const handlers: ((m: ServerMsg) => void)[] = []

  function showError(msg: string) {
    error.value = msg
    if (errTimer) clearTimeout(errTimer)
    errTimer = setTimeout(() => { error.value = null }, 3500)
  }

  function scheduleReconnect() {
    if (stopped || fatal.value || kicked.value || retryTimer) return
    const delay = Math.min(500 * 2 ** retry++, 5000)
    retryTimer = setTimeout(() => { retryTimer = null; connect() }, delay)
  }

  function drop() {
    const old = ws
    ws = null
    connected.value = false
    try { old?.close() } catch {}
    scheduleReconnect()
  }

  function connect() {
    if (stopped || fatal.value || kicked.value) return
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    const sock = new WebSocket(`${proto}://${location.host}/_ws`)
    ws = sock
    sock.onopen = () => {
      if (ws !== sock) return
      retry = 0
      lastPong = Date.now()
      awaitingPong = false
      connected.value = true
      const h = getHello()
      if (h) sock.send(JSON.stringify({ t: 'hello', ...h }))
      ping()
    }
    sock.onmessage = (ev) => {
      if (ws !== sock) return
      lastPong = Date.now() // любое сообщение — признак живого соединения
      awaitingPong = false
      let m: ServerMsg
      try { m = JSON.parse(ev.data) } catch { return }
      if (m.t === 'state') {
        state.value = m.s
        skew.value = m.now - Date.now()
      }
      else if (m.t === 'pong') { rtt.value = Date.now() - m.c; awaitingPong = false }
      else if (m.t === 'kicked') { kicked.value = true; sock.close() }
      else if (m.t === 'error') {
        if (m.fatal) { fatal.value = m.msg; sock.close() }
        else if (m.msg !== 'need_nick') showError(m.msg)
      }
      for (const h of handlers) h(m)
    }
    sock.onclose = () => {
      if (ws !== sock) return // закрылся старый сокет — новый уже создан
      ws = null
      connected.value = false
      scheduleReconnect()
    }
    sock.onerror = () => { try { sock.close() } catch {} }
  }

  function ping() {
    if (ws?.readyState !== WebSocket.OPEN) return
    // полуоткрытое соединение: на прошлый пинг так и не ответили
    if (awaitingPong && Date.now() - pingSentAt > PONG_TIMEOUT_MS) { drop(); return }
    if (!awaitingPong) { pingSentAt = Date.now(); awaitingPong = true }
    ws.send(JSON.stringify({ t: 'ping', c: Date.now(), rtt: rtt.value }))
  }

  function send(raw: object) {
    if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(raw)); return true }
    return false
  }

  /** Отправить действие. Возвращает false, если связи нет. */
  function act(a: string, p?: unknown): boolean {
    const ok = send({ t: 'act', id: uid(12), a, p })
    if (!ok) showError('Нет связи с сервером')
    return ok
  }

  function onVisible() {
    if (document.visibilityState !== 'visible') return
    if (!ws || (awaitingPong && Date.now() - pingSentAt > PONG_TIMEOUT_MS)) {
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
      retry = 0
      if (ws) drop()
      else connect()
    }
    else ping()
  }

  function start() {
    stopped = false
    connect()
    pingTimer = setInterval(ping, PING_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
  }

  function stop() {
    stopped = true
    if (pingTimer) clearInterval(pingTimer)
    if (retryTimer) clearTimeout(retryTimer)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', onVisible)
    const old = ws
    ws = null
    old?.close()
  }

  /** Переотправить hello (например, после ввода ника) */
  function rehello() {
    const h = getHello()
    if (h && send({ t: 'hello', ...h })) return
    connect()
  }

  onBeforeUnmount(stop)

  return { state, connected, error, fatal, kicked, skew, rtt, act, start, stop, rehello, on: (h: (m: ServerMsg) => void) => handlers.push(h), showError }
}

/** Тикающие «текущие» серверные миллисекунды */
export function useNow(skew: Ref<number>, interval = 250) {
  const now = ref(Date.now() + skew.value)
  let t: ReturnType<typeof setInterval> | null = null
  onMounted(() => { t = setInterval(() => { now.value = Date.now() + skew.value }, interval) })
  onBeforeUnmount(() => { if (t) clearInterval(t) })
  return now
}
