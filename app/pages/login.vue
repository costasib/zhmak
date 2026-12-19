<script setup lang="ts">
const mode = ref<'login' | 'register'>('login')
const email = ref('')
const password = ref('')
const err = ref('')
const busy = ref(false)
const route = useRoute()

async function submit() {
  err.value = ''
  busy.value = true
  try {
    await $fetch(`/api/auth/${mode.value}`, { method: 'POST', body: { email: email.value, password: password.value } })
    await navigateTo(String(route.query.next || '/admin'))
  }
  catch (e: any) {
    err.value = e?.data?.statusMessage || e?.statusMessage || 'Ошибка'
  }
  finally { busy.value = false }
}
</script>

<template>
  <div class="page">
    <form class="card col box" @submit.prevent="submit">
      <NuxtLink to="/" class="logo" style="font-size:28px">ЖМАК</NuxtLink>
      <h2>{{ mode === 'login' ? 'Вход для ведущего' : 'Регистрация' }}</h2>
      <label class="field">Email<input v-model="email" class="input" type="email" autocomplete="email" required></label>
      <label class="field">Пароль<input v-model="password" class="input" type="password" :autocomplete="mode === 'login' ? 'current-password' : 'new-password'" required minlength="6"></label>
      <div v-if="err" class="badge red">{{ err }}</div>
      <button class="btn primary lg" :disabled="busy">{{ mode === 'login' ? 'Войти' : 'Создать аккаунт' }}</button>
      <button type="button" class="btn ghost" @click="mode = mode === 'login' ? 'register' : 'login'">
        {{ mode === 'login' ? 'Нет аккаунта? Зарегистрироваться' : 'Уже есть аккаунт? Войти' }}
      </button>
    </form>
  </div>
</template>

<style scoped>
.page { min-height: 100dvh; display: grid; place-items: center; padding: 16px; }
.box { width: 100%; max-width: 380px; }
</style>
