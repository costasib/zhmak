<script setup lang="ts">
import { VIDEO_MAX_MB } from '~~/shared/types'

const model = defineModel<string>({ default: '' })
const props = defineProps<{ placeholder?: string }>()
const emit = defineEmits<{ busy: [v: boolean] }>() // пока файл грузится, поле нельзя убирать со страницы
const progress = ref<number | null>(null) // null — загрузки нет
const err = ref('')
const over = ref(false)
const input = ref<HTMLInputElement>()
let xhr: XMLHttpRequest | null = null
let cancelled = false
function cancel() { cancelled = true; xhr?.abort() }

/** Видео с iPhone (HEVC) и часть MOV/MKV браузер не играет — лучше узнать об этом до игры */
function playable(file: File): Promise<boolean> {
  return new Promise((resolve) => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(file)
    const done = (r: boolean) => {
      clearTimeout(t)
      v.onerror = v.onloadedmetadata = null
      v.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(r)
    }
    const t = setTimeout(() => done(true), 10_000) // не смогли проверить — не мешаем
    v.preload = 'metadata'
    v.onloadedmetadata = () => done(v.videoWidth > 0)
    v.onerror = () => done(false)
    v.src = url
  })
}

// XHR, а не fetch: нужен процент загрузки
function send(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const x = xhr = new XMLHttpRequest()
    x.open('POST', '/api/upload-video')
    x.setRequestHeader('Content-Type', 'application/octet-stream')
    x.responseType = 'json'
    x.upload.onprogress = (e) => { if (e.lengthComputable) progress.value = Math.round(e.loaded / e.total * 100) }
    x.onload = () => {
      if (x.status === 200 && x.response?.url) resolve(x.response.url)
      else reject(new Error(x.response?.statusMessage || (x.status === 413 ? `Видео больше ${VIDEO_MAX_MB} МБ` : 'Не удалось загрузить видео')))
    }
    x.onerror = () => reject(new Error('Нет связи с сервером'))
    x.onabort = () => reject(new Error('Загрузка отменена'))
    x.send(file)
  })
}

async function upload(file: File | undefined | null) {
  if (!file || progress.value != null) return
  err.value = ''
  if (file.size > VIDEO_MAX_MB * 1024 * 1024) { err.value = `Видео больше ${VIDEO_MAX_MB} МБ`; return }
  progress.value = 0
  cancelled = false
  emit('busy', true)
  try {
    if (!(await playable(file))) throw new Error('Браузер не может воспроизвести этот файл. Нужно видео MP4 (H.264) или WebM')
    if (cancelled) throw new Error('Загрузка отменена')
    model.value = await send(file)
  }
  catch (e) { err.value = apiError(e) }
  finally { progress.value = null; xhr = null; emit('busy', false) }
}

function onDrop(e: DragEvent) {
  over.value = false
  upload(e.dataTransfer?.files?.[0])
}
onBeforeUnmount(cancel)
</script>

<template>
  <div
    class="drop" :class="{ over }"
    @dragover.prevent="over = true" @dragleave="over = false" @drop.prevent="onDrop"
  >
    <div v-if="progress != null" class="row">
      <span class="muted small">Загружаю видео… {{ progress }}%</span>
      <button type="button" class="btn sm ghost" @click="cancel">Отмена</button>
    </div>
    <template v-else-if="model">
      <video :src="model" controls playsinline preload="metadata" />
      <div class="row">
        <button type="button" class="btn sm" @click="input?.click()">Заменить</button>
        <button type="button" class="btn sm danger" @click="model = ''">Убрать</button>
      </div>
    </template>
    <div v-else class="muted small center" style="cursor:pointer" @click="input?.click()">
      {{ props.placeholder || `🎬 Видео: перетащите сюда или нажмите (MP4, WebM — до ${VIDEO_MAX_MB} МБ)` }}
    </div>
    <div v-if="err" class="badge red">{{ err }}</div>
    <input ref="input" type="file" accept="video/*,.mp4,.webm,.mov" hidden @change="upload(($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''">
  </div>
</template>

<style scoped>
.drop { border: 1.5px dashed var(--line); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; align-items: center; }
.drop.over { border-color: var(--accent); background: rgba(255,197,49,.06); }
video { max-width: 100%; max-height: 240px; border-radius: 8px; background: #000; }
</style>
