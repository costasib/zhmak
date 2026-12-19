<script setup lang="ts">
// Ответ: текст и/или картинка. Звук ответа играет на экране (ScreenAudio), здесь только отметка
defineProps<{
  answer?: string | null
  image?: string | null
  audio?: string | null
  size?: 'tv' | 'host' | 'phone'
}>()
</script>

<template>
  <div class="ac" :class="`sz-${size || 'host'}`">
    <div v-if="answer" class="at">Ответ: <b>{{ answer }}</b></div>
    <div v-else-if="image || audio" class="at">Ответ<span v-if="audio && !image"> — звук 🔊</span></div>
    <img v-if="image" :src="image" class="ai" alt="">
  </div>
</template>

<style scoped>
.ac { display: flex; flex-direction: column; align-items: center; gap: .4em; text-align: center; min-height: 0; }
.ai { max-width: 100%; object-fit: contain; border-radius: 10px; background: rgba(0,0,0,.15); min-height: 0; }
.sz-tv .ai { max-height: 34vh; }
.sz-host { align-items: flex-start; text-align: left; }
.sz-host .ai { max-height: 160px; }
.sz-phone .ai { max-height: 22vh; }
</style>
