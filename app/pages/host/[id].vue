<script setup lang="ts">
import QRCode from 'qrcode'
import { describeRules } from '~~/shared/types'
import type { SessionSettings } from '~~/shared/types'

const route = useRoute()
const sid = String(route.params.id)
const hostToken = ref<string | null>(null)
const loadErr = ref('')

const sock = useGameSocket(() => hostToken.value ? { role: 'host', sessionId: sid, hostToken: hostToken.value } : null)
const s = sock.state
const now = useNow(sock.skew)

onMounted(async () => {
  if (!(await requireAuth())) return
  try {
    const r = await $fetch<{ hostToken: string }>(`/api/sessions/${sid}`)
    hostToken.value = r.hostToken
    sock.start()
  }
  catch (e) { loadErr.value = apiError(e) }
})

const act = sock.act

// Судейские команды несут ожидаемое состояние: двойной клик или устаревший экран не накажет следующего игрока
const judging = ref(false)
watch(sock.state, () => { judging.value = false })
sock.on((m) => { if (m.t === 'error') judging.value = false })
function expect() { return q.value ? { qid: q.value.id, window: q.value.window, answering: q.value.answering } : undefined }
function judgeAct(a: 'correct' | 'wrong' | 'block', extra: Record<string, unknown> = {}) {
  if (judging.value) return
  if (act(a, { ...extra, expect: expect() })) judging.value = true
}
function switchRound(i: number) {
  if (!s.value || (i === s.value.roundIdx && s.value.phase !== 'results')) return
  const busy = (s.value.phase === 'question' && q.value && q.value.step !== 'revealed') || (s.value.phase === 'final' && f.value && f.value.step !== 'themes')
  if (busy && !confirm('Идёт вопрос/финал. Перейти в другой раунд?')) return
  act('setRound', { idx: i })
}
const q = computed(() => s.value?.q)
const f = computed(() => s.value?.final)
const nick = (id: string | null | undefined) => s.value?.players.find(p => p.id === id)?.nick ?? '—'
const joinUrl = computed(() => s.value ? `${location.origin}/j/${s.value.code}` : '')
const screenUrl = computed(() => s.value ? `/screen/${s.value.code}` : '')
const qr = ref('')
watch(joinUrl, async (u) => { if (u) qr.value = await QRCode.toString(u, { type: 'svg', margin: 1 }) }, { immediate: true })

const curPoints = computed(() => q.value?.value ?? 0)
const penalty = computed(() => q.value?.kind?.rules.penalty ?? true)
const answeringFor = computed(() => q.value?.answeringSince ? Math.max(0, Math.floor((now.value - q.value.answeringSince) / 1000)) : 0)

// ручная правка счёта
const custom = ref<Record<string, string>>({})
function applyCustom(pid: string, mode: 'add' | 'set') {
  const v = Number(String(custom.value[pid] ?? '').replace(',', '.').replace('−', '-'))
  if (!Number.isFinite(v) || String(custom.value[pid] ?? '').trim() === '') return
  if (mode === 'add') { if (v) act('adjust', { playerId: pid, delta: v }) }
  else act('setScore', { playerId: pid, value: v })
  custom.value[pid] = ''
}

// двухшаговые подтверждения
const armed = ref<string | null>(null)
let armTimer: ReturnType<typeof setTimeout> | null = null
function twoStep(key: string, fn: () => void) {
  if (armed.value === key) { armed.value = null; fn(); return }
  armed.value = key
  if (armTimer) clearTimeout(armTimer)
  armTimer = setTimeout(() => { armed.value = null }, 3000)
}

function openCell(c: { id: string; played: boolean }) {
  if (c.played && !confirm('Этот вопрос уже сыгран. Открыть снова?')) return
  act('open', { qid: c.id, expect: { qid: null } })
}

const hostBet = ref<number | ''>('')
watch(() => q.value?.id + ':' + q.value?.window, () => { hostBet.value = '' })
const copied = ref(false)
async function copyLink() {
  try { await navigator.clipboard.writeText(joinUrl.value); copied.value = true; setTimeout(() => { copied.value = false }, 1500) } catch {}
}
function setting(key: keyof SessionSettings, value: boolean) { act('setting', { key, value }) }

async function closeSession() {
  if (!confirm('Закрыть сессию? Код перестанет работать, все отключатся.')) return
  await $fetch(`/api/sessions/${sid}/close`, { method: 'POST' })
  await navigateTo('/admin')
}

const buzzRows = computed(() => {
  if (!q.value) return []
  const first: Record<number, number> = {}
  return q.value.buzzes.map((b) => {
    if (first[b.window] == null) first[b.window] = b.ms
    return { ...b, behind: b.ms - first[b.window]! }
  }).reverse()
})

const sortedPlayers = computed(() => [...(s.value?.players ?? [])].sort((a, b) => b.score - a.score))
const showLog = ref(false)
</script>

<template>
  <div v-if="loadErr" class="wrap"><div class="card">{{ loadErr }} · <NuxtLink to="/admin">к играм</NuxtLink></div></div>
  <div v-else-if="sock.fatal.value" class="wrap"><div class="card">{{ sock.fatal.value }} · <NuxtLink to="/admin">к играм</NuxtLink></div></div>
  <div v-else-if="s" class="host">
    <div v-if="!sock.connected.value" class="banner">Связь потеряна, переподключаемся…</div>

    <!-- Шапка -->
    <header class="hbar">
      <NuxtLink to="/admin" class="logo" style="font-size:20px">ЖМАК</NuxtLink>
      <b class="ellipsis">{{ s.title }}</b>
      <span class="code">{{ s.code }}</span>
      <button class="btn sm ghost" title="Сгенерировать новый код" @click="twoStep('regen', () => act('regenCode'))">{{ armed === 'regen' ? 'Точно новый код?' : '↻ код' }}</button>
      <button class="btn sm" @click="copyLink">{{ copied ? 'Скопировано ✓' : 'Ссылка для игроков' }}</button>
      <a :href="screenUrl" target="_blank" class="btn sm">Экран для ТВ ↗</a>
      <span class="spacer" />
      <label class="tog"><input type="checkbox" :checked="s.settings.lockAllOnBuzz" @change="setting('lockAllOnBuzz', ($event.target as HTMLInputElement).checked)"> Блок всех при нажатии</label>
      <label class="tog"><input type="checkbox" :checked="s.settings.showQuestionOnPhone" @change="setting('showQuestionOnPhone', ($event.target as HTMLInputElement).checked)"> Вопрос на телефонах</label>
      <label class="tog"><input type="checkbox" :checked="s.settings.showAnswerOnPhone" @change="setting('showAnswerOnPhone', ($event.target as HTMLInputElement).checked)"> Ответ на телефонах</label>
      <label class="tog" title="Если выключить, новые игроки не смогут войти (вернуться по своей ссылке — смогут)"><input type="checkbox" :checked="s.settings.allowJoin" @change="setting('allowJoin', ($event.target as HTMLInputElement).checked)"> Вход открыт</label>
    </header>

    <div class="grid">
      <!-- ЛЕВАЯ ЧАСТЬ: игра -->
      <main class="col main">
        <!-- Раунды -->
        <div v-if="s.phase !== 'lobby'" class="row" style="gap:6px">
          <button
            v-for="(r, i) in s.rounds" :key="i" class="btn sm" :class="{ primary: i === s.roundIdx && s.phase !== 'results' }"
            @click="switchRound(i)"
          >{{ r.title || `Раунд ${i + 1}` }}{{ r.kind === 'final' ? ' 🏁' : '' }}</button>
          <span class="spacer" />
          <label v-if="s.phase === 'board' || s.phase === 'question'" class="muted row" style="gap:6px" title="По умолчанию — последний верно ответивший. Спецвопрос без розыгрыша достанется этому игроку">Выбирает:
            <select class="input picker" :value="s.lastCorrect ?? ''" @change="act('setPicker', { playerId: ($event.target as HTMLSelectElement).value || null })">
              <option value="">— не задан —</option>
              <option v-for="p in s.players" :key="p.id" :value="p.id">{{ p.nick }}</option>
            </select>
          </label>
          <button v-if="s.phase !== 'results'" class="btn sm" @click="twoStep('end', () => act('end'))">{{ armed === 'end' ? 'Точно завершить?' : 'Завершить игру → итоги' }}</button>
        </div>

        <!-- ЛОББИ -->
        <section v-if="s.phase === 'lobby'" class="card lobby">
          <div class="qr" v-html="qr" />
          <div class="col grow">
            <h2>Лобби</h2>
            <div class="muted">Игроки заходят по ссылке <b>{{ joinUrl }}</b> или вводят код <b class="code">{{ s.code }}</b></div>
            <div class="row" style="gap:6px">
              <span v-for="p in s.players" :key="p.id" class="badge" :class="{ green: p.online }">{{ p.nick }}</span>
              <span v-if="!s.players.length" class="muted">Пока никого</span>
            </div>
            <button class="btn green lg" style="align-self:flex-start" :disabled="!s.players.length" @click="act('start')">▶ Начать игру ({{ s.players.length }})</button>
          </div>
        </section>

        <!-- ТАБЛИЦА -->
        <section v-else-if="s.phase === 'board'" class="card col">
          <div class="row">
            <h2 style="margin:0">{{ s.rounds[s.roundIdx]?.title }}</h2>
            <span class="spacer" />
            <button class="btn primary" @click="act('next', { expect: { qid: null } })">Следующий по порядку →</button>
          </div>
          <div class="board">
            <div v-for="(t, ti) in s.board" :key="ti" class="brow">
              <div class="bt">{{ t.title }}</div>
              <button v-for="c in t.cells" :key="c.id" class="bc" :class="{ played: c.played }" @click="openCell(c)">
                {{ c.points }}
                <span v-if="c.mod" class="bm">{{ c.mod }}</span>
              </button>
            </div>
          </div>
        </section>

        <!-- ВОПРОС -->
        <section v-else-if="s.phase === 'question' && q" class="card col qpanel">
          <div class="row">
            <span class="muted">{{ q.themeTitle }}</span>
            <b class="pts">{{ q.value }}</b>
            <span v-if="q.bet != null" class="badge yellow">ставка {{ q.bet }}</span>
            <span v-if="q.kind" class="badge mod" :title="q.kind.help">{{ q.kind.label }}</span>
            <span class="spacer" />
            <span class="muted small">вопрос {{ s.questionNo }} / {{ s.totalQuestions }}</span>
          </div>
          <QuestionContent :title="q.title" :body="q.body" :image="q.image" :video="q.video" size="host" />
          <HostAudio :question="q.video || q.audio" :answer="q.answerVideo || q.answerAudio" :revealed="q.step === 'revealed' || q.step === 'swapping'" @cmd="act('media', $event)" />
          <div v-if="q.kind" class="small muted">{{ q.kind.help || '' }}<span v-if="q.kind.custom"> · правила: {{ describeRules(q.kind.rules) }}</span></div>
          <div class="ans"><AnswerContent :answer="q.answer" :image="q.answerImage" :audio="q.answerAudio" :video="q.answerVideo" size="host" /></div>
          <div v-if="q.kind?.rules.hint" class="small">💡 Подсказка: {{ q.hint }}
            <button v-if="q.step !== 'revealed' && q.step !== 'grab'" class="btn sm" @click="act('showHint')">Показать всем</button>
          </div>

          <!-- Состояние и главные кнопки -->
          <div v-if="q.grabber" class="grabbed">
            ⚡ {{ q.instant ? 'Модификатор играет' : 'Модификатор забрал(а)' }} <b>{{ nick(q.grabber) }}</b>
            <span v-if="q.bonus" :class="q.bonus < 0 ? 'neg' : 'pos'"> · {{ fmtScore(q.bonus) }}</span>
          </div>
          <div class="state">
            <template v-if="q.step === 'grab'">
              <div class="stline grab">{{ q.instant ? '⚡ Кто играет этот вопрос? Выберите игрока' : '⚡ Розыгрыш модификатора — кто первый нажмёт, тот заберёт' }}</div>
              <div class="small muted">{{ q.instant ? 'Розыгрыша у вопроса нет, а кто его выбрал — неизвестно. Вопрос откроется после назначения.' : 'Игроки видят только «Модификатор»; вопрос и его вид откроются после нажатия.' }}<span v-if="q.bonus"> Забравший получит {{ fmtScore(q.bonus) }}.</span></div>
              <div class="row"><span class="small muted">Отдать игроку:</span>
                <button v-for="p in s.players" :key="p.id" class="btn sm" @click="act('setAnswering', { playerId: p.id, expect: { qid: q.id, window: q.window, step: 'grab' } })">{{ p.nick }}</button>
                <button v-if="!q.kind?.rules.bonus" class="btn sm ghost" title="Вопрос откроется всем, модификатор достанется тому, кто первым нажмёт" @click="act('skipGrab')">Не разыгрывать — открыть вопрос</button>
              </div>
            </template>
            <template v-else-if="q.step === 'open'">
              <div class="stline open">Кнопки открыты — ждём нажатия…</div>
            </template>
            <template v-else-if="q.step === 'answering'">
              <div class="stline buzz" :class="{ slow: answeringFor >= 5 }">🔔 Отвечает <b>{{ nick(q.answering) }}</b> · {{ answeringFor }} с</div>
              <div class="row">
                <button class="btn green lg grow" :disabled="judging" @click="judgeAct('correct')">✓ Верно +{{ curPoints }}</button>
                <button class="btn red lg grow" :disabled="judging" @click="judgeAct('wrong')">✗ Неверно {{ penalty ? '−' + curPoints : '(без штрафа)' }}</button>
              </div>
              <div class="row">
                <button class="btn sm" :disabled="judging" @click="judgeAct('block', { playerId: q.answering })">Снять с ответа без штрафа (блок)</button>
              </div>
            </template>
            <template v-else-if="q.step === 'passing'">
              <div class="stline buzz">🔔 {{ nick(q.chooser) }} выбирает, кому передать вопрос</div>
              <div class="row"><span class="small muted">Передать за игрока:</span>
                <button v-for="p in s.players.filter(p => p.id !== q!.chooser)" :key="p.id" class="btn sm" @click="act('pass', { playerId: p.id })">{{ p.nick }}</button>
              </div>
            </template>
            <template v-else-if="q.step === 'betting'">
              <div class="stline buzz">🔔 {{ nick(q.answering) }} делает ставку (1 – {{ q.betMax }})</div>
              <div class="row"><span class="small muted">Ввести за игрока:</span>
                <input v-model.number="hostBet" class="input" type="number" style="width:120px">
                <button class="btn sm" :disabled="typeof hostBet !== 'number' || hostBet < 1" @click="act('bet', { amount: hostBet })">Принять ставку</button>
              </div>
            </template>
            <template v-else-if="q.step === 'swapping'">
              <div class="stline ok">✓ {{ nick(q.correct) }} выбирает, с кем поменяться баллами</div>
              <div class="row"><span class="small muted">За игрока:</span>
                <button v-for="p in s.players.filter(p => p.id !== q!.correct)" :key="p.id" class="btn sm" @click="act('swap', { playerId: p.id })">{{ p.nick }} ({{ plainScore(p.score) }})</button>
                <button class="btn sm ghost" @click="act('swap', { playerId: null })">Без обмена</button>
              </div>
            </template>
            <template v-else-if="q.step === 'revealed'">
              <div class="stline" :class="q.correct ? 'ok' : ''">{{ q.correct ? `✓ Верно ответил(а) ${nick(q.correct)}` : 'Ответ раскрыт' }}</div>
            </template>
          </div>

          <div class="row">
            <button v-if="q.step !== 'revealed' && q.step !== 'swapping'" class="btn" @click="act('reveal')">Показать ответ</button>
            <button v-if="q.blocked.length" class="btn" @click="act('unblock')">Сбросить блок ({{ q.blocked.length }})</button>
            <button v-if="q.step === 'revealed' && (q.title || q.body || q.image || q.audio || q.video)" class="btn sm ghost" @click="act('reopen')">Переоткрыть нажатия</button>
            <span class="spacer" />
            <button class="btn" @click="act('close')">← К таблице</button>
            <button class="btn primary" @click="act('next', { expect: { qid: q.id } })">Следующий →</button>
          </div>

          <!-- Журнал нажатий -->
          <div v-if="buzzRows.length" class="col" style="gap:4px">
            <div class="small muted">Журнал нажатий</div>
            <div v-for="(b, i) in buzzRows" :key="i" class="brz">
              <span class="muted small">#{{ b.window }}</span>
              <b class="grow">{{ nick(b.playerId) }}</b>
              <span class="small">{{ b.ms }} мс</span>
              <span v-if="b.behind" class="small muted">+{{ b.behind }} мс</span>
              <span v-if="b.simultaneous" class="badge yellow">одновременно</span>
              <span v-if="q.blocked.includes(b.playerId)" class="badge red">блок</span>
              <button v-if="q.answering !== b.playerId && q.step !== 'revealed' && q.step !== 'swapping'" class="btn sm" @click="act('setAnswering', { playerId: b.playerId, expect: { qid: q.id, window: q.window } })">Дать ответ</button>
            </div>
          </div>
        </section>

        <!-- ФИНАЛ -->
        <section v-else-if="s.phase === 'final' && f" class="card col">
          <h2>🏁 {{ s.rounds[s.roundIdx]?.title || 'Финал' }}</h2>
          <div class="small muted">Участники (счёт &gt; 0 по умолчанию):
            <label v-for="p in s.players" :key="p.id" class="tog" style="margin-right:10px">
              <input type="checkbox" :checked="f.participants.includes(p.id)" :disabled="f.step !== 'themes' && f.step !== 'betting'" @change="act('finalParticipant', { playerId: p.id, on: ($event.target as HTMLInputElement).checked })"> {{ p.nick }}
            </label>
          </div>

          <template v-if="f.step === 'themes'">
            <div class="muted">Выберите тему финала:</div>
            <div class="row"><button v-for="(t, i) in f.themes" :key="i" class="btn lg" @click="act('finalTheme', { idx: i })">{{ t.title }}</button></div>
          </template>
          <template v-else>
            <div>Тема: <b>{{ f.themes[f.themeIdx!]?.title }}</b></div>
            <div v-if="f.question" class="col" style="gap:6px">
              <QuestionContent :title="f.question.title" :body="f.question.body" :image="f.question.image" :video="f.question.video" size="host" />
              <HostAudio :question="f.question.video || f.question.audio" :answer="f.question.answerVideo || f.question.answerAudio" :revealed="f.step === 'reveal'" @cmd="act('media', $event)" />
              <div class="ans"><AnswerContent :answer="f.question.answer" :image="f.question.answerImage" :audio="f.question.answerAudio" :video="f.question.answerVideo" size="host" /></div>
            </div>
            <table class="ftable">
              <thead><tr><th>Игрок</th><th>Счёт</th><th>Ставка</th><th>Ответ</th><th>Вердикт</th><th /></tr></thead>
              <tbody>
                <tr v-for="pid in f.participants" :key="pid">
                  <td>{{ nick(pid) }}</td>
                  <td>{{ plainScore(s.players.find(p => p.id === pid)?.score ?? 0) }}</td>
                  <td>{{ f.bets[pid] ?? '…' }}</td>
                  <td>{{ f.answers[pid] ?? (f.step === 'question' ? 'пишет…' : '—') }}</td>
                  <td>
                    <template v-if="(f.step === 'judging' || f.step === 'reveal') && !f.revealed.includes(pid)">
                      <button class="btn sm" :class="{ green: f.verdicts[pid] === true }" @click="act('finalVerdict', { playerId: pid, ok: true })">✓</button>
                      <button class="btn sm" :class="{ red: f.verdicts[pid] === false }" @click="act('finalVerdict', { playerId: pid, ok: false })">✗</button>
                    </template>
                    <span v-else-if="f.revealed.includes(pid)">{{ f.verdicts[pid] ? '✓' : '✗' }}</span>
                  </td>
                  <td>
                    <button v-if="(f.step === 'judging' || f.step === 'reveal') && !f.revealed.includes(pid)" class="btn sm primary" :disabled="f.verdicts[pid] == null" @click="act('finalReveal', { playerId: pid })">Показать на экране</button>
                  </td>
                </tr>
              </tbody>
            </table>
            <div class="row">
              <button v-if="f.step === 'betting'" class="btn primary" @click="act('finalQuestion')">Показать вопрос ({{ f.betsIn.length }}/{{ f.participants.length }} ставок)</button>
              <button v-if="f.step === 'question'" class="btn primary" @click="act('finalClose')">Закрыть приём ответов ({{ f.answersIn.length }}/{{ f.participants.length }})</button>
              <button v-if="f.step === 'reveal' && f.revealed.length === f.participants.length" class="btn green" @click="act('end')">Итоги игры →</button>
            </div>
          </template>
        </section>

        <!-- ИТОГИ -->
        <section v-else-if="s.phase === 'results'" class="card col">
          <h2>🏆 Итоги</h2>
          <div v-for="(p, i) in sortedPlayers" :key="p.id" class="row">
            <span class="muted" style="width:24px">{{ places(sortedPlayers)[i] }}</span><b class="grow">{{ p.nick }}</b><b :class="{ neg: p.score < 0 }">{{ plainScore(p.score) }}</b>
          </div>
          <div class="row">
            <button class="btn primary" @click="twoStep('again', () => act('playAgain'))">{{ armed === 'again' ? 'Обнулить счёт и начать заново?' : 'Сыграть ещё (тот же код и игроки)' }}</button>
            <button class="btn danger" @click="closeSession">Закрыть сессию</button>
          </div>
        </section>
      </main>

      <!-- ПРАВАЯ ЧАСТЬ: игроки и счёт -->
      <aside class="col side">
        <div class="row">
          <h3 style="margin:0">Игроки</h3>
          <span class="spacer" />
          <button class="btn sm" :disabled="!s.canUndo" @click="act('undo')">↶ Отменить</button>
          <button class="btn sm ghost danger" @click="twoStep('reset', () => act('resetScores'))">{{ armed === 'reset' ? 'Точно обнулить всех?' : 'Сброс' }}</button>
        </div>
        <div v-for="p in sortedPlayers" :key="p.id" class="pl" :class="{ ans: q?.answering === p.id, blk: q?.blocked.includes(p.id) }">
          <div class="row" style="gap:8px">
            <span class="dot" :class="{ on: p.online }" :title="p.online ? `онлайн, пинг ${p.rtt} мс` : 'офлайн'" />
            <b class="grow ellipsis">{{ p.nick }}</b>
            <span v-if="p.hintUsed" title="Подсказка использована">💡</span>
            <span class="pscore" :class="{ neg: p.score < 0 }">{{ plainScore(p.score) }}</span>
          </div>
          <div class="row" style="gap:4px">
            <template v-if="q && curPoints">
              <button class="btn sm green" @click="act('adjust', { playerId: p.id, delta: curPoints })">+{{ curPoints }}</button>
              <button class="btn sm red" @click="act('adjust', { playerId: p.id, delta: -curPoints })">−{{ curPoints }}</button>
            </template>
            <input v-model="custom[p.id]" class="input num" inputmode="numeric" placeholder="число" @keydown.enter="applyCustom(p.id, 'add')">
            <button class="btn sm" title="Прибавить (можно отрицательное)" @click="applyCustom(p.id, 'add')">±</button>
            <button class="btn sm" title="Установить счёт" @click="applyCustom(p.id, 'set')">=</button>
            <span class="spacer" />
            <button v-if="q && !q.blocked.includes(p.id) && q.step !== 'revealed'" class="btn sm ghost" title="Заблокировать на этот вопрос" @click="act('block', { playerId: p.id })">🔒</button>
            <button v-if="q && q.blocked.includes(p.id)" class="btn sm ghost" title="Разблокировать" @click="act('unblockOne', { playerId: p.id })">🔓</button>
            <button class="btn sm ghost danger" title="Кикнуть" @click="twoStep(`kick${p.id}`, () => act('kick', { playerId: p.id }))">{{ armed === `kick${p.id}` ? 'Кикнуть?' : '✕' }}</button>
          </div>
        </div>
        <div v-if="!s.players.length" class="muted small">Игроков нет</div>

        <button class="btn sm ghost" @click="showLog = !showLog">{{ showLog ? 'Скрыть' : 'Показать' }} журнал очков</button>
        <div v-if="showLog" class="col log">
          <div v-for="e in s.scoreLog" :key="e.id" class="small row" :class="{ undone: e.undone }">
            <span class="muted">{{ new Date(e.at).toLocaleTimeString('ru-RU') }}</span>
            <b>{{ nick(e.playerId) }}</b>
            <span :class="e.delta < 0 ? 'neg' : 'pos'">{{ fmtScore(e.delta) }}</span>
            <span class="muted grow ellipsis">{{ e.reason }}</span>
          </div>
        </div>
      </aside>
    </div>

    <div v-if="sock.error.value" class="toast">{{ sock.error.value }}</div>
  </div>
  <div v-else class="wrap muted">Подключаемся…</div>
</template>

<style scoped>
.host { min-height: 100dvh; }
.hbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--bg2); position: sticky; top: 0; z-index: 10; }
.code { font: 800 18px var(--display); color: var(--accent); letter-spacing: .12em; }
.tog { font-size: 13px; color: var(--muted); display: inline-flex; gap: 5px; align-items: center; cursor: pointer; }
.grid { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 16px; padding: 16px; align-items: start; }
@media (max-width: 960px) { .grid { grid-template-columns: 1fr; } }
.main { gap: 12px; }
.side { position: sticky; top: 70px; gap: 8px; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

.lobby { display: flex; gap: 20px; align-items: center; }
.qr { width: 200px; flex: none; background: #fff; border-radius: 12px; padding: 8px; }
.qr :deep(svg) { display: block; width: 100%; height: auto; }

.picker { width: auto; max-width: 200px; padding: 6px 10px; color: var(--accent); font-weight: 700; }
.board { display: flex; flex-direction: column; gap: 6px; overflow-x: auto; }
.brow { display: flex; gap: 6px; }
.bt { width: 200px; flex: none; background: #1a2a5c; border-radius: 8px; padding: 8px 10px; font-weight: 600; font-size: 14px; display: flex; align-items: center; }
.bc { flex: 1; min-width: 64px; min-height: 52px; background: #22397a; color: var(--accent); border: none; border-radius: 8px; font: 800 20px var(--font); cursor: pointer; position: relative; }
.bc:hover { background: #2c4794; }
.bc.played { background: rgba(34,57,122,.25); color: #4b5a85; }
.bm { position: absolute; left: 4px; bottom: 3px; font: 600 10px var(--font); color: #d8b4fe; }

.qpanel .pts { color: var(--accent); font-weight: 800; }
.ans { background: rgba(34,197,94,.14); border: 1px solid rgba(34,197,94,.35); padding: 8px 12px; border-radius: 10px; }
.state { display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--bg2); border-radius: 12px; }
.stline { font-size: 18px; font-weight: 700; }
.stline.open { color: var(--green); }
.stline.buzz { color: var(--accent); }
.stline.buzz.slow { color: #ff9a6b; animation: pulse 1.2s infinite; border-radius: 8px; }
.stline.ok { color: var(--green); }
.stline.grab { color: #d8b4fe; }
.grabbed { background: rgba(168,85,247,.14); border: 1px solid rgba(168,85,247,.35); padding: 8px 12px; border-radius: 10px; }
.brz { display: flex; gap: 10px; align-items: center; padding: 6px 10px; background: var(--bg2); border-radius: 8px; }

.pl { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.pl.ans { border-color: var(--accent); background: rgba(255,197,49,.08); }
.pl.blk { opacity: .7; }
.pscore { font: 800 21px var(--font); font-variant-numeric: tabular-nums; }
.num { width: 76px; padding: 5px 8px; font-size: 13px; }
.log { max-height: 300px; overflow-y: auto; gap: 4px; }
.undone { text-decoration: line-through; opacity: .5; }

.ftable { width: 100%; border-collapse: collapse; font-size: 14px; }
.ftable th, .ftable td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); }
.ftable th { color: var(--muted); font-weight: 600; }
</style>
