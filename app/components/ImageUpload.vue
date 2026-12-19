<script setup lang="ts">
const model = defineModel<string>({ default: '' })
const props = defineProps<{ placeholder?: string }>()
const busy = ref(false)
const err = ref('')
const over = ref(false)
const input = ref<HTMLInputElement>()

async function shrink(file: File): Promise<Blob> {
  if (file.type === 'image/gif') return file
  const bmp = await createImageBitmap(file)
  const max = 1920
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height))
  if (k === 1 && file.size < 900_000) return file
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * k)
  c.height = Math.round(bmp.height * k)
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
  return await new Promise<Blob>((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('resize')), 'image/webp', 0.86))
}

async function upload(file: File | undefined | null) {
  if (!file) return
  err.value = ''
  if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { err.value = 'Только JPG, PNG, WEBP, GIF'; return }
  busy.value = true
  try {
    const blob = await shrink(file)
    if (blob.size > 5 * 1024 * 1024) throw new Error('Картинка больше 5 МБ')
    const fd = new FormData()
    fd.append('file', blob, file.name)
    const r = await $fetch<{ url: string }>('/api/upload', { method: 'POST', body: fd })
    model.value = r.url
  }
  catch (e) { err.value = apiError(e) }
  finally { busy.value = false }
}

function onDrop(e: DragEvent) {
  over.value = false
  upload(e.dataTransfer?.files?.[0])
}

defineExpose({ upload })
</script>

<template>
  <div
    class="drop" :class="{ over }"
    @dragover.prevent="over = true" @dragleave="over = false" @drop.prevent="onDrop"
  >
    <template v-if="model">
      <img :src="model" alt="">
      <div class="row">
        <button type="button" class="btn sm" @click="input?.click()">Заменить</button>
        <button type="button" class="btn sm danger" @click="model = ''">Убрать</button>
      </div>
    </template>
    <div v-else class="muted small center" style="cursor:pointer" @click="input?.click()">
      {{ busy ? 'Загружаю…' : (props.placeholder || 'Картинка: перетащите сюда, вставьте Ctrl+V в описание или нажмите') }}
    </div>
    <div v-if="err" class="badge red">{{ err }}</div>
    <input ref="input" type="file" accept="image/*" hidden @change="upload(($event.target as HTMLInputElement).files?.[0]); ($event.target as HTMLInputElement).value = ''">
  </div>
</template>

<style scoped>
.drop { border: 1.5px dashed var(--line); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 8px; align-items: center; }
.drop.over { border-color: var(--accent); background: rgba(255,197,49,.06); }
img { max-height: 180px; max-width: 100%; border-radius: 8px; }
</style>
