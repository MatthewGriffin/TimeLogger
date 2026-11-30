<template>
  <div class="ticket-page page-shell">
    <div class="page-header">
      <div>
        <h1>SBOM Tickets</h1>
        <p class="page-sub">Vulnerability tickets for EPR and EPR Microservices, from your Jira links. Select one to open it in Jira.</p>
      </div>
      <div class="header-actions">
        <button v-for="view in shownLinks" :key="view.id" class="btn" type="button" @click="open(view.link)">Open {{ view.label }} in Jira ↗</button>
        <button class="btn" type="button" :disabled="loading" @click="load(true)">{{ loading ? 'Refreshing…' : '↻ Refresh' }}</button>
      </div>
    </div>

    <div class="page-body ticket-body">
      <div v-if="error" class="notice error" role="alert">{{ error }}</div>
      <div v-for="warning in warnings" :key="warning" class="notice error" role="alert">{{ warning }}</div>

      <section class="card controls" aria-label="SBOM ticket filters">
        <div class="views" role="group" aria-label="Product">
          <button
            v-for="option in options"
            :key="option.id"
            class="btn view"
            type="button"
            :aria-pressed="selected === option.id"
            @click="selectView(option.id)"
          >
            {{ option.label }} <span class="view-count">{{ countFor(option.id) }}</span>
          </button>
        </div>
        <label class="mine">
          <input type="checkbox" :checked="mineOnly" @change="setMineOnly(($event.target as HTMLInputElement).checked)">
          <span>Show just mine</span>
        </label>
        <span class="muted count" role="status">
          {{ visible.length }} shown · {{ inView.length }} in the {{ selected === ALL_VIEWS ? 'filters' : 'filter' }} · {{ mineCount }} assigned to you<template v-if="refreshedLabel"> · {{ refreshedLabel }}</template>
        </span>
        <div class="filters">
          <label v-for="view in views" :key="view.id" class="filter">
            <span>{{ view.label }} Jira filter (number or link, empty for the default)</span>
            <input v-model="filterText[view.id]" type="text" @change="saveFilter(view.id)">
          </label>
        </div>
      </section>

      <p v-if="loading && !tickets.length" class="empty">Loading SBOM tickets…</p>
      <p v-else-if="!visible.length && !error" class="empty">
        {{ mineOnly && inView.length ? 'None of these SBOM tickets are assigned to you. Turn off Show just mine to see all of them.' : 'No SBOM tickets found.' }}
      </p>

      <ul v-else class="tickets" aria-label="SBOM tickets">
        <li v-for="ticket in visible" :key="ticket.key">
          <TicketCard :ticket="ticket" show-priority @open="open" />
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, watch } from 'vue'
import TicketCard from '@/features/support-tickets/TicketCard.vue'
import { ALL_VIEWS, useSbomTickets } from './useSbomTickets'

const { visible, inView, tickets, views, selected, mineOnly, mineCount, countFor, loading, error, warnings, fetchedAt, load, loadSettings, selectView, setFilter, setMineOnly, open } = useSbomTickets()

const options = computed(() => [{ id: ALL_VIEWS, label: 'All' }, ...views.value])
// One "Open in Jira" per product being shown, since each has its own link.
const shownLinks = computed(() => views.value.filter(view => view.link && (selected.value === ALL_VIEWS || selected.value === view.id)))

const filterText = reactive<Record<string, string>>({})
// Only a saved value that changed is copied in, so a refresh doesn't undo typing.
watch(() => views.value.map(view => [view.id, view.value]), (next, previous) => {
  for (const [id, value] of next) {
    if (previous?.find(entry => entry[0] === id)?.[1] !== value) filterText[id] = value
  }
}, { immediate: true })
const saveFilter = async (id: string) => {
  const saved = await setFilter(id, (filterText[id] || '').trim())
  // Clearing the box brings back the default link, even if it was already in use.
  if (saved) filterText[id] = views.value.find(view => view.id === id)?.value || ''
}

const refreshedLabel = computed(() => fetchedAt.value ? `updated ${fetchedAt.value.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '')

const REFRESH_EVERY_MS = 5 * 60 * 1000
let timer: ReturnType<typeof setInterval> | undefined

onMounted(async () => {
  await loadSettings()
  await load()
  timer = setInterval(() => { if (!(document.activeElement instanceof HTMLInputElement)) void load(true) }, REFRESH_EVERY_MS)
})
onUnmounted(() => clearInterval(timer))
</script>

<style scoped src="../support-tickets/ticket-page.css"></style>
<style scoped>
.views { display: flex; flex-wrap: wrap; gap: .4rem; }
.view[aria-pressed="true"] { border-color: var(--color-accent); background: var(--color-accent-muted); color: var(--color-accent); }
.view-count { margin-left: .25rem; font-size: .8rem; color: var(--color-text-muted); }
.filters { flex-basis: 100%; display: flex; flex-direction: column; gap: .75rem; }
.filters .filter { flex: none; }
</style>
