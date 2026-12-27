// Сквозные тесты механики «Жмака».
// Запуск: npm test (собирает проект, поднимает сервер на временной БД и гоняет сценарии через REST + WebSocket)
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 3000 + Math.floor(Math.random() * 2000) + 1000
const BASE = `http://localhost:${PORT}`
const WS = BASE.replace('http', 'ws') + '/_ws'
const DATA = mkdtempSync(join(tmpdir(), 'zhmak-test-'))

const sleep = ms => new Promise(r => setTimeout(r, ms))
let passed = 0
const failures = []
let current = ''
function ok(cond, msg) {
  if (cond) passed++
  else { failures.push(`[${current}] ${msg}`); console.log(`    ✗ ${msg}`) }
}
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (ожидали ${JSON.stringify(b)}, получили ${JSON.stringify(a)})`)

// ---------- REST ----------
function apiClient() {
  let cookie = ''
  return async function api(path, opts = {}) {
    const headers = { cookie, origin: BASE, ...(opts.headers || {}) }
    let body = opts.body
    if (body && !(body instanceof FormData) && !(body instanceof Blob) && !(body instanceof ReadableStream)) { headers['content-type'] = 'application/json'; body = JSON.stringify(body) }
    const r = await fetch(BASE + path, { method: opts.method || 'GET', headers, body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) })
    const sc = r.headers.get('set-cookie')
    if (sc) cookie = sc.split(';')[0]
    const text = await r.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: r.status, json, text, headers: r.headers }
  }
}

// ---------- WS-клиент ----------
const allMessages = []
function client(hello) {
  const ws = new WebSocket(WS)
  const c = { ws, state: null, msgs: [], errors: [], welcome: null, kicked: false, closed: false, pongs: new Map() }
  c.ready = new Promise((res) => {
    ws.onopen = () => { if (hello) ws.send(JSON.stringify({ t: 'hello', ...hello })); res() }
  })
  ws.onmessage = (e) => {
    allMessages.push(e.data)
    const m = JSON.parse(e.data)
    c.msgs.push(m)
    if (m.t === 'state') c.state = m.s
    if (m.t === 'error') c.errors.push(m.msg)
    if (m.t === 'welcome') c.welcome = m
    if (m.t === 'kicked') c.kicked = true
    if (m.t === 'pong' && c.pongs.has(m.c)) { c.pongs.get(m.c)(); c.pongs.delete(m.c) }
  }
  ws.onclose = () => { c.closed = true }
  c.raw = obj => ws.send(JSON.stringify(obj))
  c.act = (a, p, id) => ws.send(JSON.stringify({ t: 'act', id: id ?? Math.random().toString(36).slice(2), a, p }))
  c.close = () => ws.close()
  // Сервер обрабатывает сообщения сокета по порядку и рассылает состояние синхронно,
  // поэтому pong приходит уже после того, как предыдущее действие применено и разослано.
  c.sync = (timeout = 5000) => new Promise((res) => {
    if (ws.readyState !== WebSocket.OPEN) return res()
    const n = ++pingSeq
    const t = setTimeout(() => { c.pongs.delete(n); res() }, timeout)
    c.pongs.set(n, () => { clearTimeout(t); res() })
    ws.send(JSON.stringify({ t: 'ping', c: n }))
  })
  return c
}
const settle = (ms = 120) => sleep(ms)
let pingSeq = 0
// Ждём и подтверждения от сервера (на медленных CI-машинах 120 мс бывает мало), и паузу — на неё опираются тесты с таймерами
async function step(cl, a, p, ms = 120) {
  cl.act(a, p)
  await Promise.all([cl.sync(), sleep(ms)])
  await sleep(20) // рассылка другим сокетам ушла раньше pong, но доставляется по своему соединению
}

// ---------- Подготовка игры ----------
const Q = (id, points, modifier = 'none', extra = {}) => ({ id, title: `Вопрос ${id}`, body: '', image: '', answer: `Ответ ${id}`, points, modifier, hint: '', ...extra })
function gameData() {
  return { rounds: [
    { id: 'r1', title: 'Раунд 1', kind: 'normal', themes: [
      { id: 't1', title: 'Тема 1', questions: [Q('n1', 10), Q('n2', 20), Q('n3', 30)] },
      { id: 't2', title: 'Тема 2', questions: [Q('p1', 20, 'pass'), Q('b1', 30, 'bet'), Q('s1', 40, 'swap'), Q('h1', 50, 'hint', { hint: 'Подсказка!' }), Q('a1', 10, 'approx')] },
    ] },
    { id: 'r2', title: 'Раунд 2', kind: 'normal', themes: [{ id: 't3', title: 'Тема 3', questions: [Q('x1', 100), Q('x2', 200)] }] },
    { id: 'rf', title: 'Финал', kind: 'final', themes: [
      { id: 'f1', title: 'Финал А', questions: [Q('fa', 0)] },
      { id: 'f2', title: 'Финал Б', questions: [Q('fb', 0)] },
    ] },
  ] }
}

async function setupSession(api, players = ['Аня', 'Боря', 'Вика'], data = gameData()) {
  const g = await api('/api/games', { method: 'POST', body: {} })
  await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { title: 'Тестовая игра', data } })
  const pub = await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { status: 'published' } })
  if (pub.status !== 200) throw new Error('publish failed ' + pub.text)
  const l = await api(`/api/games/${g.json.id}/launch`, { method: 'POST' })
  const sid = l.json.id
  const s = await api(`/api/sessions/${sid}`)
  const host = client({ role: 'host', sessionId: sid, hostToken: s.json.hostToken })
  await host.ready
  await settle(200)
  const code = host.state.code
  const pl = {}
  for (const n of players) { pl[n] = client({ role: 'player', code, nick: n }); await pl[n].ready }
  await settle(250)
  const id = n => host.state.players.find(p => p.nick === n)?.id
  const score = n => host.state.players.find(p => p.nick === n)?.score
  return { gid: g.json.id, sid, host, code, pl, id, score, hostToken: s.json.hostToken }
}

// ---------- Тесты ----------
const tests = []
const test = (name, fn) => tests.push({ name, fn })

test('REST: авторизация и доступ к чужим играм', async () => {
  const a = apiClient()
  const anon = apiClient()
  eq((await anon('/api/games')).status, 401, 'без входа список игр закрыт')
  eq((await a('/api/auth/register', { method: 'POST', body: { email: 'bad', password: '123456' } })).status, 400, 'плохой email')
  eq((await a('/api/auth/register', { method: 'POST', body: { email: 'a@t.ru', password: '123' } })).status, 400, 'короткий пароль')
  eq((await a('/api/auth/register', { method: 'POST', body: { email: 'a@t.ru', password: '123456' } })).status, 200, 'регистрация')
  eq((await a('/api/auth/register', { method: 'POST', body: { email: 'A@t.ru', password: '123456' } })).status, 409, 'повтор email')
  const g = await a('/api/games', { method: 'POST', body: {} })
  const b = apiClient()
  await b('/api/auth/register', { method: 'POST', body: { email: 'b@t.ru', password: '123456' } })
  eq((await b(`/api/games/${g.json.id}`)).status, 404, 'чужая игра не видна')
  eq((await b(`/api/games/${g.json.id}`, { method: 'PUT', body: { title: 'взлом' } })).status, 404, 'чужую игру нельзя менять')
  eq((await b(`/api/games/${g.json.id}`, { method: 'DELETE' })).status, 404, 'чужую игру нельзя удалить')
  const evil = await a('/api/games', { method: 'POST', body: {}, headers: { origin: 'http://evil.example' } })
  eq(evil.status, 403, 'CSRF: чужой origin отклонён')
  const c = apiClient()
  eq((await c('/api/auth/login', { method: 'POST', body: { email: 'a@t.ru', password: 'wrong1' } })).status, 401, 'неверный пароль')
  eq((await c('/api/auth/login', { method: 'POST', body: { email: 'a@t.ru', password: '123456' } })).status, 200, 'вход')
  await c('/api/auth/logout', { method: 'POST' })
  eq((await c('/api/games')).status, 401, 'после выхода доступа нет')
})

test('REST: публикация, валидация, запуск, удаление', async () => {
  const api = apiClient()
  await api('/api/auth/register', { method: 'POST', body: { email: 'p@t.ru', password: '123456' } })
  const g = await api('/api/games', { method: 'POST', body: {} })
  const launchDraft = await api(`/api/games/${g.json.id}/launch`, { method: 'POST' })
  eq(launchDraft.status, 400, 'черновик нельзя запустить')
  const pub = await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { status: 'published' } })
  eq(pub.status, 400, 'пустую игру нельзя опубликовать')
  ok(Array.isArray(pub.json?.data?.errors) && pub.json.data.errors.length > 0, 'список ошибок валидации отдан')
  await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: gameData() } })
  eq((await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { status: 'published' } })).status, 200, 'заполненная игра публикуется')
  // правка опубликованной игры, ломающая валидацию, → черновик
  const d = gameData(); d.rounds[0].themes[0].questions[0].answer = ''
  const r = await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: d } })
  eq(r.json?.status, 'draft', 'сломанная опубликованная игра уходит в черновик')
  await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: gameData(), status: 'published' } })
  const cl = await api(`/api/games/${g.json.id}/clone`, { method: 'POST' })
  eq((await api(`/api/games/${cl.json.id}`)).json?.status, 'draft', 'копия — черновик')
  const l = await api(`/api/games/${g.json.id}/launch`, { method: 'POST' })
  eq(l.status, 200, 'запуск')
  eq((await api(`/api/games/${g.json.id}`, { method: 'DELETE' })).status, 409, 'игру с активной сессией нельзя удалить')
  await api(`/api/sessions/${l.json.id}/close`, { method: 'POST' })
  eq((await api(`/api/games/${g.json.id}`, { method: 'DELETE' })).status, 200, 'после закрытия сессии удаление работает')
  // импорт с мусором
  const imp = await api('/api/games', { method: 'POST', body: { import: { title: 'Импорт', data: { rounds: [{ kind: 'weird', themes: [{ title: 'T', questions: [{ title: 'q', points: 'abc', modifier: 'evil', image: '../../etc/passwd' }] }] }] } } } })
  const ig = await api(`/api/games/${imp.json.id}`)
  const iq = ig.json.data.rounds[0].themes[0].questions[0]
  ok(ig.json.data.rounds[0].kind === 'normal' && iq.modifier === 'none' && iq.image === '' && iq.points === 0, 'импорт санитизирует данные')
})

test('REST: загрузка картинок', async () => {
  const api = apiClient()
  await api('/api/auth/register', { method: 'POST', body: { email: 'u@t.ru', password: '123456' } })
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a1d40000000049454e44ae426082', 'hex')
  const fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'a.png')
  const up = await api('/api/upload', { method: 'POST', body: fd })
  eq(up.status, 200, 'png загружается')
  const img = await fetch(BASE + up.json.url)
  eq(img.status, 200, 'картинка отдаётся')
  eq(img.headers.get('content-type'), 'image/png', 'верный content-type')
  const fd2 = new FormData(); fd2.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'x.html')
  eq((await api('/api/upload', { method: 'POST', body: fd2 })).status, 400, 'html не принимается')
  const fd3 = new FormData(); fd3.append('file', new Blob(['<svg onload=alert(1)>'], { type: 'image/png' }), 'x.png')
  const fake = await api('/api/upload', { method: 'POST', body: fd3 })
  eq(fake.status, 400, 'не-картинка с подменённым типом отклонена')
  for (const p of ['/uploads/..%2Fzhmak.db', '/uploads/..%5Czhmak.db', '/uploads/zhmak.db']) {
    ok((await fetch(BASE + p)).status === 404, `path traversal закрыт: ${p}`)
  }
  const anon = apiClient()
  const fd4 = new FormData(); fd4.append('file', new Blob([png], { type: 'image/png' }), 'a.png')
  eq((await anon('/api/upload', { method: 'POST', body: fd4 })).status, 401, 'без входа загрузка запрещена')
})

let api // общий для игровых тестов
test('Подключение: ники, коды, роли', async () => {
  api = apiClient()
  await api('/api/auth/register', { method: 'POST', body: { email: 'host@t.ru', password: '123456' } })
  const S = await setupSession(api)
  eq(S.host.state.players.length, 3, 'три игрока в лобби')
  for (const [nick, err] of [['А', 'Ник: от 2 до 20 символов'], ['x'.repeat(21), 'Ник: от 2 до 20 символов'], ['аня', 'Такой ник уже в игре'], ['  Аня  ', 'Такой ник уже в игре'], ['Ведущий', 'Этот ник занят'], ['Сука-2', 'Выберите другой ник']]) {
    const c = client({ role: 'player', code: S.code, nick }); await c.ready; await settle()
    ok(c.errors.includes(err), `ник «${nick}» отклонён: ${err} (ошибки: ${c.errors})`)
    c.close()
  }
  const lower = client({ role: 'player', code: S.code.toLowerCase(), nick: 'Гена' }); await lower.ready; await settle()
  ok(!!lower.welcome?.token, 'код в нижнем регистре принимается')
  lower.close()
  const bad = client({ role: 'player', code: 'ZZZZZZ', nick: 'Дима' }); await bad.ready; await settle()
  ok(bad.errors.some(e => e.includes('не найдена')), 'неверный код')
  const fakeHost = client({ role: 'host', sessionId: S.sid, hostToken: 'nope' }); await fakeHost.ready; await settle()
  ok(fakeHost.errors.some(e => e.includes('не найдена')) && !fakeHost.state, 'чужой токен ведущего не работает')
  // игрок не может выполнять действия ведущего
  await step(S.pl['Аня'], 'start')
  eq(S.host.state.phase, 'lobby', 'игрок не может начать игру')
  const screen = client({ role: 'screen', code: S.code }); await screen.ready; await settle()
  screen.act('start'); await settle()
  eq(S.host.state.phase, 'lobby', 'экран не может начать игру')
  ok(S.host.state.players.some(p => p.nick === 'Гена' && !p.online), 'отключившийся игрок остаётся в списке оффлайн')
  ok(!JSON.stringify(screen.state).includes(S.hostToken), 'токен ведущего не утекает')
  for (const c of [screen, S.host, ...Object.values(S.pl)]) c.close()
})

test('Кнопки: таблица, rate limit, устаревшее окно, идемпотентность', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(pl['Аня'], 'buzz', { window: 1 })
  eq(host.state.q, null, 'на таблице нажатие игнорируется')
  await step(host, 'open', { qid: 'n1' })
  eq(host.state.q.step, 'open', 'вопрос открыт, кнопки активны')
  await step(pl['Аня'], 'buzz', { window: 99 })
  eq(host.state.q.step, 'open', 'нажатие со старым/чужим окном игнорируется')
  await sleep(250)
  await step(pl['Аня'], 'buzz', { window: 1 })
  eq(host.state.q.answering, id('Аня'), 'Аня отвечает')
  // идемпотентность действий ведущего
  host.act('wrong', undefined, 'same-id'); host.act('wrong', undefined, 'same-id'); await settle()
  eq(S.score('Аня'), -10, 'повтор действия с тем же id не задваивает штраф')
  await step(pl['Боря'], 'buzz', { window: 2 }, 30)
  await step(pl['Боря'], 'buzz', { window: 2 })
  eq(host.state.q.buzzes.filter(b => b.playerId === id('Боря')).length, 1, 'двойное нажатие записано один раз')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Обычный вопрос: блок, сброс блока, все ошиблись, раскрытие', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'n2' })
  ok(pl['Аня'].state.q.answer === null && pl['Аня'].state.q.title === 'Вопрос n2', 'игрок видит вопрос, но не ответ')
  ok(S.host.state.q.answer === 'Ответ n2', 'ведущий видит ответ')
  await step(pl['Аня'], 'buzz', { window: 1 })
  ok(pl['Боря'].state.q.step === 'answering' && pl['Боря'].state.q.answering === id('Аня'), 'Боря видит, что отвечает Аня')
  await step(host, 'wrong')
  eq(score('Аня'), -20, 'Аня −20')
  ok(host.state.q.blocked.includes(id('Аня')) && host.state.q.step === 'open', 'Аня в блоке, кнопки открыты')
  await sleep(250)
  await step(pl['Аня'], 'buzz', { window: host.state.q.window })
  eq(host.state.q.step, 'open', 'заблокированная не может жать')
  await step(host, 'unblock')
  eq(host.state.q.blocked, [], 'сброс блока')
  await step(pl['Аня'], 'buzz', { window: host.state.q.window })
  eq(host.state.q.answering, id('Аня'), 'после сброса Аня снова может жать')
  await step(host, 'wrong')
  await step(pl['Боря'], 'buzz', { window: host.state.q.window })
  await step(host, 'wrong')
  await step(pl['Вика'], 'buzz', { window: host.state.q.window })
  await step(host, 'wrong')
  eq(host.state.q.step, 'revealed', 'все ошиблись → ответ раскрыт автоматически')
  eq(pl['Вика'].state.q.answer, 'Ответ n2', 'ответ на телефонах после раскрытия')
  eq([score('Аня'), score('Боря'), score('Вика')], [-40, -20, -20], 'счёт после всех ошибок')
  await sleep(250)
  await step(pl['Вика'], 'buzz', { window: host.state.q.window })
  eq(host.state.q.step, 'revealed', 'после раскрытия нажатия игнорируются')
  // снять с ответа без штрафа
  await step(host, 'open', { qid: 'n3' })
  await step(pl['Боря'], 'buzz', { window: 1 })
  await step(host, 'block', { playerId: id('Боря') })
  ok(host.state.q.step === 'open' && host.state.q.blocked.includes(id('Боря')) && score('Боря') === -20, 'снят с ответа без штрафа, заблокирован')
  // дать ответ вручную из журнала
  await step(host, 'setAnswering', { playerId: id('Боря') })
  ok(host.state.q.answering === id('Боря') && !host.state.q.blocked.includes(id('Боря')), 'ведущий вручную отдал ответ')
  await step(host, 'correct')
  ok(score('Боря') === 10 && host.state.lastCorrect === id('Боря') && host.state.q.step === 'revealed', 'верно: +30, раскрыт, выбирает Боря')
  // показать ответ без ответа
  await step(host, 'open', { qid: 'n1' })
  await step(host, 'reveal')
  ok(host.state.q.step === 'revealed' && host.state.q.correct === null, 'показать ответ, никто не ответил')
  await step(host, 'close')
  ok(host.state.phase === 'board' && host.state.board[0].cells.every(c => c.played), 'тема 1 сыграна')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Одновременные нажатия и режим очереди', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'n1' })
  pl['Аня'].act('buzz', { window: 1 }); await sleep(15)
  pl['Боря'].act('buzz', { window: 1 }); await sleep(300)
  pl['Вика'].act('buzz', { window: 1 }); await settle()
  const bz = host.state.q.buzzes
  ok(bz.length === 2 && bz.every(b => b.simultaneous), 'двое в пределах 100 мс помечены «одновременно», поздний не записан')
  eq(host.state.q.answering, id('Аня'), 'отвечает первая')
  await step(host, 'setting', { key: 'lockAllOnBuzz', value: false })
  await step(host, 'open', { qid: 'n2' })
  await step(pl['Боря'], 'buzz', { window: 1 }, 300)
  await step(pl['Вика'], 'buzz', { window: 1 }, 300)
  await step(pl['Аня'], 'buzz', { window: 1 })
  eq(host.state.q.queue, [id('Вика'), id('Аня')], 'очередь нажатий')
  await step(host, 'wrong')
  eq(host.state.q.answering, id('Вика'), 'после ошибки — следующая в очереди')
  await step(host, 'wrong')
  eq(host.state.q.answering, id('Аня'), 'дальше по очереди')
  await step(host, 'wrong')
  eq(host.state.q.step, 'revealed', 'очередь исчерпана, все ошиблись — раскрытие')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Модификатор «Передай вопрос»', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  ok(pl['Аня'].state.board[1].cells[0].mod === undefined && host.state.board[1].cells[0].mod === 'Передай', 'игроки не видят модификатор на таблице')
  await step(host, 'open', { qid: 'p1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  ok(host.state.q.step === 'passing' && host.state.q.chooser === id('Аня'), 'Аня передаёт')
  await step(pl['Боря'], 'pass', { playerId: id('Вика') })
  ok(pl['Боря'].errors.includes('Передаёт другой игрок'), 'передать может только нажавший')
  await step(pl['Аня'], 'pass', { playerId: id('Аня') })
  ok(pl['Аня'].errors.includes('Нужно передать другому игроку'), 'нельзя себе')
  await step(pl['Аня'], 'pass', { playerId: id('Вика') })
  eq(host.state.q.answering, id('Вика'), 'отвечает Вика')
  await sleep(250)
  await step(pl['Боря'], 'buzz', { window: 1 })
  eq(host.state.q.answering, id('Вика'), 'остальные не перебивают')
  await step(host, 'wrong')
  ok(score('Вика') === -20 && host.state.q.step === 'revealed', 'неверно: −20 Вике, вопрос закрыт')
  // ведущий передаёт за игрока
  await step(host, 'open', { qid: 'n1' })
  await step(host, 'close')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Модификатор «Ставка»', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'adjust', { playerId: id('Аня'), delta: 100 })
  await step(host, 'open', { qid: 'b1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  eq(host.state.q.step, 'betting', 'ставка')
  eq(pl['Аня'].state.q.betMax, 100, 'максимум = счёт игрока')
  eq(pl['Боря'].state.q.betMax, null, 'другим максимум не показывается')
  for (const v of [0, -5, 101, 'abc', 1.5e9]) { await step(pl['Аня'], 'bet', { amount: v }) }
  eq(host.state.q.bet, null, 'неверные ставки отклонены')
  await step(pl['Боря'], 'bet', { amount: 10 })
  eq(host.state.q.bet, null, 'чужая ставка отклонена')
  await step(pl['Аня'], 'bet', { amount: 100 })
  ok(host.state.q.bet === 100 && host.state.q.step === 'answering', 'ставка 100 принята')
  await step(host, 'correct')
  eq(score('Аня'), 200, 'верно: +100')
  // отрицательный счёт: максимум = номинал
  await step(host, 'adjust', { playerId: id('Боря'), delta: -50 })
  await step(host, 'open', { qid: 'b1' })
  await step(pl['Боря'], 'buzz', { window: 1 })
  eq(pl['Боря'].state.q.betMax, 30, 'при минусе максимум = номинал')
  await step(host, 'bet', { amount: 30 })
  await step(host, 'wrong')
  eq(score('Боря'), -80, 'неверно: −ставка')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Модификатор «Обмен баллами»', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'adjust', { playerId: id('Боря'), delta: 500 })
  await step(host, 'open', { qid: 's1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(host, 'correct')
  ok(host.state.q.step === 'swapping' && score('Аня') === 40, 'Аня +40, выбирает обмен')
  await step(pl['Боря'], 'swap', { playerId: id('Вика') })
  ok(pl['Боря'].errors.includes('Меняется другой игрок'), 'меняется только ответивший')
  await step(pl['Аня'], 'swap', { playerId: id('Боря') })
  ok(score('Аня') === 500 && score('Боря') === 40, 'обмен выполнен')
  eq(host.state.q.step, 'revealed', 'после обмена — раскрытие')
  await step(host, 'undo')
  ok(score('Аня') === 40 && score('Боря') === 500, 'undo отменяет обмен целиком')
  await step(host, 'open', { qid: 's1' })
  await step(pl['Вика'], 'buzz', { window: 1 })
  await step(host, 'correct')
  await step(pl['Вика'], 'swap', { playerId: null })
  ok(host.state.q.step === 'revealed' && score('Вика') === 40, 'отказ от обмена')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Модификатор «Подсказка» и «Приблизительный ответ»', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'h1' })
  ok(pl['Аня'].state.q.hint === null && host.state.q.hint === 'Подсказка!', 'подсказка скрыта от игроков')
  await step(pl['Аня'], 'hint')
  ok(pl['Аня'].errors.includes('Подсказку берёт отвечающий'), 'не отвечающий не может взять')
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(pl['Аня'], 'hint')
  ok(pl['Боря'].state.q.hint === 'Подсказка!' && host.state.players.find(p => p.id === id('Аня')).hintUsed, 'Аня взяла подсказку, видят все')
  await step(host, 'wrong')
  await step(pl['Боря'], 'buzz', { window: 2 })
  await step(pl['Боря'], 'hint')
  ok(!host.state.players.find(p => p.id === id('Боря')).hintUsed, 'подсказка уже показана — у Бори не списывается')
  await step(host, 'close')
  await step(host, 'open', { qid: 'h1' })
  await sleep(250)
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(pl['Аня'], 'hint')
  ok(pl['Аня'].errors.includes('Подсказка уже использована'), 'второй раз за игру нельзя')
  await step(host, 'open', { qid: 'n1' })
  await sleep(250)
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(pl['Аня'], 'hint')
  ok(pl['Аня'].errors.includes('В этом вопросе нет подсказки'), 'в обычном вопросе подсказки нет')
  await step(host, 'open', { qid: 'a1' })
  ok(pl['Аня'].state.q.step === 'grab' && pl['Аня'].state.q.modifier === 'none' && pl['Аня'].state.q.kind === null, 'до розыгрыша игрок не видит модификатор')
  await sleep(200)
  await step(pl['Боря'], 'buzz', { window: 1 })
  eq(pl['Аня'].state.q.modifier, 'approx', 'после розыгрыша игрок видит модификатор')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Настройки отображения на телефонах', async () => {
  const S = await setupSession(api)
  const { host, pl } = S
  const screen = client({ role: 'screen', code: S.code }); await screen.ready
  await step(host, 'start')
  await step(host, 'setting', { key: 'showQuestionOnPhone', value: false })
  await step(host, 'setting', { key: 'showAnswerOnPhone', value: false })
  await step(host, 'open', { qid: 'n1' })
  ok(pl['Аня'].state.q.title === null && screen.state.q.title === 'Вопрос n1', 'вопрос скрыт на телефоне, виден на экране')
  eq(screen.state.q.answer, null, 'экран не видит ответ до раскрытия')
  await step(host, 'reveal')
  ok(pl['Аня'].state.q.answer === null && screen.state.q.answer === 'Ответ n1', 'ответ скрыт на телефонах, на экране есть')
  await step(host, 'setting', { key: 'nope', value: true })
  ok(host.errors.includes('Нет такой настройки'), 'неизвестная настройка отклонена')
  eq(screen.state.scoreLog, [], 'журнал очков не уходит экрану')
  for (const c of [screen, host, ...Object.values(pl)]) c.close()
})

test('Навигация: следующий, раунды, повторное открытие', async () => {
  const S = await setupSession(api)
  const { host } = S
  await step(host, 'start')
  await step(host, 'next')
  eq(host.state.q.id, 'n1', 'следующий с таблицы — первый несыгранный')
  await step(host, 'next')
  eq(host.state.q.id, 'n2', 'следующий по порядку')
  await step(host, 'open', { qid: 'a1' })
  await step(host, 'next')
  eq(host.state.q.id, 'n3', 'после последнего — по кругу к несыгранным')
  eq(host.state.questionNo, 4, 'номер вопроса')
  await step(host, 'open', { qid: 'x1' })
  ok(host.errors.includes('Вопрос не найден'), 'нельзя открыть вопрос чужого раунда')
  await step(host, 'setRound', { idx: 1 })
  ok(host.state.phase === 'board' && host.state.board[0].title === 'Тема 3' && host.state.q === null, 'раунд 2')
  await step(host, 'next'); await step(host, 'next'); await step(host, 'next')
  ok(host.state.phase === 'board', 'все вопросы раунда сыграны → таблица')
  await step(host, 'setRound', { idx: 9 })
  ok(host.errors.includes('Нет такого раунда'), 'несуществующий раунд')
  for (const c of [host, ...Object.values(S.pl)]) c.close()
})

test('Счёт: правка, установка, undo, сброс', async () => {
  const S = await setupSession(api)
  const { host, id, score } = S
  await step(host, 'adjust', { playerId: id('Аня'), delta: 15 })
  await step(host, 'adjust', { playerId: id('Аня'), delta: -40 })
  eq(score('Аня'), -25, 'ручная правка, минус разрешён')
  await step(host, 'setScore', { playerId: id('Боря'), value: 77 })
  eq(score('Боря'), 77, 'установка счёта')
  for (const bad of ['abc', null, Infinity]) await step(host, 'adjust', { playerId: id('Аня'), delta: bad })
  eq(score('Аня'), -25, 'мусорные значения отклонены')
  await step(host, 'undo')
  eq(score('Боря'), 0, 'undo установки')
  await step(host, 'resetScores')
  eq(score('Аня'), 0, 'сброс всех')
  await step(host, 'undo')
  eq(score('Аня'), -25, 'undo сброса возвращает всем')
  await step(host, 'undo'); await step(host, 'undo')
  eq(score('Аня'), 0, 'undo до нуля')
  await step(host, 'undo')
  ok(host.errors.includes('Нечего отменять') && host.state.canUndo === false, 'нечего отменять')
  for (const c of [host, ...Object.values(S.pl)]) c.close()
})

test('Финал', async () => {
  const S = await setupSession(api, ['Аня', 'Боря', 'Вика', 'Гена'])
  const { host, pl, id, score } = S
  const screen = client({ role: 'screen', code: S.code }); await screen.ready
  await step(host, 'start')
  await step(host, 'setScore', { playerId: id('Аня'), value: 100 })
  await step(host, 'setScore', { playerId: id('Боря'), value: 50 })
  await step(host, 'setScore', { playerId: id('Вика'), value: -10 })
  await step(host, 'setRound', { idx: 2 })
  eq(host.state.phase, 'final', 'финал')
  eq(host.state.final.participants.sort(), [id('Аня'), id('Боря')].sort(), 'участвуют только с плюсом')
  await step(pl['Аня'], 'finalBet', { amount: 10 })
  ok(pl['Аня'].errors.includes('Сначала ведущий выберет тему'), 'до выбора темы ставить нельзя')
  await step(host, 'finalParticipant', { playerId: id('Гена'), on: true })
  await step(host, 'finalTheme', { idx: 1 })
  eq(screen.state.final.question, null, 'вопрос скрыт до ставок')
  await step(pl['Аня'], 'finalBet', { amount: 101 })
  ok(pl['Аня'].errors.some(e => e.includes('от 0 до 100')), 'ставка больше счёта отклонена')
  await step(pl['Вика'], 'finalBet', { amount: 0 })
  ok(pl['Вика'].errors.includes('Вы не участвуете в финале'), 'не участник не ставит')
  await step(pl['Аня'], 'finalBet', { amount: 100 })
  await step(pl['Боря'], 'finalBet', { amount: 20 })
  ok(screen.state.final.bets[id('Аня')] === undefined && pl['Боря'].state.final.bets[id('Аня')] === undefined, 'чужие ставки скрыты')
  eq(pl['Аня'].state.final.bets[id('Аня')], 100, 'своя ставка видна')
  await step(host, 'finalQuestion')
  ok(screen.state.final.question?.title === 'Вопрос fb' && screen.state.final.question.answer === null, 'вопрос выбранной темы показан, ответ скрыт')
  eq(host.state.final.bets[id('Гена')], 0, 'не сделавшему ставку — 0')
  await step(pl['Аня'], 'finalAnswer', { text: 'черновик' })
  await step(pl['Аня'], 'finalAnswer', { text: 'Ответ fb' })
  await step(pl['Боря'], 'finalAnswer', { text: 'не знаю' })
  eq(host.state.final.answers[id('Аня')], 'Ответ fb', 'ответ можно исправить до закрытия')
  ok(screen.state.final.answers[id('Аня')] === undefined, 'экран не видит ответы до раскрытия')
  await step(host, 'finalClose')
  await step(pl['Боря'], 'finalAnswer', { text: 'поздно' })
  eq(host.state.final.answers[id('Боря')], 'не знаю', 'после закрытия ответ не меняется')
  await step(host, 'finalReveal', { playerId: id('Аня') })
  ok(host.errors.includes('Сначала отметьте верно/неверно'), 'нельзя раскрыть без вердикта')
  await step(host, 'finalVerdict', { playerId: id('Аня'), ok: true })
  await step(host, 'finalVerdict', { playerId: id('Боря'), ok: false })
  await step(host, 'finalVerdict', { playerId: id('Гена'), ok: false })
  ok(screen.state.final.verdicts[id('Аня')] === undefined, 'вердикт скрыт до раскрытия')
  await step(host, 'finalReveal', { playerId: id('Аня') })
  ok(screen.state.final.answers[id('Аня')] === 'Ответ fb' && screen.state.final.bets[id('Аня')] === 100 && screen.state.final.question.answer === 'Ответ fb', 'раскрытие показывает ответ и ставку')
  await step(host, 'finalReveal', { playerId: id('Аня') })
  eq(score('Аня'), 200, 'повторное раскрытие не начисляет второй раз')
  await step(host, 'finalVerdict', { playerId: id('Аня'), ok: false })
  ok(host.errors.includes('Результат уже показан'), 'вердикт после раскрытия не меняется')
  await step(host, 'finalReveal', { playerId: id('Боря') })
  await step(host, 'finalReveal', { playerId: id('Гена') })
  eq([score('Аня'), score('Боря'), score('Гена')], [200, 30, 0], 'итоговые очки финала')
  await step(host, 'end')
  eq(screen.state.phase, 'results', 'итоги')
  for (const c of [screen, host, ...Object.values(pl)]) c.close()
})

test('Реконнект, кик, новый код, сыграть ещё, закрытие', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'h1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(pl['Аня'], 'hint')
  await step(host, 'correct')
  const token = pl['Аня'].welcome.token
  pl['Аня'].close(); await settle(200)
  eq(host.state.players.find(p => p.id === id('Аня')).online, false, 'оффлайн после обрыва')
  const again = client({ role: 'player', code: S.code, token }); await again.ready; await settle()
  ok(again.state?.me === id('Аня') && again.state.players.find(p => p.id === id('Аня')).score === 50, 'вернулась с тем же счётом')
  // две вкладки одного игрока
  const tab2 = client({ role: 'player', code: S.code, token }); await tab2.ready; await settle()
  tab2.close(); await settle(150)
  eq(host.state.players.find(p => p.id === id('Аня')).online, true, 'закрытие второй вкладки не делает игрока оффлайн')
  // кик
  const bToken = pl['Боря'].welcome.token
  await step(host, 'kick', { playerId: id('Боря') })
  ok(pl['Боря'].kicked && !host.state.players.some(p => p.nick === 'Боря'), 'Боря кикнут')
  const back = client({ role: 'player', code: S.code, token: bToken }); await back.ready; await settle()
  ok(back.kicked, 'кикнутый не возвращается по токену')
  const reuse = client({ role: 'player', code: S.code, nick: 'Боря' }); await reuse.ready; await settle()
  ok(!!reuse.welcome?.token, 'ник кикнутого можно занять заново (новым устройством)')
  // новый код
  const old = S.code
  await step(host, 'regenCode')
  const nc = host.state.code
  ok(nc !== old && /^[A-HJKMNP-Z2-9]{6}$/.test(nc), 'новый код без похожих символов')
  const oldJoin = client({ role: 'player', code: old, nick: 'Старый' }); await oldJoin.ready; await settle()
  ok(oldJoin.errors.some(e => e.includes('не найдена')), 'старый код не работает')
  eq(again.state.code, nc, 'подключённые не отваливаются и видят новый код')
  // сыграть ещё
  await step(host, 'playAgain')
  ok(host.state.phase === 'lobby' && host.state.players.every(p => p.score === 0 && !p.hintUsed) && host.state.lastCorrect === null, 'сыграть ещё: лобби, счёт и подсказки сброшены')
  ok(host.state.board.every(t => t.cells.every(c => !c.played)), 'таблица снова целая')
  // закрытие сессии
  await api(`/api/sessions/${S.sid}/close`, { method: 'POST' })
  await settle(200)
  ok(again.errors.some(e => e.includes('завершена')), 'игроки узнали о завершении')
  const late = client({ role: 'player', code: nc, nick: 'Поздний' }); await late.ready; await settle()
  ok(late.errors.some(e => e.includes('не найдена')), 'закрытая сессия не принимает игроков')
  for (const c of [host, again, reuse, ...Object.values(pl)]) c.close()
})

test('Утечки секретов в WS-сообщениях', async () => {
  // Проверяем все сообщения, полученные НЕ ведущим, за весь прогон
  const leaked = allMessages.filter(m => /"token":"[0-9a-f]{48}"/.test(m) && !m.includes('"t":"welcome"'))
  eq(leaked.length, 0, 'токены игроков не рассылаются в состоянии')
  const hostTokens = allMessages.filter(m => /hostToken/.test(m))
  eq(hostTokens.length, 0, 'hostToken не уходит по WS')
})

// ---------- Регрессии по ревью ----------

test('Ревью #1: кик в шаге ставки не ломает сессию', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'b1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  eq(host.state.q.step, 'betting', 'Аня ставит')
  const before = host.msgs.length
  await step(host, 'kick', { playerId: id('Аня') })
  ok(host.msgs.length > before && host.state.q.step === 'open' && host.state.q.answering === null, 'ведущий получает состояние, вопрос снова открыт')
  await step(pl['Боря'], 'buzz', { window: host.state.q.window })
  eq(host.state.q.answering, id('Боря'), 'игра продолжается')
  // блок ведущим в шаге ставки
  await step(host, 'block', { playerId: id('Боря') })
  ok(host.state.q.step === 'open' && host.state.q.bet === null, 'блок в шаге ставки возвращает вопрос в открытое состояние')
  // кик выбирающего в «Передай»
  await step(host, 'open', { qid: 'p1' })
  await step(pl['Вика'], 'buzz', { window: 1 })
  await step(host, 'kick', { playerId: id('Вика') })
  ok(host.state.q.step === 'open' && host.state.q.chooser === null, 'кик передающего — вопрос снова открыт')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #3: спам нажатиями не рассылает состояние и рвёт флуд-соединение', async () => {
  const S = await setupSession(api)
  const { host, pl } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'n1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  const before = pl['Боря'].msgs.filter(m => m.t === 'state').length
  for (let i = 0; i < 15; i++) { pl['Вика'].act('buzz', { window: 1 }); await sleep(30) }
  await settle()
  eq(pl['Боря'].msgs.filter(m => m.t === 'state').length, before, 'игнорируемые нажатия не вызывают рассылку')
  const flood = client({ role: 'screen', code: S.code }); await flood.ready; await settle()
  for (let i = 0; i < 200; i++) flood.raw({ t: 'ping', c: 0 })
  await settle(300)
  ok(flood.closed, 'флуд-соединение закрыто сервером')
  const big = client({ role: 'screen', code: S.code }); await big.ready; await settle()
  big.raw({ t: 'act', a: 'x', p: 'x'.repeat(50_000) }); await settle(300)
  ok(big.closed, 'слишком большое сообщение — соединение закрыто')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #5: смена кода не ломает переподключение', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(host, 'adjust', { playerId: id('Аня'), delta: 30 })
  const screen = client({ role: 'screen', code: S.code }); await screen.ready; await settle()
  const sid = screen.state.sessionId
  const welcome = pl['Аня'].welcome
  ok(welcome.sessionId === S.sid, 'игрок получает id сессии')
  await step(host, 'regenCode')
  pl['Аня'].close(); screen.close(); await settle()
  const a2 = client({ role: 'player', code: S.code, sessionId: welcome.sessionId, token: welcome.token }); await a2.ready
  const sc2 = client({ role: 'screen', code: S.code, sessionId: sid }); await sc2.ready; await settle()
  ok(a2.state?.me === id('Аня') && a2.state.players.find(p => p.id === id('Аня')).score === 30, 'игрок вернулся со старым кодом по id сессии, счёт на месте')
  ok(sc2.state?.code === host.state.code, 'экран вернулся и видит новый код')
  for (const c of [host, a2, sc2, ...Object.values(pl)]) c.close()
})

test('Ревью #7: двойной клик «Неверно» не штрафует следующего', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'setting', { key: 'lockAllOnBuzz', value: false })
  await step(host, 'open', { qid: 'n1' })
  await step(pl['Аня'], 'buzz', { window: 1 }, 50)
  await step(pl['Боря'], 'buzz', { window: 1 })
  const exp = { qid: 'n1', window: host.state.q.window, answering: id('Аня') }
  host.act('wrong', { expect: exp }); host.act('wrong', { expect: exp }); await settle()
  ok(score('Аня') === -10 && score('Боря') === 0, 'штраф только у Ани')
  eq(host.state.q.answering, id('Боря'), 'ответ перешёл к Боре')
  ok(host.errors.some(e => e.includes('Состояние уже изменилось')), 'второй клик отклонён')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #8: переоткрытие сбрасывает ставку и передающего', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'setScore', { playerId: id('Аня'), value: 500 })
  await step(host, 'open', { qid: 'b1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(pl['Аня'], 'bet', { amount: 500 })
  await step(host, 'wrong')
  eq(score('Аня'), 0, 'Аня −500')
  await step(host, 'reopen')
  ok(host.state.q.step === 'open' && host.state.q.bet === null && host.state.q.blocked.length === 0, 'переоткрыто: ставка и блоки сброшены')
  await step(pl['Боря'], 'buzz', { window: host.state.q.window })
  eq(host.state.q.step, 'betting', 'Боря делает свою ставку')
  await step(host, 'setAnswering', { playerId: id('Вика') })
  ok(host.state.q.answering === id('Вика') && host.state.q.step === 'betting' && host.state.q.bet === null, 'ручная передача — новая ставка')
  await step(host, 'open', { qid: 'p1' })
  await step(pl['Боря'], 'buzz', { window: 1 })
  await step(pl['Боря'], 'pass', { playerId: id('Вика') })
  await step(host, 'wrong')
  await step(host, 'reopen')
  await step(pl['Аня'], 'buzz', { window: host.state.q.window })
  ok(host.state.q.step === 'passing' && host.state.q.chooser === id('Аня'), 'после переоткрытия «Передай» снова требует передачи')
  await step(host, 'open', { qid: 'n1' })
  await step(host, 'reopen')
  ok(host.errors.includes('Переоткрыть можно только после раскрытия ответа'), 'переоткрыть можно только раскрытый вопрос')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #9: режим очереди — после сброса блока можно жать снова', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(host, 'setting', { key: 'lockAllOnBuzz', value: false })
  await step(host, 'open', { qid: 'n1' })
  await step(pl['Аня'], 'buzz', { window: 1 }, 50)
  await step(pl['Боря'], 'buzz', { window: 1 })
  await step(host, 'wrong')
  eq(host.state.q.answering, id('Боря'), 'отвечает Боря')
  await step(host, 'unblock')
  await sleep(200)
  await step(pl['Аня'], 'buzz', { window: host.state.q.window })
  eq(host.state.q.queue, [id('Аня')], 'Аня снова в очереди')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #11: закрытие входа', async () => {
  const S = await setupSession(api)
  const { host, pl } = S
  await step(host, 'setting', { key: 'allowJoin', value: false })
  const x = client({ role: 'player', code: S.code, nick: 'Чужой' }); await x.ready; await settle()
  ok(x.errors.includes('Ведущий закрыл вход в игру'), 'новый игрок не входит')
  const w = pl['Вика'].welcome
  pl['Вика'].close(); await settle()
  const back = client({ role: 'player', code: S.code, token: w.token }); await back.ready; await settle()
  eq(back.state?.me, S.id('Вика'), 'свой игрок возвращается при закрытом входе')
  for (const c of [host, x, back, ...Object.values(pl)]) c.close()
})

test('Ревью #15: авто-раскрытие — офлайн-игрок не раскрывает ответ, ручной блок учитывается', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  pl['Вика'].close(); await settle(200)
  await step(host, 'open', { qid: 'n1' })
  await step(pl['Аня'], 'buzz', { window: 1 })
  await step(host, 'wrong')
  await step(host, 'block', { playerId: id('Боря') })
  eq(host.state.q.step, 'open', 'Вика офлайн, но в игре — ответ не раскрывается сам')
  await step(host, 'block', { playerId: id('Вика') })
  eq(host.state.q.step, 'revealed', 'ручной блок последнего игрока — ответ раскрыт')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #16–18, #27: финал — вердикт скрыт, повторный вход, undo, состав', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  await step(host, 'start')
  await step(host, 'setScore', { playerId: id('Аня'), value: 100 })
  await step(host, 'setScore', { playerId: id('Боря'), value: 100 })
  await step(host, 'setRound', { idx: 2 })
  await step(host, 'finalTheme', { idx: 0 })
  await step(pl['Аня'], 'finalBet', { amount: 40 })
  await step(pl['Боря'], 'finalBet', { amount: 10 })
  await step(host, 'finalParticipant', { playerId: id('Боря'), on: false })
  ok(!host.state.final.betsIn.includes(id('Боря')), 'снятый участник — ставка удалена')
  await step(host, 'finalParticipant', { playerId: id('Боря'), on: true })
  await step(host, 'finalQuestion')
  await step(pl['Аня'], 'finalAnswer', { text: 'ответ' })
  await step(host, 'finalClose')
  await step(host, 'finalParticipant', { playerId: id('Вика'), on: true })
  ok(host.errors.includes('Состав финала уже не меняется'), 'состав после ставок не меняется')
  await step(host, 'finalVerdict', { playerId: id('Аня'), ok: true })
  eq(pl['Аня'].state.final.verdicts[id('Аня')], undefined, 'игрок не видит вердикт до раскрытия')
  await step(host, 'setRound', { idx: 0 })
  await step(host, 'setRound', { idx: 2 })
  ok(host.state.final.step === 'judging' && host.state.final.verdicts[id('Аня')] === true, 'возврат в финал сохраняет состояние')
  await step(host, 'finalReveal', { playerId: id('Аня') })
  eq(score('Аня'), 140, 'раскрыта: +40')
  await step(host, 'undo')
  ok(score('Аня') === 100 && !host.state.final.revealed.includes(id('Аня')) && host.state.final.step === 'judging', 'undo откатывает раскрытие')
  await step(host, 'finalReveal', { playerId: id('Аня') })
  eq(score('Аня'), 140, 'раскрыть можно снова')
  await step(host, 'end')
  await step(host, 'setRound', { idx: 2 })
  eq(score('Аня'), 140, 'повторный вход после итогов не переигрывает финал')
  eq(host.state.final.revealed, [id('Аня')], 'раскрытия сохранены')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Ревью #23: ники — гомоглифы, невидимые символы, ложные срабатывания', async () => {
  const S = await setupSession(api, ['Вася'])
  for (const [nick, err] of [['Bacя', 'Такой ник уже в игре'], ['Ва​ся', 'Такой ник уже в игре'], ['xуй', 'Выберите другой ник'], ['Заебал', 'Выберите другой ник'], ['​​', 'Ник: от 2 до 20 символов']]) {
    const c = client({ role: 'player', code: S.code, nick }); await c.ready; await settle()
    ok(c.errors.includes(err), `ник ${JSON.stringify(nick)} → ${err} (ошибки: ${c.errors})`)
    c.close()
  }
  for (const nick of ['Глеб Алексеев', 'Колебания', 'Dickens']) {
    const c = client({ role: 'player', code: S.code, nick }); await c.ready; await settle()
    ok(!!c.welcome?.token, `нормальный ник «${nick}» принят (ошибки: ${c.errors})`)
    c.close()
  }
  S.host.close(); S.pl['Вася'].close()
})

test('Ревью #24, #26: Origin null, дубли id, валидация', async () => {
  const r = await api('/api/games', { method: 'POST', body: {}, headers: { origin: 'null' } })
  eq(r.status, 403, 'Origin: null → 403')
  const Qd = (pts) => ({ id: 'dup', title: 'q', answer: 'a', points: pts })
  const imp = await api('/api/games', { method: 'POST', body: { import: { title: 'Дубли', data: { rounds: [{ id: 'r', title: 'R', themes: [{ id: 'dup', title: 'T', questions: [Qd(10), Qd(20)] }] }] } } } })
  const g = await api(`/api/games/${imp.json.id}`)
  const ids = [g.json.data.rounds[0].id, g.json.data.rounds[0].themes[0].id, ...g.json.data.rounds[0].themes[0].questions.map(q => q.id)]
  eq(new Set(ids).size, ids.length, 'дубли id перегенерированы')
  const d = gameData()
  d.rounds[0].themes[0].questions[0].points = -10
  d.rounds.splice(1, 0, { id: 'f2', title: 'Ещё финал', kind: 'final', themes: [{ id: 'ff', title: 'F', questions: [Q('ffq', 0)] }] })
  await api(`/api/games/${imp.json.id}`, { method: 'PUT', body: { data: d } })
  const pub = await api(`/api/games/${imp.json.id}`, { method: 'PUT', body: { status: 'published' } })
  const errs = pub.json?.data?.errors ?? []
  ok(errs.some(e => e.includes('больше нуля')), 'отрицательные баллы не проходят')
  ok(errs.some(e => e.includes('только один')), 'два финала не проходят')
  const d2 = gameData(); d2.rounds.reverse()
  await api(`/api/games/${imp.json.id}`, { method: 'PUT', body: { data: d2 } })
  const pub2 = await api(`/api/games/${imp.json.id}`, { method: 'PUT', body: { status: 'published' } })
  ok((pub2.json?.data?.errors ?? []).some(e => e.includes('последним')), 'финал не последним не проходит')
})

test('Свои виды спецвопросов: библиотека, механика, снимок в игре, импорт', async () => {
  const a = apiClient()
  await a('/api/auth/register', { method: 'POST', body: { email: 'kinds@t.ru', password: '123456' } })
  const other = apiClient()
  await other('/api/auth/register', { method: 'POST', body: { email: 'kinds2@t.ru', password: '123456' } })

  // библиотека
  eq((await a('/api/kinds', { method: 'POST', body: { label: '  ' } })).status, 400, 'вид без названия не создаётся')
  const cat = (await a('/api/kinds', { method: 'POST', body: { label: 'Кот в мешке', short: 'Кот', help: 'Отдай другому, ×2, без штрафа', rules: { flow: 'pass', multiplier: 2, penalty: false } } })).json
  const plain = (await a('/api/kinds', { method: 'POST', body: { label: 'Блиц', help: 'Отвечаем за 5 секунд', rules: { flow: 'weird', multiplier: 999 } } })).json
  const betx = (await a('/api/kinds', { method: 'POST', body: { label: 'Ва-банк', rules: { flow: 'bet', multiplier: 2 } } })).json
  const hk = (await a('/api/kinds', { method: 'POST', body: { label: 'С намёком', rules: { hint: true } } })).json
  ok(cat?.id && cat.rules.flow === 'pass' && cat.rules.multiplier === 2 && cat.rules.penalty === false, 'вид с механикой создан')
  ok(plain.rules.flow === 'buzz' && plain.rules.multiplier === 10 && plain.rules.penalty === true, 'мусор в правилах приведён к допустимым значениям')
  eq((await a('/api/kinds')).json.length, 4, 'список видов')
  eq((await other('/api/kinds')).json.length, 0, 'чужие виды не видны')
  eq((await other(`/api/kinds/${cat.id}`, { method: 'PUT', body: { label: 'взлом' } })).status, 404, 'чужой вид нельзя менять')
  await other(`/api/kinds/${cat.id}`, { method: 'DELETE' })
  eq((await a('/api/kinds')).json.length, 4, 'чужой вид нельзя удалить')

  // игра со своими видами
  const d = gameData()
  d.rounds[0].themes[0].questions.push(Q('c1', 20, `k:${cat.id}`), Q('c2', 10, `k:${plain.id}`), Q('c3', 30, `k:${betx.id}`), Q('c4', 10, `k:${hk.id}`))
  const g = await a('/api/games', { method: 'POST', body: {} })
  await a(`/api/games/${g.json.id}`, { method: 'PUT', body: { title: 'Свои виды', data: d } })
  let pub = await a(`/api/games/${g.json.id}`, { method: 'PUT', body: { status: 'published' } })
  ok((pub.json?.data?.errors ?? []).some(e => e.includes('подсказк')), 'вид с подсказкой требует текст подсказки')
  d.rounds[0].themes[0].questions.at(-1).hint = 'Намёк'
  d.rounds[0].themes[0].questions.push(Q('c5', 10, 'k:nonexistent'))
  await a(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: d } })
  pub = await a(`/api/games/${g.json.id}`, { method: 'PUT', body: { status: 'published' } })
  ok((pub.json?.data?.errors ?? []).some(e => e.includes('не найден')), 'несуществующий вид не проходит валидацию')
  d.rounds[0].themes[0].questions.pop()
  const saved = await a(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: d, status: 'published' } })
  eq(saved.status, 200, 'игра со своими видами публикуется')
  eq(saved.json.data.kinds.map(k => k.label).sort(), ['Блиц', 'Ва-банк', 'Кот в мешке', 'С намёком'], 'в игре лежит снимок используемых видов')

  const launch = async () => {
    const l = await a(`/api/games/${g.json.id}/launch`, { method: 'POST' })
    const s = await a(`/api/sessions/${l.json.id}`)
    const host = client({ role: 'host', sessionId: l.json.id, hostToken: s.json.hostToken }); await host.ready; await settle(200)
    const pl = {}
    for (const n of ['Аня', 'Боря', 'Вика']) { pl[n] = client({ role: 'player', code: host.state.code, nick: n }); await pl[n].ready }
    await settle(250)
    const id = n => host.state.players.find(p => p.nick === n)?.id
    const score = n => host.state.players.find(p => p.nick === n)?.score
    await step(host, 'start')
    return { host, pl, id, score, close: () => { for (const c of [host, ...Object.values(pl)]) c.close() } }
  }

  let S = await launch()
  eq(S.host.state.board[0].cells.find(c => c.id === 'c1').mod, 'Кот', 'ведущий видит метку вида на таблице')
  ok(S.pl['Аня'].state.board[0].cells.every(c => c.mod === undefined), 'игроки не видят виды на таблице')
  // «Кот в мешке»: передача, ×2, без штрафа
  await step(S.host, 'open', { qid: 'c1' })
  ok(S.pl['Аня'].state.q.kind === null && S.host.state.q.kind?.label === 'Кот в мешке', 'до розыгрыша вид знает только ведущий')
  await step(S.pl['Аня'], 'buzz', { window: 1 })
  const kv = S.pl['Боря'].state.q.kind
  ok(kv?.label === 'Кот в мешке' && kv.help === 'Отдай другому, ×2, без штрафа' && kv.custom, 'после розыгрыша игрок видит название и описание вида')
  eq(S.pl['Аня'].state.q.value, 40, 'стоимость с множителем')
  eq(S.host.state.q.step, 'passing', 'механика передачи работает')
  await step(S.pl['Аня'], 'pass', { playerId: S.id('Боря') })
  await step(S.host, 'wrong')
  ok(S.score('Боря') === 0 && S.host.state.q.step === 'revealed', 'без штрафа, вопрос одного игрока закрыт')
  await step(S.host, 'reopen')
  await step(S.pl['Вика'], 'buzz', { window: S.host.state.q.window })
  await step(S.pl['Вика'], 'pass', { playerId: S.id('Аня') })
  await step(S.host, 'correct')
  eq(S.score('Аня'), 40, 'верно: +номинал×2')
  // вид без механики — как обычный вопрос
  await step(S.host, 'open', { qid: 'c2' })
  await sleep(200)
  await step(S.pl['Боря'], 'buzz', { window: 1 })
  eq(S.pl['Боря'].state.q.kind?.label, 'Блиц', 'вид без механики показывается')
  eq(S.host.state.q.step, 'answering', 'отвечает нажавший')
  await step(S.host, 'wrong')
  ok(S.score('Боря') === -100 && S.host.state.q.blocked.includes(S.id('Боря')) && S.host.state.q.step === 'open', 'штраф ×10 и блок, вопрос продолжается')
  // ставка ×2
  await step(S.host, 'open', { qid: 'c3' })
  await sleep(200)
  await step(S.pl['Аня'], 'buzz', { window: 1 })
  eq(S.host.state.q.step, 'betting', 'механика ставки работает')
  await step(S.pl['Аня'], 'bet', { amount: 25 })
  eq(S.host.state.q.value, 50, 'стоимость = ставка × множитель')
  await step(S.host, 'correct')
  eq(S.score('Аня'), 90, 'верно: +ставка×2')
  // подсказка
  await step(S.host, 'open', { qid: 'c4' })
  await sleep(200)
  await step(S.pl['Вика'], 'buzz', { window: 1 })
  await step(S.pl['Вика'], 'hint')
  eq(S.pl['Аня'].state.q.hint, 'Намёк', 'подсказка из своего вида работает')

  // правка вида не трогает идущую игру, но попадает в новый запуск
  await a(`/api/kinds/${cat.id}`, { method: 'PUT', body: { ...cat, rules: { ...cat.rules, multiplier: 3 } } })
  await step(S.host, 'open', { qid: 'c1' })
  eq(S.host.state.q.value, 40, 'идущая игра не меняется от правки вида')
  S.close()
  S = await launch()
  await step(S.host, 'open', { qid: 'c1' })
  eq(S.host.state.q.value, 60, 'новый запуск берёт актуальную версию вида')
  S.close()
  // удаление вида из библиотеки: игра живёт на снимке
  await a(`/api/kinds/${cat.id}`, { method: 'DELETE' })
  eq((await a('/api/kinds')).json.length, 3, 'вид удалён из библиотеки')
  const resave = await a(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: (await a(`/api/games/${g.json.id}`)).json.data } })
  eq(resave.json.status, 'published', 'игра с удалённым видом остаётся опубликованной')
  S = await launch()
  await step(S.host, 'open', { qid: 'c1' })
  ok(S.host.state.q.value === 60 && S.host.state.q.kind.label === 'Кот в мешке', 'удалённый вид работает из снимка')
  S.close()

  // импорт другим админом: виды попадают в его библиотеку
  const exp = (await a(`/api/games/${g.json.id}`)).json
  const imp = await other('/api/games', { method: 'POST', body: { import: { title: exp.title, data: exp.data } } })
  const ilib = (await other('/api/kinds')).json
  eq(ilib.map(k => k.label).sort(), ['Блиц', 'Ва-банк', 'Кот в мешке', 'С намёком'], 'импорт добавляет виды в библиотеку')
  eq((await other(`/api/games/${imp.json.id}`, { method: 'PUT', body: { status: 'published' } })).status, 200, 'импортированная игра публикуется')
  // мусорные виды в импорте
  const junk = await other('/api/games', { method: 'POST', body: { import: { title: 'J', data: { kinds: [{ id: '../x', label: '<b>x</b>'.repeat(50) }, { id: 'ok', label: '' }], rounds: [{ title: 'R', themes: [{ title: 'T', questions: [{ title: 'q', answer: 'a', points: 10, modifier: 'k:../x' }] }] }] } } } })
  const jg = (await other(`/api/games/${junk.json.id}`)).json
  ok(jg.data.rounds[0].themes[0].questions[0].modifier === 'none' && jg.data.kinds.length === 0, 'кривые виды при импорте отбрасываются')
})

test('Новая игра: баллы по умолчанию 100–500', async () => {
  const g = await api('/api/games', { method: 'POST', body: {} })
  const d = (await api(`/api/games/${g.json.id}`)).json.data
  eq(d.rounds[0].themes[0].questions.map(q => q.points), [100, 200, 300, 400, 500], 'дефолтные баллы')
})

test('Розыгрыш модификатора: «Модификатор» на экране, забирает первый нажавший', async () => {
  const S = await setupSession(api)
  const { host, pl, id, score } = S
  const screen = client({ role: 'screen', code: S.code }); await screen.ready
  await step(host, 'start')
  await step(host, 'open', { qid: 's1' })
  const sq = screen.state.q
  ok(sq.step === 'grab' && sq.title === null && sq.kind === null && sq.modifier === 'none' && sq.value === 40, 'экран: только «Модификатор», вопрос и вид скрыты')
  ok(pl['Аня'].state.q.title === null && pl['Аня'].state.q.kind === null, 'телефон: вопрос и вид скрыты')
  ok(host.state.q.step === 'grab' && host.state.q.title === 'Вопрос s1' && host.state.q.kind?.label === 'Обмен баллами', 'ведущий видит всё')
  await step(pl['Боря'], 'buzz', { window: 1 })
  await step(pl['Аня'], 'buzz', { window: 1 })
  ok(host.state.q.grabber === id('Боря') && host.state.q.step === 'answering' && host.state.q.answering === id('Боря'), 'забрал Боря и отвечает')
  ok(screen.state.q.title === 'Вопрос s1' && screen.state.q.kind?.label === 'Обмен баллами' && screen.state.q.grabber === id('Боря'), 'после розыгрыша экран видит вопрос, вид и забравшего')
  await step(host, 'correct')
  ok(score('Боря') === 40 && host.state.q.step === 'swapping', 'модификатор применяется к забравшему')
  await step(pl['Боря'], 'swap', { playerId: null })
  // обычный вопрос — без розыгрыша
  await step(host, 'open', { qid: 'n1' })
  eq(host.state.q.step, 'open', 'обычный вопрос открывается сразу')
  // «Передай»: забравший передаёт
  await step(host, 'open', { qid: 'p1' })
  await sleep(200)
  await step(pl['Вика'], 'buzz', { window: 1 })
  ok(host.state.q.step === 'passing' && host.state.q.chooser === id('Вика'), 'забравшая «Передай» выбирает, кому отдать')
  // ведущий отдаёт модификатор вручную
  await step(host, 'open', { qid: 'b1' })
  await step(host, 'setAnswering', { playerId: id('Аня'), expect: { qid: 'b1', window: 1, step: 'grab' } })
  ok(host.state.q.grabber === id('Аня') && host.state.q.step === 'betting', 'ведущий отдал «Ставку» Ане')
  // без розыгрыша
  await step(host, 'open', { qid: 'p1' })
  await step(host, 'skipGrab')
  ok(host.state.q.step === 'open' && host.state.q.window === 2 && pl['Аня'].state.q.kind?.label === 'Передай вопрос', 'без розыгрыша: вопрос открыт всем, вид виден')
  await step(host, 'skipGrab')
  ok(host.errors.includes('Модификатор уже разыгран'), 'повторно пропустить нельзя')
  await sleep(200)
  await step(pl['Аня'], 'buzz', { window: 2 })
  ok(host.state.q.step === 'passing' && host.state.q.chooser === id('Аня'), 'модификатор у первого нажавшего')
  await step(host, 'reveal')
  await step(host, 'reopen')
  eq(host.state.q.step, 'open', 'пропущенный розыгрыш не возвращается после переоткрытия')
  // раскрыли до розыгрыша → переоткрытие снова разыгрывает модификатор
  await step(host, 'open', { qid: 'h1' })
  await step(host, 'showHint')
  ok(host.errors.includes('Сначала разыграйте модификатор') && pl['Аня'].state.q.hint === null, 'подсказку нельзя показать до розыгрыша')
  await step(host, 'reveal')
  await step(host, 'reopen')
  eq(host.state.q.step, 'grab', 'неразыгранный модификатор после переоткрытия снова разыгрывается')
  // все в блоке во время розыгрыша → раскрытие
  for (const n of ['Аня', 'Боря', 'Вика']) await step(host, 'block', { playerId: id(n) })
  eq(host.state.q.step, 'revealed', 'все в блоке — ответ раскрыт')
  for (const c of [screen, host, ...Object.values(pl)]) c.close()
})

test('Модификатор «± баллы»: бонус и штраф забравшему', async () => {
  const d = gameData()
  d.rounds[0].themes.push({ id: 't9', title: 'Бонусы', questions: [
    { ...Q('bp', 100, 'bonus', { bonus: 150 }), title: '', answer: '' }, // только баллы, без вопроса
    Q('bn', 200, 'bonus', { bonus: -300 }),
  ] })
  const S = await setupSession(api, ['Аня', 'Боря', 'Вика'], d)
  const { host, pl, id, score } = S
  const screen = client({ role: 'screen', code: S.code }); await screen.ready
  await step(host, 'start')
  await step(host, 'open', { qid: 'bp' })
  ok(screen.state.q.step === 'grab' && screen.state.q.bonus === null && host.state.q.bonus === 150, 'сумма бонуса скрыта до розыгрыша (ведущий видит)')
  await step(pl['Аня'], 'buzz', { window: 1 })
  ok(score('Аня') === 150 && host.state.q.step === 'revealed' && host.state.q.grabber === id('Аня'), 'Аня забрала +150, клетка без вопроса сразу закрыта')
  ok(screen.state.q.bonus === 150 && screen.state.q.grabber === id('Аня'), 'экран показывает, кто забрал и сколько')
  await step(host, 'reopen')
  ok(host.errors.includes('В этой клетке нет вопроса — переоткрывать нечего') && host.state.q.step === 'revealed', 'чистый бонус не переоткрывается')
  await step(host, 'undo')
  eq(score('Аня'), 0, 'бонус отменяется через undo')
  // штраф, потом вопрос разыгрывается для всех
  await step(host, 'open', { qid: 'bn' })
  await step(host, 'skipGrab')
  ok(host.errors.includes('«± баллы» нужно разыграть или отдать игроку') && host.state.q.step === 'grab', '«± баллы» нельзя открыть без розыгрыша')
  await sleep(200)
  await step(pl['Боря'], 'buzz', { window: 1 })
  ok(score('Боря') === -300 && host.state.q.step === 'open' && host.state.q.window === 2, 'Боря −300, вопрос открыт всем')
  ok(pl['Вика'].state.q.title === 'Вопрос bn', 'после розыгрыша вопрос виден')
  await sleep(200)
  await step(pl['Вика'], 'buzz', { window: 1 })
  eq(host.state.q.step, 'open', 'нажатие со старым окном розыгрыша не засчитывается в вопрос')
  await sleep(200)
  await step(pl['Вика'], 'buzz', { window: 2 })
  await step(host, 'correct')
  ok(score('Вика') === 200 && score('Боря') === -300, 'вопрос после бонуса играется как обычный')
  // валидация
  const g = await api('/api/games', { method: 'POST', body: {} })
  const bad = gameData()
  bad.rounds[0].themes[0].questions.push({ ...Q('z1', 100, 'bonus'), title: '', answer: '' })
  await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { title: 'B', data: bad } })
  const pub = await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { status: 'published' } })
  const errs = pub.json?.data?.errors ?? []
  ok(errs.some(e => e.includes('сколько баллов')), '«± баллы» без суммы не публикуется')
  ok(!errs.some(e => e.includes('пустой вопрос') || e.includes('нет ответа')), 'для «± баллы» вопрос и ответ необязательны')
  bad.rounds[0].themes[0].questions.at(-1).bonus = 'abc'
  const saved = await api(`/api/games/${g.json.id}`, { method: 'PUT', body: { data: bad } })
  eq(saved.json.data.rounds[0].themes[0].questions.at(-1).bonus, undefined, 'мусор в сумме бонуса отброшен')
  // свой вид с «± баллы»
  const k = (await api('/api/kinds', { method: 'POST', body: { label: 'Сундук', rules: { bonus: true } } })).json
  ok(k.rules.bonus === true, 'свой вид с «± баллы» сохраняется')
  for (const c of [screen, host, ...Object.values(pl)]) c.close()
})

test('Модификатор без розыгрыша: сразу применяется к выбравшему вопрос', async () => {
  const data = gameData()
  for (const q of data.rounds[0].themes[1].questions) q.instant = true
  data.rounds[0].themes[1].questions.push(Q('bn', 60, 'bonus', { bonus: 150, instant: true, title: '', answer: '' }))
  const { host, pl, id } = await setupSession(api, undefined, data)
  const screen = client({ role: 'screen', code: host.state.code }); await screen.ready; await settle()
  const st = () => host.state.q
  const score = n => host.state.players.find(p => p.id === id(n)).score
  await step(host, 'start')
  // выбравший неизвестен — ждём назначения, нажатия не принимаются
  await step(host, 'open', { qid: 'p1' })
  ok(st().step === 'grab' && st().instant && screen.state.q.title === null && screen.state.q.instant, 'первый вопрос игры: игрока назначает ведущий, вопрос скрыт')
  await step(pl['Боря'], 'buzz', { window: st().window })
  ok(st().step === 'grab' && st().grabber === null, 'нажатие не забирает модификатор')
  await step(host, 'setAnswering', { playerId: id('Вика'), expect: { qid: 'p1', window: 1, step: 'grab' } })
  ok(st().step === 'passing' && st().chooser === id('Вика'), 'назначенный игрок передаёт вопрос')
  await step(host, 'close')
  // ведущий задаёт, кто выбирает
  await step(pl['Боря'], 'setPicker', { playerId: id('Боря') })
  eq(host.state.lastCorrect, null, 'игрок не может назначить себя выбирающим')
  ok(pl['Боря'].errors.includes('Неизвестное действие'), 'действие игрока отклонено явно')
  await step(host, 'setPicker', { playerId: id('Аня') })
  eq(host.state.lastCorrect, id('Аня'), 'ведущий назначил выбирающего')
  await step(host, 'setPicker', { playerId: 'нет такого' })
  ok(host.state.lastCorrect === id('Аня') && host.errors.includes('Игрок не найден'), 'несуществующего игрока назначить нельзя')
  await step(host, 'open', { qid: 'p1' })
  ok(st().step === 'passing' && st().chooser === id('Аня') && st().grabber === id('Аня'), 'передаёт сразу выбравший вопрос')
  eq(screen.state.q.title, 'Вопрос p1', 'экран «Модификатор» не показывается')
  await step(pl['Боря'], 'buzz', { window: st().window })
  ok(st().step === 'passing' && st().chooser === id('Аня'), 'нажатие другого игрока ничего не меняет')
  await step(pl['Аня'], 'pass', { playerId: id('Боря') })
  await step(host, 'correct')
  eq(host.state.lastCorrect, id('Боря'), 'следующий вопрос выбирает верно ответивший')
  await step(host, 'open', { qid: 'b1' })
  ok(st().step === 'betting' && st().answering === id('Боря'), 'ставку сразу делает выбравший')
  await step(host, 'open', { qid: 's1' })
  ok(st().step === 'open' && st().grabber === null && screen.state.q.kind?.label === 'Обмен баллами' && screen.state.q.title === 'Вопрос s1', 'обмен: вопрос сразу открыт всем')
  await step(pl['Вика'], 'buzz', { window: st().window })
  await step(host, 'correct')
  eq(st().step, 'swapping', 'правила модификатора действуют')
  await step(host, 'swap', { playerId: null })
  const before = score('Вика')
  await step(host, 'open', { qid: 'bn' })
  ok(score('Вика') === before + 150 && st().step === 'revealed' && screen.state.q.grabber === id('Вика') && screen.state.q.bonus === 150, 'бонус сразу получает выбравший')
  await step(host, 'open', { qid: 'bn', expect: { qid: null } })
  eq(score('Вика'), before + 150, 'второй клик по той же клетке не начисляет бонус ещё раз')
  await step(host, 'kick', { playerId: id('Вика') })
  await step(host, 'open', { qid: 'b1' })
  await step(pl['Аня'], 'buzz', { window: st().window })
  ok(st().step === 'grab' && st().grabber === null && host.state.lastCorrect === null, 'выбравшего исключили — игрока назначает ведущий, нажатия не принимаются')
  for (const c of [host, screen, ...Object.values(pl)]) c.close()
})

test('Без розыгрыша: блок, переоткрытие, undo и двойные клики', async () => {
  const data = gameData()
  const t2 = data.rounds[0].themes[1].questions
  for (const q of t2) q.instant = true
  t2.push(Q('bq', 60, 'bonus', { bonus: 150, instant: true }), Q('bn2', 70, 'bonus', { bonus: -500, instant: true, title: '', answer: '' }))
  const { host, pl, id } = await setupSession(api, undefined, data)
  const st = () => host.state.q
  const score = n => host.state.players.find(p => p.id === id(n)).score
  const buzzAs = n => step(pl[n], 'buzz', { window: st().window })
  await step(host, 'start')
  await step(host, 'setPicker', { playerId: id('Аня') })
  // выбывший владелец: вопрос не уходит первому нажавшему
  for (const [qid, stepName] of [['p1', 'passing'], ['b1', 'betting']]) {
    await step(host, 'open', { qid })
    eq(st().step, stepName, `${qid}: сразу у выбравшего`)
    await step(host, 'block', { playerId: id('Аня') })
    await buzzAs('Боря')
    ok(st().step === 'grab' && st().grabber === null && !st().chooser && !st().answering, `${qid}: выбравшего заблокировали — ждём ведущего`)
    await step(host, 'setAnswering', { playerId: id('Вика'), expect: { qid, window: st().window, step: 'grab' } })
    eq(st().step, stepName, `${qid}: ведущий назначил другого`)
    await step(host, 'reveal')
    await step(host, 'reopen')
    await buzzAs('Боря')
    ok(st().step === 'grab' && st().grabber === null, `${qid}: после переоткрытия тоже назначает ведущий`)
  }
  // ведущий может сам открыть вопрос всем
  await step(host, 'skipGrab')
  await buzzAs('Боря')
  eq(st().answering, id('Боря'), 'после «не разыгрывать» принимаются нажатия')
  // ± баллы с вопросом: баллы выбравшему, вопрос всем
  const was = score('Аня')
  await step(host, 'open', { qid: 'bq' })
  ok(score('Аня') === was + 150 && st().step === 'open', '± баллы: баллы выбравшему, вопрос открыт всем')
  // undo возвращает выбирающего
  await buzzAs('Боря')
  await step(host, 'correct')
  eq(host.state.lastCorrect, id('Боря'), 'верно ответивший выбирает')
  await step(host, 'undo')
  eq(host.state.lastCorrect, id('Аня'), 'отмена вернула прежнего выбирающего')
  // двойной «Следующий»: второй клик по устаревшему экрану отклоняется
  const before = st().id
  host.act('next', { expect: { qid: before } })
  await step(host, 'next', { expect: { qid: before } })
  eq(st().id, 'bn2', 'двойной клик открыл только один следующий вопрос')
  ok(score('Аня') === was + 150 - 500, 'штраф применён один раз')
  await step(host, 'close')
  host.act('next', { expect: { qid: null } })
  await step(host, 'next', { expect: { qid: null } })
  eq(host.state.questionNo, 5, 'двойной «Следующий по порядку» с таблицы открыл один вопрос')
  for (const c of [host, ...Object.values(pl)]) c.close()
})

test('Видео: загрузка, отдача, вопрос и ответ', async () => {
  const up = (buf, who = api) => who('/api/upload-video', { method: 'POST', body: new Blob([buf]) })
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(300_000, 7)])
  const r = await up(mp4)
  ok(r.status === 200 && /^\/uploads\/[\w-]+\.mp4$/.test(r.json?.url) && r.json.kind === 'video', 'mp4 загружается')
  const full = await fetch(BASE + r.json.url)
  ok(full.headers.get('content-type') === 'video/mp4' && Buffer.from(await full.arrayBuffer()).equals(mp4), 'видео отдаётся без искажений')
  const part = await fetch(BASE + r.json.url, { headers: { range: 'bytes=200000-' } })
  ok(part.status === 206 && part.headers.get('content-range') === `bytes 200000-${mp4.length - 1}/${mp4.length}` && Buffer.from(await part.arrayBuffer()).equals(mp4.subarray(200000)), 'Range до конца файла')
  const webm = await up(Buffer.concat([Buffer.from([0x1A, 0x45, 0xDF, 0xA3]), Buffer.alloc(50)]))
  ok(webm.json?.url?.endsWith('.webm'), 'webm загружается')
  eq((await up(Buffer.from('просто текст, не видео'))).status, 400, 'не видео отклонено')
  eq((await up(mp4, apiClient())).status, 401, 'без входа загрузка запрещена')
  eq((await up(Buffer.alloc(100 * 1024 * 1024 + 1))).status, 413, 'больше 100 МБ — отказ')
  let left = 100 * 1024 * 1024 + 1
  const stream = new ReadableStream({ pull(c) {
    if (left <= 0) return c.close()
    const n = Math.min(left, 1 << 20); left -= n; c.enqueue(new Uint8Array(n))
  } })
  eq((await api('/api/upload-video', { method: 'POST', body: stream })).status, 413, 'лимит действует и без Content-Length')
  ok(!readdirSync(join(DATA, 'uploads')).some(f => f.endsWith('.part')), 'недозагруженные файлы удалены')

  const data = gameData()
  const qs = data.rounds[0].themes[0].questions
  Object.assign(qs[0], { title: '', answer: '', video: r.json.url, answerVideo: webm.json.url })
  Object.assign(data.rounds[2].themes[0].questions[0], { video: r.json.url, answerVideo: webm.json.url })
  Object.assign(qs[1], { video: 'https://evil.example/x.mp4', answerVideo: '/uploads/a.mp3' })
  const { host, pl, id } = await setupSession(api, undefined, data)
  const screen = client({ role: 'screen', code: host.state.code }); await screen.ready; await settle()
  await step(host, 'start')
  await step(host, 'open', { qid: 'n1' })
  ok(screen.state.q.video === r.json.url && screen.state.q.answerVideo === null && pl['Аня'].state.q.answerVideo === null, 'видео ответа скрыто до раскрытия')
  eq(host.state.q.answerVideo, webm.json.url, 'ведущий видит видео ответа')
  await step(host, 'reveal')
  eq(screen.state.q.answerVideo, webm.json.url, 'после раскрытия экран получает видео ответа')
  await step(host, 'open', { qid: 'n2' })
  ok(!host.state.q.video && !host.state.q.answerVideo, 'чужие ссылки и неверные типы отброшены')
  // настройки телефонов действуют и на видео
  await step(host, 'setting', { key: 'showQuestionOnPhone', value: false })
  await step(host, 'setting', { key: 'showAnswerOnPhone', value: false })
  await step(host, 'open', { qid: 'n1' })
  await step(host, 'reveal')
  ok(pl['Аня'].state.q.video === null && pl['Аня'].state.q.answerVideo === null && screen.state.q.video, 'видео не уходит на телефоны, если показ выключен')
  await step(host, 'setting', { key: 'showQuestionOnPhone', value: true })
  await step(host, 'setting', { key: 'showAnswerOnPhone', value: true })
  // финал
  await step(host, 'setRound', { idx: 2 })
  await step(host, 'finalParticipant', { playerId: id('Аня'), on: true })
  await step(host, 'finalTheme', { idx: 0 })
  ok(!screen.state.final.question && !pl['Аня'].state.final.question, 'финал: до показа вопроса видео скрыто')
  await step(host, 'finalQuestion')
  ok(screen.state.final.question.video === r.json.url && screen.state.final.question.answerVideo === null && pl['Аня'].state.final.question.answerVideo === null, 'финал: видео ответа скрыто')
  await step(host, 'finalClose')
  await step(host, 'finalVerdict', { playerId: id('Аня'), ok: true })
  await step(host, 'finalReveal', { playerId: id('Аня') })
  eq(screen.state.final.question.answerVideo, webm.json.url, 'финал: видео ответа после раскрытия')
  for (const c of [host, screen, ...Object.values(pl)]) c.close()
})

test('REST: загрузка звука и отдача по частям (Range)', async () => {
  const up = async (bytes, name, type) => {
    const fd = new FormData(); fd.append('file', new Blob([bytes], { type }), name)
    return api('/api/upload', { method: 'POST', body: fd })
  }
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0, 0, 0, 0, 0]), Buffer.alloc(90, 7)]) // 100 байт
  const r = await up(mp3, 'a.mp3', 'audio/mpeg')
  ok(r.status === 200 && /^\/uploads\/[\w-]+\.mp3$/.test(r.json?.url) && r.json?.kind === 'audio', 'mp3 загружается как звук')
  const full = await fetch(BASE + r.json.url)
  ok(full.status === 200 && full.headers.get('content-type') === 'audio/mpeg' && full.headers.get('accept-ranges') === 'bytes', 'mp3 отдаётся с audio/mpeg и Accept-Ranges')
  const part = await fetch(BASE + r.json.url, { headers: { range: 'bytes=10-19' } })
  const pb = Buffer.from(await part.arrayBuffer())
  ok(part.status === 206 && part.headers.get('content-range') === 'bytes 10-19/100' && pb.length === 10 && pb.equals(mp3.subarray(10, 20)), 'Range: нужный кусок, 206')
  const tail = await fetch(BASE + r.json.url, { headers: { range: 'bytes=-4' } })
  ok(tail.status === 206 && Buffer.from(await tail.arrayBuffer()).equals(mp3.subarray(96)), 'Range: последние N байт')
  eq((await fetch(BASE + r.json.url, { headers: { range: 'bytes=500-' } })).status, 416, 'Range за пределами файла — 416')
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(20)])
  const w = await up(wav, 'a.wav', 'audio/wav')
  ok(w.status === 200 && w.json.url.endsWith('.wav'), 'wav загружается')
  eq((await fetch(BASE + w.json.url)).headers.get('content-type'), 'audio/wav', 'wav отдаётся как audio/wav')
  eq((await up(Buffer.from('просто текст, не звук'), 'x.mp3', 'audio/mpeg')).status, 400, 'текст под видом mp3 отклонён')
})

test('Картинка и звук ответа, звук вопроса, управление звуком', async () => {
  const data = gameData()
  const t2 = data.rounds[0].themes[0]
  t2.questions[0] = { ...t2.questions[0], audio: '/uploads/q1.mp3', answer: '', answerImage: '/uploads/a1.png', answerAudio: '/uploads/a1.mp3' }
  t2.questions[1] = { ...t2.questions[1], audio: 'http://evil.example/x.mp3', answerImage: '/uploads/../../etc/passwd', answerAudio: '/uploads/pic.png' }
  const S = await setupSession(api, ['Аня', 'Боря'], data)
  const { host, pl, gid } = S
  const g = await api(`/api/games/${gid}`)
  const [q1, q2] = g.json.data.rounds[0].themes[0].questions
  ok(q1.audio === '/uploads/q1.mp3' && q1.answerImage === '/uploads/a1.png' && q1.answerAudio === '/uploads/a1.mp3', 'файлы ответа и звук вопроса сохраняются')
  ok(q2.audio === '' && q2.answerImage === '' && q2.answerAudio === '', 'чужие ссылки и неверные типы файлов отброшены')
  // ответ без текста, но с картинкой — игра опубликована (setupSession упал бы иначе)
  const screen = client({ role: 'screen', code: S.code }); await screen.ready
  await step(host, 'start')
  await step(host, 'media', { cmd: 'play', track: 'q' })
  ok(host.errors.includes('Сейчас нет вопроса'), 'звук нельзя включить без вопроса')
  await step(host, 'open', { qid: 'n1' })
  eq(screen.state.q.audio, '/uploads/q1.mp3', 'экран получает звук вопроса')
  ok(screen.state.q.answerImage === null && screen.state.q.answerAudio === null, 'экран не видит картинку и звук ответа до раскрытия')
  ok(pl['Аня'].state.q.answerImage === null && pl['Аня'].state.q.answerAudio === null, 'игрок не видит картинку и звук ответа до раскрытия')
  ok(host.state.q.answerImage === '/uploads/a1.png' && host.state.q.answerAudio === '/uploads/a1.mp3', 'ведущий видит картинку и звук ответа')
  await step(host, 'media', { cmd: 'play', track: 'q' })
  ok(screen.state.media?.cmd === 'play' && screen.state.media.track === 'q', 'команда звука дошла до экрана')
  const seq = screen.state.media.seq
  await step(host, 'media', { cmd: 'pause', track: 'q' })
  ok(screen.state.media.seq === seq + 1 && screen.state.media.cmd === 'pause', 'каждая команда — новый номер')
  eq(pl['Аня'].state.media, null, 'игрокам команды звука не уходят')
  await step(host, 'media', { cmd: 'boom', track: 'q' })
  ok(host.errors.includes('Неизвестная команда'), 'неизвестная команда отклонена')
  await step(pl['Аня'], 'media', { cmd: 'play', track: 'q' })
  ok(pl['Аня'].errors.length > 0, 'игрок не управляет звуком')
  await step(host, 'reveal')
  ok(screen.state.q.answerImage === '/uploads/a1.png' && screen.state.q.answerAudio === '/uploads/a1.mp3' && screen.state.q.answer === '', 'после раскрытия экран видит картинку и звук ответа')
  for (const c of [screen, host, ...Object.values(pl)]) c.close()
})

test('Перезапуск сервера: состояние восстанавливается', async () => {
  const S = await setupSession(api)
  const { host, pl, id } = S
  await step(host, 'start')
  await step(host, 'open', { qid: 'n2' })
  await step(pl['Вика'], 'buzz', { window: 1 })
  await step(host, 'wrong')
  const tokens = Object.fromEntries(Object.entries(pl).map(([n, c]) => [n, c.welcome.token]))
  await restartServer()
  const h2 = client({ role: 'host', sessionId: S.sid, hostToken: S.hostToken }); await h2.ready; await settle(300)
  ok(h2.state?.phase === 'question' && h2.state.q.id === 'n2' && h2.state.q.blocked.includes(id('Вика')), 'вопрос и блок восстановлены')
  eq(h2.state.players.find(p => p.id === id('Вика')).score, -20, 'счёт восстановлен')
  const v = client({ role: 'player', code: S.code, token: tokens['Вика'] }); await v.ready; await settle()
  eq(v.state?.me, id('Вика'), 'игрок вернулся после рестарта')
  h2.close(); v.close()
})

// Должен идти последним: исчерпывает лимит неверных кодов для нашего IP
test('Ревью #6: неверные коды не мешают вернуться в игру', async () => {
  const S = await setupSession(api)
  for (let i = 0; i < 35; i++) { const c = client({ role: 'player', code: 'QQQQQ' + (i % 9), nick: 'x' }); await c.ready; c.close() }
  await settle(200)
  const blocked = client({ role: 'player', code: S.code, nick: 'Новичок' }); await blocked.ready; await settle()
  ok(blocked.errors.some(e => e.includes('неверных кодов')), 'после серии неверных кодов вход по коду временно закрыт')
  const w = S.pl['Боря'].welcome
  S.pl['Боря'].close(); await settle()
  const back = client({ role: 'player', code: S.code, sessionId: w.sessionId, token: w.token }); await back.ready; await settle()
  eq(back.state?.me, S.id('Боря'), 'переподключение по id сессии работает несмотря на лимит')
  for (const c of [S.host, back, ...Object.values(S.pl)]) c.close()
})

// ---------- Сервер ----------
let server
function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [join(ROOT, '.output/server/index.mjs')], {
      env: { ...process.env, PORT: String(PORT), ZHMAK_DATA_DIR: DATA, NODE_NO_WARNINGS: '1', ZHMAK_REG_PER_HOUR: '1000', ZHMAK_JOINS_PER_MIN: '100000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    server.stdout.on('data', d => { out += d })
    server.stderr.on('data', d => { out += d; if (process.env.DEBUG) process.stderr.write(d) })
    server.on('exit', code => { if (code && code !== 0 && !server.killedByUs) console.log('server exited', code, out) })
    const t0 = Date.now()
    const poll = async () => {
      try { const r = await fetch(BASE + '/api/auth/me'); if (r.status) return resolve() } catch {}
      if (Date.now() - t0 > 15000) return reject(new Error('server did not start\n' + out))
      setTimeout(poll, 150)
    }
    poll()
  })
}
async function restartServer() {
  server.killedByUs = true
  server.kill()
  await new Promise(r => server.once('exit', r))
  await startServer()
}

try {
  await startServer()
  for (const t of tests) {
    current = t.name
    const before = failures.length
    try { await t.fn() }
    catch (e) { failures.push(`[${t.name}] исключение: ${e.stack || e}`); console.log(`    ✗ исключение: ${e.message}`) }
    console.log(`${failures.length === before ? '✓' : '✗'} ${t.name}`)
  }
}
finally {
  if (server) { server.killedByUs = true; server.kill() }
  await sleep(300)
  try { rmSync(DATA, { recursive: true, force: true }) } catch {}
}
console.log(`\nПроверок пройдено: ${passed}, провалено: ${failures.length}`)
if (failures.length) { console.log(failures.map(f => ' - ' + f).join('\n')); process.exit(1) }
process.exit(0)
