<template>
  <button class="ticket" type="button" :title="`Open ${ticket.key} in Jira`" @click="emit('open', ticket.url)">
    <span class="ticket-top">
      <strong class="key">{{ ticket.key }}</strong>
      <span class="status" :class="`status-${ticket.statusGroup}`">{{ ticket.status }}</span>
      <span v-if="ticket.supportRank !== null" class="aside" title="Support rank">Rank {{ ticket.supportRank }}</span>
      <span v-else-if="showPriority && ticket.priority" class="aside" title="Priority">{{ ticket.priority }}</span>
    </span>
    <span class="summary">{{ ticket.summary }}</span>
    <span class="meta">
      <span><em>Reporter</em> {{ ticket.reporter || '—' }}</span>
      <span><em>Assignee</em> {{ ticket.assignee || 'Unassigned' }}<template v-if="ticket.isMine"> (you)</template></span>
      <span><em>Product</em> {{ ticket.product || '—' }}</span>
      <span><em>Module</em> {{ ticket.module || '—' }}</span>
    </span>
  </button>
</template>

<script setup lang="ts">
import type { SupportTicket } from './useSupportTickets'

defineProps<{ ticket: SupportTicket; showPriority?: boolean }>()
const emit = defineEmits<{ open: [url: string] }>()
</script>

<style scoped>
.ticket { width: 100%; display: flex; flex-direction: column; gap: .4rem; text-align: left; padding: 1rem 1.25rem; border: 1px solid var(--color-border); border-radius: var(--radius-md); background: var(--color-surface-raised); color: var(--color-text); font: inherit; cursor: pointer; }
.ticket:hover, .ticket:focus-visible { border-color: var(--color-accent); }
.ticket-top { display: flex; flex-wrap: wrap; align-items: center; gap: .6rem; }
.key { color: var(--color-accent); }
.summary { overflow-wrap: anywhere; }
.aside { margin-left: auto; font-size: .85rem; color: var(--color-text-muted); }
.meta { display: flex; flex-wrap: wrap; gap: .25rem 1.5rem; font-size: .88rem; color: var(--color-text-muted); }
.meta em { font-style: normal; font-size: .75rem; text-transform: uppercase; letter-spacing: .03em; margin-right: .3rem; opacity: .8; }
.status { padding: .12rem .6rem; border-radius: 999px; font-size: .8rem; border: 1px solid currentColor; }
.status-customer { color: var(--color-warning, #b7791f); }
.status-dev { color: var(--color-accent); }
.status-blocked { color: var(--color-danger); }
.status-review { color: var(--color-success); }
.status-investigating { color: var(--color-text); }
.status-other { color: var(--color-text-muted); }
</style>
