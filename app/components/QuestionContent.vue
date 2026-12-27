<script setup lang="ts">
defineProps<{
  title?: string | null
  body?: string | null
  image?: string | null
  video?: string | null // на ТВ видео показывает ScreenMedia; здесь — просмотр для ведущего и отметка на телефоне
  size?: 'tv' | 'host' | 'phone'
}>()
</script>

<template>
  <div class="qc" :class="`sz-${size || 'host'}`">
    <div v-if="title" class="qt">{{ title }}</div>
    <div v-if="body" class="qb md" v-html="md(body)" />
    <img v-if="image" :src="image" class="qi" alt="">
    <video v-if="video && size === 'host'" :src="video" class="qi" controls muted playsinline preload="metadata" title="Просмотр для ведущего (без звука)" />
    <div v-else-if="video && size === 'phone'" class="qv">🎬 Видео — на экране</div>
  </div>
</template>

<style scoped>
.qc { display: flex; flex-direction: column; gap: .5em; align-items: center; text-align: center; min-height: 0; }
.qt { font-weight: 700; line-height: 1.2; }
.qb { line-height: 1.35; }
.qv { opacity: .7; font-size: 14px; }
.qi { max-width: 100%; object-fit: contain; border-radius: 10px; min-height: 0; }
.sz-tv .qt { font-size: clamp(28px, 3.6vw, 72px); }
.sz-tv .qb { font-size: clamp(22px, 2.6vw, 52px); }
.sz-tv .qi { max-height: 48vh; }
.sz-host .qt { font-size: 20px; }
.sz-host .qb { font-size: 16px; }
.sz-host .qi { max-height: 200px; }
.sz-host { align-items: flex-start; text-align: left; }
.sz-phone .qt { font-size: 18px; }
.sz-phone .qb { font-size: 15px; }
.sz-phone .qi { max-height: 22vh; }
</style>
