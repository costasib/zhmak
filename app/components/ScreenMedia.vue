<script setup lang="ts">
import type { MediaCmd } from '~~/shared/types'

// Проигрыватель на экране (ТВ): звук (невидимый) или видео. Что играть, решает страница экрана,
// здесь — автозапуск новой дорожки и команды ведущего с пульта (media).
const props = defineProps<{
  id: string | null // вопрос и дорожка: сменились — играем с начала, даже если файл тот же
  url: string | null
  video?: boolean
  label?: string
  media: MediaCmd | null
}>()

const el = ref<HTMLMediaElement>()
const blocked = ref(false) // браузер не дал включить звук без клика по странице
const playing = ref(false)
const broken = ref(false) // файл не открылся: нет кодека на этом устройстве, файл удалён, обрыв сети

async function play() {
  const a = el.value
  if (!a || !props.url) return
  try { await a.play(); blocked.value = false }
  catch (e) { if ((e as Error)?.name === 'NotAllowedError') blocked.value = true }
}
function load() {
  const a = el.value
  if (!a) return
  blocked.value = false
  broken.value = false
  if (!props.url) { a.pause(); a.removeAttribute('src'); a.load(); return }
  a.src = props.url
  play()
}

// Команду, которая уже была при появлении проигрывателя, не повторяем
let lastSeq = props.media?.seq ?? 0
watch(() => [props.id, props.url, props.media?.seq] as const, ([id, url], [oldId, oldUrl]) => {
  const m = props.media
  const cmd = m && m.seq > lastSeq ? m.cmd : null
  lastSeq = m?.seq ?? 0 // после перезапуска сервера счёт команд начинается заново
  if (id !== oldId || url !== oldUrl) return load()
  const a = el.value
  if (!cmd || !a) return
  if (cmd === 'pause') { a.pause(); return }
  if (cmd === 'restart') a.currentTime = 0
  play()
}, { flush: 'post' })

onMounted(load)
onBeforeUnmount(() => el.value?.pause())
</script>

<template>
  <video v-if="video" v-show="!broken" ref="el" class="sv" playsinline preload="auto" @error="broken = !!url" />
  <audio v-else ref="el" preload="auto" @play="playing = true" @pause="playing = false" @ended="playing = false" />
  <div v-if="video && broken" class="sv-err">🎬 Это устройство не смогло воспроизвести видео</div>
  <button v-else-if="url && blocked" class="sa-unlock" @click.stop="play" @dblclick.stop>{{ video ? '▶ Нажмите, чтобы включить видео' : '🔊 Нажмите, чтобы включить звук' }}</button>
  <div v-else-if="url && !video && playing" class="sa-on">🔊 {{ label || 'звук' }}</div>
</template>

<style scoped>
.sv { display: block; max-width: 100%; max-height: 52vh; min-height: 0; flex: 0 1 auto; border-radius: 10px; background: #000; }
.sv-err { color: var(--muted); font-size: clamp(18px, 1.8vw, 40px); text-align: center; }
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
