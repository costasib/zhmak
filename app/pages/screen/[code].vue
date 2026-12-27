<script setup lang="ts">
import QRCode from 'qrcode'
import { isVideoUrl } from '~~/shared/types'

const route = useRoute()
const router = useRouter()
const code = String(route.params.code).toUpperCase()
// после первого подключения переподключаемся по id сессии — ТВ не отвалится, если ведущий сменит код
let sessionId: string | undefined
const sock = useGameSocket(() => ({ role: 'screen', code, sessionId }))
const s = sock.state
watch(s, (v) => {
  if (!v) return
  sessionId = v.sessionId
  if (v.code !== route.params.code) router.replace(`/screen/${v.code}`)
})
const qr = ref('')
const joinUrl = computed(() => `${location.origin}/j/${s.value?.code ?? code}`)

onMounted(() => sock.start())
watch(joinUrl, async (u) => { qr.value = await QRCode.toString(u, { type: 'svg', margin: 1, color: { dark: '#0b0f1a', light: '#ffffff' } }) }, { immediate: true })

const nick = (id: string | null | undefined) => s.value?.players.find(p => p.id === id)?.nick ?? '—'
const q = computed(() => s.value?.q)
const f = computed(() => s.value?.final)
const round = computed(() => s.value?.rounds[s.value.roundIdx])
const mod = computed(() => q.value?.kind ?? null)

const results = computed(() => {
  const ps = [...(s.value?.players ?? [])].sort((a, b) => b.score - a.score)
  const top = ps[0]?.score
  return { ps, winners: ps.filter(p => p.score === top) }
})

const highlight = computed(() => q.value?.answering ?? q.value?.chooser ?? null)

// Дорожки текущего вопроса (обычного или финального): у вопроса и у ответа по одной, видео важнее звука
const tracks = computed(() => {
  const v = s.value
  const src = v?.phase === 'question' ? q.value : v?.phase === 'final' ? f.value?.question : null
  if (!src) return { qid: null, q: null, a: null }
  return {
    qid: v!.phase === 'final' ? `final-${f.value!.themeIdx}` : q.value!.id,
    q: src.video || src.audio,
    a: src.answerVideo || src.answerAudio, // приходит только после раскрытия
  }
})
// Сама играет дорожка ответа (если она есть), иначе вопроса; ведущий может переключить с пульта
const picked = ref<'q' | 'a' | null>(null)
watch(() => `${tracks.value.qid}|${tracks.value.q}|${tracks.value.a}`, () => { picked.value = null })
watch(() => s.value && (s.value.media?.seq ?? 0), (seq, old) => {
  const m = s.value?.media
  if (m && old != null && m.cmd !== 'pause') picked.value = m.track // old == null — экран только подключился
})
const playing = computed(() => {
  const t = tracks.value
  const track = picked.value && t[picked.value] ? picked.value : t.a ? 'a' : 'q'
  const url = t[track]
  return { id: t.qid && `${t.qid}|${track}`, track, url, video: isVideoUrl(url) }
})

function toggleFs() {
  if (document.fullscreenElement) document.exitFullscreen()
  else document.documentElement.requestFullscreen().catch(() => {})
}
</script>

<template>
  <div class="tv" @dblclick="toggleFs">
    <div v-if="sock.fatal.value" class="center-msg">{{ sock.fatal.value }}</div>
    <template v-else-if="s">
      <ScreenMedia :id="playing.id" :url="playing.video ? null : playing.url" :label="playing.track === 'a' ? 'звук ответа' : 'звук'" :media="s.media" />
      <div v-if="!sock.connected.value" class="banner">Связь потеряна, переподключаемся…</div>
      <div v-else-if="s.hostOffline" class="banner">Ведущий переподключается…</div>

      <header class="head">
        <span class="logo">ЖМАК</span>
        <span class="gtitle">{{ s.title }}</span>
        <span class="spacer" />
        <span v-if="s.phase === 'board' || s.phase === 'question'" class="meta">{{ round?.title }} · вопрос {{ s.questionNo }} из {{ s.totalQuestions }}</span>
        <span class="meta">код <b class="code">{{ s.code }}</b></span>
      </header>

      <!-- ЛОББИ -->
      <main v-if="s.phase === 'lobby'" class="lobby">
        <div class="join">
          <div class="qr" v-html="qr" />
          <div class="col" style="gap:1vw">
            <div class="muted big-t">Заходите с телефона</div>
            <div class="url">{{ joinUrl.replace(/^https?:\/\//, '') }}</div>
            <div class="muted big-t">или код</div>
            <div class="bigcode">{{ s.code }}</div>
          </div>
        </div>
        <div class="lobby-players">
          <div v-for="p in s.players" :key="p.id" class="chip pop" :class="{ off: !p.online }">{{ p.nick }}</div>
          <div v-if="!s.players.length" class="muted big-t">Ждём игроков…</div>
        </div>
      </main>

      <!-- ИТОГИ -->
      <main v-else-if="s.phase === 'results'" class="results">
        <div class="trophy">🏆</div>
        <div class="winner">
          {{ results.winners.length > 1 ? 'Делят первое место:' : 'Победитель' }}
          <b>{{ results.winners.map(w => w.nick).join(', ') }}</b>
        </div>
        <div class="final-table">
          <div v-for="(p, i) in results.ps" :key="p.id" class="frow">
            <span class="place">{{ places(results.ps)[i] }}</span>
            <span class="grow">{{ p.nick }}</span>
            <span class="score" :class="{ neg: p.score < 0 }">{{ plainScore(p.score) }}</span>
          </div>
        </div>
      </main>

      <main v-else class="game">
        <section class="stage">
          <!-- ТАБЛИЦА -->
          <template v-if="s.phase === 'board'">
            <div class="board" :style="{ gridTemplateColumns: `minmax(0, 1.6fr) repeat(${Math.max(...s.board.map(t => t.cells.length), 1)}, minmax(0, 1fr))` }">
              <template v-for="(t, ti) in s.board" :key="ti">
                <div class="theme-cell">{{ t.title }}</div>
                <div v-for="c in t.cells" :key="c.id" class="cell" :class="{ played: c.played }">{{ c.played ? '' : c.points }}</div>
                <div v-for="n in Math.max(...s.board.map(x => x.cells.length)) - t.cells.length" :key="`e${n}`" class="cell played" />
              </template>
            </div>
            <div v-if="s.lastCorrect" class="chooser">Выбирает: <b>{{ nick(s.lastCorrect) }}</b></div>
          </template>

          <!-- ВОПРОС -->
          <template v-else-if="s.phase === 'question' && q">
            <div class="qmeta">
              <span>{{ q.themeTitle }}</span>
              <span class="pts">{{ q.value }}</span>
              <span v-if="mod" class="badge mod tvbadge">{{ mod.label }}</span>
            </div>
            <div v-if="mod?.help" class="modhelp">{{ mod.help }}</div>
            <div v-if="q.grabber && mod" class="grabbed pop">
              ⚡ <b>{{ nick(q.grabber) }}</b> {{ q.instant ? 'играет модификатор' : 'забирает модификатор' }}<span v-if="q.bonus" :class="q.bonus < 0 ? 'neg' : 'pos'"> {{ fmtScore(q.bonus) }}</span>
            </div>
            <div v-if="q.step === 'grab'" :key="`grab-${q.id}`" class="qbox modbox pop">
              <div class="modicon">⚡</div>
              <div class="modword">МОДИФИКАТОР</div>
            </div>
            <div v-else-if="q.title || q.body || q.image || q.audio || q.video || q.hint || q.answer || q.answerImage || q.answerAudio || q.answerVideo" :key="q.id" class="qbox pop" :class="{ withvid: playing.video }">
              <QuestionContent :title="q.title" :body="q.body" :image="q.answerImage ? null : q.image" size="tv" />
              <ScreenMedia v-if="playing.video" :id="playing.id" :url="playing.url" video :media="s.media" />
              <div v-if="q.audio && !q.title && !q.body && !q.image && !playing.video" class="listen">🔊 Слушаем…</div>
              <div v-if="q.hint" class="hint pop">💡 {{ q.hint }}</div>
              <div v-if="q.answer || q.answerImage || q.answerAudio || q.answerVideo" class="answer pop">
                <AnswerContent :answer="q.answer" :image="q.answerImage" :audio="q.answerAudio" :video="q.answerVideo" size="tv" />
              </div>
            </div>
            <div class="status">
              <div v-if="q.step === 'grab'" class="st grab">{{ q.instant ? 'Ведущий назначает игрока…' : 'Жмите, чтобы забрать!' }}</div>
              <div v-else-if="q.step === 'open'" class="st open">Жмите!</div>
              <div v-else-if="q.step === 'answering'" class="st buzz pop">🔔 {{ nick(q.answering) }}<span v-if="q.bet" class="small-st"> · ставка {{ q.bet }}</span></div>
              <div v-else-if="q.step === 'passing'" class="st buzz pop">🔔 {{ nick(q.chooser) }} передаёт вопрос…</div>
              <div v-else-if="q.step === 'betting'" class="st buzz pop">🔔 {{ nick(q.answering) }} делает ставку…</div>
              <div v-else-if="q.step === 'swapping'" class="st buzz pop">✓ {{ nick(q.correct) }} выбирает, с кем поменяться баллами…</div>
              <div v-else-if="q.step === 'revealed' && q.correct" class="st ok pop">✓ {{ nick(q.correct) }}</div>
            </div>
          </template>

          <!-- ФИНАЛ -->
          <template v-else-if="s.phase === 'final' && f">
            <div class="qmeta"><span>{{ round?.title || 'Финал' }}</span></div>
            <div v-if="f.step === 'themes'" class="final-themes">
              <div v-for="(t, ti) in f.themes" :key="ti" class="ftheme">{{ t.title }}</div>
            </div>
            <template v-else>
              <div class="qmeta"><span class="pts">{{ f.themes[f.themeIdx!]?.title }}</span></div>
              <div v-if="f.step === 'betting'" class="st open">Делаем ставки: {{ f.betsIn.length }} из {{ f.participants.length }}</div>
              <div v-else class="qbox pop" :class="{ withvid: playing.video }">
                <QuestionContent v-if="f.question" :title="f.question.title" :body="f.question.body" :image="f.question.answerImage ? null : f.question.image" size="tv" />
                <ScreenMedia v-if="playing.video" :id="playing.id" :url="playing.url" video :media="s.media" />
                <div v-if="f.question?.answer || f.question?.answerImage || f.question?.answerAudio || f.question?.answerVideo" class="answer pop">
                  <AnswerContent :answer="f.question.answer" :image="f.question.answerImage" :audio="f.question.answerAudio" :video="f.question.answerVideo" size="tv" />
                </div>
              </div>
              <div v-if="f.step === 'question'" class="st open">Пишем ответы: {{ f.answersIn.length }} из {{ f.participants.length }}</div>
              <div v-if="f.step === 'judging'" class="st">Ведущий проверяет ответы…</div>
              <div v-if="f.revealed.length" class="freveal">
                <div v-for="pid in f.revealed" :key="pid" class="frv pop" :class="f.verdicts[pid] ? 'ok' : 'bad'">
                  <b>{{ nick(pid) }}</b>
                  <span class="grow">«{{ f.answers[pid] || '—' }}»</span>
                  <span>{{ f.verdicts[pid] ? '+' : '−' }}{{ f.bets[pid] ?? 0 }}</span>
                </div>
              </div>
            </template>
          </template>
        </section>

        <aside class="side">
          <Scoreboard :players="s.players" :highlight="highlight" :chooser="s.phase === 'board' ? s.lastCorrect : null" big />
        </aside>
      </main>
    </template>
    <div v-else class="center-msg">Подключаемся…</div>
  </div>
</template>

<style scoped>
.tv { min-height: 100dvh; height: 100dvh; display: flex; flex-direction: column; background: radial-gradient(1400px 700px at 50% -20%, #18244a 0%, #070a12 65%); overflow: hidden; user-select: none; }
.center-msg { margin: auto; font-size: 3vw; color: var(--muted); }
.head { display: flex; align-items: center; gap: 1.5vw; padding: 1.2vw 2vw; font-size: clamp(16px, 1.4vw, 32px); }
.head .logo { font-size: clamp(22px, 2vw, 44px); }
.gtitle { font-weight: 700; }
.meta { color: var(--muted); }
.code { color: var(--accent); font-family: var(--display); letter-spacing: .12em; }
.spacer { flex: 1; }
.big-t { font-size: clamp(20px, 2vw, 44px); }

.lobby { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3vw; padding: 2vw; }
.join { display: flex; gap: 4vw; align-items: center; }
.qr { width: min(26vw, 46vh); background: #fff; padding: 1vw; border-radius: 1.2vw; }
.qr :deep(svg) { display: block; width: 100%; height: auto; }
.url { font-size: clamp(22px, 2.4vw, 56px); font-weight: 700; }
.bigcode { font: 800 clamp(48px, 7vw, 160px) var(--display); color: var(--accent); letter-spacing: .15em; line-height: 1; }
.lobby-players { display: flex; flex-wrap: wrap; gap: 1vw; justify-content: center; max-width: 85vw; }
.chip { background: var(--card); border: 1px solid var(--line); padding: .7vw 1.6vw; border-radius: 99px; font-size: clamp(18px, 1.8vw, 40px); font-weight: 700; }
.chip.off { opacity: .45; }

.game { flex: 1; display: grid; grid-template-columns: 1fr minmax(220px, 22vw); gap: 1.5vw; padding: 0 2vw 2vw; min-height: 0; }
.stage { display: flex; flex-direction: column; gap: 1.2vw; min-height: 0; min-width: 0; }
.side { overflow: hidden; }

.board { display: grid; gap: .6vw; flex: 1; grid-auto-rows: 1fr; min-height: 0; }
.theme-cell { background: #1a2a5c; border-radius: .8vw; display: flex; align-items: center; padding: 0 1.2vw; font-weight: 700; font-size: clamp(16px, 1.6vw, 38px); line-height: 1.15; overflow: hidden; }
.cell { background: #22397a; border-radius: .8vw; display: grid; place-items: center; font: 800 clamp(22px, 3vw, 68px) var(--font); color: var(--accent); }
.cell.played { background: rgba(34,57,122,.25); }
.chooser { font-size: clamp(18px, 1.8vw, 40px); text-align: center; color: var(--muted); }
.chooser b { color: var(--accent); }

.qmeta { display: flex; gap: 1.5vw; align-items: center; justify-content: center; font-size: clamp(18px, 1.8vw, 42px); color: var(--muted); font-weight: 600; }
.pts { color: var(--accent); font-family: var(--font); font-weight: 800; }
.tvbadge { font-size: clamp(14px, 1.3vw, 30px); padding: .3vw 1vw; }
.modhelp { text-align: center; color: var(--muted); font-size: clamp(14px, 1.3vw, 30px); margin-top: -.4vw; }
.qbox { flex: 1; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 1.5vw; background: rgba(255,255,255,.03); border: 1px solid var(--line); border-radius: 1.5vw; padding: 2vw; min-height: 0; overflow: hidden; }
/* с видео картинки ужимаем, чтобы на экран поместилось всё */
.withvid { gap: 1vw; padding: 1.2vw; }
.withvid :deep(.qi), .withvid :deep(.ai) { max-height: 18vh; }
.withvid :deep(.qc), .withvid .answer, .withvid .hint { flex: none; }
.listen { font-size: clamp(28px, 3.4vw, 64px); color: var(--muted); }
.answer { background: var(--green); color: #03210d; font-size: clamp(24px, 2.8vw, 64px); padding: .8vw 2vw; border-radius: 1vw; text-align: center; }
.hint { background: rgba(250,204,21,.15); border: 1px solid rgba(250,204,21,.4); color: #fde68a; font-size: clamp(20px, 2vw, 46px); padding: .6vw 1.6vw; border-radius: 1vw; }
.status { min-height: 6vw; display: flex; justify-content: center; align-items: center; }
.st { font-size: clamp(22px, 2.6vw, 60px); font-weight: 800; color: var(--muted); text-align: center; }
.st.open { color: var(--green); }
.st.buzz { color: var(--accent-ink); background: var(--accent); padding: .6vw 2.4vw; border-radius: 1.2vw; animation: pop .35s, pulse 1.4s infinite; }
.st.ok { color: var(--green); }
.small-st { font-size: .6em; }
.st.grab { color: #d8b4fe; }
.modbox { background: radial-gradient(circle at 50% 45%, rgba(168,85,247,.35), rgba(168,85,247,.06) 70%); border-color: rgba(168,85,247,.5); gap: .5vw; }
.modicon { font-size: clamp(60px, 10vw, 220px); line-height: 1; animation: pulse 1.4s infinite; border-radius: 50%; }
.modword { font: 800 clamp(36px, 6vw, 140px) var(--display); color: #e9d5ff; letter-spacing: .08em; text-shadow: 0 0 40px rgba(168,85,247,.6); }
.grabbed { text-align: center; font-size: clamp(18px, 1.8vw, 42px); color: #e9d5ff; }

.final-themes { flex: 1; display: flex; flex-direction: column; gap: 1vw; justify-content: center; align-items: center; }
.ftheme { font-size: clamp(24px, 3vw, 70px); font-weight: 800; background: #1a2a5c; padding: 1vw 3vw; border-radius: 1vw; }
.freveal { display: flex; flex-direction: column; gap: .5vw; }
.frv { display: flex; gap: 2vw; font-size: clamp(18px, 1.8vw, 40px); padding: .6vw 1.2vw; border-radius: .8vw; }
.frv.ok { background: rgba(34,197,94,.18); }
.frv.bad { background: rgba(239,68,68,.18); }

.results { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1.5vw; }
.trophy { font-size: 8vw; line-height: 1; }
.winner { font-size: clamp(26px, 3vw, 72px); text-align: center; }
.winner b { color: var(--accent); display: block; font-family: var(--display); }
.final-table { width: min(60vw, 900px); display: flex; flex-direction: column; gap: .5vw; }
.frow { display: flex; gap: 2vw; font-size: clamp(18px, 2vw, 46px); background: var(--card); padding: .6vw 1.5vw; border-radius: .8vw; }
.place { color: var(--muted); width: 2em; }
.score { font-family: var(--font); font-weight: 800; font-variant-numeric: tabular-nums; }
</style>
