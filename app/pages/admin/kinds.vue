<script setup lang="ts">
import type { CustomKind, KindRules } from '~~/shared/types'
import { FLOWS, NORMAL_RULES, MAX_KINDS, MULTIPLIER_MIN, MULTIPLIER_MAX, describeRules } from '~~/shared/types'

type Draft = Omit<CustomKind, 'id'> & { id: string | null; mechanics: boolean }

const me = ref<{ email: string } | null>(null)
const kinds = ref<CustomKind[]>([])
const draft = ref<Draft | null>(null)
const err = ref('')
const busy = ref(false)

onMounted(async () => {
  me.value = await requireAuth()
  if (me.value) await load()
})

async function load() {
  try { kinds.value = await $fetch<CustomKind[]>('/api/kinds') }
  catch (e) { err.value = apiError(e) }
}

const isNormal = (r: KindRules) => JSON.stringify({ ...NORMAL_RULES, ...r }) === JSON.stringify(NORMAL_RULES)

function startNew() {
  draft.value = { id: null, label: '', short: '', help: '', rules: { ...NORMAL_RULES }, mechanics: false }
}
function edit(k: CustomKind) {
  draft.value = { ...k, rules: { ...NORMAL_RULES, ...k.rules }, mechanics: !isNormal(k.rules) }
}

async function saveDraft() {
  const d = draft.value
  if (!d) return
  err.value = ''
  if (!d.label.trim()) { err.value = 'Укажите название'; return }
  // Без своих правил вид работает как обычный вопрос: ведущий применяет правило сам (через ручную правку счёта)
  const body = { label: d.label, short: d.short, help: d.help, rules: d.mechanics ? d.rules : NORMAL_RULES }
  busy.value = true
  try {
    if (d.id) await $fetch(`/api/kinds/${d.id}`, { method: 'PUT', body })
    else await $fetch('/api/kinds', { method: 'POST', body })
    draft.value = null
    await load()
  }
  catch (e) { err.value = apiError(e) }
  finally { busy.value = false }
}

async function remove(k: CustomKind) {
  if (!confirm(`Удалить вид «${k.label}»? Игры, где он уже стоит, сохранят его копию и продолжат работать.`)) return
  try { await $fetch(`/api/kinds/${k.id}`, { method: 'DELETE' }); await load() }
  catch (e) { err.value = apiError(e) }
}
</script>

<template>
  <div v-if="me" class="wrap col" style="gap:16px">
    <div class="row">
      <NuxtLink to="/admin" class="btn ghost sm">← Игры</NuxtLink>
      <h1 style="margin:0">Мои виды спецвопросов</h1>
      <span class="spacer" />
      <button v-if="!draft && kinds.length < MAX_KINDS" class="btn primary" @click="startNew">+ Новый вид</button>
    </div>
    <p class="muted small" style="margin:0">
      Виды доступны во всех ваших играх: выберите вид в поле «Модификатор» у вопроса.
      По умолчанию вид сначала разыгрывается (это можно отключить у каждого вопроса): на экране «⚡ Модификатор», кто первым нажмёт — тот забирает его и отвечает,
      после этого показываются вопрос, название и описание вида. Если механику не задавать, дальше вопрос играется как обычный —
      ведущий применяет правило сам, например через ручную правку счёта.
    </p>

    <pre v-if="err" class="toast" style="white-space:pre-wrap;text-align:left" @click="err = ''">{{ err }}</pre>

    <div v-if="draft" class="card col">
      <h2 style="margin:0">{{ draft.id ? 'Изменить вид' : 'Новый вид' }}</h2>
      <div class="row" style="align-items:flex-start">
        <label class="field grow">Название (видно игрокам)
          <input v-model="draft.label" class="input" maxlength="40" placeholder="Например: Кот в мешке">
        </label>
        <label class="field" style="width:180px">Короткая метка
          <input v-model="draft.short" class="input" maxlength="16" placeholder="Кот">
        </label>
      </div>
      <label class="field">Описание правила (видно на экране и телефонах)
        <textarea v-model="draft.help" class="input" rows="2" maxlength="300" placeholder="Что происходит в этом вопросе" />
      </label>

      <label class="row check">
        <input v-model="draft.mechanics" type="checkbox">
        <span>Задать механику (игра будет считать очки по этим правилам автоматически)</span>
      </label>

      <div v-if="draft.mechanics" class="col mech">
        <label class="field">Кто отвечает
          <select v-model="draft.rules.flow" class="input">
            <option v-for="fl in FLOWS" :key="fl.value" :value="fl.value">{{ fl.label }}</option>
          </select>
        </label>
        <label class="field" style="width:220px">Множитель баллов ({{ MULTIPLIER_MIN }}–{{ MULTIPLIER_MAX }})
          <input v-model.number="draft.rules.multiplier" class="input" type="number" :min="MULTIPLIER_MIN" :max="MULTIPLIER_MAX" step="0.5">
        </label>
        <label class="row check"><input v-model="draft.rules.penalty" type="checkbox"><span>Штраф за неверный ответ (минус баллы)</span></label>
        <label class="row check"><input v-model="draft.rules.swap" type="checkbox"><span>После верного ответа можно поменяться счётом с другим игроком</span></label>
        <label class="row check"><input v-model="draft.rules.hint" type="checkbox"><span>Отвечающий может взять подсказку (1 за игру; текст подсказки задаётся у вопроса)</span></label>
        <label class="row check"><input v-model="draft.rules.approx" type="checkbox"><span>Засчитываются приблизительные ответы</span></label>
        <label class="row check"><input v-model="draft.rules.bonus" type="checkbox"><span>Забравший модификатор сразу получает или теряет баллы (сколько — задаётся у вопроса)</span></label>
        <p class="small muted" style="margin:0">
          Модификатор разыгрывается до показа вопроса: на экране «Модификатор», кто первым нажмёт — тот его забирает.
          Если отключить розыгрыш у вопроса, передачу, ставку и ± баллы сразу получает тот, кто выбрал вопрос.
          Если отвечает один игрок (передача или ставка), после неверного ответа вопрос закрывается.
        </p>
      </div>
      <p class="small muted" style="margin:0">Итого: {{ draft.mechanics ? describeRules(draft.rules) : 'как обычный вопрос' }}</p>

      <div class="row">
        <button class="btn primary" :disabled="busy" @click="saveDraft">Сохранить</button>
        <button class="btn ghost" :disabled="busy" @click="draft = null">Отмена</button>
      </div>
    </div>

    <div v-if="!kinds.length && !draft" class="card muted center">Своих видов пока нет — создайте первый</div>

    <div v-for="k in kinds" :key="k.id" class="card row item">
      <div class="grow">
        <div class="row" style="gap:8px">
          <b>{{ k.label }}</b>
          <span v-if="k.short" class="badge mod">{{ k.short }}</span>
        </div>
        <div v-if="k.help" class="small">{{ k.help }}</div>
        <div class="small muted">Механика: {{ describeRules(k.rules) }}</div>
      </div>
      <button class="btn sm" @click="edit(k)">Изменить</button>
      <button class="btn sm ghost danger" @click="remove(k)">Удалить</button>
    </div>
  </div>
</template>

<style scoped>
.item { gap: 8px; }
.check { gap: 8px; cursor: pointer; align-items: center; }
.check input { width: 18px; height: 18px; }
.mech { gap: 10px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg2); }
</style>
