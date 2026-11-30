<template>
  <div class="ticket-page page-shell">
    <div class="page-header">
      <div>
        <h1>Support Tickets</h1>
        <p class="page-sub">The 4th line support tickets in your Jira filter, passed between developers. Select one to open it in Jira.</p>
      </div>
      <div class="header-actions">
        <button v-if="settings.filterLink" class="btn" type="button" @click="open(settings.filterLink)">Open filter in Jira ↗</button>
        <button class="btn" type="button" :disabled="loading" @click="load(true)">{{ loading ? 'Refreshing…' : '↻ Refresh' }}</button>
      </div>
    </div>

    <div class="page-body ticket-body">
      <div v-if="error" class="notice error" role="alert">{{ error }}</div>

      <section class="card controls" aria-label="Support ticket filters">
        <label class="mine">
          <input type="checkbox" :checked="mineOnly" @change="setMineOnly(($event.target as HTMLInputElement).checked)">
          <span>Show just mine</span>
        </label>
        <span class="muted count" role="status">
          {{ visible.length }} shown · {{ tickets.length }} in the filter · {{ mineCount }} assigned to you<template v-if="refreshedLabel"> · {{ refreshedLabel }}</template>
        </span>
        <label class="filter">
          <span>Jira filter (number or link)</span>
          <input v-model="filterText" type="text" placeholder="e.g. 80556 or https://your-site.atlassian.net/issues/?filter=80556" @change="saveFilter">
        </label>
      </section>

      <p v-if="loading && !tickets.length" class="empty">Loading support tickets…</p>
      <p v-else-if="!visible.length && !error" class="empty">
        {{ mineOnly && tickets.length ? 'None of the support tickets are assigned to you. Turn off Show just mine to see all of them.' : 'No support tickets in the filter.' }}
      </p>

      <ul v-else class="tickets" aria-label="Support tickets">
        <li v-for="ticket in visible" :key="ticket.key">
          <TicketCard :ticket="ticket" @open="open" />
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import TicketCard from './TicketCard.vue'
import { useSupportTickets } from './useSupportTickets'

const { visible, tickets, settings, mineOnly, mineCount, loading, error, fetchedAt, load, loadSettings, setFilter, setMineOnly, open } = useSupportTickets()

const filterText = ref('')
watch(settings, value => { filterText.value = value.filterUrl || value.filterId }, { immediate: true })
const saveFilter = () => setFilter(filterText.value.trim())

const refreshedLabel = computed(() => fetchedAt.value ? `updated ${fetchedAt.value.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '')

// Tickets get passed on all the time, so the list brings itself up to date
// without interrupting anyone typing in the filter box.
const REFRESH_EVERY_MS = 5 * 60 * 1000
let timer: ReturnType<typeof setInterval> | undefined

onMounted(async () => {
  await loadSettings()
  await load()
  timer = setInterval(() => { if (!(document.activeElement instanceof HTMLInputElement)) void load(true) }, REFRESH_EVERY_MS)
})
onUnmounted(() => clearInterval(timer))
</script>

<style scoped src="./ticket-page.css"></style>
