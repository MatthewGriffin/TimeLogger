import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { executeApi, asList, ApiError } from '@/shared/utils/api'
import { asRecord, asString } from '@/shared/utils/schema'
import { toTicket, type SupportTicket } from '@/features/support-tickets/useSupportTickets'

export interface SbomTicket extends SupportTicket {
  /** The product views whose search found it. */
  views: string[]
}

export interface SbomView {
  id: string
  label: string
  /** Where "Open in Jira" goes. */
  link: string
  /** What the filter box shows: what was saved, else the default link. */
  value: string
}

export const ALL_VIEWS = 'all'
const MINE_KEY = 'sbom-tickets-mine-only'
const VIEW_KEY = 'sbom-tickets-view'

// Remembered between visits; a browser that won't store it just starts afresh.
const read = (key: string) => {
  try { return localStorage.getItem(key) } catch { return null }
}
const write = (key: string, value: string) => {
  try { localStorage.setItem(key, value) } catch { /* only remembered for this visit */ }
}

const toView = (raw: unknown): SbomView => {
  const row = asRecord(raw)
  return { id: asString(row.id), label: asString(row.label), link: asString(row.link), value: asString(row.value) }
}

const toSbomTicket = (raw: unknown): SbomTicket => ({
  ...toTicket(raw),
  views: asList<unknown>(asRecord(raw), 'views').map(view => asString(view))
})

/** The SBOM tickets, narrowed by product and to the ones assigned to you. */
export function useSbomTickets() {
  const tickets = ref<SbomTicket[]>([])
  const views = ref<SbomView[]>([])
  const selected = ref(read(VIEW_KEY) || ALL_VIEWS)
  const mineOnly = ref(read(MINE_KEY) !== 'false')
  const loading = ref(false)
  const error = ref('')
  const warnings = ref<string[]>([])
  const fetchedAt = ref<Date | null>(null)

  const inView = computed(() => selected.value === ALL_VIEWS ? tickets.value : tickets.value.filter(ticket => ticket.views.includes(selected.value)))
  const visible = computed(() => (mineOnly.value ? inView.value.filter(ticket => ticket.isMine) : inView.value))
  const mineCount = computed(() => inView.value.filter(ticket => ticket.isMine).length)
  const countFor = (id: string) => {
    const list = id === ALL_VIEWS ? tickets.value : tickets.value.filter(ticket => ticket.views.includes(id))
    return mineOnly.value ? list.filter(ticket => ticket.isMine).length : list.length
  }

  const selectView = (id: string) => {
    selected.value = id
    write(VIEW_KEY, id)
  }

  const setMineOnly = (value: boolean) => {
    mineOnly.value = value
    write(MINE_KEY, String(value))
  }

  const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err))

  const applyViews = (result: Record<string, unknown>) => {
    const next = asList<unknown>(result, 'views').map(toView)
    if (next.length) views.value = next
  }

  const load = async (refresh = false) => {
    loading.value = true
    error.value = ''
    try {
      const result = asRecord(await executeApi('sbom_tickets_list', { refresh }))
      if (result.success === false) throw new Error(asString(result.message) || 'Could not load the SBOM tickets')
      tickets.value = asList<unknown>(result, 'tickets').map(toSbomTicket)
      applyViews(result)
      const labelOf = (id: string) => views.value.find(view => view.id === id)?.label || id
      warnings.value = [
        ...asList<unknown>(result, 'problems').map(raw => {
          const problem = asRecord(raw)
          return `Couldn't load the ${asString(problem.label)} tickets: ${asString(problem.message)}`
        }),
        ...asList<unknown>(result, 'truncated').map(id => `${labelOf(asString(id))} has more tickets than can be shown, so only the first 500 are listed.`)
      ]
      fetchedAt.value = new Date()
    } catch (err) {
      error.value = message(err)
    } finally {
      loading.value = false
    }
  }

  const loadSettings = async () => {
    try {
      applyViews(asRecord(await executeApi('sbom_tickets_settings')))
    } catch { /* shown by the list load */ }
  }

  /** Saves one product's filter number or link (empty goes back to the default) and reloads. */
  const setFilter = async (view: string, filter: string) => {
    error.value = ''
    try {
      const result = asRecord(await executeApi('sbom_tickets_settings', { view, filter }))
      if (result.success === false) throw new Error(asString(result.message))
      applyViews(result)
    } catch (err) {
      error.value = message(err)
      return false
    }
    await load(true)
    return true
  }

  const open = async (url: string) => {
    if (!url) return
    try { await invoke('open_external_url', { url }) } catch (err) { error.value = message(err) }
  }

  return { tickets, visible, inView, views, selected, mineOnly, mineCount, countFor, loading, error, warnings, fetchedAt, load, loadSettings, selectView, setFilter, setMineOnly, open }
}
