/**
 * SBOM tickets.
 *
 * Lists the vulnerability tickets for each product that has its own Jira link.
 * Nothing is written back to Jira.
 */
import { db } from '../index.js';
import { resolveJiraCredentials, getCurrentAccount } from './jira-tempo-auth.js';
import { parseFilterId, supportFields, searchTickets, shapeTicket } from './support-tickets.js';

const SETTINGS_KEY = 'sbom_tickets_settings';
const DEFAULT_FILTER_ID = '81465';
const LIST_CACHE_MS = 60 * 1000;

const defaultJql = product => 'project != VULN and labels = Vulnerability and priority not in (low, medium) and created > 2025-04-29 ' +
  'and "product and module[select list (cascading)]" != EMPTY and statusCategory not in (Done) ' +
  `and "Product and Module" = ${product} order by created asc`;

const VIEWS = [
  { id: 'epr', label: 'EPR', jql: defaultJql('EPR') },
  { id: 'eprMicroservices', label: 'EPR Microservices', jql: defaultJql('"EPR Microservices"') }
];

const fail = (action, error) => ({ success: false, message: `Could not ${action}: ${error.message}` });

/**
 * What to search for, from a filter number or a Jira link. A link's own jql= wins
 * over its filter=: Jira adds it when the search differs from the saved filter,
 * so two links to one filter can list different tickets. Null if neither is there.
 */
export function parseSbomSource(input) {
  const text = String(input || '').trim();
  const isLink = /^https?:\/\//i.test(text);
  if (isLink) {
    try {
      const jql = new URL(text).searchParams.get('jql')?.trim();
      if (jql) return { jql, link: text, filterId: '' };
    } catch { return null; }
  }
  const filterId = parseFilterId(text);
  if (!filterId) return null;
  return { jql: `filter = ${filterId}`, link: isLink ? text : '', filterId };
}

function readStored() {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(SETTINGS_KEY);
    return (row?.value ? JSON.parse(row.value) : {}) || {};
  } catch { return {}; }
}

/** Each view with the search it runs: the saved number or link, else the default. */
function readViews(baseUrl) {
  const stored = readStored();
  return VIEWS.map(view => {
    const saved = typeof stored[view.id] === 'string' ? stored[view.id] : '';
    const source = parseSbomSource(saved);
    const jql = source?.jql || view.jql;
    const builtLink = !baseUrl ? '' : source?.filterId
      ? `${baseUrl}/issues/?filter=${source.filterId}`
      : `${baseUrl}/issues/?filter=${DEFAULT_FILTER_ID}&jql=${encodeURIComponent(jql)}`;
    const link = source?.link || builtLink;
    return { id: view.id, label: view.label, jql, link, value: source ? saved : link };
  });
}

const publicViews = views => views.map(({ jql, ...view }) => view);

let listCache = null;

export const clearSbomTicketCache = () => { listCache = null; };

export const tools = [
  {
    name: 'sbom_tickets_list',
    description: 'List the SBOM vulnerability tickets for EPR and EPR Microservices, with their reporter, assignee, priority, module and status',
    parameters: { type: 'object', properties: { refresh: { type: 'boolean' } }, required: [] },
    handler: async (args = {}) => {
      try {
        const credentials = resolveJiraCredentials({});
        const views = readViews(credentials.baseUrl);
        const key = JSON.stringify([credentials.baseUrl, views.map(view => view.jql)]);
        if (!args.refresh && listCache?.key === key && Date.now() - listCache.at < LIST_CACHE_MS) {
          return { success: true, ...listCache.value, views: publicViews(views) };
        }
        const fieldIds = await supportFields(credentials);
        const account = await getCurrentAccount(credentials).catch(() => null);
        // One product's broken link shouldn't hide the other's tickets.
        const results = await Promise.all(views.map(view => searchTickets(credentials, view.jql, fieldIds)
          .then(found => ({ view, ...found }))
          .catch(error => ({ view, issues: [], truncated: false, error }))));
        if (results.every(result => result.error)) throw results[0].error;

        const byKey = new Map();
        for (const { view, issues } of results) {
          for (const issue of issues) {
            const ticket = byKey.get(issue.key) ||
              { ...shapeTicket(issue, fieldIds, credentials, account?.accountId), created: String(issue.fields?.created || ''), views: [] };
            ticket.views.push(view.id);
            byKey.set(issue.key, ticket);
          }
        }
        const value = {
          // Oldest first, as the links order them, across both products.
          tickets: [...byKey.values()].sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0)),
          problems: results.filter(result => result.error).map(result => ({ id: result.view.id, label: result.view.label, message: result.error.message })),
          truncated: results.filter(result => result.truncated).map(result => result.view.id),
          fetchedAt: new Date().toISOString()
        };
        // A partial answer isn't kept, so the next load tries the failed search again.
        if (!value.problems.length) listCache = { key, at: Date.now(), value };
        return { success: true, ...value, views: publicViews(views) };
      } catch (error) { return fail('load the SBOM tickets', error); }
    }
  },
  {
    name: 'sbom_tickets_settings',
    description: 'Get or set the Jira filter number or link for one SBOM product view (empty goes back to the default)',
    parameters: { type: 'object', properties: { view: { type: 'string', enum: VIEWS.map(view => view.id) }, filter: { type: 'string' } }, required: [] },
    handler: async (args = {}) => {
      try {
        if (args.filter !== undefined) {
          if (!VIEWS.some(view => view.id === args.view)) return { success: false, message: 'Choose which product the filter is for' };
          const text = String(args.filter || '').trim();
          if (text && !parseSbomSource(text)) return { success: false, message: 'Enter a Jira filter number, or a link containing filter=… or jql=…' };
          const stored = readStored();
          if (text) stored[args.view] = text;
          else delete stored[args.view];
          db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
            .run(SETTINGS_KEY, JSON.stringify(stored));
          clearSbomTicketCache();
        }
        let baseUrl = '';
        try { baseUrl = resolveJiraCredentials({}).baseUrl; } catch { /* Jira not set up yet */ }
        return { success: true, views: publicViews(readViews(baseUrl)) };
      } catch (error) { return fail('save the SBOM filter', error); }
    }
  }
];
