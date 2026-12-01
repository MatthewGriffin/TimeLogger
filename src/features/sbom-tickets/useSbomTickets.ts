import { computed, reactive, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { executeApi, asList, ApiError } from '@/shared/utils/api'
import { asRecord, asString } from '@/shared/utils/schema'
import { toTicket, type SupportTicket } from '@/features/support-tickets/useSupportTickets'
import { choices, filterTickets, jiraSearchLink, productOf, type SbomFilters } from './filtering'

export interface SbomSettings {
  filterId: string
  baseUrl: string
  filterLink: string
}

const MINE_KEY = 'sbom-tickets-mine-only'
const PRODUCTS_KEY = 'sbom-tickets-products'
const DEFAULT_PRODUCTS = ['EPR', 'EPR Microservices']

// Remembered between visits; a browser that won't store it just starts afresh.
const read = (key: string) => {
  try { return localStorage.getItem(key) } catch { return null }
}
const write = (key: string, value: string) => {
  try { localStorage.setItem(key, value) } catch { /* only remembered for this visit */ }
}

const readProducts = (): string[] => {
  const saved = read(PRODUCTS_KEY)
  if (saved === null) return [...DEFAULT_PRODUCTS]
  try {
    const parsed: unknown = JSON.parse(saved)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [...DEFAULT_PRODUCTS]
  } catch { return [...DEFAULT_PRODUCTS] }
}

const toSettings = (raw: unknown): SbomSettings => {
  const row = asRecord(raw)
  return { filterId: asString(row.filterId), baseUrl: asString(row.baseUrl), filterLink: asString(row.filterLink) }
}

/** The SBOM filter's tickets, with the options to search and narrow them. */
export function useSbomTickets() {
  const tickets = ref<SupportTicket[]>([])
  const settings = ref<SbomSettings>({ filterId: '', baseUrl: '', filterLink: '' })
  const filters = reactive<SbomFilters>({
    products: readProducts(),
    module: '',
    status: '',
    priority: '',
    search: '',
    mineOnly: read(MINE_KEY) !== 'false'
  })
  const loading = ref(false)
  const error = ref('')
  const truncated = ref(false)
  const fetchedAt = ref<Date | null>(null)

  watch(() => filters.mineOnly, value => write(MINE_KEY, String(value)))
  watch(() => filters.products, value => write(PRODUCTS_KEY, JSON.stringify(value)), { deep: true })

  const visible = computed(() => filterTickets(tickets.value, filters))

  // Each product's count is what choosing it would show, with the other options as they are.
  const productOptions = computed(() => {
    const matching = filterTickets(tickets.value, { ...filters, products: [], module: '' })
    return choices(tickets.value, productOf, filters.products).map(name => ({
      name,
      count: matching.filter(ticket => productOf(ticket) === name).length
    }))
  })

  const inProducts = computed(() => filterTickets(tickets.value, { products: filters.products, module: '', status: '', priority: '', search: '', mineOnly: false }))
  const moduleOptions = computed(() => choices(inProducts.value, ticket => ticket.module, [filters.module]))
  const statusOptions = computed(() => choices(inProducts.value, ticket => ticket.status, [filters.status]))
  const priorityOptions = computed(() => choices(inProducts.value, ticket => ticket.priority, [filters.priority]))
  // How many "Show just mine" is hiding, so an empty list can say so.
  const hiddenByMine = computed(() => filters.mineOnly ? filterTickets(tickets.value, { ...filters, mineOnly: false }).length - visible.value.length : 0)

  const narrowed = computed(() => Boolean(filters.module || filters.status || filters.priority || filters.search.trim()))
  const clearNarrowing = () => Object.assign(filters, { module: '', status: '', priority: '', search: '' })

  const toggleProduct = (name: string) => {
    filters.products = filters.products.includes(name) ? filters.products.filter(item => item !== name) : [...filters.products, name]
    // A module belongs to a product, so it may no longer be one on offer.
    filters.module = ''
  }
  const allProducts = () => {
    filters.products = []
    filters.module = ''
  }

  const jiraLink = computed(() => jiraSearchLink(settings.value.baseUrl, settings.value.filterId, filters.products))

  const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : String(err))

  const load = async (refresh = false) => {
    loading.value = true
    error.value = ''
    try {
      const result = asRecord(await executeApi('sbom_tickets_list', { refresh }))
      if (result.success === false) throw new Error(asString(result.message) || 'Could not load the SBOM tickets')
      tickets.value = asList<unknown>(result, 'tickets').map(toTicket)
      settings.value = toSettings(result.settings)
      truncated.value = Boolean(result.truncated)
      fetchedAt.value = new Date(asString(result.fetchedAt) || Date.now())
    } catch (err) {
      error.value = message(err)
    } finally {
      loading.value = false
    }
  }

  const loadSettings = async () => {
    try {
      const result = asRecord(await executeApi('sbom_tickets_settings'))
      if (result.settings) settings.value = toSettings(result.settings)
    } catch { /* shown by the list load */ }
  }

  /** Saves a filter number or link (empty goes back to the default) and reloads. */
  const setFilter = async (filter: string) => {
    error.value = ''
    try {
      const result = asRecord(await executeApi('sbom_tickets_settings', { filter }))
      if (result.success === false) throw new Error(asString(result.message))
      if (result.settings) settings.value = toSettings(result.settings)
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

  return {
    tickets, visible, settings, filters, productOptions, moduleOptions, statusOptions, priorityOptions, hiddenByMine,
    narrowed, clearNarrowing, toggleProduct, allProducts, jiraLink, loading, error, truncated, fetchedAt,
    load, loadSettings, setFilter, open
  }
}
