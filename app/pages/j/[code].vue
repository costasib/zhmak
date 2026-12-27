<script setup lang="ts">

const route = useRoute()
const router = useRouter()
const code = ref(String(route.params.code).toUpperCase())
const key = (c: string) => `zhmak:player:${c}`
interface Saved { token: string; sessionId: string }
function readSaved(c: string): Saved | null {
  try {
    const raw = localStorage.getItem(key(c))
    if (raw) return JSON.parse(raw)
    const legacy = localStorage.getItem(`zhmak:token:${c}`) // формат первой версии
    return legacy ? { token: legacy, sessionId: '' } : null
  }
  catch { return null }
}
function writeSaved(c: string, v: Saved | null) {
  try { v ? localStorage.setItem(key(c), JSON.stringify(v)) : localStorage.removeItem(key(c)) } catch {}
}

const saved = ref<Saved | null>(readSaved(code.value))
const token = computed(() => saved.value?.token ?? null)
const pendingNick = ref<string | null>(null)
const nickInput = ref('')
const nickErr = ref('')
const joining = ref(false)

const sock = useGameSocket(() => ({
  role: 'player',
  code: code.value,
  sessionId: saved.value?.sessionId || undefined, // переподключение работает и после смены кода
  token: saved.value?.token,
  nick: pendingNick.value ?? undefined,
}))
const s = sock.state

sock.on((m) => {
  if (m.t === 'welcome' && m.token) {
    saved.value = { token: m.token, sessionId: m.sessionId ?? '' }
    writeSaved(code.value, saved.value)
    pendingNick.value = null
    joining.value = false
  }
  if (m.t === 'error' && joining.value) {
    joining.value = false
    pendingNick.value = null
    if (m.msg !== 'need_nick') nickErr.value = m.msg
  }
  if (m.t === 'error' && m.msg === 'need_nick') {
    // токен не найден в этой игре — просим ник заново
    saved.value = null
    writeSaved(code.value, null)
  }
})

// Ведущий сменил код — обновляем адрес и запись в localStorage, чтобы перезагрузка страницы не потеряла игру
watch(() => s.value?.code, (c) => {
  if (!c || c === code.value) return
  const old = code.value
  code.value = c
  if (saved.value) { writeSaved(c, saved.value); writeSaved(old, null) }
  router.replace(`/j/${c}`)
})

function join() {
  nickErr.value = ''
  const n = nickInput.value.trim()
  if (n.length < 2 || n.length > 20) { nickErr.value = 'Ник: от 2 до 20 символов'; return }
  pendingNick.value = n
  joining.value = true
  sock.rehello()
}

// --- Wake Lock ---
let lock: any = null
async function keepAwake() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') lock = await (navigator as any).wakeLock.request('screen') } catch {}
}
function onVis() { if (document.visibilityState === 'visible') keepAwake() }
onMounted(() => {
  sock.start()
  keepAwake()
  document.addEventListener('visibilitychange', onVis)
})
onBeforeUnmount(() => { document.removeEventListener('visibilitychange', onVis); lock?.release?.() })

const me = computed(() => s.value?.players.find(p => p.id === s.value?.me))
const inGame = computed(() => !!s.value?.me && !!me.value)
const q = computed(() => s.value?.q)
const f = computed(() => s.value?.final)
const nick = (id: string | null | undefined) => s.value?.players.find(p => p.id === id)?.nick ?? '—'
const others = computed(() => (s.value?.players ?? []).filter(p => p.id !== s.value?.me))
const mod = computed(() => q.value?.kind ?? null)

// Оптимистичное нажатие: показываем «нажато», пока сервер не ответит (но не дольше 1,5 с)
const pressedWindow = ref<string | null>(null)
let pressTimer: ReturnType<typeof setTimeout> | null = null
watch(() => q.value?.step + ':' + q.value?.window + ':' + q.value?.id, () => { pressedWindow.value = null })

type BtnState = 'none' | 'active' | 'blocked' | 'mine' | 'other' | 'sent'
const btn = computed<{ st: BtnState; text: string; sub?: string }>(() => {
  const v = s.value
  if (!v || v.phase !== 'question' || !q.value) return { st: 'none', text: 'Нет вопроса', sub: v?.phase === 'board' ? 'Ведущий выбирает вопрос' : '' }
  const Q = q.value
  const myId = v.me!
  if (Q.step === 'revealed') return { st: 'none', text: 'Вопрос закрыт', sub: Q.correct ? `Верно ответил(а) ${nick(Q.correct)}` : '' }
  if (Q.step === 'swapping') return { st: 'none', text: Q.correct === myId ? 'Верно!' : `Верно: ${nick(Q.correct)}` }
  if (Q.blocked.includes(myId)) return { st: 'blocked', text: 'Заблокировано', sub: 'Ждём, пока ведущий снимет блок' }
  if (Q.answering === myId) {
    if (Q.step === 'betting') return { st: 'mine', text: 'Ваша ставка!' }
    return { st: 'mine', text: 'Отвечаете вы!', sub: Q.bet ? `Ставка ${Q.bet}` : 'Говорите ответ ведущему' }
  }
  if (Q.step === 'passing') return Q.chooser === myId ? { st: 'mine', text: 'Передайте вопрос' } : { st: 'other', text: `${nick(Q.chooser)} передаёт вопрос` }
  if (!v.settings.lockAllOnBuzz && Q.queue.includes(myId)) return { st: 'sent', text: `Вы в очереди #${Q.queue.indexOf(myId) + 1}`, sub: `Отвечает ${nick(Q.answering)}` }
  if (pressedWindow.value === `${Q.id}:${Q.window}`) return { st: 'sent', text: 'Нажато…' }
  if (Q.step === 'grab' && Q.instant) return { st: 'none', text: 'Ждём ведущего', sub: 'Он назначает, кто играет этот вопрос' }
  if (Q.step === 'grab') return { st: 'active', text: 'ЗАБРАТЬ!', sub: '⚡ Модификатор: кто первый нажмёт, тот и заберёт' }
  if (Q.step === 'open') return { st: 'active', text: 'ЖМАК!' }
  // кто-то уже отвечает
  if (!v.settings.lockAllOnBuzz && (Q.kind?.rules.flow ?? 'buzz') === 'buzz' && Q.step === 'answering' && !Q.grabWindow)
    return { st: 'active', text: 'ЖМАК!', sub: `Отвечает ${nick(Q.answering)} — можно встать в очередь` }
  return { st: 'other', text: `Отвечает ${nick(Q.answering)}` }
})

function press() {
  if (btn.value.st !== 'active' || !q.value) return
  try { navigator.vibrate?.(60) } catch {}
  if (!sock.act('buzz', { window: q.value.window })) return
  const mark = `${q.value.id}:${q.value.window}`
  pressedWindow.value = mark
  if (pressTimer) clearTimeout(pressTimer)
  pressTimer = setTimeout(() => { if (pressedWindow.value === mark) pressedWindow.value = null }, 1500)
}

// Локальные поля ввода сбрасываем при смене вопроса/этапа, чтобы не подставилась старая ставка
const betInput = ref<number | ''>('')
const finalBet = ref<number | ''>('')
const finalAnswer = ref('')
watch(() => q.value?.id + ':' + q.value?.window, () => { betInput.value = '' })
watch(() => `${s.value?.phase}:${f.value?.themeIdx}`, () => { finalBet.value = ''; finalAnswer.value = '' })
const answerSent = computed(() => !!me.value && f.value?.answers[me.value.id] != null && f.value.answers[me.value.id] === finalAnswer.value.slice(0, 300))
function sendFinalAnswer() { sock.act('finalAnswer', { text: finalAnswer.value }) }

const place = computed(() => {
  const ps = [...(s.value?.players ?? [])].sort((a, b) => b.score - a.score)
  const i = ps.findIndex(p => p.id === s.value?.me)
  return i < 0 ? 0 : places(ps)[i]!
})
</script>

<template>
  <div class="ph">
    <div v-if="sock.kicked.value" class="msg">Ведущий исключил вас из игры</div>
    <div v-else-if="sock.fatal.value" class="msg">
      {{ sock.fatal.value }}
      <NuxtLink to="/" class="btn" style="margin-top:20px">На главную</NuxtLink>
    </div>

    <!-- Ввод ника -->
    <form v-else-if="!token" class="msg col" style="align-items:stretch" @submit.prevent="join">
      <div class="logo" style="font-size:40px">ЖМАК</div>
      <div class="muted">Игра <b style="color:var(--accent);letter-spacing:.1em">{{ code }}</b></div>
      <input v-model="nickInput" class="input nick" placeholder="Ваш ник" maxlength="20" autocomplete="nickname" autofocus>
      <div v-if="nickErr" class="badge red">{{ nickErr }}</div>
      <button class="btn primary lg" :disabled="joining || !sock.connected.value">{{ joining ? 'Входим…' : 'Играть' }}</button>
    </form>

    <template v-else-if="s && inGame && me">
      <div v-if="!sock.connected.value" class="banner">Связь потеряна, переподключаемся…</div>
      <div v-else-if="s.hostOffline" class="banner">Ведущий переподключается…</div>

      <header class="top">
        <span class="mynick">{{ me.nick }}</span>
        <span class="myscore" :class="{ neg: me.score < 0 }">{{ plainScore(me.score) }}</span>
      </header>

      <!-- Лобби -->
      <main v-if="s.phase === 'lobby'" class="mid col center">
        <div class="big-status">Вы в игре!</div>
        <div class="muted">Ждём, когда ведущий начнёт. Игроков: {{ s.players.length }}</div>
        <div class="chips"><span v-for="p in s.players" :key="p.id" class="badge" :class="{ yellow: p.id === s.me }">{{ p.nick }}</span></div>
      </main>

      <!-- Итоги -->
      <main v-else-if="s.phase === 'results'" class="mid col center">
        <div style="font-size:64px">{{ place === 1 ? '🏆' : '🎉' }}</div>
        <div class="big-status">{{ place }} место{{ s.players.filter(p => p.score === me!.score).length > 1 ? ' (поровну)' : '' }}</div>
        <div class="muted">Ваш счёт: {{ plainScore(me.score) }}</div>
      </main>

      <!-- Финал -->
      <main v-else-if="s.phase === 'final' && f" class="mid col">
        <div class="center muted">Финал</div>
        <template v-if="!f.participants.includes(me.id)">
          <div class="big-status center">Смотрим финал</div>
          <div class="center muted">В финале играют участники с положительным счётом</div>
        </template>
        <template v-else-if="f.step === 'themes'">
          <div class="big-status center">Ведущий выбирает тему</div>
        </template>
        <template v-else-if="f.step === 'betting'">
          <div class="center">Тема: <b>{{ f.themes[f.themeIdx!]?.title }}</b></div>
          <label class="field">Ваша ставка (0 – {{ Math.max(me.score, 0) }})
            <input v-model.number="finalBet" class="input bigin" type="number" inputmode="numeric" min="0" :max="Math.max(me.score, 0)">
          </label>
          <button class="btn primary lg" :disabled="typeof finalBet !== 'number'" @click="sock.act('finalBet', { amount: finalBet })">Поставить</button>
          <div v-if="f.bets[me.id] != null" class="badge green center">Ставка принята: {{ f.bets[me.id] }}</div>
        </template>
        <template v-else-if="f.step === 'question'">
          <QuestionContent v-if="f.question" :title="f.question.title" :body="f.question.body" :image="f.question.image" :video="f.question.video" size="phone" />
          <textarea v-model="finalAnswer" class="input" rows="3" maxlength="300" placeholder="Ваш ответ" />
          <button class="btn primary lg" :disabled="!finalAnswer.trim()" @click="sendFinalAnswer">{{ answerSent ? 'Отправлено ✓ (можно изменить)' : 'Отправить ответ' }}</button>
          <div class="muted small center">Ставка: {{ f.bets[me.id] ?? 0 }}</div>
        </template>
        <template v-else>
          <div class="big-status center">{{ f.revealed.includes(me.id) ? (f.verdicts[me.id] ? 'Верно!' : 'Неверно') : 'Ведущий проверяет ответы' }}</div>
          <div class="center muted">Ваш ответ: «{{ f.answers[me.id] || '—' }}» · ставка {{ f.bets[me.id] ?? 0 }}</div>
          <div v-if="f.question?.answer || f.question?.answerImage || f.question?.answerAudio || f.question?.answerVideo" class="answer">
            <AnswerContent :answer="f.question.answer" :image="f.question.answerImage" :audio="f.question.answerAudio" :video="f.question.answerVideo" size="phone" />
          </div>
        </template>
      </main>

      <!-- Таблица / вопрос -->
      <template v-else>
        <section v-if="q" class="qinfo">
          <div class="row" style="justify-content:center;gap:8px">
            <span class="muted small">{{ q.themeTitle }} · {{ q.value }}</span>
            <span v-if="mod" class="badge mod">{{ mod.label }}</span>
          </div>
          <div v-if="mod?.help" class="muted small center">{{ mod.help }}</div>
          <div v-if="q.step === 'grab'" class="modword">⚡ МОДИФИКАТОР</div>
          <div v-if="q.grabber && mod" class="grabbed">
            ⚡ {{ q.grabber === me.id ? (q.instant ? 'Вы играете модификатор' : 'Вы забрали модификатор') : `Модификатор у ${nick(q.grabber)}` }}<span v-if="q.bonus" :class="q.bonus < 0 ? 'neg' : 'pos'"> {{ fmtScore(q.bonus) }}</span>
          </div>
          <QuestionContent v-if="q.title || q.body || q.image || q.video" :title="q.title" :body="q.body" :image="q.image" :video="q.video" size="phone" />
          <div v-if="q.hint" class="hint">💡 {{ q.hint }}</div>
          <div v-if="q.answer || q.answerImage || q.answerAudio || q.answerVideo" class="answer">
            <AnswerContent :answer="q.answer" :image="q.answerImage" :audio="q.answerAudio" :video="q.answerVideo" size="phone" />
          </div>
        </section>
        <section v-else class="qinfo center muted">{{ s.phase === 'board' ? 'Ведущий выбирает вопрос' : '' }}</section>

        <!-- Действия по модификаторам -->
        <section v-if="q?.step === 'passing' && q.chooser === me.id" class="pick col">
          <div class="center"><b>Кому передать вопрос?</b></div>
          <button v-for="p in others" :key="p.id" class="btn lg" @click="sock.act('pass', { playerId: p.id })">{{ p.nick }}</button>
        </section>
        <section v-else-if="q?.step === 'betting' && q.answering === me.id" class="pick col">
          <label class="field">Ставка (1 – {{ q.betMax }})
            <input v-model.number="betInput" class="input bigin" type="number" inputmode="numeric" min="1" :max="q.betMax ?? undefined">
          </label>
          <button class="btn primary lg" :disabled="typeof betInput !== 'number' || betInput < 1" @click="sock.act('bet', { amount: betInput })">Поставить</button>
        </section>
        <section v-else-if="q?.step === 'swapping' && q.correct === me.id" class="pick col">
          <div class="center"><b>Поменяться счётом с…</b></div>
          <button v-for="p in others" :key="p.id" class="btn lg" @click="sock.act('swap', { playerId: p.id })">{{ p.nick }} · {{ plainScore(p.score) }}</button>
          <button class="btn ghost lg" @click="sock.act('swap', { playerId: null })">Не меняться</button>
        </section>
        <button
          v-else
          class="buzz" :class="btn.st"
          @pointerdown.prevent="press" @contextmenu.prevent
        >
          <span class="bt">{{ btn.text }}</span>
          <span v-if="btn.sub" class="bs">{{ btn.sub }}</span>
        </button>

        <button
          v-if="q?.kind?.rules.hint && q.step === 'answering' && q.answering === me.id && !me.hintUsed && !q.hint"
          class="btn lg hintbtn" @click="sock.act('hint')"
        >💡 Взять подсказку (1 на игру)</button>
      </template>

      <div v-if="sock.error.value" class="toast">{{ sock.error.value }}</div>
    </template>

    <div v-else class="msg muted">Подключаемся…</div>
  </div>
</template>

<style scoped>
.ph { min-height: 100dvh; height: 100dvh; display: flex; flex-direction: column; padding: max(12px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom)); touch-action: manipulation; overscroll-behavior: none; user-select: none; -webkit-user-select: none; overflow: hidden; }
.msg { margin: auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 12px; width: 100%; max-width: 360px; font-size: 18px; }
.nick { font-size: 22px; text-align: center; padding: 14px; }
.top { display: flex; justify-content: space-between; align-items: baseline; padding: 6px 2px 10px; }
.mynick { font-weight: 700; font-size: 18px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.myscore { font: 800 32px var(--font); color: var(--accent); font-variant-numeric: tabular-nums; }
.myscore.neg { color: var(--red); }
.mid { flex: 1; justify-content: center; gap: 14px; overflow-y: auto; }
.big-status { font: 800 26px var(--display); }
.chips { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; }
.qinfo { flex: 0 1 auto; max-height: 38vh; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding-bottom: 10px; }
.answer { background: var(--green); color: #03210d; padding: 8px 12px; border-radius: 10px; text-align: center; }
.hint { background: rgba(250,204,21,.15); color: #fde68a; padding: 8px 12px; border-radius: 10px; text-align: center; }
.pick { flex: 1; justify-content: center; overflow-y: auto; }
.bigin { font-size: 28px; text-align: center; }
.hintbtn { margin-top: 10px; }
.modword { font: 800 28px var(--display); color: #e9d5ff; text-align: center; letter-spacing: .06em; text-shadow: 0 0 24px rgba(168,85,247,.6); }
.grabbed { background: rgba(168,85,247,.16); color: #e9d5ff; padding: 8px 12px; border-radius: 10px; text-align: center; font-weight: 600; }

.buzz {
  flex: 1; width: 100%; min-height: 45vh; border: none; border-radius: 28px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  font-family: var(--display); color: #fff; cursor: pointer; touch-action: manipulation; -webkit-touch-callout: none; transition: background .12s, transform .06s;
}
.bt { font-size: clamp(30px, 11vw, 64px); font-weight: 800; text-align: center; line-height: 1.1; padding: 0 10px; }
.bs { font-family: var(--font); font-size: 15px; opacity: .85; padding: 0 16px; text-align: center; }
.buzz.none { background: #2a3045; color: #aab2c8; }
.buzz.none .bt { font-size: clamp(22px, 7vw, 36px); }
.buzz.active { background: radial-gradient(circle at 50% 40%, #34e27a, #16a34a); box-shadow: 0 10px 0 #0f7a36, 0 0 50px rgba(34,197,94,.35); }
.buzz.active:active { transform: translateY(6px); box-shadow: 0 4px 0 #0f7a36; }
.buzz.blocked { background: #3a3f4d; color: #9aa1b3; } /* по ТЗ: серая */
.buzz.blocked .bt, .buzz.other .bt { font-size: clamp(22px, 7vw, 36px); }
.buzz.mine { background: radial-gradient(circle at 50% 40%, #ffd95e, #f5b400); color: var(--accent-ink); animation: pulse 1.4s infinite; }
.buzz.other { background: #4a3a14; color: #ffe08a; }
.buzz.sent { background: #8a6d10; color: #fff3c4; }
.buzz.sent .bt { font-size: clamp(24px, 8vw, 40px); }
</style>
