<script setup lang="ts">
// Пульт звука: звук играет на экране (ТВ), ведущий им управляет
const props = defineProps<{ question: string | null; answer: string | null }>()
const emit = defineEmits<{ cmd: [p: { cmd: 'play' | 'pause' | 'restart'; track: 'q' | 'a' }] }>()
const last = ref<'q' | 'a'>('q')
function send(cmd: 'play' | 'pause' | 'restart', track: 'q' | 'a' = last.value) {
  last.value = track
  emit('cmd', { cmd, track })
}
</script>

<template>
  <div v-if="props.question || props.answer" class="row ha">
    <span class="small muted">🔊 Звук на экране:</span>
    <button v-if="props.question" class="btn sm" @click="send('play', 'q')">▶ Вопрос</button>
    <button v-if="props.answer" class="btn sm" @click="send('play', 'a')">▶ Ответ</button>
    <button class="btn sm" @click="send('pause')">⏸ Пауза</button>
    <button class="btn sm" @click="send('restart')">⟲ Сначала</button>
  </div>
</template>

<style scoped>
.ha { gap: 6px; }
</style>
