import { marked } from 'marked'
import DOMPurify from 'dompurify'

let hooked = false
function purifier() {
  if (!hooked) {
    hooked = true
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      // Картинки — только свои загрузки (внешние выдают IP игроков)
      if (node.tagName === 'IMG') {
        const src = node.getAttribute('src') || ''
        if (!/^\/uploads\/[\w.-]+$/.test(src)) node.remove()
      }
      if (node.tagName === 'A') {
        node.setAttribute('target', '_blank')
        node.setAttribute('rel', 'noopener noreferrer nofollow')
      }
    })
  }
  return DOMPurify
}

/** Markdown → безопасный HTML: только http(s)/mailto-ссылки, без скриптов и обработчиков */
export function md(src: string | null | undefined): string {
  if (!src) return ''
  const html = marked.parse(src, { async: false, breaks: true, gfm: true }) as string
  return purifier().sanitize(html, {
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|\/(?!\/))/i,
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'svg', 'math'],
    FORBID_ATTR: ['style'],
  })
}

export function fmtScore(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0'
}

export function plainScore(n: number): string {
  return n < 0 ? `−${Math.abs(n)}` : String(n)
}

/** Места с учётом равенства очков: 100, 100, 50 → 1, 1, 3 */
export function places<T extends { score: number }>(sorted: T[]): number[] {
  return sorted.map((p, i) => (i > 0 && sorted[i - 1]!.score === p.score ? -1 : i + 1))
    .map((v, i, arr) => { let j = i; while (arr[j] === -1) j--; return arr[j]! })
}
