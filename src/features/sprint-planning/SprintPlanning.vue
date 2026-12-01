<template>
  <div class="sprint-page page-shell">
    <div class="page-header">
      <div>
        <h1>Sprint Planning</h1>
        <p class="page-sub">{{ isPlanning ? 'Choose the tickets for the next sprint and check them against the points available.' : 'Your tickets in the current sprint.' }}</p>
      </div>
      <div class="header-actions">
        <button v-if="state.boardId" class="btn" type="button" @click="openBoard">Open sprint board ↗</button>
        <button class="btn" type="button" :disabled="busy || refreshing" :title="refreshedLabel" @click="refresh()">{{ refreshing ? 'Refreshing…' : '↻ Refresh from Jira' }}</button>
        <template v-if="isActive">
          <button class="btn" :class="{ 'btn-primary': !planningNext }" type="button" :disabled="busy" @click="showNext(!planningNext)">{{ planningNext ? '← Current sprint' : 'Plan next sprint' }}</button>
          <button class="btn" type="button" :disabled="busy" @click="confirmFinish = true">Finish sprint</button>
        </template>
        <button v-else class="btn btn-primary" type="button" :disabled="busy || !tickets.length" @click="confirmStart = true">Start sprint</button>
      </div>
    </div>

    <div class="page-body sprint-body">
      <div v-if="error" class="notice error" role="alert">{{ error }}</div>
      <p v-if="refreshedLabel" class="muted refreshed" role="status">{{ refreshedLabel }}</p>

      <section v-if="outlook && (outlook.current.length || outlook.next.length)" class="card sprints" aria-label="Sprints on your board">
        <p>
          <span class="muted">Current sprint</span>
          <strong>{{ sprintNames(outlook.current) || 'None running' }}</strong>
          <span class="muted">{{ sprintDates(outlook.current) }}</span>
        </p>
        <p>
          <span class="muted">Next sprint</span>
          <strong>{{ nextName || 'None planned in Jira' }}</strong>
          <span class="muted">{{ sprintDates(outlook.next) }}</span>
        </p>
      </section>

      <p v-if="autoAddNotice" class="notice" role="status">{{ autoAddNotice }}</p>
      <p v-if="autoAddError" class="muted refreshed" role="status">Your assigned tickets couldn't be added automatically: {{ autoAddError }}</p>

      <div v-if="confirmStart" class="notice confirm" role="alertdialog" aria-label="Start the sprint">
        <p>Start the sprint with {{ summary.tickets }} ticket{{ summary.tickets === 1 ? '' : 's' }} and {{ summary.planned }} points planned<template v-if="summary.capacity != null"> of {{ summary.capacity }} available</template>? You can still add or remove tickets after it starts.</p>
        <div class="confirm-actions">
          <button class="btn btn-primary" type="button" :disabled="busy" @click="doStart">Start sprint</button>
          <button class="btn" type="button" @click="confirmStart = false">Keep planning</button>
        </div>
      </div>
      <div v-if="confirmFinish" class="notice confirm" role="alertdialog" aria-label="Finish the sprint">
        <p>Finish the sprint and move on to {{ nextName && isActive ? nextName : 'the next one' }}? Done tickets leave. It starts with the {{ plural(nextTickets.length) }} in the next sprint's plan, which includes unfinished ones carrying over.</p>
        <div class="confirm-actions">
          <button class="btn btn-primary" type="button" :disabled="busy" @click="doFinish">Finish sprint</button>
          <button class="btn" type="button" @click="confirmFinish = false">Cancel</button>
        </div>
      </div>

      <!-- Points, progress and ticket search sit side by side when the window is wide enough -->
      <div class="top-row">
      <!-- Points against what is available -->
      <section class="card points-card" aria-label="Story points">
        <h2 v-if="planningNext">{{ nextName || 'Next sprint' }}</h2>
        <div class="points-figures">
          <div v-if="isPlanning"><strong>{{ shownSummary.planned }}</strong><span>planned</span></div>
          <div v-if="isPlanning && shownSummary.capacity != null"><strong :class="{ over: shownSummary.overCapacity }">{{ shownSummary.remaining }}</strong><span>{{ shownSummary.overCapacity ? 'over capacity' : 'remaining' }}</span></div>
          <template v-if="!isPlanning">
            <div><strong>{{ summary.done }}</strong><span>pts done · {{ plural(summary.doneCount) }}</span></div>
            <div><strong>{{ summary.inProgress }}</strong><span>pts in progress · {{ plural(summary.inProgressCount) }}</span></div>
            <div><strong>{{ summary.todo }}</strong><span>pts to do · {{ plural(summary.todoCount) }}</span></div>
            <div><strong>{{ summary.planned }}</strong><span>pts planned{{ summary.capacity != null ? ` of ${summary.capacity}` : '' }} · {{ plural(summary.tickets) }}</span></div>
          </template>
        </div>
        <div
          v-if="barMax > 0"
          class="bar"
          role="progressbar"
          :aria-valuenow="isPlanning ? shownSummary.planned : summary.done"
          aria-valuemin="0"
          :aria-valuemax="barMax"
          :aria-label="isPlanning ? 'Story points planned against available' : 'Story points done'"
        >
          <template v-if="!isPlanning">
            <span class="seg seg-done" :style="{ width: pct(summary.done) }" />
            <span class="seg seg-progress" :style="{ width: pct(summary.inProgress) }" />
          </template>
          <span v-else class="seg" :class="shownSummary.overCapacity ? 'seg-over' : 'seg-done'" :style="{ width: pct(shownSummary.planned) }" />
        </div>
        <p v-if="shownSummary.unestimated" class="muted">{{ shownSummary.unestimated }} ticket{{ shownSummary.unestimated === 1 ? ' has' : 's have' }} no story points, so they are not in the total. Enter points on the ticket to include them.</p>
        <div class="settings-row">
          <label>
            <span>Points available</span>
            <input v-model="capacityText" type="number" min="0" step="0.5" inputmode="decimal" @change="saveCapacity">
          </label>
        </div>
        <div class="settings-row settings-pair">
          <label>
            <span>Support story points for the sprint (1 point = 1 day)</span>
            <input v-model="supportText" type="number" min="0" max="50" step="0.5" inputmode="decimal" @change="saveSupport">
          </label>
          <label v-if="!planningNext">
            <span>Sprint ends{{ isActive ? '' : ' (once started; two weeks from the start if empty)' }}</span>
            <input v-model="endsOnText" type="date" @change="saveEndsOn">
          </label>
        </div>
        <p v-if="planningNext" class="muted">These are for the next sprint. They match the current sprint's until you change them.</p>
        <div v-else class="settings-row">
          <label class="wide">
            <span>Jira sprint board (number or board link)</span>
            <input v-model="boardText" type="text" placeholder="e.g. 166 or https://your-site.atlassian.net/jira/people/…/boards/166" @change="saveBoard">
          </label>
        </div>
        <p class="muted settings-status" role="status">{{ settingsDirty ? 'Saves when you leave the field or press Enter' : settingsSaved ? 'Saved' : '' }}</p>
      </section>

      <!-- Running sprint: points and support time against where the sprint should be -->
      <section v-if="!isPlanning && progress" class="card progress-card" aria-label="Sprint progress">
        <p class="muted dates">
          {{ formatDay(progress.startDate) }} – {{ formatDay(progress.endDate) }}<template v-if="progress.endIsDefault"> (two weeks from the start)</template>
          · {{ progress.daysLeft }} working day{{ progress.daysLeft === 1 ? '' : 's' }} left
        </p>
        <div class="points-figures">
          <div>
            <strong :class="{ over: progress.points.behind > 0.5 }">{{ progress.points.completed }} / {{ progress.points.expected }}</strong>
            <span>pts completed / expected by now · {{ progress.points.planned }} planned. Completed means in the pull request column or any after it. Expected allows for the time kept for support</span>
          </div>
          <div v-if="progress.support">
            <strong :class="{ over: progress.support.remainingMins < 0 }">{{ formatMinutes(progress.support.spentMins) }} / {{ formatMinutes(progress.support.budgetMins) }}</strong>
            <span>support time spent / kept for support · {{ formatMinutes(progress.support.remainingMins) }} {{ progress.support.remainingMins < 0 ? 'over' : 'left' }}</span>
          </div>
        </div>
        <p v-if="progress.support?.tempoError" class="muted">Support time from Tempo isn't included: {{ progress.support.tempoError }}</p>
      </section>

      <!-- Adding tickets -->
      <section class="card" aria-label="Add tickets">
        <form class="search-row" @submit.prevent="runSearch">
          <label class="grow">
            <span>Find tickets to add{{ planningNext ? ' to the next sprint' : '' }}</span>
            <input v-model="query" type="search" placeholder="Ticket key or words from the summary. Leave empty for your open tickets">
          </label>
          <button class="btn" type="submit" :disabled="searching">{{ searching ? 'Searching…' : 'Search' }}</button>
        </form>
        <p class="muted">
          {{ state.boardId
            ? `Unfinished tickets assigned to you in ${isPlanning ? 'the next sprint' : 'this sprint'} on your board are added automatically. Ones you remove stay removed.`
            : 'Set the Jira sprint board to have the tickets assigned to you added automatically.' }}
        </p>
        <ul v-if="results.length" class="results">
          <li v-for="result in results" :key="result.key">
            <div class="ticket-main">
              <strong>{{ result.key }}</strong> <span>{{ result.summary }}</span>
              <span class="muted"> · {{ result.status }} · {{ result.points ?? '–' }} pts</span>
            </div>
            <button class="btn" type="button" :disabled="result.planned || busy" @click="addFromSearch(result.key)">{{ result.planned ? 'Added' : 'Add' }}</button>
          </li>
        </ul>
        <p v-else-if="searched && !searching" class="muted">No open tickets matched.</p>
      </section>
      </div>

      <!-- Planning: the list -->
      <section v-if="isPlanning" aria-label="Planned tickets">
        <h2>Planned for {{ nextName || 'next sprint' }} <span class="muted">({{ shownTickets.length }})</span></h2>
        <p v-if="!shownTickets.length && !loading" class="empty">No tickets yet. Search above and add the ones you plan to take on.</p>
        <ul class="planned">
          <li v-for="ticket in shownTickets" :key="ticket.key" class="card planned-item">
            <div class="planned-row">
              <div class="ticket-main">
                <strong>{{ ticket.key }}</strong> <span>{{ ticket.summary }}</span>
                <span class="muted"> · {{ ticket.status }}</span>
                <span v-if="ticket.carried" class="sprint-tag">Carrying over</span>
                <span v-else-if="inNextSprint(ticket.key)" class="sprint-tag">{{ nextName }}</span>
              </div>
              <label class="points-input">
                <span class="visually-hidden">Story points for {{ ticket.key }}</span>
                <input type="number" min="0" step="0.5" inputmode="decimal" :value="ticket.points ?? ''" placeholder="pts" @change="onPoints(ticket.key, $event)">
              </label>
              <button class="btn" type="button" :aria-expanded="openNotes === ticket.key" @click="toggleNotes(ticket.key)">
                Notes<template v-if="ticket.noteCount"> ({{ ticket.noteCount }})</template>
              </button>
              <button class="btn" type="button" :disabled="busy" :aria-label="`Remove ${ticket.key} from the plan`" @click="remove(ticket.key, planName)">Remove</button>
            </div>
            <SprintTicketNotes v-if="openNotes === ticket.key" :ticket-key="ticket.key" :note-count="ticket.noteCount" :load="loadNotes" :add="addNote" />
          </li>
        </ul>
      </section>

      <!-- Active: progress, limited to the user's own tickets -->
      <section v-else class="board" aria-label="Sprint progress">
        <div v-for="(column, columnIndex) in columns" :key="column.name" class="column">
          <h2>{{ column.name }} <span class="muted">({{ column.tickets.length }} · {{ columnPoints(column) }} pts)</span></h2>
          <p v-if="!column.tickets.length" class="muted">Nothing here.</p>
          <article v-for="ticket in column.tickets" :key="ticket.key" class="card ticket-card">
            <div><strong>{{ ticket.key }}</strong> <span class="muted">{{ ticket.points ?? '–' }} pts</span></div>
            <p>{{ ticket.summary }}</p>
            <div class="ticket-foot">
              <span class="foot-actions">
                <button
                  v-if="pullRequests[ticket.key] && mayHavePullRequest(column.name, columnIndex, ticket.statusCategory)"
                  class="link"
                  type="button"
                  :title="`${pullRequests[ticket.key].title} (#${pullRequests[ticket.key].number}, ${pullRequests[ticket.key].state})`"
                  @click="openPullRequest(pullRequests[ticket.key].url)"
                >Open PR ↗</button>
                <button class="link" type="button" :aria-expanded="openNotes === ticket.key" @click="toggleNotes(ticket.key)">
                  Notes<template v-if="ticket.noteCount"> ({{ ticket.noteCount }})</template>
                </button>
                <button class="link" type="button" :disabled="busy" :aria-label="`Remove ${ticket.key} from the sprint`" @click="remove(ticket.key)">Remove</button>
              </span>
            </div>
            <SprintTicketNotes v-if="openNotes === ticket.key" :ticket-key="ticket.key" :note-count="ticket.noteCount" :load="loadNotes" :add="addNote" />
          </article>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import SprintTicketNotes from './components/SprintTicketNotes.vue'
import { useSprintPlan, formatMinutes } from './composables/useSprintPlan'
import type { BoardColumnView, BoardSprint, PlanName, PlanState } from './composables/useSprintPlan'

const {
  state, progress, pullRequests, tickets, summary, loading, busy, error, results, searching, searched, columns, refreshing, refreshedAt,
  load, loadBoardColumns, loadProgress, loadPullRequests, openPullRequest, setSupport, setEndsOn, search, add, remove, setPoints, setCapacity, setBoard, refresh, start, finish, openBoard, loadNotes, addNote,
  autoAddNotice, autoAddError, clearSearch, outlook, nextTickets, nextSummary
} = useSprintPlan()

const sprintNames = (sprints: BoardSprint[]) => sprints.map(sprint => sprint.name).join(', ')
// Teams sharing a board can have sprints with the same dates; the first stands for them.
const sprintDates = (sprints: BoardSprint[]) => {
  const { startDate, endDate } = sprints[0] ?? { startDate: '', endDate: '' }
  return startDate && endDate ? `${formatDay(startDate)} – ${formatDay(endDate)}` : ''
}
const nextName = computed(() => sprintNames(outlook.value?.next ?? []))
const nextKeys = computed(() => new Set((outlook.value?.nextTickets ?? []).map(ticket => ticket.key.toLowerCase())))
const inNextSprint = (key: string) => nextKeys.value.has(key.toLowerCase())

const query = ref('')
const capacityText = ref('')
const boardText = ref('')
const supportText = ref('')
const endsOnText = ref('')
const openNotes = ref<string | null>(null)
const confirmStart = ref(false)
const confirmFinish = ref(false)

const isActive = computed(() => state.value.phase === 'active')
// Planning the next sprint sits beside the running one, which carries on meanwhile.
const viewingNext = ref(false)
const planningNext = computed(() => isActive.value && viewingNext.value)
const planName = computed<PlanName>(() => (planningNext.value ? 'next' : 'current'))
/** A list is being chosen, whether for the first sprint or the next. */
const isPlanning = computed(() => !isActive.value || planningNext.value)
const shownSummary = computed(() => (planningNext.value ? nextSummary.value : summary.value))
const shownTickets = computed(() => (planningNext.value ? nextTickets.value : tickets.value))
const shownCapacity = computed(() => (planningNext.value ? state.value.nextCapacity ?? state.value.capacity : state.value.capacity))
const shownSupport = computed(() => (planningNext.value ? state.value.nextSupportPoints ?? state.value.supportPoints : state.value.supportPoints))
// The bar fills against the points available, or the total when none is set.
const barMax = computed(() => Math.max(shownSummary.value.capacity ?? 0, shownSummary.value.planned))
const plural = (count: number) => `${count} ticket${count === 1 ? '' : 's'}`
const pct = (points: number) => `${barMax.value ? Math.min(100, (points / barMax.value) * 100) : 0}%`

watch([state, planningNext], ([value]) => {
  capacityText.value = shownCapacity.value == null ? '' : String(shownCapacity.value)
  boardText.value = value.boardUrl || value.boardId
  supportText.value = shownSupport.value == null ? '' : String(shownSupport.value)
  endsOnText.value = value.endsOn
}, { immediate: true })

// A number input hands back a number once it has been edited, so it can't be trimmed directly.
const asText = (value: unknown) => String(value ?? '').trim()
const settingsText = (value: PlanState) => [
  shownCapacity.value == null ? '' : String(shownCapacity.value),
  shownSupport.value == null ? '' : String(shownSupport.value),
  value.endsOn,
  value.boardUrl || value.boardId
].join('|')
const settingsDirty = computed(() =>
  [asText(capacityText.value), asText(supportText.value), endsOnText.value, boardText.value.trim()].join('|') !== settingsText(state.value))
const settingsSaved = ref(false)
// Each field saves as soon as you leave it, so this only says whether that has happened.
const saved = async (save: Promise<boolean>) => { settingsSaved.value = await save }
watch(settingsDirty, dirty => { if (dirty) settingsSaved.value = false })

const runSearch = () => search(query.value.trim(), planName.value)
// Adding a ticket finishes the search, ready for the next one.
const addFromSearch = async (key: string) => {
  if (!(await add(key, planName.value))) return
  query.value = ''
  clearSearch()
}
// What was found for one sprint's plan isn't carried across to the other's.
const showNext = (value: boolean) => {
  viewingNext.value = value
  confirmFinish.value = false
  openNotes.value = null
  query.value = ''
  clearSearch()
}
const toggleNotes = (key: string) => { openNotes.value = openNotes.value === key ? null : key }

const saveCapacity = () => {
  const text = asText(capacityText.value)
  return saved(setCapacity(text === '' ? null : Number(text), planName.value))
}
const saveBoard = async () => {
  await saved(setBoard(boardText.value.trim()))
  // The board says which sprint the user's tickets come from.
  if (settingsSaved.value) await refresh(true)
}
const saveSupport = () => {
  const text = asText(supportText.value)
  return saved(setSupport(text === '' ? null : Number(text), planName.value))
}
const saveEndsOn = () => saved(setEndsOn(endsOnText.value || null))

// A ticket waiting in the pull request column usually has a pull request open for review.
const isPullRequestColumn = (name: string) => /\bPR\b|pull request|code review|in review/i.test(name)
// Some ticket types can't be moved to the pull request column yet still have a pull request, so
// anything in progress is checked too: in a column between the first and the last, or In Progress in Jira.
const mayHavePullRequest = (name: string, index: number, category: string) =>
  isPullRequestColumn(name) || category === 'indeterminate' || (index > 0 && index < columns.value.length - 1)
const columnPoints = (column: BoardColumnView) => column.tickets.reduce((total, ticket) => total + (ticket.points ?? 0), 0)
const formatDay = (day: string) => new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

const onPoints = (key: string, event: Event) => {
  const text = (event.target as HTMLInputElement).value.trim()
  return setPoints(key, text === '' ? null : Number(text))
}

const doStart = async () => {
  if (await start()) confirmStart.value = false
}
const doFinish = async () => {
  if (await finish()) {
    showNext(false)
    await refresh(true)
  }
}

const refreshedLabel = computed(() =>
  refreshedAt.value ? `Ticket details refreshed from Jira at ${refreshedAt.value.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : ''
)

// Open with what is saved, then bring the tickets up to date from Jira.
// The board's columns matter only while the sprint runs, and when the board changes.
watch(() => `${state.value.phase}|${state.value.boardId}`, () => { if (isActive.value) void loadBoardColumns() })

// Progress follows the plan and the sprint settings, so it is worked out again when they change.
watch(() => JSON.stringify([state.value, summary.value]), () => { void loadProgress() })

// Tickets change in Jira all the time, so the page brings itself up to date
// without waiting to be asked. Typing is never interrupted by it.
const REFRESH_EVERY_MS = 5 * 60 * 1000
let refreshTimer: ReturnType<typeof setInterval> | undefined
const typing = () => document.activeElement instanceof HTMLInputElement

onMounted(async () => {
  await load()
  // Even with an empty plan, since the refresh adds the user's own tickets.
  await refresh(true)
  if (isActive.value) await loadBoardColumns()
  await loadProgress()
  void loadPullRequests()
  refreshTimer = setInterval(async () => {
    if (typing()) return
    await refresh(true)
    if (isActive.value) await loadBoardColumns()
    await loadProgress()
    void loadPullRequests()
  }, REFRESH_EVERY_MS)
})

onUnmounted(() => clearInterval(refreshTimer))
</script>

<style scoped>
/* The screen-reader-only labels are absolutely positioned. Without a positioned
   ancestor they are placed against the whole document, which stretches it past
   the window so the page itself scrolls instead of the content area. */
.sprint-page { position: relative; }
.page-sub { margin: .35rem 0 0; color: var(--color-text-muted); }
.header-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
.sprint-body { display: flex; flex-direction: column; gap: var(--space-lg); }
/* As many side by side as fit, so the settings and search don't stretch across a wide window. */
.top-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 30rem), 1fr)); gap: var(--space-lg); align-items: start; }
.btn { padding: .55rem 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-control); color: var(--color-text); cursor: pointer; }
.btn:disabled { opacity: .55; cursor: default; }
.btn-primary { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent, #fff); }
.notice { margin: 0; padding: .85rem 1rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); overflow-wrap: anywhere; }
.notice.error { color: var(--color-danger); border-color: var(--color-danger); }
.notice.confirm p { margin: 0 0 .75rem; }
.confirm-actions { display: flex; gap: .5rem; }
.card { padding: 1rem 1.25rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-raised); }
.muted { color: var(--color-text-muted); }
p.refreshed { margin: 0; font-size: .85rem; }
p.muted { margin: .5rem 0 0; }
.sprints { display: flex; flex-wrap: wrap; gap: .5rem 3rem; }
.sprints p { display: flex; flex-wrap: wrap; align-items: baseline; gap: .6rem; margin: 0; }
.sprint-tag { margin-left: .5rem; padding: .05rem .5rem; border: 1px solid var(--color-accent); border-radius: 999px; color: var(--color-accent); font-size: .75rem; white-space: nowrap; }
h2 { font-size: 1.05rem; margin: 0 0 .75rem; }
.points-figures { display: flex; flex-wrap: wrap; gap: 2rem; margin-bottom: .75rem; }
.points-figures div { display: flex; flex-direction: column; }
.points-figures strong { font-size: 1.7rem; line-height: 1.1; }
.points-figures strong.over { color: var(--color-danger); }
.points-figures span { color: var(--color-text-muted); font-size: .85rem; }
.bar { display: flex; height: .6rem; border-radius: 999px; background: var(--color-control); overflow: hidden; }
.seg { display: block; height: 100%; }
.seg-done { background: var(--color-success); }
.seg-progress { background: var(--color-accent); }
.seg-over { background: var(--color-danger); }
.settings-row { margin-top: 1rem; }
.settings-status { margin: .5rem 0 0; min-height: 1.25rem; }
.settings-pair { display: flex; flex-wrap: wrap; gap: 1rem; }
.settings-pair label { flex: 1 1 14rem; }
.dates { margin: 0 0 .75rem; }
label { display: flex; flex-direction: column; gap: .35rem; color: var(--color-text-muted); font-size: .9rem; }
input[type="number"], input[type="text"], input[type="search"], input[type="date"] { padding: .55rem .7rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; min-width: 0; box-sizing: border-box; }
label.wide input, .search-row .grow input { width: 100%; }
.search-row { display: flex; flex-wrap: wrap; align-items: end; gap: .75rem; }
.search-row .grow { flex: 1 1 18rem; }
.results, .planned { list-style: none; margin: 1rem 0 0; padding: 0; display: flex; flex-direction: column; gap: .5rem; }
.results li { display: flex; align-items: center; justify-content: space-between; gap: 1rem; padding: .5rem 0; border-top: 1px solid var(--color-border); }
.ticket-main { min-width: 0; overflow-wrap: anywhere; }
.planned { margin-top: 0; }
.planned-item { padding: 0; }
.planned-row { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; padding: .85rem 1.25rem; }
.planned-row .ticket-main { flex: 1 1 16rem; }
.points-input input { width: 5rem; }
.empty { padding: 1.5rem; text-align: center; border: 1px dashed var(--color-border); border-radius: var(--radius-md); color: var(--color-text-muted); }
/* As many columns as fit; the rest wrap onto a new row. */
.board { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: var(--space-md); align-items: start; }
.column { display: flex; flex-direction: column; gap: .75rem; padding: .75rem; border-radius: var(--radius-md); background: var(--color-surface); }
.ticket-card p { margin: .4rem 0; overflow-wrap: anywhere; }
.ticket-card { padding-bottom: 0; }
.ticket-foot { display: flex; justify-content: flex-end; align-items: center; padding-bottom: .75rem; font-size: .85rem; }
.foot-actions { display: flex; gap: 1rem; }
.link { background: none; border: 0; color: var(--color-accent); cursor: pointer; padding: 0; font: inherit; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
