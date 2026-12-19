<script setup lang="ts">
const code = ref('')
const router = useRouter()
function go() {
  const c = code.value.trim().toUpperCase()
  if (c.length >= 4) router.push(`/j/${c}`)
}
</script>

<template>
  <div class="home">
    <div class="box">
      <div class="logo big">ЖМАК</div>
      <p class="muted">Кнопка, табло и пульт для вашей «своей игры»</p>
      <form class="col" @submit.prevent="go">
        <input v-model="code" class="input code" placeholder="КОД ИГРЫ" maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false">
        <button class="btn primary lg" :disabled="code.trim().length < 4">Войти в игру</button>
      </form>
      <div class="row" style="justify-content:center;margin-top:28px">
        <NuxtLink to="/admin" class="muted small">Я ведущий →</NuxtLink>
      </div>
    </div>
  </div>
</template>

<style scoped>
.home { min-height: 100dvh; display: grid; place-items: center; padding: 16px; background: radial-gradient(1200px 600px at 50% -10%, #1d2a52 0%, var(--bg) 60%); }
.box { width: 100%; max-width: 380px; text-align: center; }
.big { font-size: 64px; line-height: 1; margin-bottom: 8px; }
.code { text-align: center; font: 700 28px var(--display); letter-spacing: .2em; text-transform: uppercase; padding: 16px; }
</style>
