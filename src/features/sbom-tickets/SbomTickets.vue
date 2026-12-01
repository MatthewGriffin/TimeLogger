<template>
  <div class="ticket-page page-shell">
    <div class="page-header">
      <div>
        <h1>SBOM Tickets</h1>
        <p class="page-sub">The unfinished vulnerability tickets in your Jira filter. Select one to open it in Jira.</p>
      </div>
      <div class="header-actions">
        <button v-if="jiraLink" class="btn" type="button" title="These products' unfinished tickets in Jira" @click="open(jiraLink)">Open in Jira ↗</button>
        <button class="btn" type="button" :disabled="loading" @click="load(true)">{{ loading ? 'Refreshing…' : '↻ Refresh' }}</button>
      </div>
    </div>

    <div class="page-body ticket-body">
      <div v-if="error" class="notice error" role="alert">{{ error }}</div>
      <div v-if="truncated" class="notice error" role="alert">The filter has more tickets than can be shown, so only the oldest 3,000 are listed.</div>

      <section class="card controls" aria-label="SBOM ticket filters">
        <label class="filter">
          <span>Jira filter (number or link)</span>
          <input v-model="filterText" type="text" placeholder="e.g. 81465 or https://your-site.atlassian.net/issues/?filter=81465" @change="saveFilter">
        </label>

        <div class="products" role="group" aria-label="Products">
          <span class="products-label">Products</span>
          <button class="btn chip" type="button" :aria-pressed="!filters.products.length" @click="allProducts">All</button>
          <button
            v-for="product in productOptions"
            :key="product.name"
            class="btn chip"
            type="button"
            :aria-pressed="filters.products.includes(product.name)"
            @click="toggleProduct(product.name)"
          >
            {{ product.name }} <span class="chip-count">{{ product.count }}</span>
          </button>
        </div>

        <label class="search">
          <span>Search</span>
          <input v-model="filters.search" type="text" placeholder="Ticket number, summary, module or person">
        </label>
        <label>
          <span>Module</span>
          <select v-model="filters.module">
            <option value="">Any module</option>
            <option v-for="module in moduleOptions" :key="module" :value="module">{{ module }}</option>
          </select>
        </label>
        <label>
          <span>Status</span>
          <select v-model="filters.status">
            <option value="">Any status</option>
            <option v-for="status in statusOptions" :key="status" :value="status">{{ status }}</option>
          </select>
        </label>
        <label>
          <span>Priority</span>
          <select v-model="filters.priority">
            <option value="">Any priority</option>
            <option v-for="priority in priorityOptions" :key="priority" :value="priority">{{ priority }}</option>
          </select>
        </label>

        <div class="summary-row">
          <label class="mine">
            <input v-model="filters.mineOnly" type="checkbox">
            <span>Show just mine</span>
          </label>
          <span class="muted count" role="status">
            {{ visible.length }} shown · {{ tickets.length }} in the filter<template v-if="refreshedLabel"> · {{ refreshedLabel }}</template>
          </span>
          <button v-if="narrowed" class="btn" type="button" @click="clearNarrowing">Clear search and options</button>
        </div>
      </section>

      <p v-if="loading && !tickets.length" class="empty">Loading SBOM tickets…</p>
      <p v-else-if="!visible.length && !error" class="empty">
        {{ hiddenByMine ? `None of these are assigned to you. Turn off Show just mine to see ${hiddenByMine === 1 ? 'the 1 that matches' : `all ${hiddenByMine} that match`}.` : 'No SBOM tickets match.' }}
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
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import TicketCard from '@/features/support-tickets/TicketCard.vue'
import { useSbomTickets } from './useSbomTickets'

const {
  tickets, visible, settings, filters, productOptions, moduleOptions, statusOptions, priorityOptions, hiddenByMine,
  narrowed, clearNarrowing, toggleProduct, allProducts, jiraLink, loading, error, truncated, fetchedAt,
  load, loadSettings, setFilter, open
} = useSbomTickets()

const filterText = ref('')
watch(() => settings.value.filterId, value => { filterText.value = value }, { immediate: true })
const saveFilter = async () => {
  // A pasted link is shown back as the number, which is all that's kept of it.
  if (await setFilter(filterText.value.trim())) filterText.value = settings.value.filterId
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
.controls .filter { flex: 1 1 100%; }
.products { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: .4rem; }
.products-label { color: var(--color-text-muted); font-size: .9rem; margin-right: .25rem; }
.chip { padding: .3rem .7rem; font-size: .85rem; border-radius: 999px; }
.chip[aria-pressed="true"] { border-color: var(--color-accent); background: var(--color-accent-muted); color: var(--color-accent); }
.chip-count { margin-left: .2rem; font-size: .75rem; color: var(--color-text-muted); }
.search { flex: 1 1 18rem; }
select { padding: .55rem .7rem; max-width: 18rem; border: 1px solid var(--color-border); border-radius: var(--radius-sm); background: var(--color-surface); color: var(--color-text); font: inherit; }
.summary-row { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: .75rem 1.5rem; }
</style>
