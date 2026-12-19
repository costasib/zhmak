<script setup lang="ts">
import type { MediaCmd } from '~~/shared/types'

// Звук вопроса и ответа на экране (ТВ).
// Сам запускается, когда вопрос открылся или раскрыт ответ; ведущий может управлять им с пульта (media).
const props = defineProps<{
  qid: string | null
  question: string | null // звук вопроса
  answer: string | null // звук ответа (приходит только после раскрытия)
  media: MediaCmd | null
}>()

const el = ref<HTMLAudioElement>()
const blocked = ref(false) // браузер не дал включить звук без клика по странице
const playing = ref(false)
const track = ref<'q' | 'a' | null>(null)

// Какую дорожку играть сейчас сама по себе: после раскрытия — звук ответа, если он есть
const auto = computed<{ t: 'q' | 'a'; url: string } | null>(() => {
  if (props.answer) return { t: 'a', url: props.answer }
  if (props.question) return { t: 'q', url: props.question }
  return null
})
const urlOf = (t: 'q' | 'a') => (t === 'a' ? props.answer : props.question)

async function play() {
  const a = el.value
  if (!a) return
  try { await a.play(); blocked.value = false }
  catch (e) { if ((e as Error)?.name === 'NotAllowedError') blocked.value = true }
}
function load(t: 'q' | 'a' | null, url: string | null, autoplay: boolean) {
  const a = el.value
  if (!a) return
  track.value = url ? t : null
  if (!url) { a.pause(); a.removeAttribute('src'); a.load(); blocked.value = false; return }
  if (!a.src.endsWith(url)) { a.src = url; a.currentTime = 0 }
  if (autoplay) play()
}

// Новая дорожка (другой вопрос или раскрыт ответ) — запускаем с начала
watch(() => `${props.qid}|${auto.value?.t}|${auto.value?.url}`, () => load(auto.value?.t ?? null, auto.value?.url ?? null, true))

// Команды ведущего. Команду, которая уже была при подключении экрана, не повторяем
let lastSeq = props.media?.seq ?? 0
watch(() => props.media?.seq, () => {
  const m = props.media
  if (!m || m.seq <= lastSeq) return
  lastSeq = m.seq
  const a = el.value
  if (!a) return
  if (m.cmd === 'pause') { a.pause(); return }
  const url = urlOf(m.track)
  if (!url) return
  if (track.value !== m.track || !a.src.endsWith(url)) load(m.track, url, false)
  if (m.cmd === 'restart') a.currentTime = 0
  play()
})

onMounted(() => load(auto.value?.t ?? null, auto.value?.url ?? null, true))
onBeforeUnmount(() => el.value?.pause())
</script>

<template>
  <audio ref="el" preload="auto" @play="playing = true" @pause="playing = false" @ended="playing = false" />
  <button v-if="track && blocked" class="sa-unlock" @click.stop="play">🔊 Нажмите, чтобы включить звук</button>
  <div v-else-if="track && playing" class="sa-on">🔊 {{ track === 'a' ? 'звук ответа' : 'звук' }}</div>
</template>

<style scoped>
.sa-unlock {
  position: fixed; left: 50%; bottom: 3vh; transform: translateX(-50%); z-index: 50;
  background: var(--accent); color: var(--accent-ink); border: 0; border-radius: 999px;
  font: 700 clamp(16px, 1.6vw, 30px) var(--font); padding: .6em 1.2em; cursor: pointer; animation: pulse 1.6s infinite;
}
.sa-on {
  position: fixed; left: 2vw; bottom: 2vh; z-index: 50; color: var(--muted);
  font-size: clamp(13px, 1.1vw, 22px); background: rgba(0,0,0,.35); padding: .3em .8em; border-radius: 999px;
}
</style>
