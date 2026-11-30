import type { ScrumEntry } from '@/features/scrum/models/scrum'

/**
 * One entry per ticket, so a ticket logged several times in a day is only read
 * out once. The merged entry sits where the ticket first appears, with the time
 * added up and each different task name listed. Entries without a ticket are
 * left as they are.
 */
export function mergeByTicket(entries: ScrumEntry[]): ScrumEntry[] {
  const groups = new Map<string | number, ScrumEntry[]>()
  for (const entry of entries) {
    const key = entry.ticketId?.toUpperCase() || entry.id
    const group = groups.get(key)
    if (group) group.push(entry)
    else groups.set(key, [entry])
  }

  return [...groups.values()].map(group => ({
    ...group[0]!,
    name: [...new Set(group.map(entry => entry.name.trim()).filter(Boolean))].join(', '),
    endTime: group[group.length - 1]!.endTime,
    durationMins: group.reduce((sum, entry) => sum + entry.durationMins, 0)
  }))
}
