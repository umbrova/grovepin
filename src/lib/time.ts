// Human-readable relative age, e.g. "just now", "5 minutes ago", "2 days ago"
export function timeAgo(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (seconds < 60) return 'just now'

  const units: Array<[string, number]> = [
    ['year',   365 * 24 * 3600],
    ['month',  30 * 24 * 3600],
    ['week',   7 * 24 * 3600],
    ['day',    24 * 3600],
    ['hour',   3600],
    ['minute', 60],
  ]
  for (const [name, size] of units) {
    const n = Math.floor(seconds / size)
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`
  }
  return 'just now'
}
