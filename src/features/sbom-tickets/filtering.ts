/** The SBOM page's options: how its tickets are searched and narrowed. */
import type { SupportTicket } from '@/features/support-tickets/useSupportTickets'

export const NO_PRODUCT = 'No product'

export interface SbomFilters {
  /** None chosen means every product. */
  products: string[]
  module: string
  status: string
  priority: string
  search: string
  mineOnly: boolean
}

export const productOf = (ticket: SupportTicket) => ticket.product || NO_PRODUCT

const searchable = (ticket: SupportTicket) =>
  [ticket.key, ticket.summary, ticket.status, ticket.priority, ticket.product, ticket.module, ticket.assignee, ticket.reporter]
    .join(' ')
    .toLowerCase()

/** Every word has to appear somewhere on the ticket, in any order. */
export function matchesSearch(ticket: SupportTicket, search: string): boolean {
  const text = searchable(ticket)
  return search.toLowerCase().split(/\s+/).filter(Boolean).every(word => text.includes(word))
}

export function filterTickets<T extends SupportTicket>(tickets: T[], filters: SbomFilters): T[] {
  return tickets.filter(ticket =>
    (!filters.mineOnly || ticket.isMine) &&
    (!filters.products.length || filters.products.includes(productOf(ticket))) &&
    (!filters.module || ticket.module === filters.module) &&
    (!filters.status || ticket.status === filters.status) &&
    (!filters.priority || ticket.priority === filters.priority) &&
    matchesSearch(ticket, filters.search)
  )
}

/** The different values of one field, in order, keeping the chosen one listed. */
export function choices(tickets: SupportTicket[], read: (ticket: SupportTicket) => string, chosen: string[] = []): string[] {
  return [...new Set([...tickets.map(read), ...chosen].filter(Boolean))].sort((a, b) => a.localeCompare(b))
}

/** A Jira search for the filter's unfinished tickets in the chosen products. */
export function jiraSearchLink(baseUrl: string, filterId: string, products: string[]): string {
  if (!baseUrl || !filterId) return ''
  const quoted = products.filter(product => product !== NO_PRODUCT).map(product => `"${product.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
  const clauses = [`filter = ${filterId}`, 'statusCategory != Done']
  if (quoted.length) clauses.push(`"Product and Module" in (${quoted.join(', ')})`)
  return `${baseUrl}/issues/?jql=${encodeURIComponent(`${clauses.join(' AND ')} ORDER BY created ASC`)}`
}
