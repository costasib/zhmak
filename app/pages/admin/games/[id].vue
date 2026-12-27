<script setup lang="ts">
import type { Game, Question, Theme, Round, CustomKind } from '~~/shared/types'
import {
  MODIFIERS, MAX_ROUNDS, BONUS_MAX, DEFAULT_POINTS_STEP, emptyRound, emptyTheme, emptyQuestion, validateGame, kindInfo, describeRules,
  bonusOf, hasContent, hasAnswer, needsOwner,
} from '~~/shared/types'

const POINT_PRESETS = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]
const BONUS_PRESETS = [100, 200, 300, 500, 1000]

const route = useRoute()
const id = String(route.params.id)
const game = ref<Game | null>(null)
const library = ref<CustomKind[]>([]) // виды спецвопросов из библиотеки админа
const roundIdx = ref(0)
const openQ = ref<string | null>(null)
const saving = ref<'idle' | 'dirty' | 'saving' | 'saved' | 'error'>('idle')
const err = ref('')
const preview = ref<Record<string, boolean>>({})
let ready = false
let timer: ReturnType<typeof setTimeout> | null = null

onMounted(async () => {
  if (!(await requireAuth())) return
  try { [game.value, library.value] = await Promise.all([$fetch<Game>(`/api/games/${id}`), $fetch<CustomKind[]>('/api/kinds')]) }
  catch (e) { err.value = apiError(e); return }
  await nextTick()
  ready = true
})

watch(game, () => {
  if (!ready) return
  saving.value = 'dirty'
  if (timer) clearTimeout(timer)
  timer = setTimeout(save, 700)
}, { deep: true })

// Сохранения идут строго по очереди: более старый ответ не перезапишет новые правки
let inFlight: Promise<void> | null = null
let again = false
async function save(): Promise<void> {
  if (!game.value) return
  if (timer) { clearTimeout(timer); timer = null }
  if (inFlight) { again = true; return inFlight }
  saving.value = 'saving'
  inFlight = (async () => {
    try {
      do {
        again = false
        const g = await $fetch<Game>(`/api/games/${id}`, { method: 'PUT', body: { title: game.value!.title, data: game.value!.data } })
        if (g.status !== game.value!.status) { ready = false; game.value!.status = g.status; await nextTick(); ready = true }
      } while (again)
      saving.value = 'saved'
    }
    catch (e) { saving.value = 'error'; err.value = apiError(e) }
    finally { inFlight = null }
  })()
  return inFlight
}

onBeforeRouteLeave(async () => { if (saving.value === 'dirty' || inFlight) await save() })

// Закрытие вкладки: дописываем последние правки запросом keepalive и предупреждаем
function onUnload(e: BeforeUnloadEvent) {
  if (saving.value !== 'dirty' || !game.value) return
  fetch(`/api/games/${id}`, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: game.value.title, data: game.value.data }) })
  e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onUnload))

const round = computed<Round | undefined>(() => game.value?.data.rounds[roundIdx.value])
// Виды, удалённые из библиотеки, но уже использованные в игре, живут в её снимке
const orphanKinds = computed(() => (game.value?.data.kinds ?? []).filter(k => !library.value.some(l => l.id === k.id)))
const allKinds = computed(() => [...library.value, ...orphanKinds.value])
const problems = computed(() => game.value ? validateGame(game.value.title, { ...game.value.data, kinds: allKinds.value }) : [])

async function setStatus(status: string) {
  if (saving.value === 'dirty' || inFlight) await save()
  err.value = ''
  try {
    const g = await $fetch<Game>(`/api/games/${id}`, { method: 'PUT', body: { status } })
    ready = false
    game.value!.status = g.status
    await nextTick()
    ready = true
  }
  catch (e) { err.value = apiError(e) }
}

async function launch() {
  if (game.value?.status !== 'published') await setStatus('published')
  if (game.value?.status !== 'published') return
  try {
    const { id: sid } = await $fetch<{ id: string }>(`/api/games/${id}/launch`, { method: 'POST' })
    await navigateTo(`/host/${sid}`)
  }
  catch (e) { err.value = apiError(e) }
}

// --- раунды ---
function addRound(kind: Round['kind']) {
  const rs = game.value!.data.rounds
  if (rs.length >= MAX_ROUNDS) return
  const finalIdx = rs.findIndex(r => r.kind === 'final')
  if (kind === 'final' && finalIdx >= 0) { roundIdx.value = finalIdx; return }
  const r = emptyRound(rs.filter(r => r.kind === 'normal').length + 1, kind)
  if (kind === 'normal' && finalIdx >= 0) { rs.splice(finalIdx, 0, r); roundIdx.value = finalIdx }
  else { rs.push(r); roundIdx.value = rs.length - 1 }
}
function removeRound(i: number) {
  const rs = game.value!.data.rounds
  if (rs.length <= 1) return
  if (!confirm(`Удалить «${rs[i]!.title}» со всеми темами и вопросами?`)) return
  rs.splice(i, 1)
  roundIdx.value = Math.min(roundIdx.value, rs.length - 1)
}
/** Переставить раунд i на место j. Финал всегда остаётся последним */
function placeRound(i: number, j: number) {
  const rs = game.value!.data.rounds
  if (i === j || !rs[i] || j < 0 || j >= rs.length) return
  const hasFinal = rs[rs.length - 1]!.kind === 'final'
  if (hasFinal && (rs[i]!.kind === 'final' || j === rs.length - 1)) return
  const cur = rs[roundIdx.value]?.id
  const [r] = rs.splice(i, 1)
  rs.splice(j, 0, r!)
  roundIdx.value = Math.max(0, rs.findIndex(x => x.id === cur))
}
function moveRound(i: number, d: number) { placeRound(i, i + d) }
const isFinalIdx = (i: number) => game.value?.data.rounds[i]?.kind === 'final'
const canMoveRound = (i: number, d: number) => {
  const rs = game.value?.data.rounds ?? []
  const j = i + d
  return j >= 0 && j < rs.length && !isFinalIdx(i) && !isFinalIdx(j)
}

// drag & drop раундов (вкладки)
const dragRound = ref<number | null>(null)
const overRound = ref<number | null>(null)
function roundDragStart(e: DragEvent, i: number) {
  if (isFinalIdx(i)) { e.preventDefault(); return }
  dragRound.value = i
  e.dataTransfer?.setData('text/plain', '')
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function roundDragOver(i: number) {
  if (dragRound.value == null) return
  overRound.value = isFinalIdx(i) ? null : i
}
function roundDragEnd() { dragRound.value = null; overRound.value = null }
function roundDrop(i: number) {
  const from = dragRound.value
  roundDragEnd()
  if (from == null || isFinalIdx(i)) return
  placeRound(from, i)
}

// --- темы и вопросы ---
function addTheme() {
  const r = round.value!
  if (r.kind === 'final') r.themes.push({ id: emptyTheme().id, title: '', questions: [emptyQuestion(0)] })
  else r.themes.push(emptyTheme())
}
function removeTheme(i: number) {
  const t = round.value!.themes[i]!
  if (t.questions.some(q => q.title || q.answer) && !confirm(`Удалить тему «${t.title || 'без названия'}»?`)) return
  round.value!.themes.splice(i, 1)
}
function addQuestion(t: Theme) {
  const max = Math.max(0, ...t.questions.map(q => q.points))
  const q = emptyQuestion(round.value!.kind === 'final' ? 0 : max + DEFAULT_POINTS_STEP)
  t.questions.push(q)
  openQ.value = q.id
}
function removeQuestion(t: Theme, i: number) {
  const q = t.questions[i]!
  if ((q.title || q.answer) && !confirm('Удалить вопрос?')) return
  t.questions.splice(i, 1)
}

// --- порядок вопросов ---
// Баллы принадлежат ячейке, а не вопросу: при перестановке вопросы меняются местами, а 100/200/300… остаются на своих позициях.
// При правке баллов тема сама сортируется по возрастанию.
function sortByPoints(t: Theme) {
  if (round.value?.kind === 'normal') t.questions.sort((a, b) => a.points - b.points)
}
function reslot(t: Theme, pool: number[]) {
  const sorted = [...pool].sort((a, b) => a - b)
  t.questions.forEach((q, i) => { q.points = sorted[i] ?? q.points })
}
function moveQuestion(fromTi: number, fromQi: number, toTi: number, toQi: number) {
  const ts = round.value!.themes
  const src = ts[fromTi]
  const dst = ts[toTi]
  if (!src || !dst || !src.questions[fromQi] || (src === dst && fromQi === toQi)) return
  const final = round.value!.kind !== 'normal'
  if (final && src !== dst) return // в финале у каждой темы ровно один вопрос
  const srcPool = src.questions.map(q => q.points).sort((a, b) => a - b)
  const dstPool = dst.questions.map(q => q.points)
  const [q] = src.questions.splice(fromQi, 1)
  dst.questions.splice(Math.min(toQi, dst.questions.length), 0, q!)
  if (final) return
  if (src === dst) return reslot(src, srcPool)
  // Между темами: из исходной темы уходит последняя (самая дорогая) клетка, в целевой появляется новая следующего номинала
  srcPool.pop()
  reslot(src, srcPool)
  reslot(dst, [...dstPool, Math.max(0, ...dstPool) + DEFAULT_POINTS_STEP])
}
function setPoints(t: Theme, q: Question, p: number) {
  q.points = p
  sortByPoints(t)
}

// drag & drop: тема или вопрос
type Drag = { kind: 'theme'; ti: number } | { kind: 'q'; ti: number; qi: number }
const drag = ref<Drag | null>(null)
const over = ref<string | null>(null) // id темы/вопроса под курсором — для подсветки места
function dragStart(e: DragEvent, d: Drag) {
  drag.value = d
  // без setData Firefox не начинает перетаскивание
  e.dataTransfer?.setData('text/plain', '')
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function dragEnd() { drag.value = null; over.value = null }
function dropTheme(ti: number) {
  const d = drag.value
  dragEnd()
  if (!d || d.kind !== 'theme' || d.ti === ti) return
  const ts = round.value!.themes
  const [t] = ts.splice(d.ti, 1)
  ts.splice(ti, 0, t!)
}
function dropQ(ti: number, qi: number) {
  const d = drag.value
  if (d?.kind === 'theme') return dropTheme(ti)
  dragEnd()
  if (!d) return
  // Бросили на вопрос — встаём на его место (над ним, как показывает подсветка): при переносе вниз индекс сдвигается
  moveQuestion(d.ti, d.qi, ti, d.ti === ti && d.qi < qi ? qi - 1 : qi)
}
function moveQ(ti: number, i: number, d: number) {
  const t = round.value!.themes[ti]!
  const j = i + d
  if (j < 0 || j >= t.questions.length) return
  moveQuestion(ti, i, ti, j)
}

// --- модификатор «± баллы» ---
const isBonus = (q: Question) => !!modInfo(q.modifier)?.rules.bonus
const pureBonus = (q: Question) => round.value?.kind === 'normal' && isBonus(q) && !hasContent(q)
function onModifierChange(q: Question) {
  q.instant = modInfo(q.modifier)?.rules.flow === 'pass' // «Передай вопрос» по умолчанию сразу решает выбравший вопрос
  if (isBonus(q) && !bonusOf(q)) q.bonus = q.points // по умолчанию — номинал вопроса
}
// Знак храним отдельно: при пустой сумме (0) он иначе теряется
const bonusSigns = ref<Record<string, 1 | -1>>({})
function bonusSign(q: Question): 1 | -1 {
  const b = bonusOf(q)
  return b < 0 ? -1 : b > 0 ? 1 : (bonusSigns.value[q.id] ?? 1)
}
function setBonus(q: Question, sign: 1 | -1, amount: number) {
  const a = Math.abs(Math.round(Number(amount) || 0))
  bonusSigns.value[q.id] = sign
  q.bonus = a ? sign * Math.min(a, BONUS_MAX) : 0
}

// Вопрос с незаконченной загрузкой видео сворачиваем, но не убираем: иначе загрузка оборвётся
const uploading = ref<Record<string, number>>({})
function onUploadBusy(q: Question, on: boolean) { uploading.value[q.id] = Math.max(0, (uploading.value[q.id] ?? 0) + (on ? 1 : -1)) }

const uploaders = ref<Record<string, any>>({})
function onPaste(q: Question, e: ClipboardEvent) {
  const f = [...(e.clipboardData?.files ?? [])].find(f => f.type.startsWith('image/'))
  if (f) { e.preventDefault(); uploaders.value[q.id]?.upload(f) }
}
const modInfo = (m: string) => kindInfo(m, allKinds.value)
</script>

<template>
  <div v-if="err && !game" class="wrap"><div class="card">{{ err }} · <NuxtLink to="/admin">к списку</NuxtLink></div></div>
  <div v-else-if="game" class="wrap col" style="gap:16px">
    <div class="row">
      <NuxtLink to="/admin" class="btn ghost sm">← Игры</NuxtLink>
      <input v-model="game.title" class="input title" placeholder="Название игры" maxlength="150">
      <span class="small muted save">
        {{ { idle: '', dirty: 'Изменено…', saving: 'Сохраняю…', saved: '✓ Сохранено', error: '⚠ Ошибка сохранения' }[saving] }}
      </span>
    </div>

    <div class="row">
      <span class="badge" :class="{ draft: 'yellow', published: 'green', archived: '' }[game.status]">
        {{ { draft: 'Черновик', published: 'Опубликована', archived: 'В архиве' }[game.status] }}
      </span>
      <span v-if="problems.length" class="small muted" :title="problems.join('\n')">Проблем: {{ problems.length }} (наведите)</span>
      <span class="spacer" />
      <button v-if="game.status !== 'published'" class="btn" @click="setStatus('published')">Опубликовать</button>
      <button v-else class="btn ghost" @click="setStatus('draft')">В черновик</button>
      <button class="btn green" @click="launch">▶ Запустить игру</button>
    </div>
    <pre v-if="err" class="card errbox" @click="err = ''">{{ err }}</pre>

    <!-- Раунды -->
    <div class="row rounds">
      <div
        v-for="(r, i) in game.data.rounds" :key="r.id" class="rtab"
        :class="{ active: i === roundIdx, final: r.kind === 'final', dragging: dragRound === i, dropping: overRound === i && dragRound != null && dragRound > i, 'dropping-after': overRound === i && dragRound != null && dragRound < i }"
        :draggable="r.kind !== 'final'" :title="r.kind !== 'final' ? 'Перетащите, чтобы поменять порядок раундов' : 'Финал всегда последний'"
        @click="roundIdx = i"
        @dragstart="roundDragStart($event, i)" @dragend="roundDragEnd"
        @dragover.prevent="roundDragOver(i)" @drop.prevent="roundDrop(i)"
      >
        <span v-if="r.kind !== 'final'" class="rgrip">⠿</span>{{ r.title || `Раунд ${i + 1}` }}
      </div>
      <button v-if="game.data.rounds.length < MAX_ROUNDS" class="btn sm" @click="addRound('normal')">+ Раунд</button>
      <button v-if="game.data.rounds.length < MAX_ROUNDS && !game.data.rounds.some(r => r.kind === 'final')" class="btn sm" @click="addRound('final')">+ Финал</button>
    </div>

    <div v-if="round" class="card col">
      <div class="row">
        <input v-model="round.title" class="input" style="max-width:280px" placeholder="Название раунда" maxlength="100">
        <span v-if="round.kind === 'final'" class="badge mod">Финал: все делают ставки и пишут ответ с телефона</span>
        <span class="spacer" />
        <button class="btn sm ghost" :disabled="!canMoveRound(roundIdx, -1)" @click="moveRound(roundIdx, -1)">←</button>
        <button class="btn sm ghost" :disabled="!canMoveRound(roundIdx, 1)" @click="moveRound(roundIdx, 1)">→</button>
        <button class="btn sm ghost danger" :disabled="game.data.rounds.length <= 1" @click="removeRound(roundIdx)">Удалить раунд</button>
      </div>
      <p v-if="round.kind === 'final'" class="small muted" style="margin:0">
        В финале каждая тема — один вопрос. Если тем несколько, ведущий выберет одну в игре.
      </p>
      <p v-else class="small muted" style="margin:0">
        Вопросы можно перетаскивать мышкой (за строку или ⠿), в том числе между темами: баллы остаются на своих местах
        (при переносе в другую тему там добавляется клетка следующего номинала, а в исходной убирается последняя).
        Если поменять баллы у вопроса, тема сама отсортируется по возрастанию.
      </p>

      <div
        v-for="(t, ti) in round.themes" :key="t.id" class="theme" :class="{ dropping: over === t.id }"
        @dragover.prevent="over = t.id" @drop.stop="dropQ(ti, t.questions.length)"
      >
        <div class="row">
          <span class="handle" draggable="true" title="Перетащить тему" @dragstart="dragStart($event, { kind: 'theme', ti })" @dragend="dragEnd">⠿</span>
          <input v-model="t.title" class="input grow" :placeholder="`Тема ${ti + 1}`" maxlength="150">
          <button class="btn sm ghost danger" @click="removeTheme(ti)">✕</button>
        </div>

        <div
          v-for="(q, qi) in t.questions" :key="q.id" class="q"
          :class="{ open: openQ === q.id, dropping: over === q.id && drag?.kind === 'q', dragging: drag?.kind === 'q' && drag.ti === ti && drag.qi === qi }"
          @dragover.prevent.stop="over = q.id" @drop.stop="dropQ(ti, qi)"
        >
          <div
            class="qhead" draggable="true"
            @click="openQ = openQ === q.id ? null : q.id" @dragstart="dragStart($event, { kind: 'q', ti, qi })" @dragend="dragEnd"
          >
            <span class="handle" title="Перетащите, чтобы поменять порядок">⠿</span>
            <b v-if="round.kind === 'normal'" class="pts">{{ q.points }}</b>
            <span class="grow ellipsis">{{ q.title || q.body.slice(0, 80) || (pureBonus(q) ? 'Без вопроса — только баллы' : 'Новый вопрос') }}</span>
            <span v-if="round.kind === 'normal' && q.modifier !== 'none'" class="badge" :class="modInfo(q.modifier) ? 'mod' : 'red'">
              {{ modInfo(q.modifier)?.short ?? 'вид не найден' }}<template v-if="isBonus(q) && bonusOf(q)"> {{ fmtScore(bonusOf(q)) }}</template>
            </span>
            <span v-if="!hasAnswer(q) && !pureBonus(q)" class="badge red">нет ответа</span>
            <span v-if="q.image || q.answerImage" class="small muted">🖼</span>
            <span v-if="q.audio || q.answerAudio" class="small muted">🔊</span>
            <span v-if="q.video || q.answerVideo" class="small muted">🎬</span>
            <span v-if="uploading[q.id]" class="badge yellow">видео загружается…</span>
          </div>
          <div v-if="openQ === q.id || uploading[q.id]" v-show="openQ === q.id" class="col qbody">
            <div class="row">
              <label class="field grow">Заголовок
                <input v-model="q.title" class="input" maxlength="150" placeholder="Короткий текст вопроса">
              </label>
              <label v-if="round.kind === 'normal'" class="field" style="width:120px">Баллы
                <input v-model.number="q.points" class="input" type="number" :step="DEFAULT_POINTS_STEP" min="0" @change="sortByPoints(t)">
              </label>
            </div>
            <div v-if="round.kind === 'normal'" class="row" style="gap:6px">
              <button v-for="p in POINT_PRESETS" :key="p" class="btn sm" :class="{ primary: q.points === p }" @click="setPoints(t, q, p)">{{ p }}</button>
            </div>
            <label class="field">
              <span class="row">Описание (markdown: **жирный**, *курсив*, списки)
                <span class="spacer" />
                <button class="btn sm ghost" @click="preview[q.id] = !preview[q.id]">{{ preview[q.id] ? 'Редактировать' : 'Предпросмотр' }}</button>
              </span>
              <div v-if="preview[q.id]" class="md card" v-html="md(q.body)" />
              <textarea v-else v-model="q.body" class="input" rows="4" placeholder="Полный текст вопроса" @paste="onPaste(q, $event)" />
            </label>
            <ImageUpload :ref="(el: any) => { if (el) uploaders[q.id] = el }" v-model="q.image" />
            <VideoUpload v-model="q.video" @busy="onUploadBusy(q, $event)" placeholder="🎬 Видео к вопросу (играет на экране): перетащите сюда или нажмите — MP4, WebM до 100 МБ" />
            <div v-if="q.video && q.audio" class="small muted">У вопроса есть и видео, и звук: на экране сыграет только видео.</div>
            <AudioUpload v-if="!q.video || q.audio" v-model="q.audio" placeholder="🔊 Звук к вопросу (играет на экране): перетащите сюда или нажмите — MP3, M4A, OGG, WAV до 20 МБ" />
            <label class="field">Правильный ответ (видит только ведущий до раскрытия)
              <input v-model="q.answer" class="input" maxlength="2000" :placeholder="q.answerImage || q.answerAudio || q.answerVideo ? 'Можно оставить пустым — ответом будет картинка, звук или видео' : ''">
            </label>
            <div class="row ansmedia">
              <div class="grow"><ImageUpload v-model="q.answerImage" placeholder="🖼 Картинка к ответу: перетащите сюда или нажмите" /></div>
              <div v-if="!q.answerVideo || q.answerAudio" class="grow"><AudioUpload v-model="q.answerAudio" placeholder="🔊 Звук к ответу: перетащите сюда или нажмите" /></div>
              <div class="grow"><VideoUpload v-model="q.answerVideo" @busy="onUploadBusy(q, $event)" placeholder="🎬 Видео к ответу: перетащите сюда или нажмите" /></div>
            </div>
            <div v-if="q.answerVideo && q.answerAudio" class="small muted">У ответа есть и видео, и звук: на экране сыграет только видео.</div>
            <div v-if="round.kind === 'normal'" class="row" style="align-items:flex-start">
              <label class="field" style="width:260px">Модификатор
                <select v-model="q.modifier" class="input" @change="onModifierChange(q)">
                  <optgroup label="Встроенные">
                    <option v-for="m in MODIFIERS" :key="m.value" :value="m.value">{{ m.label }}</option>
                  </optgroup>
                  <optgroup v-if="allKinds.length" label="Мои виды">
                    <option v-for="k in allKinds" :key="k.id" :value="'k:' + k.id">{{ k.label }}{{ orphanKinds.includes(k) ? ' (удалён из библиотеки)' : '' }}</option>
                  </optgroup>
                  <option v-if="q.modifier !== 'none' && !modInfo(q.modifier)" :value="q.modifier" disabled>Вид не найден</option>
                </select>
              </label>
              <div class="small muted grow" style="margin-top:26px">
                {{ modInfo(q.modifier)?.help }}
                <div v-if="modInfo(q.modifier)?.custom">Правила: {{ describeRules(modInfo(q.modifier)!.rules) }}</div>
                <NuxtLink to="/admin/kinds">Мои виды спецвопросов →</NuxtLink>
              </div>
            </div>
            <div v-if="round.kind === 'normal' && modInfo(q.modifier)" class="col" style="gap:4px">
              <label class="row grabcheck">
                <input type="checkbox" :checked="!q.instant" @change="q.instant = !($event.target as HTMLInputElement).checked">
                <span>Показать экран «⚡ Модификатор» и ждать, кто первым нажмёт</span>
              </label>
              <div class="small muted">
                <template v-if="!q.instant">Вопрос скрыт, пока модификатор не разыграют: кто первым нажмёт — тот его и забирает.</template>
                <template v-else-if="needsOwner(modInfo(q.modifier)!.rules)">Модификатор сразу применяется к игроку, который выбрал вопрос (последний верно ответивший; ведущий может сменить его на пульте). Если такого ещё нет, игрока назначит ведущий.</template>
                <template v-else>Вопрос сразу открывается всем по правилам модификатора, отвечает первый нажавший.</template>
              </div>
            </div>
            <label v-if="round.kind === 'normal' && modInfo(q.modifier)?.rules.hint" class="field">Текст подсказки
              <input v-model="q.hint" class="input" maxlength="2000">
            </label>
            <div v-if="round.kind === 'normal' && isBonus(q)" class="col bonus">
              <div class="row" style="gap:6px">
                <span class="small muted">Забравший модификатор</span>
                <button class="btn sm" :class="{ green: bonusSign(q) > 0 }" @click="setBonus(q, 1, bonusOf(q))">+ получает</button>
                <button class="btn sm" :class="{ red: bonusSign(q) < 0 }" @click="setBonus(q, -1, bonusOf(q))">− теряет</button>
                <input
                  class="input" type="number" min="0" :step="DEFAULT_POINTS_STEP" style="width:110px"
                  :value="Math.abs(bonusOf(q)) || ''" placeholder="баллов"
                  @input="setBonus(q, bonusSign(q), Number(($event.target as HTMLInputElement).value))"
                >
                <span class="small muted">баллов</span>
              </div>
              <div class="row" style="gap:6px">
                <button v-for="p in BONUS_PRESETS" :key="p" class="btn sm" :class="{ primary: Math.abs(bonusOf(q)) === p }" @click="setBonus(q, bonusSign(q), p)">{{ p }}</button>
              </div>
              <div class="small muted">
                Итого: {{ bonusOf(q) ? `${bonusOf(q) > 0 ? 'бонус' : 'штраф'} ${fmtScore(bonusOf(q))}` : 'укажите количество баллов' }}.
                Вопрос и ответ можно не заполнять — тогда после розыгрыша клетка сразу закроется; если заполнить, вопрос затем разыгрывается для всех как обычный.
              </div>
            </div>
            <div class="row">
              <button class="btn sm ghost" :disabled="qi === 0" @click="moveQ(ti, qi, -1)">↑</button>
              <button class="btn sm ghost" :disabled="qi === t.questions.length - 1" @click="moveQ(ti, qi, 1)">↓</button>
              <span class="spacer" />
              <button class="btn sm danger" @click="removeQuestion(t, qi)">Удалить вопрос</button>
            </div>
          </div>
        </div>
        <button v-if="round.kind === 'normal'" class="btn sm ghost" style="align-self:flex-start" @click="addQuestion(t)">+ Вопрос</button>
      </div>
      <button class="btn" style="align-self:flex-start" @click="addTheme">+ Тема</button>
    </div>
  </div>
</template>

<style scoped>
.title { font: 700 20px var(--display); flex: 1; min-width: 200px; }
.save { min-width: 110px; text-align: right; }
.errbox { white-space: pre-wrap; color: #ffb4bd; border-color: #7f2a3a; cursor: pointer; margin: 0; font: 13px var(--font); }
.rounds { gap: 6px; }
.rtab { padding: 8px 14px; border-radius: 10px; background: var(--card); border: 1px solid var(--line); cursor: pointer; font-weight: 600; font-size: 14px; }
.rtab.active { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.rtab.final { border-style: dashed; }
.rtab[draggable="true"] { cursor: grab; }
.rtab.dragging { opacity: .45; }
.rtab.dropping { box-shadow: -4px 0 0 var(--accent); }
.rtab.dropping-after { box-shadow: 4px 0 0 var(--accent); }
.rgrip { opacity: .5; margin-right: 6px; }
.ansmedia { align-items: stretch; }
.ansmedia > .grow { min-width: 240px; }
.ansmedia :deep(.drop) { height: 100%; justify-content: center; }
.theme { background: var(--bg2); border: 1px solid var(--line); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.handle { cursor: grab; color: var(--muted); user-select: none; padding: 0 4px; font-size: 18px; }
.q { border: 1px solid var(--line); border-radius: 10px; background: var(--card); }
.q.open { border-color: #4a5a8a; }
.qhead { display: flex; align-items: center; gap: 10px; padding: 9px 10px; cursor: pointer; }
.qhead[draggable="true"]:active { cursor: grabbing; }
.q.dropping { border-color: var(--accent); box-shadow: 0 -3px 0 var(--accent); }
.q.dragging { opacity: .45; }
.theme.dropping { border-color: #4a5a8a; }
.grabcheck { gap: 8px; cursor: pointer; }
.grabcheck input { width: 18px; height: 18px; }
.bonus { gap: 8px; padding: 10px; border: 1px solid rgba(168,85,247,.35); border-radius: 10px; background: rgba(168,85,247,.08); }
.pts { color: var(--accent); width: 42px; font-family: var(--display); font-size: 14px; }
.ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.qbody { padding: 4px 12px 14px; }
</style>
