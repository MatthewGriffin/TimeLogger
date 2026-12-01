/**
 * SBOM tickets.
 *
 * Lists the unfinished vulnerability tickets of one saved Jira filter. The page
 * narrows them by product and so on, so one filter serves every product.
 * Nothing is written back to Jira.
 */
import { db } from '../index.js';
import { resolveJiraCredentials, getCurrentAccount } from './jira-tempo-auth.js';
import { parseFilterId, supportFields, searchTickets, shapeTicket } from './support-tickets.js';

const SETTINGS_KEY = 'sbom_tickets_settings';
const DEFAULT_FILTER_ID = '81465';
// Every product comes back together, which is far more than one support filter.
const MAX_TICKETS = 3000;
// That takes several requests, so the answer is kept until the page's next refresh.
const LIST_CACHE_MS = 5 * 60 * 1000;

const fail = (action, error) => ({ success: false, message: `Could not ${action}: ${error.message}` });

/** The filter's tickets that aren't finished, oldest first. */
export const sbomJql = filterId => `filter = ${filterId} AND statusCategory != Done ORDER BY created ASC`;

function readSettings() {
  let stored = {};
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTINGS_KEY);
    stored = (row?.value ? JSON.parse(row.value) : {}) || {};
  } catch { /* fall back to the default filter */ }
  return { filterId: /^\d+$/.test(String(stored.filterId || '')) ? String(stored.filterId) : DEFAULT_FILTER_ID };
}

function settingsView(baseUrl) {
  const { filterId } = readSettings();
  return { filterId, baseUrl, filterLink: baseUrl ? `${baseUrl}/issues/?filter=${filterId}` : '' };
}

let listCache = null;

export const clearSbomTicketCache = () => { listCache = null; };

export const tools = [
  {
    name: 'sbom_tickets_list',
    description: 'List the unfinished SBOM vulnerability tickets in the SBOM Jira filter, with their reporter, assignee, priority, product, module and status',
    parameters: { type: 'object', properties: { refresh: { type: 'boolean' } }, required: [] },
    handler: async (args = {}) => {
      try {
        const credentials = resolveJiraCredentials({});
        const { filterId } = readSettings();
        const key = `${credentials.baseUrl}|${filterId}`;
        if (!args.refresh && listCache?.key === key && Date.now() - listCache.at < LIST_CACHE_MS) {
          return { success: true, ...listCache.value, settings: settingsView(credentials.baseUrl) };
        }
        const fieldIds = await supportFields(credentials);
        const account = await getCurrentAccount(credentials).catch(() => null);
        const { issues, truncated } = await searchTickets(credentials, sbomJql(filterId), fieldIds, MAX_TICKETS);
        const value = {
          tickets: issues.map(issue => shapeTicket(issue, fieldIds, credentials, account?.accountId)),
          truncated,
          fetchedAt: new Date().toISOString()
        };
        listCache = { key, at: Date.now(), value };
        return { success: true, ...value, settings: settingsView(credentials.baseUrl) };
      } catch (error) { return fail('load the SBOM tickets', error); }
    }
  },
  {
    name: 'sbom_tickets_settings',
    description: 'Get or set the Jira filter the SBOM tickets come from (a filter number or a link containing filter=…; empty goes back to the default)',
    parameters: { type: 'object', properties: { filter: { type: 'string' } }, required: [] },
    handler: async (args = {}) => {
      try {
        if (args.filter !== undefined) {
          const text = String(args.filter || '').trim();
          // Only the number is kept: a link's own search is replaced by the page's options.
          const filterId = parseFilterId(text);
          if (text && !filterId) return { success: false, message: 'Enter a Jira filter number or a link containing filter=…' };
          db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
            .run(SETTINGS_KEY, JSON.stringify(filterId ? { filterId } : {}));
          clearSbomTicketCache();
        }
        let baseUrl = '';
        try { baseUrl = resolveJiraCredentials({}).baseUrl; } catch { /* Jira not set up yet */ }
        return { success: true, settings: settingsView(baseUrl) };
      } catch (error) { return fail('save the SBOM filter', error); }
    }
  }
];
