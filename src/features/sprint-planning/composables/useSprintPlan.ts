import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { executeApi, asList, ApiError } from '@/shared/utils/api'
import { asRecord, asString } from '@/shared/utils/schema'

export interface PlanTicket {
  key: string
  summary: string
  status: string
  statusId: string
  statusCategory: string
  points: number | null
  pointsManual: boolean
  noteCount: number
  /** In the next sprint's plan only: unfinished work coming over from the running sprint. */
  carried: boolean
}

/** Which plan a change is for: the running (or first) one, or the next sprint's. */
export type PlanName = 'current' | 'next'

export interface PlanPullRequest {
  url: string
  number: number
  state: string
  title: string
}

export interface PlanSummary {
  tickets: number
  planned: number
  done: number
  inProgress: number
  todo: number
  doneCount: number
  completed: number
  completedCount: number
  inProgressCount: number
  todoCount: number
  unestimated: number
  capacity: number | null
  remaining: number | null
  overCapacity: boolean
}

export interface PlanState {
  phase: 'planning' | 'active'
  capacity: number | null
  boardId: string
  boardUrl: string
  startedAt: string | null
  /** Story points kept for support over the whole sprint, where a point is a day's work. */
  supportPoints: number | null
  /** Last day of the sprint, or empty for two weeks from the start. */
  endsOn: string
  /** The next sprint's points, or null while they are the same as now. */
  nextCapacity: number | null
  nextSupportPoints: number | null
}

export interface SprintProgress {
  startDate: string
  endDate: string
  endIsDefault: boolean
  workingDays: number
  elapsedDays: number
  daysLeft: number
  hoursPerDay: number
  points: { completed: number; planned: number; expected: number; behind: number }
  support: {
    points: number | null
    spentMins: number
    tempoMins: number
    localMins: number
    tempoError: string
    budgetMins: number
    remainingMins: number
  } | null
}

/**
 * How the running sprint is going, or null when no sprint is running or Jira
 * can't be read. Shared by the sprint page and the dashboard.
 */
export async function loadSprintProgress(): Promise<SprintProgress | null> {
  try {
    const data = asRecord(await executeApi('sprint_plan_progress'))
    if (!data.active) return null
    const timeline = asRecord(data.timeline)
    const points = asRecord(data.points)
    const support = asRecord(data.support)
    const hasSupport = support.points != null && support.budgetMins != null
    return {
      startDate: asString(timeline.startDate),
      endDate: asString(timeline.endDate),
      endIsDefault: Boolean(timeline.endIsDefault),
      workingDays: Number(timeline.workingDays) || 0,
      elapsedDays: Number(timeline.elapsedDays) || 0,
      daysLeft: Number(timeline.daysLeft) || 0,
      hoursPerDay: Number(data.hoursPerDay) || 0,
      points: {
        completed: Number(points.completed) || 0,
        planned: Number(points.planned) || 0,
        expected: Number(points.expected) || 0,
        behind: Number(points.behind) || 0
      },
      support: hasSupport ? {
        points: Number(support.points),
        spentMins: Number(support.spentMins) || 0,
        tempoMins: Number(support.tempoMins) || 0,
        localMins: Number(support.localMins) || 0,
        tempoError: asString(support.tempoError),
        budgetMins: Number(support.budgetMins) || 0,
        remainingMins: Number(support.remainingMins) || 0
      } : null
    }
  } catch {
    return null
  }
}

/** 90 -> "1h 30m", with a minus sign when negative. */
export function formatMinutes(total: number): string {
  const sign = total < 0 ? '-' : ''
  const abs = Math.round(Math.abs(total))
  const hours = Math.floor(abs / 60)
  const mins = abs % 60
  if (!hours) return `${sign}${mins}m`
  return mins ? `${sign}${hours}h ${mins}m` : `${sign}${hours}h`
}

export interface SearchResult {
  key: string
  summary: string
  status: string
  points: number | null
  planned: boolean
}

export interface BoardSprint {
  name: string
  startDate: string
  endDate: string
}

export interface NextSprintTicket {
  key: string
  summary: string
  status: string
  points: number | null
  url: string
}

export interface SprintOutlook {
  current: BoardSprint[]
  next: BoardSprint[]
  /** The user's unfinished tickets in the next sprint. */
  nextTickets: NextSprintTicket[]
}

export interface PlanNote {
  id: number
  note: string
  date: string
}

export interface BoardColumn {
  name: string
  statusIds: string[]
}

export interface BoardColumnView {
  name: string
  tickets: PlanTicket[]
}

const categoryRank = (category: string) => (category === 'done' ? 2 : category === 'indeterminate' ? 1 : 0)

/**
 * Lay tickets out in the Jira board's own columns (Ready for PR, Ready for QA
 * and so on), in board order, and keep columns that are empty because they are
 * where a ticket goes next. A ticket whose status is on no board column, or any
 * ticket when the board is unknown, gets a column named for its status, placed
 * after the board's columns and ordered To Do, In Progress, Done.
 */
export function groupIntoColumns(tickets: PlanTicket[], boardColumns: BoardColumn[]): BoardColumnView[] {
  const placed = new Set<string>()
  const columns: BoardColumnView[] = boardColumns.map(column => {
    const members = tickets.filter(ticket => ticket.statusId && column.statusIds.includes(ticket.statusId))
    members.forEach(ticket => placed.add(ticket.key))
    return { name: column.name, tickets: members }
  })

  const byStatus = new Map<string, PlanTicket[]>()
  for (const ticket of tickets.filter(ticket => !placed.has(ticket.key))) {
    const name = ticket.status || 'No status'
    byStatus.set(name, [...(byStatus.get(name) ?? []), ticket])
  }
  const extra = [...byStatus.entries()]
    .map(([name, members]) => ({ name, tickets: members }))
    .sort((a, b) => categoryRank(a.tickets[0].statusCategory) - categoryRank(b.tickets[0].statusCategory) || a.name.localeCompare(b.name))
  return [...columns, ...extra]
}

const toNumber = (value: unknown): number | null => (value == null || value === '' ? null : Number(value))

const toTicket = (raw: unknown): PlanTicket => {
  const row = asRecord(raw)
  return {
    key: asString(row.key),
    summary: asString(row.summary),
    status: asString(row.status),
    statusId: asString(row.statusId),
    statusCategory: asString(row.statusCategory),
    points: toNumber(row.points),
    pointsManual: Boolean(row.pointsManual),
    noteCount: Number(row.noteCount) || 0,
    carried: Boolean(row.carried)
  }
}

const emptySummary = (): PlanSummary => ({
  tickets: 0, planned: 0, done: 0, inProgress: 0, todo: 0, doneCount: 0, completed: 0, completedCount: 0, inProgressCount: 0, todoCount: 0, unestimated: 0, capacity: null, remaining: null, overCapacity: false
})

const localDate = () => new Date().toLocaleDateString('en-CA')

/**
 * The sprint plan: tickets chosen for the next sprint, then their progress once
 * the sprint starts. Every call returns the whole plan, so the page never has
 * to patch its own copy and cannot drift from what is saved.
 */
export function useSprintPlan() {
  const state = ref<PlanState>({ phase: 'planning', capacity: null, boardId: '', boardUrl: '', startedAt: null, supportPoints: null, endsOn: '', nextCapacity: null, nextSupportPoints: null })
  const progress = ref<SprintProgress | null>(null)
  const tickets = ref<PlanTicket[]>([])
  const summary = ref<PlanSummary>(emptySummary())
  const nextTickets = ref<PlanTicket[]>([])
  const nextSummary = ref<PlanSummary>(emptySummary())
  // The plan the search results are marked against.
  let searchPlan: PlanName = 'current'
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')
  const results = ref<SearchResult[]>([])
  const searching = ref(false)
  const searched = ref(false)
  const boardColumns = ref<BoardColumn[]>([])
  const refreshing = ref(false)
  const refreshedAt = ref<Date | null>(null)
  /** What the last refresh added of the user's own tickets, or why it couldn't. */
  const autoAddNotice = ref('')
  const autoAddError = ref('')

  const apply = (value: unknown) => {
    const data = asRecord(value)
    if (data.autoAdded) {
      const current = asRecord(data.autoAdded)
      const messages = [current, asRecord(current.next)].flatMap(found => {
        const keys = asList<unknown>(found.added).map(key => asString(key))
        if (!keys.length) return []
        const sprints = asList<unknown>(found.sprints).map(name => asString(name)).join(', ')
        return [`Added ${keys.length} ticket${keys.length === 1 ? '' : 's'} assigned to you in ${sprints}: ${keys.join(', ')}.`]
      })
      // A later refresh that adds nothing leaves the last message up.
      if (messages.length) autoAddNotice.value = messages.join(' ')
      autoAddError.value = asString(data.autoAddError)
    }
    const raw = asRecord(data.state)
    state.value = {
      phase: raw.phase === 'active' ? 'active' : 'planning',
      capacity: toNumber(raw.capacity),
      boardId: asString(raw.boardId),
      boardUrl: asString(raw.boardUrl),
      startedAt: raw.startedAt ? asString(raw.startedAt) : null,
      supportPoints: toNumber(raw.supportPoints),
      endsOn: asString(raw.endsOn),
      nextCapacity: toNumber(raw.nextCapacity),
      nextSupportPoints: toNumber(raw.nextSupportPoints)
    }
    tickets.value = asList(data.tickets).map(toTicket)
    summary.value = { ...emptySummary(), ...asRecord(data.summary) } as PlanSummary
    const upcoming = asRecord(data.next)
    nextTickets.value = asList<unknown>(upcoming.tickets).map(toTicket)
    nextSummary.value = { ...emptySummary(), ...asRecord(upcoming.summary) } as PlanSummary
    // Results already added to the plan should say so.
    const inPlan = new Set((searchPlan === 'next' ? nextTickets : tickets).value.map(ticket => ticket.key.toLowerCase()))
    results.value = results.value.map(result => ({ ...result, planned: inPlan.has(result.key.toLowerCase()) }))
  }

  /** Run a plan-changing call; its failure becomes the page's message rather than an unhandled rejection. */
  const run = async (tool: string, args: Record<string, unknown> = {}) => {
    busy.value = true
    error.value = ''
    try {
      apply(await executeApi(tool, args))
      return true
    } catch (err) {
      error.value = err instanceof ApiError ? err.message : String(err)
      return false
    } finally {
      busy.value = false
    }
  }

  const load = async () => {
    loading.value = true
    try { await run('sprint_plan_get') } finally { loading.value = false }
  }

  const search = async (query: string, plan: PlanName = 'current') => {
    searchPlan = plan
    searching.value = true
    error.value = ''
    try {
      const response = await executeApi('sprint_plan_search', { query, plan })
      results.value = asList(response, 'issues').map(raw => {
        const row = asRecord(raw)
        return {
          key: asString(row.key), summary: asString(row.summary), status: asString(row.status),
          points: toNumber(row.points), planned: Boolean(row.planned)
        }
      })
      searched.value = true
    } catch (err) {
      results.value = []
      error.value = err instanceof ApiError ? err.message : String(err)
    } finally {
      searching.value = false
    }
  }

  const clearSearch = () => {
    results.value = []
    searched.value = false
  }

  const add = (key: string, plan: PlanName = 'current') => run('sprint_plan_add', { ticket_id: key, plan })
  const remove = (key: string, plan: PlanName = 'current') => run('sprint_plan_remove', { ticket_id: key, plan })
  const setPoints = (key: string, points: number | null) => run('sprint_plan_set_points', { ticket_id: key, points })
  const setCapacity = (capacity: number | null, plan: PlanName = 'current') => run('sprint_plan_settings', { capacity, plan })
  const setBoard = (board: string) => run('sprint_plan_settings', { board })
  const setSupport = (supportPoints: number | null, plan: PlanName = 'current') => run('sprint_plan_settings', { supportPoints, plan })
  const setEndsOn = (endsOn: string | null) => run('sprint_plan_settings', { endsOn })
  // The pull request behind each ticket, where GitHub is connected and one names it.
  const pullRequests = ref<Record<string, PlanPullRequest>>({})
  const loadPullRequests = async () => {
    if (state.value.phase !== 'active') { pullRequests.value = {}; return }
    try {
      const found = asRecord(asRecord(await executeApi('sprint_plan_pull_requests')).pullRequests)
      const next: Record<string, PlanPullRequest> = {}
      for (const [key, raw] of Object.entries(found)) {
        const pr = asRecord(raw)
        if (asString(pr.url)) next[key] = { url: asString(pr.url), number: Number(pr.number) || 0, state: asString(pr.state), title: asString(pr.title) }
      }
      pullRequests.value = next
    } catch {
      pullRequests.value = {}
    }
  }
  const openPullRequest = async (url: string) => {
    try { await invoke('open_external_url', { url }) } catch (err) { error.value = err instanceof Error ? err.message : String(err) }
  }
  const loadProgress = async () => { progress.value = state.value.phase === 'active' ? await loadSprintProgress() : null }
  // The sprint running now and the next one, read from the board. Null when they can't be.
  const outlook = ref<SprintOutlook | null>(null)
  const loadSprints = async () => {
    try {
      const data = asRecord(await executeApi('sprint_plan_sprints'))
      const toSprint = (raw: unknown): BoardSprint => {
        const row = asRecord(raw)
        return { name: asString(row.name), startDate: asString(row.startDate), endDate: asString(row.endDate) }
      }
      outlook.value = {
        current: asList<unknown>(data, 'current').map(toSprint),
        next: asList<unknown>(data, 'next').map(toSprint),
        nextTickets: asList<unknown>(data, 'nextTickets').map(raw => {
          const row = asRecord(raw)
          return { key: asString(row.key), summary: asString(row.summary), status: asString(row.status), points: toNumber(row.points), url: asString(row.url) }
        })
      }
    } catch {
      outlook.value = null
    }
  }
  /**
   * Re-read every planned ticket from Jira, since status, points and titles
   * change while planning. `quiet` is for the automatic refresh on opening the
   * page, which must not complain when Jira is simply not connected.
   */
  const refresh = async (quiet = false) => {
    refreshing.value = true
    const before = error.value
    try {
      const ok = await run('sprint_plan_refresh')
      if (ok) refreshedAt.value = new Date()
      else if (quiet) error.value = before
      // Not waited for: the plan is usable without knowing the sprints.
      void loadSprints()
      return ok
    } finally {
      refreshing.value = false
    }
  }
  const start = () => run('sprint_plan_start')
  const finish = async () => {
    const ok = await run('sprint_plan_finish')
    if (ok) autoAddNotice.value = ''
    return ok
  }

  /** Opens the user's own view of the board in the browser. */
  const openBoard = async () => {
    error.value = ''
    try {
      const { url } = asRecord(await executeApi('sprint_plan_board_link'))
      await invoke('open_external_url', { url: asString(url) })
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    }
  }

  // Notes are ordinary notes filed under the ticket, so they show on the Notes page too.
  const loadNotes = async (key: string): Promise<PlanNote[]> => {
    const response = await executeApi('get_notes', { topic: key })
    return asList(response, 'notes').map(raw => {
      const row = asRecord(raw)
      return { id: Number(row.id), note: asString(row.note), date: asString(row.date) }
    })
  }

  const addNote = async (key: string, note: string): Promise<boolean> => {
    error.value = ''
    try {
      await executeApi('create_note', { date: localDate(), note, ticket_id: key })
      await run('sprint_plan_get')
      return true
    } catch (err) {
      error.value = err instanceof ApiError ? err.message : String(err)
      return false
    }
  }

  // Missing columns are not an error: the page then groups tickets by status.
  const loadBoardColumns = async () => {
    try {
      boardColumns.value = asList(asRecord(await executeApi('sprint_plan_board_columns')).columns).map(raw => {
        const row = asRecord(raw)
        return { name: asString(row.name), statusIds: asList<unknown>(row.statusIds).map(id => asString(id)) }
      })
    } catch {
      boardColumns.value = []
    }
  }

  const columns = computed(() => groupIntoColumns(tickets.value, boardColumns.value))

  return {
    state, progress, pullRequests, tickets, summary, nextTickets, nextSummary, loading, busy, error, results, searching, searched, columns, refreshing, refreshedAt, autoAddNotice, autoAddError, clearSearch, outlook,
    load, loadBoardColumns, loadProgress, loadPullRequests, openPullRequest, search, add, remove, setPoints, setCapacity, setBoard, setSupport, setEndsOn, refresh, start, finish, openBoard, loadNotes, addNote
  }
}
