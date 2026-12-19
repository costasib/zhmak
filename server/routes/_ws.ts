function peerIp(peer: any): string {
  if (trustProxy()) {
    const h = (peer.request as Request | undefined)?.headers
    const xff = h?.get('x-forwarded-for')?.split(',')[0]?.trim()
    if (xff) return xff
  }
  return peer.remoteAddress || 'unknown'
}

export default defineWebSocketHandler({
  open(peer) {
    onOpen(peer as any)
  },
  message(peer, message) {
    onMessage(peer as any, peerIp(peer), message.text())
  },
  close(peer) {
    onClose(peer as any)
  },
  error(peer) {
    onClose(peer as any)
  },
})
