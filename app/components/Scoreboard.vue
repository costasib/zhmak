<script setup lang="ts">
import type { PlayerView } from '~~/shared/types'

const props = defineProps<{ players: PlayerView[]; highlight?: string | null; big?: boolean; chooser?: string | null }>()
const sorted = computed(() => [...props.players].sort((a, b) => b.score - a.score || a.nick.localeCompare(b.nick)))
</script>

<template>
  <TransitionGroup tag="div" name="sb" class="sb" :class="{ big }">
    <div v-for="p in sorted" :key="p.id" class="sbrow" :class="{ hl: p.id === highlight, off: !p.online }">
      <span class="nick">{{ p.nick }}<span v-if="p.id === chooser" class="ch" title="Выбирает вопрос">★</span></span>
      <span class="score" :class="{ neg: p.score < 0 }">{{ plainScore(p.score) }}</span>
    </div>
  </TransitionGroup>
</template>

<style scoped>
.sb { display: flex; flex-direction: column; gap: 6px; }
.sbrow { display: flex; justify-content: space-between; gap: 12px; align-items: center; padding: 8px 12px; background: var(--card); border: 1px solid var(--line); border-radius: 10px; transition: background .2s; }
.sbrow.hl { background: rgba(255,197,49,.18); border-color: var(--accent); }
.sbrow.off { opacity: .5; }
.nick { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.score { font-family: var(--font); font-weight: 800; font-variant-numeric: tabular-nums; }
.ch { color: var(--accent); margin-left: 6px; }
.big .sbrow { padding: .5vw 1vw; border-radius: .8vw; }
.big .nick { font-size: clamp(18px, 1.7vw, 40px); }
.big .score { font-size: clamp(20px, 2vw, 46px); }
.sb-move { transition: transform .4s; }
</style>
