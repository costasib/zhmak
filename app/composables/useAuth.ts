export async function requireAuth() {
  const me = await $fetch<{ id: string; email: string } | null>('/api/auth/me').catch(() => null)
  if (!me) {
    await navigateTo(`/login?next=${encodeURIComponent(useRoute().fullPath)}`)
    return null
  }
  return me
}

export function apiError(e: any): string {
  const errs = e?.data?.data?.errors
  if (Array.isArray(errs) && errs.length) return `${e.data.statusMessage}:\n• ${errs.slice(0, 15).join('\n• ')}${errs.length > 15 ? `\n…и ещё ${errs.length - 15}` : ''}`
  return e?.data?.statusMessage || e?.statusMessage || e?.message || 'Ошибка'
}
