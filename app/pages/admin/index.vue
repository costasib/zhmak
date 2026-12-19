<script setup lang="ts">
import type { GameMeta, Game } from '~~/shared/types'

const me = ref<{ email: string } | null>(null)
const games = ref<GameMeta[]>([])
const sessions = ref<{ id: string; code: string; title: string; createdAt: number }[]>([])
const err = ref('')
const showArchived = ref(false)
const fileInput = ref<HTMLInputElement>()

const STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: 'Черновик', cls: 'yellow' },
  published: { label: 'Опубликована', cls: 'green' },
  archived: { label: 'В архиве', cls: '' },
}

const visible = computed(() => games.value.filter(g => showArchived.value ? g.status === 'archived' : g.status !== 'archived'))

async function load() {
  ;[games.value, sessions.value] = await Promise.all([$fetch<GameMeta[]>('/api/games'), $fetch<any[]>('/api/sessions')])
}

onMounted(async () => {
  me.value = await requireAuth()
  if (me.value) await load()
})

async function run(fn: () => Promise<unknown>) {
  err.value = ''
  try { await fn() }
  catch (e) { err.value = apiError(e) }
}

const create = () => run(async () => {
  const { id } = await $fetch<{ id: string }>('/api/games', { method: 'POST', body: {} })
  await navigateTo(`/admin/games/${id}`)
})
const clone = (id: string) => run(async () => { await $fetch(`/api/games/${id}/clone`, { method: 'POST' }); await load() })
const setStatus = (id: string, status: string) => run(async () => { await $fetch(`/api/games/${id}`, { method: 'PUT', body: { status } }); await load() })
const remove = (g: GameMeta) => run(async () => {
  if (!confirm(`Удалить игру «${g.title}» навсегда?`)) return
  await $fetch(`/api/games/${g.id}`, { method: 'DELETE' })
  await load()
})
const launch = (id: string) => run(async () => {
  const { id: sid } = await $fetch<{ id: string }>(`/api/games/${id}/launch`, { method: 'POST' })
  await navigateTo(`/host/${sid}`)
})
const closeSession = (id: string) => run(async () => {
  if (!confirm('Завершить сессию? Игроки будут отключены.')) return
  await $fetch(`/api/sessions/${id}/close`, { method: 'POST' })
  await load()
})
const exportGame = (id: string) => run(async () => {
  const g = await $fetch<Game>(`/api/games/${id}`)
  const blob = new Blob([JSON.stringify({ format: 'zhmak/1', title: g.title, data: g.data }, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `${g.title.replace(/[^\p{L}\p{N}]+/gu, '_')}.json`
  a.click()
  URL.revokeObjectURL(a.href)
})
const importFile = (ev: Event) => run(async () => {
  const f = (ev.target as HTMLInputElement).files?.[0]
  if (!f) return
  const json = JSON.parse(await f.text())
  const { id } = await $fetch<{ id: string }>('/api/games', { method: 'POST', body: { import: json } })
  ;(ev.target as HTMLInputElement).value = ''
  await navigateTo(`/admin/games/${id}`)
})
const logout = async () => { await $fetch('/api/auth/logout', { method: 'POST' }); await navigateTo('/login') }
const fmtDate = (t: number) => new Date(t).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div v-if="me" class="wrap col" style="gap:20px">
    <div class="row">
      <NuxtLink to="/" class="logo" style="font-size:26px">ЖМАК</NuxtLink>
      <span class="spacer" />
      <span class="muted small">{{ me.email }}</span>
      <button class="btn sm ghost" @click="logout">Выйти</button>
    </div>

    <pre v-if="err" class="toast" style="white-space:pre-wrap;text-align:left" @click="err = ''">{{ err }}</pre>

    <div v-if="sessions.length" class="card col">
      <h2>Идут сейчас</h2>
      <div v-for="s in sessions" :key="s.id" class="row item">
        <div class="info">
          <b>{{ s.title }}</b>
          <div class="muted small">Код <b class="mono">{{ s.code }}</b> · запущена {{ fmtDate(s.createdAt) }}</div>
        </div>
        <NuxtLink :to="`/host/${s.id}`" class="btn primary sm">Пульт</NuxtLink>
        <a :href="`/screen/${s.code}`" target="_blank" class="btn sm">Экран ↗</a>
        <button class="btn sm danger" @click="closeSession(s.id)">Завершить</button>
      </div>
    </div>

    <div class="row">
      <h1 style="margin:0">Мои игры</h1>
      <span class="spacer" />
      <NuxtLink to="/admin/kinds" class="btn ghost sm">Виды спецвопросов</NuxtLink>
      <button class="btn ghost sm" @click="showArchived = !showArchived">{{ showArchived ? '← Активные' : 'Архив' }}</button>
      <button class="btn" @click="fileInput?.click()">Импорт JSON</button>
      <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="importFile">
      <button class="btn primary" @click="create">+ Новая игра</button>
    </div>

    <div v-if="!visible.length" class="card muted center">{{ showArchived ? 'Архив пуст' : 'Игр пока нет — создайте первую' }}</div>

    <div v-for="g in visible" :key="g.id" class="card row item">
      <div class="info">
        <div class="row" style="gap:8px">
          <NuxtLink :to="`/admin/games/${g.id}`" class="gtitle">{{ g.title }}</NuxtLink>
          <span class="badge" :class="STATUS[g.status]?.cls">{{ STATUS[g.status]?.label }}</span>
        </div>
        <div class="muted small">Изменена {{ fmtDate(g.updatedAt) }}</div>
      </div>
      <div class="row actions">
        <button v-if="g.status === 'published'" class="btn green" @click="launch(g.id)">▶ Запустить</button>
        <NuxtLink :to="`/admin/games/${g.id}`" class="btn sm">Редактировать</NuxtLink>
        <button class="btn sm" @click="clone(g.id)">Копия</button>
        <button class="btn sm" @click="exportGame(g.id)">Экспорт</button>
        <button v-if="g.status !== 'archived'" class="btn sm ghost" @click="setStatus(g.id, 'archived')">В архив</button>
        <button v-else class="btn sm ghost" @click="setStatus(g.id, 'draft')">Вернуть</button>
        <button class="btn sm ghost danger" @click="remove(g)">Удалить</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.item { gap: 8px; }
/* Название с бейджем занимает строку целиком, если рядом не помещается — кнопки переносятся ниже, а не наезжают */
.info { flex: 1 1 260px; min-width: 0; }
.gtitle { font-weight: 700; font-size: 17px; color: var(--text); overflow-wrap: anywhere; min-width: 0; }
.actions { gap: 6px; }
@media (max-width: 640px) {
  .info { flex-basis: 100%; }
  .actions { width: 100%; }
}
.mono { font-family: var(--display); letter-spacing: .1em; color: var(--accent); }
</style>
