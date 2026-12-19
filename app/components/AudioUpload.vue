<script setup lang="ts">
const model = defineModel<string>({ default: '' })
const props = defineProps<{ placeholder?: string }>()
const busy = ref(false)
const err = ref('')
const over = ref(false)
const input = ref<HTMLInputElement>()
const MAX = 20 * 1024 * 1024

async function upload(file: File | undefined | null) {
  if (!file) return
  err.value = ''
  // тип у некоторых файлов браузер не определяет — тогда смотрим на расширение, а формат всё равно проверит сервер
  if (file.type ? !file.type.startsWith('audio/') : !/\.(mp3|m4a|aac|ogg|oga|opus|wav|flac)$/i.test(file.name)) {
    err.value = 'Нужен звуковой файл: MP3, M4A, OGG, WAV или FLAC'
    return
  }
  if (file.size > MAX) { err.value = 'Звук больше 20 МБ'; return }
  busy.value = true
  try {
    const fd = new FormData()
    fd.append('file', file, file.name)
    const r = await $fetch<{ url: string; kind: string }>('/api/upload', { method: 'POST', body: fd })
    if (r.kind !== 'audio') throw new Error('Это не звуковой файл')
    model.value = r.url
  }
  catch (e) { err.value = apiError(e) }
  finally { busy.value = false }
}

function onDrop(e: DragEvent) {
  over.value = false
  upload(e.dataTransfer?.files?.[0])
}
</script>

<template>
  <div
    class="drop" :class="{ over }"
    @dragover.prevent="over = true" @dragleave="over = false" @drop.prevent="onDrop"
  >
    <template v-if="model">
      <audio :src="model" controls preload="none" />
      <div class="row">
        <button type="button" class="btn sm" @click="input?.click()">Заменить</button>
        <button type="button" class="btn sm danger" @click="model = ''">Убрать</button>
      </div>
    </template>
    <div v-else class="muted small center" style="cursor:pointer" @click="input?.click()">
      {{ busy ? 'Загружаю…' : (props.placeholder || '🔊 Звук: перетащите сюда или нажмите (MP3, M4A, OGG, WAV — до 20 МБ)') }}
    </div>
    <div v-if="err" class="badge red">{{ err }}</div>
    <input ref="input" type="file" accept="audio/*,.mp3,.m4a,.ogg,.wav,.flac" hidden @change="upload(($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''">
  </div>
</template>

<style scoped>
.drop { border: 1.5px dashed var(--line); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; align-items: center; }
.drop.over { border-color: var(--accent); background: rgba(255,197,49,.06); }
audio { width: 100%; max-width: 420px; }
</style>
