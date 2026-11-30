import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'Dashboard',
    component: () => import('@/features/dashboard/Dashboard.vue'),
    meta: { title: 'Dashboard' }
  },
  {
    path: '/entries',
    name: 'DailyEntries',
    component: () => import('@/features/entries/DailyEntries.vue'),
    meta: { title: 'Daily Entries' }
  },
  {
    path: '/notes',
    name: 'Notes',
    component: () => import('@/features/notes/Notes.vue'),
    meta: { title: 'Notes' }
  },
  {
    path: '/scrum',
    name: 'Scrum',
    component: () => import('@/features/scrum/Scrum.vue'),
    meta: { title: 'Daily Scrum' }
  },
  {
    path: '/calendar',
    name: 'Calendar',
    component: () => import('@/features/calendar/Calendar.vue'),
    meta: { title: 'Calendar' }
  },
  {
    path: '/submit',
    name: 'Submit',
    component: () => import('@/features/submit/Submit.vue'),
    meta: { title: 'Submit Time' }
  },
  {
    path: '/tempo',
    redirect: '/submit'
  },
  {
    path: '/notifications',
    name: 'Notifications',
    component: () => import('@/features/notifications/Notifications.vue'),
    meta: { title: 'Notifications' }
  },
  {
    path: '/sprint-planning',
    name: 'SprintPlanning',
    component: () => import('@/features/sprint-planning/SprintPlanning.vue'),
    meta: { title: 'Sprint Planning' }
  },
  {
    path: '/support-tickets',
    name: 'SupportTickets',
    component: () => import('@/features/support-tickets/SupportTickets.vue'),
    meta: { title: 'Support Tickets' }
  },
  {
    path: '/sbom-tickets',
    name: 'SbomTickets',
    component: () => import('@/features/sbom-tickets/SbomTickets.vue'),
    meta: { title: 'SBOM Tickets' }
  },
  {
    path: '/pull-requests',
    name: 'PullRequests',
    component: () => import('@/features/pull-requests/PullRequests.vue'),
    meta: { title: 'Pull Requests' }
  },
  {
    path: '/settings',
    name: 'Settings',
    component: () => import('@/features/settings/Settings.vue'),
    meta: { title: 'Settings' }
  },
  {
    path: '/oauth',
    name: 'MicrosoftOAuth',
    component: () => import('@/features/auth/MicrosoftOAuth.vue'),
    meta: { title: 'Microsoft Authentication' }
  },
  {
    // Without this an unknown hash renders an empty content area, so a stale
    // deep link or a mistyped tray navigation leaves a blank window with no
    // indication of what went wrong.
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    redirect: '/'
  }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes
})

router.beforeEach((to, _from, next) => {
  document.title = `Workbench - ${String(to.meta.title) || 'App'}`
  next()
})

export default router

