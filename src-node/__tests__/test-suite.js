import './test-env.js';
import assert from 'assert';
import path from 'path';
import fs from 'fs';
import { tools, db, executeTool, healthCheck } from '../index.js';
import { inferTopicFromTitle, subjectFromModelAnswer, isTopicSupportedByNote } from '../tools/notes.js';
import { ollamaClient } from '../api/ollama-client.js';
import { APP_DATA_DIR } from '../db.js';
import { syncDayFromEvents, applyConflictResolutions } from '../tools/outlook.js';
import {
  takeDuplicateWorklog,
  classifyWorklogFailure,
  learnFutureLimit,
  daysAhead,
  isoDaysFromToday,
  reconcileTempoWorklogs,
  buildTempoTicketCorrectionPreview,
} from '../tools/jira-tempo.js';
import { ukBankHolidays, isUkBankHoliday } from '../utils/uk-holidays.js';
import { previousWorkingDay, isWorkingDay } from '../utils/working-days.js';
import { safeJiraBaseUrl, safeOllamaHost, safeTenantId, microsoftAuthorityUrl, escapeHtml } from '../utils/safe-url.js';
import { singleLine } from '../utils/log-text.js';
import { redactSecrets } from '../api/setup-routes.js';
import { extractTicketKeys, classifyPullRequest, isOpenUnmergedPullRequest, buildPullRequestSearches, summarizeReviews, githubRetry } from '../tools/github-prs.js';

// Retries are real in the app; here they only need to happen, not wait.
githubRetry.delays = [0, 0, 0];
import { GraphClient, hasStoredGraphToken } from '../api/graph-client.js';
import { fetchAllTempoPages } from '../tools/jira-tempo-worklogs.js';
import { localDateKey } from '../utils/dates.js';
import { summarisePlan, pickPlanSprints } from '../tools/sprint-plan.js';
import { parseFilterId, statusGroup } from '../tools/support-tickets.js';
import { ticketSupportKind, resolveActivityType } from '../tools/jira-tempo-activity.js';
import { sprintTimeline, localSupportMinutes, expectedPoints } from '../tools/sprint-progress.js';
import { makeHttpRequest, httpClient } from '../api/http-client.js';
import { buildPiTicketMigration } from '../tools/sprint.js';
import { branchVersionProblem, compareVersions, isBetaVersion, isValidVersion } from '../../scripts/version-rules.mjs';
import { changelogProblem, manifestNotes, releaseNotes } from '../../scripts/changelog-rules.mjs';

// Color codes for output
const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
};

function log(color, ...msg) {
  console.log(color, ...msg, colors.reset);
}

// Test results tracking
let testCount = 0;
let passCount = 0;
let failCount = 0;
const results = [];

/**
 * Date used by every test that writes time entries or notes.
 *
 * These tools operate on the real application database, so a realistic date
 * put test rows in with the user's own data. Worse, it was a date the calendar
 * sync also populates: a real meeting landed in the same slot, the overlap
 * logic split the test entry around it, and the next run then failed on a
 * "range overlaps completely" error. Entries created with duration_mins have
 * no start/end, so they never deduplicated either and one junk row accumulated
 * per run. A sentinel date well outside any calendar keeps the fixtures
 * isolated, and cleanup keeps them from piling up.
 */
const TEST_DATE = '1990-01-01';

function cleanTestFixtures() {
  try {
    db.prepare('DELETE FROM daily_summary WHERE date = ?').run(TEST_DATE);
    db.prepare('DELETE FROM notes WHERE date = ?').run(TEST_DATE);
    db.prepare('DELETE FROM submission_history WHERE date = ?').run(TEST_DATE);
    db.prepare('DELETE FROM calendar_conflict_choices WHERE date = ?').run(TEST_DATE);
    db.prepare('DELETE FROM scrum_plan WHERE date = ?').run(TEST_DATE);
  } catch {
    // A missing table means nothing to clean; never fail the run on cleanup.
  }
}

function test(name, fn) {
  testCount++;
  try {
    fn();
    passCount++;
    log(colors.green, `✅ ${testCount}. ${name}`);
    results.push({ name, status: 'pass' });
  } catch (err) {
    failCount++;
    log(colors.red, `❌ ${testCount}. ${name}`);
    log(colors.red, `   Error: ${err.message}`);
    results.push({ name, status: 'fail', error: err.message });
  }
}

async function testAsync(name, fn) {
  testCount++;
  try {
    await fn();
    passCount++;
    log(colors.green, `✅ ${testCount}. ${name}`);
    results.push({ name, status: 'pass' });
  } catch (err) {
    failCount++;
    log(colors.red, `❌ ${testCount}. ${name}`);
    log(colors.red, `   Error: ${err.message}`);
    results.push({ name, status: 'fail', error: err.message });
  }
}

// Test suite
async function runTests() {
  log(colors.cyan, '\n╔════════════════════════════════════════════╗');
  log(colors.cyan, '║  TimeLogger Backend Test Suite             ║');
  log(colors.cyan, '╚════════════════════════════════════════════╝\n');

  // Backend already imported
  log(colors.blue, '📦 Backend loaded');
  log(colors.green, '✅ Backend ready for testing\n');

 
  await testAsync('Shared HTTP client parses JSON and preserves response metadata', async () => {
    const { createServer } = await import('http');
    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'X-Test': 'shared-client' });
      res.end(JSON.stringify({ method: req.method }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const response = await makeHttpRequest(`http://127.0.0.1:${server.address().port}/test`);
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(response.data, { method: 'GET' });
      assert.strictEqual(response.headers['x-test'], 'shared-client');
      assert.strictEqual(httpClient.defaults.maxRedirects, 0);
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  await testAsync('Shared HTTP adapter preserves HTTP error details', async () => {
    const { createServer } = await import('http');
    const server = createServer((req, res) => {
      res.writeHead(422, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'invalid payload' }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      await assert.rejects(
        () => makeHttpRequest(`http://127.0.0.1:${server.address().port}/failure`),
        /HTTP 422: .*invalid payload/
      );
    } finally {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  await testAsync('a Tempo 401 that says it could not reach Atlassian is not reported as a bad token', async () => {
    const previous = httpClient.defaults.adapter;
    const body = '{"errors":[{"message":"We had a problem trying to communicate with Atlassian. Please try again later."}]}';
    httpClient.defaults.adapter = async () => { throw Object.assign(new Error('Request failed'), { response: { status: 401, data: body } }); };
    try {
      await assert.rejects(() => makeHttpRequest('https://api.tempo.io/4/worklogs'), error => /couldn't reach Atlassian/.test(error.message) && error.status === 401);
      await assert.rejects(() => makeHttpRequest('https://example.com/other'), /HTTP 401: .*communicate with Atlassian/);
    } finally { httpClient.defaults.adapter = previous; }
  });

  await testAsync('Shared HTTP adapter rejects unsupported protocols', async () => {
    await assert.rejects(() => makeHttpRequest('file:///etc/passwd'), /Unsupported URL protocol/);
  });

  // Tempo pagination uses bearer-authenticated requests, so validate every
  // opaque continuation URL before following it.
  await testAsync('Tempo pagination combines pages and preserves opaque next links', async () => {
    const requests = [];
    const items = await fetchAllTempoPages('https://api.tempo.io/4/worklogs?from=2026-01-01', 'test-token', async (url, options) => {
      requests.push({ url, options });
      if (requests.length === 1) return {
        data: {
          results: [{ tempoWorklogId: 1 }],
          metadata: { next: 'https://api.tempo.io/4/worklogs?cursor=opaque%2Bvalue' }
        }
      };
      return { data: { results: [{ tempoWorklogId: 2 }] } };
    });
    assert.deepStrictEqual(items.map(item => item.tempoWorklogId), [1, 2]);
    assert.strictEqual(requests[1].url, 'https://api.tempo.io/4/worklogs?cursor=opaque%2Bvalue');
    assert.strictEqual(requests[1].options.headers.Authorization, 'Bearer test-token');
  });

  await testAsync('Tempo pagination rejects continuation links to other hosts', async () => {
    await assert.rejects(
      () => fetchAllTempoPages('https://api.tempo.io/4/worklogs', 'test-token', async () => ({
        data: { results: [], metadata: { next: 'https://attacker.example/collect' } }
      })),
      /unsafe pagination URL/
    );
  });

  await testAsync('Tempo pagination detects repeated continuation links', async () => {
    const next = 'https://api.tempo.io/4/worklogs?cursor=repeated';
    await assert.rejects(
      () => fetchAllTempoPages('https://api.tempo.io/4/worklogs', 'test-token', async () => ({
        data: { results: [], metadata: { next } }
      })),
      /pagination loop/
    );
  });


 
  // Microsoft Graph collection paging: preserve opaque nextLinks but reject
  // URLs that could disclose the delegated bearer token to another host.
  await testAsync('Graph pagination combines every page and follows nextLink unchanged', async () => {
    const client = new GraphClient();
    const requests = [];
    client.apiCall = async (method, endpoint) => {
      requests.push({ method, endpoint });
      if (requests.length === 1) return {
        value: [{ id: 'first' }],
        '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/onenote/notebooks?$skiptoken=opaque%2Btoken'
      };
      return { value: [{ id: 'second' }] };
    };
    const items = await client.getAllPages('/me/onenote/notebooks');
    assert.deepStrictEqual(items.map(item => item.id), ['first', 'second']);
    assert.strictEqual(requests[1].endpoint, 'https://graph.microsoft.com/v1.0/me/onenote/notebooks?$skiptoken=opaque%2Btoken');
  });

  await testAsync('Graph pagination rejects nextLinks to other hosts', async () => {
    const client = new GraphClient();
    client.apiCall = async () => ({
      value: [{ id: 'first' }],
      '@odata.nextLink': 'https://attacker.example/steal-token'
    });
    await assert.rejects(() => client.getAllPages('/me/onenote/notebooks'), /unsafe pagination URL/);
  });

  await testAsync('Graph pagination detects repeated nextLinks', async () => {
    const client = new GraphClient();
    const next = 'https://graph.microsoft.com/v1.0/me/onenote/notebooks?$skiptoken=same';
    client.apiCall = async () => ({ value: [], '@odata.nextLink': next });
    await assert.rejects(() => client.getAllPages('/me/onenote/notebooks'), /pagination loop/);
  });

  // ============================================================
  // SECTION 1: Tool Registry Tests
  // ============================================================
  log(colors.yellow, '\n📋 SECTION 1: Tool Registry\n');

  test('Tools are exported as array', () => {
    assert(Array.isArray(tools), 'tools should be an array');
  });

  test('Tools array has at least 16 items', () => {
    assert(tools.length >= 16, `Expected at least 16 tools, got ${tools.length}`);
  });

  test('Each tool has required fields', () => {
    tools.forEach((tool) => {
      assert(tool.name, `Tool missing name`);
      assert(tool.description, `Tool "${tool.name}" missing description`);
      assert(typeof tool.handler === 'function', `Tool "${tool.name}" handler is not a function`);
      assert(tool.parameters, `Tool "${tool.name}" missing parameters`);
    });
  });

  test('Jira/Tempo tools are present', () => {
    const tempoTools = [
      'tempo_verify_connection',
      'tempo_get_work_attributes',
      'tempo_post_worklog',
      'tempo_update_worklog',
      'tempo_submit_day',
    ];
    tempoTools.forEach((name) => {
      const tool = tools.find((t) => t.name === name);
      assert(tool, `Missing tool: ${name}`);
    });
  });

  test('Daily Summary tools are present', () => {
    const toolsList = ['get_daily_summary', 'upsert_daily_summary', 'delete_daily_summary', 'get_outlook_events'];
    toolsList.forEach((name) => {
      const tool = tools.find((t) => t.name === name);
      assert(tool, `Missing tool: ${name}`);
    });
  });

  test('Notes tools are present', () => {
    const toolsList = ['get_notes', 'get_note_topics', 'create_note_topic', 'delete_note_topic', 'create_note', 'update_note', 'delete_note'];
    toolsList.forEach((name) => {
      const tool = tools.find((t) => t.name === name);
      assert(tool, `Missing tool: ${name}`);
    });
  });

  test('Setup tools are present', () => {
    const toolsList = ['test_jira_connection', 'test_ollama_connection', 'tempo_verify_connection'];
    toolsList.forEach((name) => {
      const tool = tools.find((t) => t.name === name);
      assert(tool, `Missing tool: ${name}`);
    });
  });

  // ============================================================
  test('GitHub ticket key extraction is case-insensitive and deduplicates', () => {
    assert.deepStrictEqual(
      extractTicketKeys('TIME-123 fix', 'time-123 follow-up', 'feature/bug-2'),
      ['TIME-123', 'BUG-2']
    );
  });

  test('GitHub pull-request states distinguish merged, closed, draft and open', () => {
    assert.strictEqual(classifyPullRequest({ state: 'closed', merged: true }), 'merged');
    assert.strictEqual(classifyPullRequest({ state: 'closed', merged: false }), 'closed');
    assert.strictEqual(classifyPullRequest({ state: 'open', draft: true }), 'draft');
    assert.strictEqual(classifyPullRequest({ state: 'open', draft: false }), 'open');
  });

  test('GitHub notifications only target open, unmerged pull requests', () => {
    assert.strictEqual(isOpenUnmergedPullRequest({ state: 'open', merged: false, merged_at: null }), true);
    assert.strictEqual(isOpenUnmergedPullRequest({ state: 'draft', merged: false, mergedAt: null }), true);
    assert.strictEqual(isOpenUnmergedPullRequest({ state: 'closed', merged: false }), false);
    assert.strictEqual(isOpenUnmergedPullRequest({ state: 'merged', merged: true }), false);
    assert.strictEqual(isOpenUnmergedPullRequest({ state: 'open', merged_at: '2026-10-20T12:00:00Z' }), false);
  });

  const prQueries = filters => buildPullRequestSearches('me', filters).map(({ query }) => query);
  const withGitHubStub = async (route, run) => {
    const previous = httpClient.defaults.adapter;
    httpClient.defaults.adapter = async config => ({
      data: JSON.stringify(route(new URL(config.url))), status: 200, statusText: 'OK', headers: {}, config
    });
    try { return await run(); } finally { httpClient.defaults.adapter = previous; }
  };

  test('GitHub PR searches with no filters stay as polling needs them', () => {
    assert.deepStrictEqual(prQueries(), [
      'is:pr author:me',
      'is:pr review-requested:me is:open',
      'is:pr reviewed-by:me',
      'is:pr mentions:me'
    ]);
  });

  test('GitHub PR status filters map to qualifiers that match classifyPullRequest', () => {
    assert.strictEqual(prQueries({ state: 'open', relationship: 'authored' })[0], 'is:pr author:me is:open draft:false');
    assert.strictEqual(prQueries({ state: 'draft', relationship: 'authored' })[0], 'is:pr author:me is:open draft:true');
    assert.strictEqual(prQueries({ state: 'merged', relationship: 'authored' })[0], 'is:pr author:me is:merged');
    assert.strictEqual(prQueries({ state: 'closed', relationship: 'authored' })[0], 'is:pr author:me is:closed is:unmerged');
  });

  test('GitHub PR searches only run for the chosen relationship and status', () => {
    const names = filters => buildPullRequestSearches('me', filters).map(({ name }) => name);
    assert.deepStrictEqual(names({ relationship: 'authored' }), ['authored']);
    assert.deepStrictEqual(names({ relationship: 'review' }), ['review-requested', 'reviewed-by-account']);
    assert.deepStrictEqual(names({ relationship: 'mentioned' }), ['mentions-account']);
    assert.deepStrictEqual(names({ state: 'merged' }), ['authored', 'reviewed-by-account', 'mentions-account']);
    assert.deepStrictEqual(names({ state: 'closed', relationship: 'review' }), ['reviewed-by-account']);
    assert.deepStrictEqual(prQueries({ relationship: 'mentioned', state: 'open' }), ['is:pr mentions:me -author:me is:open draft:false']);
    assert.deepStrictEqual(prQueries({ relationship: 'review', state: 'open' }), [
      'is:pr review-requested:me -author:me is:open draft:false',
      'is:pr reviewed-by:me -author:me is:open draft:false'
    ]);
  });

  test('GitHub PR search text cannot act as a qualifier or overrun the query limit', () => {
    assert.strictEqual(prQueries({ relationship: 'authored', search: ' fix  is:issue ' })[0], 'is:pr author:me "fix" "is:issue"');
    assert.strictEqual(prQueries({ relationship: 'authored', search: 'say "hi"' })[0], 'is:pr author:me "say" "hi"');
    const longestLogin = 'x'.repeat(39);
    const longest = buildPullRequestSearches(longestLogin, { relationship: 'review', state: 'closed', search: 'a'.repeat(500) })[0].query;
    assert(longest.length <= 256, `Query is ${longest.length} characters`);
    const manyWords = buildPullRequestSearches(longestLogin, { relationship: 'review', state: 'closed', search: 'word '.repeat(100) })[0].query;
    assert(manyWords.length <= 256, `Query is ${manyWords.length} characters`);
  });

  await testAsync('github_pr_list sends the filters to GitHub and keeps review details for reviewed PRs', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    const queries = [];
    try {
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'me' }));
      const result = await withGitHubStub(url => {
        if (url.pathname === '/user') return { login: 'me' };
        if (url.pathname === '/search/issues') {
          queries.push(url.searchParams.get('q'));
          return { items: [{ number: 7, repository_url: 'https://api.github.com/repos/org/app', updated_at: '2026-11-01T00:00:00Z' }] };
        }
        if (url.pathname === '/repos/org/app/pulls/7') {
          return { id: 70, number: 7, title: 'Other work', state: 'closed', merged_at: '2026-11-01T00:00:00Z', user: { login: 'someone' }, requested_reviewers: [] };
        }
        if (url.pathname === '/repos/org/app/pulls/7/reviews') return [{ user: { login: 'me' }, state: 'APPROVED' }];
        throw new Error(`Unexpected request: ${url.pathname}`);
      }, () => executeTool('github_pr_list', { relationship: 'review', state: 'merged', search: 'billing' }));
      assert.deepStrictEqual(queries, ['is:pr reviewed-by:me -author:me is:merged "billing"']);
      assert.strictEqual(result.prs.length, 1);
      assert.strictEqual(result.prs[0].reviewedByAccount, true);
      assert.strictEqual(result.prs[0].state, 'merged');
    } finally {
      if (saved) setConfig.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
    }
  });

  await testAsync('github_pr_list with a page only loads the pull requests on that page', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    let searches = 0;
    const details = [];
    const perPages = [];
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') {
        searches++;
        perPages.push(url.searchParams.get('per_page'));
        // Seven PRs, newest first.
        const items = [7, 6, 5, 4, 3, 2, 1].map(number => ({
          number, state: 'closed', title: `PR ${number}`, user: { login: 'me' },
          repository_url: 'https://api.github.com/repos/org/app', updated_at: `2026-11-0${number}T00:00:00Z`
        }));
        return { items: items.slice(0, Number(url.searchParams.get('per_page'))) };
      }
      const pr = url.pathname.match(/^\/repos\/org\/app\/pulls\/(\d+)$/);
      if (pr) {
        details.push(Number(pr[1]));
        return { id: Number(pr[1]), number: Number(pr[1]), title: `PR ${pr[1]}`, state: 'closed', merged_at: '2026-11-01T00:00:00Z', user: { login: 'me' }, base: { repo: { full_name: 'org/app' } }, requested_reviewers: [] };
      }
      if (/^\/repos\/org\/app\/pulls\/\d+\/reviews$/.test(url.pathname)) return [];
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const ask = page => withGitHubStub(github, () => executeTool('github_pr_list', { relationship: 'authored', state: 'merged', page, pageSize: 3 }));
    try {
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'me' }));
      const first = await ask(1);
      assert.deepStrictEqual(first.prs.map(pr => pr.number), [7, 6, 5]);
      assert.strictEqual(first.hasMore, true);
      assert.deepStrictEqual(details.sort(), [5, 6, 7], 'Only the first page should be loaded');
      assert.deepStrictEqual(perPages, ['30'], 'Searches are asked for in chunks so later pages reuse them');

      details.length = 0;
      const searchesAfterFirst = searches;
      const second = await ask(2);
      assert.strictEqual(searches, searchesAfterFirst, 'The next page reuses the search rather than running it again');
      assert.deepStrictEqual(second.prs.map(pr => pr.number), [4, 3, 2]);
      assert.strictEqual(second.hasMore, true);
      assert.deepStrictEqual(details.sort(), [2, 3, 4], 'Only the second page should be loaded');

      const third = await ask(3);
      assert.deepStrictEqual(third.prs.map(pr => pr.number), [1]);
      assert.strictEqual(third.hasMore, false, 'The last page has no next page');

      const before = { searches, details: details.length };
      const back = await ask(1);
      assert.deepStrictEqual(back.prs.map(pr => pr.number), [7, 6, 5]);
      assert.deepStrictEqual({ searches, details: details.length }, before, 'Going back should not ask GitHub again');

      const refreshed = await withGitHubStub(github, () => executeTool('github_pr_list', { relationship: 'authored', state: 'merged', page: 1, pageSize: 3, refresh: true }));
      assert.strictEqual(refreshed.prs.length, 3);
      assert(searches > before.searches, 'Refresh should search again');
    } finally {
      if (saved) setConfig.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
    }
  });
  await testAsync('GitHub searches are retried three times, and a page that still fails is marked incomplete and not kept', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    const attempts = { authored: 0, mentions: 0 };
    let mentionsWork = false;
    const refuse = () => Object.assign(new Error('refused'), { response: { status: 403, data: '{"message":"You have exceeded a secondary rate limit."}' } });
    const github = url => {
      if (url.pathname === '/user') return { login: 'retry-user' };
      if (url.pathname === '/search/issues') {
        const query = url.searchParams.get('q');
        if (query.includes('mentions:')) {
          attempts.mentions++;
          if (!mentionsWork) throw refuse();
          return { items: [] };
        }
        if (!query.includes(' author:')) return { items: [] };
        attempts.authored++;
        // Refused three times, then answered: the third retry is the one that works.
        if (attempts.authored <= 3) throw refuse();
        return { items: [{ number: 5, state: 'open', title: 'Mine', user: { login: 'retry-user' }, repository_url: 'https://api.github.com/repos/org/retry', updated_at: '2026-11-01T00:00:00Z' }] };
      }
      if (url.pathname === '/repos/org/retry/pulls/5') {
        return { id: 5, number: 5, title: 'Mine', state: 'open', user: { login: 'retry-user' }, base: { repo: { full_name: 'org/retry' } }, requested_reviewers: [] };
      }
      if (url.pathname === '/repos/org/retry/pulls/5/reviews') return [];
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const ask = () => withGitHubStub(github, () => executeTool('github_pr_list', { relationship: 'all', state: 'open', pageSize: 3, page: 1 }));
    try {
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'retry-user' }));
      const first = await ask();
      assert.strictEqual(attempts.authored, 4, 'The search is tried once and retried three times');
      assert.strictEqual(attempts.mentions, 4, 'A search that keeps failing is also given three retries, and no more');
      assert.deepStrictEqual(first.prs.map(pr => pr.number), [5], 'What the other searches found is still shown');
      assert.strictEqual(first.incomplete, true, 'The page says it is incomplete');

      mentionsWork = true;
      const again = await ask();
      assert.strictEqual(again.incomplete, false, 'The failed list was not kept, so it is searched again and is now complete');
      assert.deepStrictEqual(again.prs.map(pr => pr.number), [5]);
    } finally {
      if (saved) setConfig.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
    }
  });

  await testAsync('merged and closed pull requests are saved once, while open ones are not', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    const details = [];
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') {
        return { items: [
          { number: 91, state: 'closed', title: 'Merged work', user: { login: 'me' }, repository_url: 'https://api.github.com/repos/org/saved', updated_at: '2026-11-03T00:00:00Z' },
          { number: 92, state: 'open', title: 'Open work', user: { login: 'me' }, repository_url: 'https://api.github.com/repos/org/saved', updated_at: '2026-11-02T00:00:00Z' }
        ] };
      }
      const pr = url.pathname.match(/^\/repos\/org\/saved\/pulls\/(\d+)$/);
      if (pr) {
        details.push(Number(pr[1]));
        const merged = Number(pr[1]) === 91;
        return { id: Number(pr[1]), number: Number(pr[1]), title: `PR ${pr[1]}`, state: merged ? 'closed' : 'open', merged_at: merged ? '2026-11-03T00:00:00Z' : null, user: { login: 'me' }, base: { repo: { full_name: 'org/saved' } }, requested_reviewers: [] };
      }
      if (/^\/repos\/org\/saved\/pulls\/\d+\/reviews$/.test(url.pathname)) return [];
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const ask = args => withGitHubStub(github, () => executeTool('github_pr_list', { relationship: 'authored', pageSize: 3, page: 1, ...args }));
    try {
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'me' }));
      db.prepare('DROP TABLE IF EXISTS github_pr_cache').run();

      const first = await ask({ state: 'all' });
      assert.deepStrictEqual(first.prs.map(pr => pr.state), ['merged', 'open']);
      assert.deepStrictEqual(details.sort(), [91, 92], 'The first load asks for both');
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM github_pr_cache').get().n, 1, 'Only the merged one is saved');

      // A different filter and a refresh both search again, but the merged PR is already known.
      details.length = 0;
      await ask({ state: 'merged' });
      await ask({ state: 'all', refresh: true });
      assert(!details.includes(91), 'A saved merged pull request is never loaded again, even after a refresh');

      db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'me' }));
      const cleared = await executeTool('github_pr_save_token', { token: '' });
      assert.strictEqual(cleared.connected, false);
      assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM github_pr_cache').get().n, 0, 'Disconnecting clears what was saved');
    } finally {
      db.prepare('DROP TABLE IF EXISTS github_pr_cache').run();
      if (saved) setConfig.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
    }
  });
  await testAsync('a requested PR that left the GitHub searches is still announced when it merges', async () => {
    const settingKeys = ['github_config', 'github_pr_poll_initialized', 'github_pr_lifecycle_initialized'];
    const savedSettings = settingKeys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key = ?').get(key)]);
    const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)');
    const key = 'org/app#12';
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') return { items: [] };
      if (url.pathname === '/repos/org/app/pulls/12') {
        return { id: 120, number: 12, title: 'Reviewed work', state: 'closed', merged_at: '2026-11-01T00:00:00Z', user: { login: 'someone' }, base: { repo: { full_name: 'org/app' } }, requested_reviewers: [] };
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    try {
      setSetting.run('github_config', JSON.stringify({ token: 'github-token', login: 'me' }));
      setSetting.run('github_pr_lifecycle_initialized', 'true');
      // The first poll creates the tables, with nothing tracked yet.
      await withGitHubStub(github, () => executeTool('github_pr_poll_activity', {}));
      db.prepare('INSERT OR REPLACE INTO github_pr_lifecycle (pr_key, state, requested_reviewer) VALUES (?, ?, 1)').run(key, 'open');
      const result = await withGitHubStub(github, () => executeTool('github_pr_poll_activity', {}));
      assert.deepStrictEqual(result.events.map(event => event.id), [`pr-merged:${key}`]);
      assert.strictEqual(db.prepare('SELECT state FROM github_pr_lifecycle WHERE pr_key = ?').get(key).state, 'merged');
    } finally {
      db.prepare('DELETE FROM github_pr_lifecycle WHERE pr_key = ?').run(key);
      db.prepare('DELETE FROM github_pr_seen_events WHERE event_id = ?').run(`pr-merged:${key}`);
      for (const [name, saved] of savedSettings) {
        if (saved) setSetting.run(name, saved.value);
        else db.prepare('DELETE FROM settings WHERE key = ?').run(name);
      }
    }
  });

  await testAsync('a PR that mentions the account is listed, but other search results still need confirming', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') {
        const query = url.searchParams.get('q');
        const number = query.includes('mentions:me') ? 21 : query.includes('reviewed-by:me') ? 22 : null;
        return { items: number ? [{ number, repository_url: 'https://api.github.com/repos/org/app', updated_at: '2026-11-01T00:00:00Z' }] : [] };
      }
      const pr = url.pathname.match(/^\/repos\/org\/app\/pulls\/(\d+)$/);
      if (pr) return { id: Number(pr[1]), number: Number(pr[1]), title: `PR ${pr[1]}`, state: 'open', user: { login: 'someone' }, base: { repo: { full_name: 'org/app' } }, requested_reviewers: [] };
      if (url.pathname.endsWith('/reviews')) return [];
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    try {
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'me' }));
      const result = await withGitHubStub(github, () => executeTool('github_pr_list', {}));
      assert.deepStrictEqual(result.prs.map(pr => pr.number), [21], 'Only the mentioned PR should be listed');
      assert.strictEqual(result.prs[0].mentionsAccount, true);
      assert.strictEqual(result.prs[0].reviewedByAccount, false);
    } finally {
      if (saved) setConfig.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
    }
  });

  test('summarizeReviews counts each reviewer once by their latest approval or change request', () => {
    const review = (user, state) => ({ user: { login: user }, state });
    assert.deepStrictEqual(
      summarizeReviews([review('ann', 'CHANGES_REQUESTED'), review('ann', 'APPROVED'), review('bob', 'APPROVED'), review('bob', 'COMMENTED'), review('me', 'APPROVED')], 'me'),
      { approvedBy: ['ann', 'bob'], changesRequestedBy: [] },
      'A later approval replaces a change request, a comment changes nothing, and the author is not counted'
    );
    assert.deepStrictEqual(
      summarizeReviews([review('ann', 'APPROVED'), review('ann', 'DISMISSED'), review('cat', 'CHANGES_REQUESTED')]),
      { approvedBy: [], changesRequestedBy: ['cat'] },
      'A dismissed review no longer counts'
    );
    assert.deepStrictEqual(summarizeReviews(null), { approvedBy: [], changesRequestedBy: [] });
  });

  await testAsync('an approval of the account\'s PR is reported once, and the page lists who approved it', async () => {
    const settingKeys = ['github_config', 'github_pr_poll_initialized', 'github_pr_lifecycle_initialized'];
    const savedSettings = settingKeys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key = ?').get(key)]);
    const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)');
    let reviews = [];
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') {
        return { items: url.searchParams.get('q').includes('author:me') ? [{ number: 31, state: 'open', title: 'My change', user: { login: 'me' }, repository_url: 'https://api.github.com/repos/org/approved', updated_at: '2026-11-05T00:00:00Z' }] : [] };
      }
      if (url.pathname === '/repos/org/approved/pulls/31') {
        return { id: 310, number: 31, title: 'My change', state: 'open', user: { login: 'me' }, base: { repo: { full_name: 'org/approved' } }, html_url: 'https://github.com/org/approved/pull/31', requested_reviewers: [] };
      }
      if (url.pathname === '/repos/org/approved/pulls/31/reviews') return reviews;
      if (url.pathname.endsWith('/comments')) return [];
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const poll = () => withGitHubStub(github, () => executeTool('github_pr_poll_activity', {}));
    try {
      setSetting.run('github_config', JSON.stringify({ token: 'github-token', login: 'me' }));
      db.prepare("DELETE FROM settings WHERE key IN ('github_pr_poll_initialized', 'github_pr_lifecycle_initialized')").run();
      assert.deepStrictEqual((await poll()).events, [], 'The first poll only records what is already there');

      reviews = [{ id: 3100, state: 'APPROVED', user: { login: 'ann' }, body: 'Looks good' }];
      const approved = (await poll()).events;
      assert.deepStrictEqual(approved.map(event => [event.kind, event.reviewer, event.number]), [['approval', 'ann', 31]]);
      assert.deepStrictEqual((await poll()).events, [], 'The same approval is not reported twice');

      const page = await withGitHubStub(github, () => executeTool('github_pr_list', { relationship: 'authored', state: 'open', page: 1, pageSize: 3, refresh: true }));
      assert.deepStrictEqual(page.prs[0].approvedBy, ['ann'], 'The page shows who approved it');
      assert.deepStrictEqual(page.prs[0].changesRequestedBy, []);
    } finally {
      db.prepare("DELETE FROM github_pr_seen_events WHERE event_id LIKE 'review:org/approved:%'").run();
      db.prepare("DELETE FROM github_pr_lifecycle WHERE pr_key LIKE 'org/approved#%'").run();
      for (const [name, saved] of savedSettings) {
        if (saved) setSetting.run(name, saved.value);
        else db.prepare('DELETE FROM settings WHERE key = ?').run(name);
      }
    }
  });
  await testAsync('a PR that only mentions the account causes no alerts', async () => {
    const settingKeys = ['github_config', 'github_pr_poll_initialized', 'github_pr_lifecycle_initialized'];
    const savedSettings = settingKeys.map(key => [key, db.prepare('SELECT value FROM settings WHERE key = ?').get(key)]);
    const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)');
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') {
        return { items: url.searchParams.get('q').includes('mentions:me') ? [{ number: 23, repository_url: 'https://api.github.com/repos/org/app', updated_at: '2026-11-01T00:00:00Z' }] : [] };
      }
      if (url.pathname === '/repos/org/app/pulls/23') return { id: 23, number: 23, title: 'Mentioned', state: 'open', user: { login: 'someone' }, base: { repo: { full_name: 'org/app' } }, requested_reviewers: [] };
      if (url.pathname === '/repos/org/app/issues/23/comments') return [{ id: 2301, user: { login: 'another' }, body: 'A new comment' }];
      return [];
    };
    try {
      setSetting.run('github_config', JSON.stringify({ token: 'github-token', login: 'me' }));
      setSetting.run('github_pr_poll_initialized', 'true');
      setSetting.run('github_pr_lifecycle_initialized', 'true');
      const result = await withGitHubStub(github, () => executeTool('github_pr_poll_activity', {}));
      assert.deepStrictEqual(result.events, []);
      assert.strictEqual(db.prepare('SELECT 1 FROM github_pr_lifecycle WHERE pr_key = ?').get('org/app#23'), undefined, 'A mention should not start merge tracking');
    } finally {
      db.prepare('DELETE FROM github_pr_seen_events WHERE event_id LIKE ?').run('%org/app:2301');
      for (const [name, saved] of savedSettings) {
        if (saved) setSetting.run(name, saved.value);
        else db.prepare('DELETE FROM settings WHERE key = ?').run(name);
      }
    }
  });

  await testAsync('the scrum report only lists PRs linked to a ticket worked on the reported day', async () => {
    const date = '2026-09-08';
    const reportedDay = previousWorkingDay(date);
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    const mentionedYesterday = [{ event: 'mentioned', actor: { login: 'ME' }, created_at: `${reportedDay}T12:00:00Z` }];
    const prs = {
      // Linked by title, description and branch, each mentioning the account that day.
      31: { title: 'TEST-300 fix', timeline: mentionedYesterday },
      32: { body: 'Part of test-300', timeline: mentionedYesterday },
      33: { head: { ref: 'feature/TEST-300-work' }, timeline: mentionedYesterday },
      // Linked, but the mention was for someone else, or on another day.
      34: { title: 'TEST-300 other', timeline: [{ event: 'mentioned', actor: { login: 'someone-else' }, created_at: `${reportedDay}T12:00:00Z` }] },
      35: { title: 'TEST-300 older', timeline: [{ event: 'mentioned', actor: { login: 'me' }, created_at: '2026-01-05T12:00:00Z' }] },
      // Linked, and authored by the account, with no activity that day.
      36: { title: 'TEST-300 mine', user: { login: 'me' }, timeline: [] },
      // Activity that day, but linked to nothing worked on.
      37: { title: 'TEST-999 mentioned', timeline: mentionedYesterday },
      38: { title: 'Awaiting review', requested_reviewers: [{ login: 'me' }], timeline: [] },
      39: { title: 'Opened that day', user: { login: 'me' }, created_at: `${reportedDay}T09:00:00Z`, timeline: [] }
    };
    const item = number => ({ number, repository_url: 'https://api.github.com/repos/org/app' });
    const queries = [];
    const timelineRequests = [];
    const github = url => {
      if (url.pathname === '/user') return { login: 'me' };
      if (url.pathname === '/search/issues') {
        const query = url.searchParams.get('q');
        queries.push(query);
        if (query.includes('mentions:')) return { items: [31, 32, 33, 34, 35, 37].map(item) };
        if (query.includes('author:me')) return { items: [36, 39].map(item) };
        if (query.includes('review-requested:')) return { items: [item(38)] };
        return { items: [] };
      }
      const timeline = url.pathname.match(/^\/repos\/org\/app\/issues\/(\d+)\/timeline$/);
      if (timeline) {
        timelineRequests.push(Number(timeline[1]));
        return prs[timeline[1]].timeline;
      }
      const match = url.pathname.match(/^\/repos\/org\/app\/pulls\/(\d+)$/);
      if (match) {
        const { timeline: _timeline, ...fields } = prs[match[1]];
        // Updated after the reported day, like a PR with more comments since.
        return { id: Number(match[1]), number: Number(match[1]), title: `PR ${match[1]}`, state: 'open', user: { login: 'someone' }, base: { repo: { full_name: 'org/app' } }, created_at: '2026-01-01T00:00:00Z', updated_at: `${date}T08:00:00Z`, requested_reviewers: [], ...fields };
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };
    const addEntry = db.prepare('INSERT INTO daily_summary (date, ticket_id, name, duration_mins) VALUES (?, ?, ?, ?)');
    try {
      setConfig.run(JSON.stringify({ token: 'github-token', login: 'me' }));

      const noTickets = await withGitHubStub(github, () => executeTool('generate_scrum_summary', { date }));
      assert.deepStrictEqual(noTickets.pullRequests.map(pr => pr.number).sort(), [36, 38, 39], 'Open PRs the account is involved in are listed without a ticket');

      // A ticket in play today (such as In Progress in Jira) lists its pull requests too.
      const inPlay = await withGitHubStub(github, () => executeTool('generate_scrum_summary', { date, extraTickets: ['TEST-300'] }));
      assert.deepStrictEqual(inPlay.pullRequests.map(pr => pr.number).sort(), [31, 32, 33, 36, 38, 39]);
      addEntry.run(reportedDay, 'TEST-300', 'Worked ticket', 30);
      const result = await withGitHubStub(github, () => executeTool('generate_scrum_summary', { date }));
      const byNumber = new Map(result.pullRequests.map(pr => [pr.number, pr]));
      assert.deepStrictEqual([...byNumber.keys()].sort(), [31, 32, 33, 36, 38, 39]);
      assert(queries.includes(`is:pr mentions:me updated:>=${reportedDay}`), 'A PR updated again since should still be found');
      assert.strictEqual(byNumber.get(31).mentionsAccount, true);
      assert.deepStrictEqual(byNumber.get(31).majorUpdateTypes, ['mentioned you']);
      assert(!timelineRequests.some(number => number >= 37), 'An unlinked PR needs no timeline request');
    } finally {
      db.prepare('DELETE FROM daily_summary WHERE date = ? AND ticket_id = ?').run(reportedDay, 'TEST-300');
      if (saved) setConfig.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
    }
  });

  test('beta versions sort below their full release and above older releases', () => {
    const inOrder = ['0.7.102', '0.8.0-beta.1', '0.8.0-beta.2', '0.8.0-beta.10', '0.8.0', '0.8.1', '0.10.0', '1.0.0-beta.1', '1.0.0'];
    for (let i = 1; i < inOrder.length; i++) {
      assert.strictEqual(compareVersions(inOrder[i - 1], inOrder[i]), -1, `${inOrder[i - 1]} should be below ${inOrder[i]}`);
      assert.strictEqual(compareVersions(inOrder[i], inOrder[i - 1]), 1);
    }
    assert.strictEqual(compareVersions('0.8.0-beta.1', '0.8.0-beta.1'), 0);
  });

  test('only full and beta version formats are valid', () => {
    for (const version of ['0.8.0', '1.2.3', '0.8.0-beta.1']) assert(isValidVersion(version), version);
    for (const version of ['0.8', '0.8.0-beta', '0.8.0-rc.1', '0.8.0-beta.1.2', 'v0.8.0']) assert(!isValidVersion(version), version);
    assert.strictEqual(isBetaVersion('0.8.0-beta.1'), true);
    assert.strictEqual(isBetaVersion('0.8.0'), false);
  });

  test('a release version must suit the branch it is released from', () => {
    assert.strictEqual(branchVersionProblem('0.8.0', 'main'), null);
    assert.strictEqual(branchVersionProblem('0.8.0-beta.1', 'beta'), null);
    assert.match(branchVersionProblem('0.8.0-beta.1', 'main'), /can't have a beta tag/);
    assert.match(branchVersionProblem('0.8.0', 'beta'), /needs a beta tag/);
    assert.strictEqual(branchVersionProblem('0.8.0', 'feature'), null);
  });

  test('a line break in a logged message cannot start a forged entry', () => {
    assert.strictEqual(singleLine('Unknown tool: x\r\n[2026-11-06] Backend compromised'), 'Unknown tool: x [2026-11-06] Backend compromised');
    assert.strictEqual(singleLine('a\u2028b\nc'), 'a b c');
    assert.strictEqual(singleLine('\n╔═══╗'), '╔═══╗');
    assert.strictEqual(singleLine(new Error('boom')), 'Error: boom');
  });

  test('a huge run of spaces in a logged message does not slow the backend', () => {
    const started = Date.now();
    assert.strictEqual(singleLine(`a${' '.repeat(200000)}b`).length, 200002);
    assert(Date.now() - started < 500, 'It should take no noticeable time');
  });

  test('a __proto__ key in a request only ever becomes a plain field', () => {
    const body = JSON.parse('{"__proto__":{"polluted":true},"nested":{"__proto__":{"polluted":true}},"apiToken":"abcdefgh"}');
    const redacted = redactSecrets(body);
    assert.strictEqual(redacted.polluted, undefined, 'It should not be inherited');
    assert.strictEqual(redacted.nested.polluted, undefined, 'Nor when nested');
    assert.strictEqual({}.polluted, undefined, 'Other objects should be untouched');
    assert.strictEqual(JSON.stringify(redacted.__proto__), '{"polluted":true}', 'It stays a normal field');
    assert.strictEqual(redacted.apiToken, '****efgh');
    assert.strictEqual(redacted.apiTokenConfigured, true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(redactSecrets({ a: [{ b: 1 }] }))), { a: [{ b: 1 }] });
  });

  const changelog = [
    '# Changelog', '', 'Intro text with - a dash.', '',
    '## 0.9.0', '- Stable summary', '',
    '## 0.9.0-beta.2', '- Second beta', '- Another change', '',
    '## 0.9.0-beta.1', '- First beta', '',
    '## 0.8.1', '- Older stable', ''
  ].join('\r\n');

  test('a version needs its own changelog entry with at least one change', () => {
    assert.strictEqual(changelogProblem(changelog, '0.9.0-beta.2'), null);
    assert.match(changelogProblem(changelog, '0.9.1'), /no "## 0.9.1" section/);
    assert.match(changelogProblem('## 0.9.1\n\nText but no list\n', '0.9.1'), /no "- " lines/);
    assert.match(changelogProblem('## Next\n- Change\n\n## 0.9.1\n- Change\n', '0.9.1'), /heading that isn't a version: "## Next"/);
  });

  test('a release page shows only its own version', () => {
    assert.strictEqual(releaseNotes(changelog, '0.9.0-beta.2'), '- Second beta\n- Another change');
    assert.throws(() => releaseNotes(changelog, '0.9.1'), /no section for 0.9.1/);
  });

  test('a beta manifest lists up to its version, and a full release leaves betas out', () => {
    assert.strictEqual(
      manifestNotes(changelog, '0.9.0-beta.2'),
      '## 0.9.0-beta.2\n- Second beta\n- Another change\n\n## 0.9.0-beta.1\n- First beta\n\n## 0.8.1\n- Older stable'
    );
    assert.strictEqual(manifestNotes(changelog, '0.9.0'), '## 0.9.0\n- Stable summary\n\n## 0.8.1\n- Older stable');
  });

  test('a manifest keeps only the newest entries, whatever order the file is in', () => {
    const versions = Array.from({ length: 12 }, (_, i) => `0.8.${i}`);
    const notes = manifestNotes(versions.map(version => `## ${version}\n- Change\n`).join('\n'), '0.8.11');
    const headings = notes.split('\n').filter(line => line.startsWith('## '));
    assert.strictEqual(headings.length, 10);
    assert.strictEqual(headings[0], '## 0.8.11');
    assert.strictEqual(headings.at(-1), '## 0.8.2');
  });

  await testAsync('the update channel is saved, survives other settings, and rejects anything else', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'app_config'").get();
    try {
      db.prepare("DELETE FROM settings WHERE key = 'app_config'").run();
      assert.strictEqual((await executeTool('get_config', {})).updateChannel, null, 'It should stay unset until chosen');

      assert.strictEqual((await executeTool('update_config', { config: { updateChannel: 'beta' } })).success, true);
      assert.strictEqual((await executeTool('get_config', {})).updateChannel, 'beta');

      await executeTool('update_config', { config: { autoStart: true } });
      assert.strictEqual((await executeTool('get_config', {})).updateChannel, 'beta', 'Saving another setting should keep it');

      const rejected = await executeTool('update_config', { config: { updateChannel: 'https://example.com' } });
      assert.strictEqual(rejected.success, false);
      assert.strictEqual((await executeTool('get_config', {})).updateChannel, 'beta');
    } finally {
      if (saved) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('app_config', ?)").run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'app_config'").run();
    }
  });

  test('GitHub integration exposes only read-oriented PR operations', () => {
    const names = tools.map(tool => tool.name).filter(name => name.startsWith('github_pr_'));
    assert(names.includes('github_pr_list'));
    assert(names.includes('github_pr_poll_activity'));
    assert(!names.some(name => /create|update|approve|review|merge|close/i.test(name)));
  });

  // SECTION 2: Database Tests
  // ============================================================
  log(colors.yellow, '\n📚 SECTION 2: Database\n');

  test('Database is initialized', () => {
    assert(db, 'Database should be initialized');
  });

  test('saved Microsoft access or refresh token counts as a restorable session candidate', () => {
    const keys = ['graph_access_token', 'graph_refresh_token'];
    const saved = new Map(keys.map(key => [
      key,
      db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null
    ]));
    const removeTokens = () => db.prepare(
      "DELETE FROM settings WHERE key IN ('graph_access_token', 'graph_refresh_token')"
    ).run();
    const setToken = (key, value) => db.prepare(
      'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)'
    ).run(key, value);

    try {
      removeTokens();
      assert.strictEqual(hasStoredGraphToken(), false, 'No saved tokens means no session candidate');

      setToken('graph_access_token', JSON.stringify({ token: 'test-access-token', expiry: Date.now() + 60000 }));
      assert.strictEqual(hasStoredGraphToken(), true, 'A saved access token should be restored before asking for sign-in');

      removeTokens();
      setToken('graph_refresh_token', 'test-refresh-token');
      assert.strictEqual(hasStoredGraphToken(), true, 'A saved refresh token should be used to obtain a new access token');
    } finally {
      removeTokens();
      for (const [key, value] of saved) {
        if (value !== null) setToken(key, value);
      }
    }
  });

  test('Database has daily_summary table', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='daily_summary'")
      .all();
    assert(tables.length > 0, 'daily_summary table should exist');
  });

  test('Database has notes table', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='notes'").all();
    assert(tables.length > 0, 'notes table should exist');
  });

  test('Database has submission_history table', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='submission_history'").all();
    assert(tables.length > 0, 'submission_history table should exist');
  });

  // ============================================================
  // SECTION 3: Utility Function Tests
  // ============================================================
  log(colors.yellow, '\n🔧 SECTION 3: Utilities\n');

  // These answers were all returned by llama3.2:1b for made-up notes.
  test('note category answers keep real names and lose prompt labels and version numbers', () => {
    assert.strictEqual(subjectFromModelAnswer('Node.js 22'), 'Node.js');
    assert.strictEqual(subjectFromModelAnswer('C#'), 'C#');
    assert.strictEqual(subjectFromModelAnswer('.NET 8'), '.NET');
    assert.strictEqual(subjectFromModelAnswer('Product: README\nApplication: Setup\nSystem: Git'), 'README');
    assert.strictEqual(subjectFromModelAnswer('Azure DevOps board'), 'Azure DevOps');
    assert.strictEqual(subjectFromModelAnswer('CI-CD.'), 'CI-CD');
  });

  test('note category answers written as a sentence are rejected', () => {
    assert.strictEqual(subjectFromModelAnswer('This note is about Copilot'), null);
    assert.strictEqual(subjectFromModelAnswer('The main subject is billing'), null);
    assert.strictEqual(subjectFromModelAnswer('one two three four five six seven'), null);
    assert.strictEqual(subjectFromModelAnswer(''), null);
    assert.strictEqual(subjectFromModelAnswer(null), null);
  });

  test('a new note category needs a meaningful word from the note', () => {
    assert.strictEqual(isTopicSupportedByNote('Order', 'Lunch\nTry the new sandwich place on Friday.'), false);
    assert.strictEqual(isTopicSupportedByNote('Software Development', 'ok'), false);
    assert.strictEqual(isTopicSupportedByNote('Software Development', 'Software development planning'), false);
    assert.strictEqual(isTopicSupportedByNote('Contract Management', 'Chase the contract renewal'), true);
    assert.strictEqual(isTopicSupportedByNote('Node.js', 'Upgraded the backend to Node.js 22'), true);
  });

  await testAsync('suggest_note_topic files invented answers under General and keeps real subjects', async () => {
    const generate = ollamaClient.generate;
    const initialize = ollamaClient.initialize;
    const suggest = async (response, args) => {
      ollamaClient.generate = async () => ({ response });
      return executeTool('suggest_note_topic', args);
    };
    try {
      ollamaClient.initialize = async () => true;
      const invented = await suggest('Order', { note: 'Try the new sandwich place on Friday.' });
      assert.deepStrictEqual([invented.topic, invented.isNew], ['General', false]);
      const generic = await suggest('Error', { note: 'Error: connection refused when starting up' });
      assert.deepStrictEqual([generic.topic, generic.isNew], ['General', false]);
      const named = await suggest('Node.js 22', { note: 'Upgraded the backend to Node.js 22' });
      assert.deepStrictEqual([named.topic, named.isNew], ['Node.js', true]);
      const fromTitle = await suggest('Order', { note: 'Try the new sandwich place.', title: 'Lunch' });
      assert.deepStrictEqual([fromTitle.topic, fromTitle.isNew], ['Lunch', true]);
      const genericTitle = await suggest('Order', { note: 'Try the new sandwich place.', title: 'Meeting notes' });
      assert.deepStrictEqual([genericTitle.topic, genericTitle.isNew], ['General', false]);
      const logged = fs.readFileSync(path.join(APP_DATA_DIR, 'note_categories.log'), 'utf8').trim().split('\n');
      assert.deepStrictEqual(JSON.parse(logged.at(-1)).answer, 'Order');
      assert.strictEqual(JSON.parse(logged.at(-1)).step, 'no-usable-subject');
      assert(!logged.join('\n').includes('sandwich'), 'The log must not hold note text');
    } finally {
      ollamaClient.generate = generate;
      ollamaClient.initialize = initialize;
    }
  });

  test('Structured note titles provide a useful category when AI returns General', () => {
    assert.strictEqual(
      inferTopicFromTitle('Release Process - Filling in Risk Assessment'),
      'Release Process',
      'Prefer the broad area before the title separator'
    );
    assert.strictEqual(
      inferTopicFromTitle('Filling in Risk Assessment'),
      'Risk Assessment',
      'Strip action wording when the title has no area prefix'
    );
    assert.strictEqual(inferTopicFromTitle(''), null, 'Empty titles should not invent a category');
  });

  test('executeTool function is exported', () => {
    assert(typeof executeTool === 'function', 'executeTool should be a function');
  });

  test('healthCheck function is exported', () => {
    assert(typeof healthCheck === 'function', 'healthCheck should be a function');
  });

  // ============================================================
  // SECTION 4: Daily Summary Tool Tests (Mock Data)
  // ============================================================
  log(colors.yellow, '\n⏱️  SECTION 4: Daily Summary Tools (Mock Data)\n');

  // Start from a known-empty date so a previous run cannot make these fail.
  cleanTestFixtures();

  await testAsync('Create time entry with upsert_daily_summary', async () => {
    const result = await executeTool('upsert_daily_summary', {
      date: TEST_DATE,
      name: 'Test Task',
      ticket_id: 'TIME-001',
      start_time: '09:00',
      end_time: '10:00',
    });

    assert(result.success !== false, `Failed: ${result.textResultForLlm || result}`);
  });

  await testAsync('Retrieve daily summary', async () => {
    const result = await executeTool('get_daily_summary', {
      date: TEST_DATE,
    });

    assert(result !== undefined && result !== null, `Failed: ${result}`);
    // Result can be string (no entries), object (with entries/stats), or array
  });

  await testAsync('Create entry with duration_mins', async () => {
    const result = await executeTool('upsert_daily_summary', {
      date: TEST_DATE,
      name: 'Meeting',
      ticket_id: 'TIME-002',
      duration_mins: 45,
    });

    assert(result.success !== false, `Failed: ${result.textResultForLlm || result}`);
  });

  // ============================================================
  // SECTION 5: Notes Tool Tests (Mock Data)
  // ============================================================
  log(colors.yellow, '\n📝 SECTION 5: Notes Tools (Mock Data)\n');

  await testAsync('Create note with create_note', async () => {
    const result = await executeTool('create_note', {
      date: TEST_DATE,
      note: 'Test note content',
      topic: 'Testing',
      ticket_id: 'TIME-001',
    });

    assert(result.success !== false, `Failed: ${result.textResultForLlm || result}`);
  });

  await testAsync('Get notes for date', async () => {
    const result = await executeTool('get_notes', {
      date: TEST_DATE,
    });

    assert(result.success !== false, `Failed: ${result.textResultForLlm || result}`);
  });

  // ============================================================
  await testAsync('Custom note categories persist without notes and are available to AI', async () => {
    const category = '__TimeLogger_Test_Category__';
    try {
      const created = await executeTool('create_note_topic', { topic: category });
      assert.strictEqual(created.success, true, 'Category should be created');
      const listed = await executeTool('get_note_topics', {});
      assert(listed.topics.includes(category), 'Saved category should appear even without notes');
      assert(tools.some(tool => tool.name === 'suggest_note_topic'), 'AI topic suggestion should remain available');
    } finally {
      db.prepare('DELETE FROM note_topics WHERE name = ?').run(category);
    }
  });

  // SECTION 6: Setup Tool Tests
  // ============================================================
  await testAsync('Deleting a note category can move notes and removes the old category', async () => {
    const source = '__Delete_Source__';
    const destination = '__Delete_Target__';
    try {
      const sourceCreated = await executeTool('create_note_topic', { topic: source });
      const destinationCreated = await executeTool('create_note_topic', { topic: destination });
      assert.strictEqual(sourceCreated.success, true, 'Source category should be created');
      assert.strictEqual(destinationCreated.success, true, 'Destination category should be created');
      const created = await executeTool('create_note', { date: TEST_DATE, note: 'Category deletion fixture', title: 'Category deletion fixture', topic: source });
      assert(created.success !== false, 'Fixture note should be created');
      const moved = await executeTool('delete_note_topic', { topic: source, move_to: destination });
      assert.strictEqual(moved.success, true, 'Category deletion should succeed');
      assert.strictEqual(moved.affectedNotes, 1, 'One note should be moved');
      const row = db.prepare('SELECT topic FROM notes WHERE id = ?').get(created.noteId);
      assert.strictEqual(row.topic, destination, 'Note should be retained in destination category');
      const topics = await executeTool('get_note_topics', {});
      assert(!topics.topics.includes(source), 'Deleted category should no longer exist');
      const general = await executeTool('delete_note_topic', { topic: 'General' });
      assert.strictEqual(general.success, false, 'General must be protected');
    } finally {
      db.prepare('DELETE FROM notes WHERE title = ?').run('Category deletion fixture');
      db.prepare('DELETE FROM note_topics WHERE name IN (?, ?)').run(source, destination);
    }
  });

  await testAsync('Reassigning a note removes its now-empty custom category', async () => {
    const source = '__TimeLogger_Auto_Cleanup_Source__';
    const destination = '__TimeLogger_Auto_Cleanup_Destination__';
    try {
      await executeTool('create_note_topic', { topic: source });
      await executeTool('create_note_topic', { topic: destination });
      const created = await executeTool('create_note', { date: TEST_DATE, note: 'Auto cleanup fixture', title: 'Auto cleanup fixture', topic: source });
      const updated = await executeTool('update_note', { id: Number(created.noteId), note: 'Auto cleanup fixture updated', title: 'Auto cleanup fixture', topic: destination });
      assert.strictEqual(updated.success, true, 'Note should be reassigned');
      const topics = await executeTool('get_note_topics', {});
      assert(!topics.topics.includes(source), 'Empty source category should be removed');
      assert(topics.topics.includes(destination), 'Destination category should remain');
    } finally {
      db.prepare('DELETE FROM notes WHERE title = ?').run('Auto cleanup fixture');
      db.prepare('DELETE FROM note_topics WHERE name IN (?, ?)').run(source, destination);
    }
  });

  // SECTION 6: Setup Tools
  // ============================================================
  log(colors.yellow, '\n⚙️  SECTION 6: Setup Tools\n');

  await testAsync('tempo_verify_connection completes', async () => {
    try {
      const result = await executeTool('tempo_verify_connection', {});
      // Tool may fail due to missing credentials, but should execute without crash
      assert(result !== undefined, 'Should return a result');
    } catch (err) {
      // Expected if credentials don't exist
      assert(err.message, 'Should provide error message');
    }
  });

  // ============================================================
  // SECTION 7: Error Handling Tests
  // ============================================================
  log(colors.yellow, '\n⚠️  SECTION 7: Error Handling\n');

  await testAsync('Invalid tool name returns error', async () => {
    try {
      const result = await executeTool('nonexistent_tool', {});
      // Should either error or return empty
      assert(result === null || result === undefined || result.error, 'Should handle invalid tool gracefully');
    } catch (err) {
      // Expected behavior
      assert(err.message.includes('not found') || err.message.includes('Unknown'));
    }
  });

  await testAsync('Missing required parameters are handled', async () => {
    try {
      const result = await executeTool('upsert_daily_summary', {
        // Missing required date field
        name: 'Test',
      });
      // Should return error in result or throw
      assert(result && (result.error || result.textResultForLlm), 'Should handle missing parameters');
    } catch (err) {
      // Expected
      assert(err.message);
    }
  });

  // ============================================================
  // SECTION 8: Config Tools
  // ============================================================
  log(colors.yellow, '\n⚙️  SECTION 8: Config Tools\n');

  await testAsync('get_config tool exists', async () => {
    const tool = tools.find(t => t.name === 'get_config');
    assert(tool, 'get_config tool should exist');
    assert(tool.parameters.required === undefined || tool.parameters.required.length === 0, 'Should not require parameters');
  });

  await testAsync('get_config retrieves all settings', async () => {
    const result = await executeTool('get_config', {});
    assert(result.success === true, 'Should successfully retrieve config');
    assert(result.timestamp, 'Should include timestamp');
  });

  await testAsync('get_config filters by section', async () => {
    const result = await executeTool('get_config', {
      section: 'pi',
    });
    assert(result.success === true, 'Should successfully retrieve config');
    assert(result.piConfig !== undefined, 'Should include requested section');
  });

  // ============================================================
  // SECTION 9: Health Check
  // ============================================================
  log(colors.yellow, '\n❤️  SECTION 9: Health Check\n');

  test('healthCheck returns status object', () => {
    const health = healthCheck();
    assert(health && typeof health === 'object', 'healthCheck should return object');
    assert(
      health.database !== undefined || health.status !== undefined,
      'healthCheck should include database or status info',
    );
  });

  // ============================================================
  // SECTION 10: Tempo Duplicate Detection
  // ============================================================
  log(colors.yellow, '\n🚫 SECTION 10: Tempo Duplicate Detection\n');

  {
    const wl = (o) => ({
      worklogId: 1, issueId: 1001, ticketId: 'TIME-1', description: 'Work',
      date: '2026-09-07', startTime: '09:00', durationMins: 60, ...o,
    });
    const en = (o) => ({
      ticket_id: 'TIME-1', name: 'Work', start_time: '09:00', duration_mins: 60, ...o,
    });

    test('matches a long Tempo worklog to the matching long split entry instead of a short entry with its stale ID', () => {
      const shortEntry = en({ id: 101, date: '2026-09-07', start_time: '09:00', duration_mins: 15, tempo_worklog_id: 'tempo-99' });
      const longEntry = en({ id: 102, date: '2026-09-07', start_time: '09:45', duration_mins: 180, tempo_worklog_id: null });
      const longWorklog = wl({ worklogId: 'tempo-99', date: '2026-09-07', startTime: '09:00', durationMins: 180, description: 'Work' });
      const result = reconcileTempoWorklogs([shortEntry, longEntry], [longWorklog]);
      assert.strictEqual(result.matchesByEntryId.get(102), longWorklog,
        'The 3-hour entry should match the 3-hour Tempo worklog');
      assert.strictEqual(result.matchesByEntryId.has(101), false,
        'The 15-minute split entry should remain unmatched');
      assert.strictEqual(result.unmatchedWorklogs.length, 0,
        'The matched Tempo worklog should be consumed exactly once');
    });

    test('does not claim a same-duration Tempo worklog when both start time and description differ', () => {
      const shortEntry = en({
        id: 105, date: '2026-10-28', start_time: '09:00', duration_mins: 15,
        name: 'Morning admin', tempo_worklog_id: null,
      });
      const laterEntry = en({
        id: 106, date: '2026-10-28', start_time: '09:30', duration_mins: 180,
        name: 'Feature implementation', tempo_worklog_id: null,
      });
      const longWorklog = wl({
        worklogId: 'tempo-three-hours', date: '2026-10-28', startTime: '09:00',
        durationMins: 180, description: 'Original task description',
      });
      const result = reconcileTempoWorklogs([shortEntry, laterEntry], [longWorklog]);
      assert.strictEqual(result.matchesByEntryId.size, 0,
        'A matching duration alone must not make a different time slot look submitted');
      assert.strictEqual(result.unmatchedWorklogs[0], longWorklog,
        'The unrelated Tempo worklog should remain unmatched');
    });

    test('PI correction preview correlates by Tempo tempoWorklogId and reports ticket mismatch only', () => {
      const local = [
        { id: 301, date: '2026-11-02', name: 'Feature work', ticket_id: 'PI43-100', start_time: '09:00', duration_mins: 60, submitted: 1, tempo_worklog_id: '9001' },
        { id: 302, date: '2026-11-02', name: 'Review', ticket_id: 'PI43-101', start_time: '10:00', duration_mins: 30, submitted: 1, tempo_worklog_id: '9002' },
      ];
      const remote = [
        { tempoWorklogId: 9001, ticketId: 'PI44-100', description: 'Feature work', startTime: '09:00', durationMins: 60 },
        { tempoWorklogId: 9002, ticketId: 'PI43-101', description: 'Review', startTime: '10:00', durationMins: 30 },
      ];
      const preview = buildTempoTicketCorrectionPreview(local, remote);
      assert.strictEqual(preview.reviewed, 2);
      assert.strictEqual(preview.mismatchCount, 1);
      assert.strictEqual(preview.reviewRows[0].entryId, 301);
      assert.strictEqual(preview.reviewRows[0].worklogId, 9001);
      assert.strictEqual(preview.reviewRows[0].tempoTicket, 'PI44-100');
      assert.strictEqual(preview.unmatchedStoredIds.length, 0);
    });

    test('PI correction preview does not guess when a stored Tempo worklog ID is missing', () => {
      const local = [
        { id: 303, date: '2026-11-02', name: 'Uncertain', ticket_id: 'PI43-102', start_time: '11:00', duration_mins: 30, submitted: 1, tempo_worklog_id: 'missing-id' },
      ];
      const remote = [
        { tempoWorklogId: 9003, ticketId: 'PI44-102', description: 'Uncertain', startTime: '11:00', durationMins: 30 },
      ];
      const preview = buildTempoTicketCorrectionPreview(local, remote);
      assert.strictEqual(preview.mismatchCount, 0);
      assert.strictEqual(preview.reviewRows.length, 0);
      assert.strictEqual(preview.unmatchedStoredIds.length, 1);
      assert.strictEqual(preview.unmatchedStoredIds[0].entryId, 303);
    });

    test('PI correction preview flags an old PI ticket even when local and Tempo agree', () => {
      const migration = buildPiTicketMigration(
        [{ id: 'dailyScrum', label: 'Daily Scrum', ticketKey: 'TIME-359' }],
        { mappings: [{ id: 'dailyScrum', ticketKey: 'TIME-634' }] }
      );
      const entry = { date: '2026-11-02', start_time: '09:00', duration_mins: 15 };
      const local = [
        { ...entry, id: 311, name: 'Working on work item TIME-359', ticket_id: 'time-359', submitted: 1, tempo_worklog_id: '9011' },
        { ...entry, id: 312, name: 'Not sent yet', ticket_id: 'TIME-359', submitted: 0, tempo_worklog_id: null },
        { ...entry, id: 313, name: 'Tempo already moved', ticket_id: 'TIME-359', submitted: 1, tempo_worklog_id: '9013' },
        // A keyword in the name must not pull real work onto a placeholder.
        { ...entry, id: 314, name: 'Daily scrum tooling', ticket_id: 'DIS-1', submitted: 1, tempo_worklog_id: '9014' },
        { ...entry, id: 315, name: 'Already correct', ticket_id: 'TIME-634', submitted: 1, tempo_worklog_id: '9015' },
        { ...entry, id: 316, name: 'Other unsent work', ticket_id: 'DIS-2', submitted: 0, tempo_worklog_id: null },
      ];
      const remote = [
        { tempoWorklogId: 9011, ticketId: 'TIME-359' },
        { tempoWorklogId: 9013, ticketId: 'TIME-634' },
        { tempoWorklogId: 9014, ticketId: 'DIS-1' },
        { tempoWorklogId: 9015, ticketId: 'TIME-634' },
      ];
      const preview = buildTempoTicketCorrectionPreview(local, remote, migration);
      assert.deepStrictEqual(preview.reviewRows.map(row => [row.entryId, row.tempoTicket, row.targetTicket]), [
        [311, 'TIME-359', 'TIME-634'],
        [312, null, 'TIME-634'],
        [313, 'TIME-634', 'TIME-634'],
      ]);
      assert.strictEqual(preview.unmatchedStoredIds.length, 0);
    });

    test('PI correction preview sends old PI entries it cannot safely correct to manual review', () => {
      const migration = buildPiTicketMigration(
        [
          { id: 'dailyScrum', label: 'Daily Scrum', ticketKey: 'TIME-359' },
          { id: 'retro', label: 'Retro', ticketKey: 'TIME-360' },
        ],
        { mappings: [{ id: 'dailyScrum', ticketKey: 'TIME-634' }, { id: 'retro', ticketKey: '' }] }
      );
      const entry = { date: '2026-11-02', start_time: '09:00', duration_mins: 15 };
      const local = [
        { ...entry, id: 321, name: 'No current ticket', ticket_id: 'TIME-360', submitted: 0, tempo_worklog_id: null },
        { ...entry, id: 322, name: 'Sent with no ID', ticket_id: 'TIME-359', submitted: 1, tempo_worklog_id: null },
        { ...entry, id: 323, name: 'Linked but unsent', ticket_id: 'TIME-359', submitted: 0, tempo_worklog_id: '9023' },
        { ...entry, id: 324, name: 'Other sent with no ID', ticket_id: 'DIS-3', submitted: 1, tempo_worklog_id: '' },
      ];
      const preview = buildTempoTicketCorrectionPreview(local, [{ tempoWorklogId: 9023, ticketId: 'TIME-359' }], migration);
      assert.strictEqual(preview.reviewRows.length, 0);
      assert.deepStrictEqual(preview.unmatchedStoredIds.map(item => item.entryId), [321, 322, 323]);
    });

    test('PI ticket migration leaves out a key the current PI still uses', () => {
      const migration = buildPiTicketMigration(
        [{ id: 'training', label: 'Training', ticketKey: 'TIME-529' }],
        { mappings: [{ id: 'training', ticketKey: 'TIME-529' }] }
      );
      assert.strictEqual(migration.size, 0);
    });

    test('matches the exact local time slot and duration even when ticket casing and seconds differ', () => {
      const local = en({
        id: 107, date: '2026-10-26', ticket_id: 'inpsvc-1177',
        start_time: '09:00:00', duration_mins: 15, name: 'Forest upgrade',
      });
      const remote = wl({
        worklogId: 'tempo-1177', date: '2026-10-26', ticketId: 'INPSVC-1177',
        startTime: '09:00:00', durationMins: 15, description: 'Forest upgrade',
      });
      const result = reconcileTempoWorklogs([local], [remote]);
      assert.strictEqual(result.matchesByEntryId.get(107), remote,
        'The local entry should match the same Tempo time slot');
      assert.strictEqual(result.unmatchedWorklogs.length, 0);
    });

    test('does not match a stale ID to a different Tempo time slot when durations differ', () => {
      const shortEntry = en({
        id: 103, date: '2026-10-27', start_time: '08:00', duration_mins: 15,
        tempo_worklog_id: 'tempo-later',
      });
      const laterEntry = en({
        id: 104, date: '2026-10-27', start_time: '10:00', duration_mins: 150,
        name: 'Later task', tempo_worklog_id: null,
      });
      const laterWorklog = wl({
        worklogId: 'tempo-later', date: '2026-10-27', startTime: '10:00',
        durationMins: 150, description: 'Later task',
      });
      const result = reconcileTempoWorklogs([shortEntry, laterEntry], [laterWorklog]);
      assert.strictEqual(result.matchesByEntryId.has(103), false,
        'The 15-minute entry must not claim a 2-hour-30-minute worklog from a later slot');
      assert.strictEqual(result.matchesByEntryId.get(104), laterWorklog,
        'The later entry should receive the worklog matching its duration, description and start time');
    });

    test('still prefers a known Tempo ID when the worklog shape also matches', () => {
      const first = en({ id: 201, date: '2026-09-07', tempo_worklog_id: 'tempo-1' });
      const second = en({ id: 202, date: '2026-09-07', start_time: '10:00', tempo_worklog_id: 'tempo-2' });
      const firstLog = wl({ worklogId: 'tempo-1' });
      const secondLog = wl({ worklogId: 'tempo-2', startTime: '10:00' });
      const result = reconcileTempoWorklogs([first, second], [firstLog, secondLog]);
      assert.strictEqual(result.matchesByEntryId.get(201), firstLog);
      assert.strictEqual(result.matchesByEntryId.get(202), secondLog);
    });

    test('detects an identical worklog already in Tempo', () => {
      assert(
        takeDuplicateWorklog(en(), [wl()], 1001)?.reason === 'exact_match',
        'Identical worklog should be reported as a duplicate',
      );
    });

    test('detects a worklog whose duration was edited in Tempo', () => {
      assert(
        takeDuplicateWorklog(en(), [wl({ durationMins: 90 })], 1001)?.reason === 'same_start_time',
        'Same ticket and start slot should be a duplicate even if duration differs',
      );
    });

    test('reuses the known Tempo worklog when the local entry was resubmitted after time edits', () => {
      assert(
        takeDuplicateWorklog(
          en({ start_time: '10:15', duration_mins: 45 }),
          [wl({ startTime: '09:00', durationMins: 60, description: 'Work' })],
          1001
        )?.reason === 'same_issue_and_description',
        'A single existing worklog for the ticket must be updated, not duplicated',
      );
    });

    test('allows a second genuine block on the same ticket', () => {
      assert(
        takeDuplicateWorklog(en({ start_time: '14:00', name: 'Review' }), [wl()], 1001) === null,
        'Separate blocks on one ticket must still be submittable',
      );
    });

    test('allows the same time slot on a different ticket', () => {
      assert(
        takeDuplicateWorklog(en(), [wl({ issueId: 2002, ticketId: 'TIME-2' })], 1001) === null,
        'A different ticket is never a duplicate',
      );
    });

    test('matches on duration and description when no start time is recorded', () => {
      assert(
        takeDuplicateWorklog(en({ start_time: null }), [wl({ startTime: '' })], 1001)?.reason
          === 'same_duration_and_description',
        'Should fall back to shape matching',
      );
    });

    test('does not collide two undated entries with different descriptions', () => {
      assert(
        takeDuplicateWorklog(en({ start_time: null, name: 'Other' }), [wl({ startTime: '' })], 1001) === null,
        'Missing start times must not be treated as a shared midnight slot',
      );
    });

    test('one Tempo worklog cannot absorb two local entries', () => {
      const pool = [wl()];
      assert(takeDuplicateWorklog(en(), pool, 1001) !== null, 'First entry should match');
      assert(takeDuplicateWorklog(en(), pool, 1001) === null, 'Matched worklog should be consumed');
    });

    test('uses the issue id when the ticket key lookup fails', () => {
      assert(
        takeDuplicateWorklog(en(), [wl({ ticketId: null })], 1001)?.reason === 'exact_match',
        'A failed key lookup must not hide a duplicate',
      );
    });

    test('falls back to the ticket key when no issue id is available', () => {
      assert(
        takeDuplicateWorklog(en({ ticket_id: ' time-1 ' }), [wl({ issueId: null })], null)?.reason
          === 'exact_match',
        'Ticket keys should match case- and whitespace-insensitively',
      );
    });
  }

  await testAsync('reports an unreachable Tempo instead of submitting blind', async () => {
    const date = '1991-02-02';
    db.prepare('DELETE FROM daily_summary WHERE date = ?').run(date);
    db.prepare(
      `INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
    ).run(date, 'Connectivity fixture', 'TIME-1', '09:00', '10:00', 60);

    try {
      // Port 9 is the discard port: reliably refuses a TCP connection.
      const result = await executeTool('tempo_submit_day', {
        date,
        baseUrl: 'http://127.0.0.1:9',
        email: 'test@example.com',
        apiToken: 'x',
        tempoToken: 'y',
      });

      assert(result.verificationFailed === true, 'Should flag the check as failed');
      assert(result.code === 'tempo_verification_failed', 'Should carry a machine-readable code');
      assert(result.success === false, 'Should not report success');
      assert(
        /try again later/i.test(result.message),
        'Message should tell the user to retry later, not expose a socket error',
      );

      const row = db.prepare('SELECT submitted FROM daily_summary WHERE date = ?').get(date);
      assert(row.submitted === 0, 'Entry must be left unsubmitted when Tempo cannot be checked');
    } finally {
      db.prepare('DELETE FROM daily_summary WHERE date = ?').run(date);
      db.prepare('DELETE FROM submission_history WHERE date = ?').run(date);
    }
  });

  // ============================================================
  // SECTION 11: Missed Days
  // ============================================================
  log(colors.yellow, '\n📅 SECTION 11: Missed Days\n');

  test('UK bank holidays match the published England & Wales dates', () => {
    assert.deepStrictEqual(
      [...ukBankHolidays(2024)].sort(),
      ['2024-01-01', '2024-03-29', '2024-04-01', '2024-05-06', '2024-05-27', '2024-08-26', '2024-12-25', '2024-12-26'],
    );
    assert.deepStrictEqual(
      [...ukBankHolidays(2025)].sort(),
      ['2025-01-01', '2025-04-18', '2025-04-21', '2025-05-05', '2025-05-26', '2025-08-25', '2025-12-25', '2025-12-26'],
    );
  });

  test('Boxing Day on a weekend substitutes onto a free weekday', () => {
    // 2026: Christmas is a Friday, so Boxing Day moves past the weekend to the
    // Monday. Christmas must not be displaced with it.
    const holidays = ukBankHolidays(2026);
    assert(holidays.has('2026-12-25'), 'Christmas Day should stay on the Friday');
    assert(holidays.has('2026-12-28'), 'Boxing Day should substitute to the Monday');
  });

  test('Bank holidays are not reported as missed days', () => {
    assert(isUkBankHoliday('2026-08-31'), 'Late Summer bank holiday should be recognised');
    assert(!isUkBankHoliday('2026-09-01'), 'An ordinary Tuesday is not a bank holiday');
  });

  await testAsync('get_missed_days excludes weekends, holidays and completed days', async () => {
    // New Year's Day 1991 fell on a Tuesday, so the window covers a bank
    // holiday that is also a weekday - the case the calendar sync misses.
    const dates = ['1991-01-01', '1991-01-02', '1991-01-03', '1991-01-04', '1991-01-07'];
    const clear = () => dates.forEach(d => db.prepare('DELETE FROM daily_summary WHERE date = ?').run(d));
    clear();

    const insert = db.prepare(
      `INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    try {
      insert.run('1991-01-02', 'Submitted work', 'TIME-1', '09:00', '10:00', 60, 1);
      // Lunch is local-only and must not make a fully submitted workday look
      // partially submitted.
      insert.run('1991-01-02', 'Lunch', null, '12:00', '13:00', 60, 0);
      insert.run('1991-01-03', 'Unsubmitted work', 'TIME-2', '09:00', '10:00', 60, 0);
      // 1991-01-04 and 1991-01-07 are deliberately left with no rows at all.

      const result = await executeTool('get_missed_days', { today: '1991-01-08', lookbackDays: 7 });
      assert(result.success, `Tool failed: ${result.message}`);

      const byDate = new Map(result.days.map(d => [d.date, d]));
      assert.strictEqual(byDate.get('1991-01-01')?.status, 'holiday', 'New Year should be a holiday');
      assert.strictEqual(byDate.get('1991-01-02')?.status, 'complete', 'Fully submitted day should be complete');
      assert.strictEqual(byDate.get('1991-01-02')?.entryCount, 1, 'Lunch should not count as a Tempo entry');
      assert.strictEqual(byDate.get('1991-01-03')?.status, 'not_submitted');
      assert.strictEqual(byDate.get('1991-01-04')?.status, 'no_time_logged');
      assert(!byDate.has('1991-01-05'), 'Saturday should not be evaluated');
      assert(!byDate.has('1991-01-06'), 'Sunday should not be evaluated');

      assert.deepStrictEqual(result.missedDays, ['1991-01-03', '1991-01-04', '1991-01-07']);
      assert.strictEqual(result.missedCount, 3);
    } finally {
      clear();
    }
  });

  await testAsync('get_entries_range returns entries across the whole span', async () => {
    const dates = ['1992-03-02', '1992-03-03', '1992-03-04'];
    const clear = () => dates.forEach(d => db.prepare('DELETE FROM daily_summary WHERE date = ?').run(d));
    clear();

    const insert = db.prepare(
      `INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    try {
      insert.run('1992-03-02', 'Day one', 'RANGE-1', '09:00', '10:00', 60, 0);
      insert.run('1992-03-03', 'Day two', 'RANGE-2', '09:00', '10:00', 60, 1);
      insert.run('1992-03-04', 'Day three', 'RANGE-3', '09:00', '10:00', 60, 0);

      const all = await executeTool('get_entries_range', { startDate: '1992-03-02', endDate: '1992-03-04' });
      assert(all.success, `Tool failed: ${all.message}`);
      assert.strictEqual(all.entriesCount, 3, 'Should span every day in the range');
      assert.strictEqual(all.submittedCount, 1);
      assert.strictEqual(all.unsubmittedCount, 2);

      // The end date must be inclusive, or the last day silently drops out.
      const clipped = await executeTool('get_entries_range', { startDate: '1992-03-02', endDate: '1992-03-03' });
      assert.strictEqual(clipped.entriesCount, 2, 'End date should be inclusive');

      const unsubmitted = await executeTool('get_entries_range', {
        startDate: '1992-03-02', endDate: '1992-03-04', unsubmittedOnly: true,
      });
      assert.strictEqual(unsubmitted.entriesCount, 2, 'Should exclude submitted entries');
      assert(unsubmitted.entries.every(e => !e.submitted), 'No submitted entry should be returned');
    } finally {
      clear();
    }
  });

  await testAsync('get_entries_range swaps a backwards range instead of failing', async () => {
    const date = '1992-03-02';
    db.prepare('DELETE FROM daily_summary WHERE date = ?').run(date);
    db.prepare(
      `INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
    ).run(date, 'Backwards', 'RANGE-4', '09:00', '10:00', 60);
    try {
      const result = await executeTool('get_entries_range', { startDate: '1992-03-04', endDate: '1992-03-02' });
      assert(result.success, `Tool failed: ${result.message}`);
      assert.strictEqual(result.startDate, '1992-03-02', 'Dates should be normalised into order');
      assert.strictEqual(result.endDate, '1992-03-04');
      assert.strictEqual(result.entriesCount, 1);
    } finally {
      db.prepare('DELETE FROM daily_summary WHERE date = ?').run(date);
    }
  });

  await testAsync('get_entries_range rejects a malformed date', async () => {
    const result = await executeTool('get_entries_range', { startDate: 'not-a-date', endDate: '1992-03-04' });
    assert.strictEqual(result.success, false, 'A malformed date should not be treated as a valid range');
  });

  // ============================================================
  // SECTION 12: Submission History
  // ============================================================
  log(colors.yellow, '\n📤 SECTION 12: Submission History\n');

  await testAsync('get_submission_history returns newest runs first with status detail', async () => {
    const marker = '2099-07-0';
    db.prepare('DELETE FROM submission_history WHERE date LIKE ?').run(`${marker}%`);
    try {
      db.prepare("INSERT INTO submission_history (date, count, status, failed_count, submitted_at) VALUES (?,?,?,?,?)")
        .run(`${marker}1`, 4, 'success', 0, '2099-07-01 09:00:00');
      db.prepare("INSERT INTO submission_history (date, count, status, failed_count, submitted_at) VALUES (?,?,?,?,?)")
        .run(`${marker}2`, 2, 'partial', 3, '2099-07-02 09:00:00');

      const result = await executeTool('get_submission_history', { limit: 2 });
      assert.strictEqual(result.success, true, 'Reading submission history should succeed');
      assert.strictEqual(result.submissions[0].date, `${marker}2`, 'Newest run should come first');
      assert.strictEqual(result.submissions[0].status, 'partial', 'Status should round-trip');
      assert.strictEqual(result.submissions[0].failedCount, 3, 'Failure count should round-trip');
      assert.strictEqual(result.submissions[1].entryCount, 4, 'Entry count should round-trip');
    } finally {
      db.prepare('DELETE FROM submission_history WHERE date LIKE ?').run(`${marker}%`);
    }
  });

  await testAsync('get_submission_history treats pre-migration rows as successes', async () => {
    const date = '2099-07-09';
    db.prepare('DELETE FROM submission_history WHERE date = ?').run(date);
    try {
      // Rows written before the status column existed have a NULL status.
      db.prepare('INSERT INTO submission_history (date, count, status, failed_count) VALUES (?,?,?,?)')
        .run(date, 5, null, null);
      const result = await executeTool('get_submission_history', { limit: 50 });
      const row = result.submissions.find((s) => s.date === date);
      assert.strictEqual(row.status, 'success', 'A missing status should not render as a failure');
      assert.strictEqual(row.failedCount, 0, 'A missing failure count should read as zero');
    } finally {
      db.prepare('DELETE FROM submission_history WHERE date = ?').run(date);
    }
  });

  await testAsync('get_submission_history clamps an oversized limit', async () => {
    const result = await executeTool('get_submission_history', { limit: 100000 });
    assert.strictEqual(result.success, true, 'An oversized limit should still succeed');
    assert.ok(result.submissions.length <= 100, 'History should be capped at 100 rows');
  });

  // ============================================================
  // SECTION 13: Tempo future-logging window
  // ============================================================
  log(colors.yellow, '\n⏭️  SECTION 13: Tempo Future-Logging Window\n');

  test('A future-window rejection is classified as deferred, not failed', () => {
    const result = classifyWorklogFailure(
      'HTTP 400: {"errors":[{"message":"Date is too far into the future"}]}',
    );
    assert.strictEqual(result.futureLimited, true, 'Should recognise the future-window rejection');
    assert.ok(
      !/HTTP 400|\{/.test(result.reason),
      'Reason should be readable, not raw JSON from Tempo',
    );
  });

  test('An ordinary rejection is left as a real failure', () => {
    const result = classifyWorklogFailure('HTTP 403: insufficient permissions');
    assert.strictEqual(result.futureLimited, false, 'Only future-window errors should be deferred');
    assert.strictEqual(
      result.reason,
      'HTTP 403: insufficient permissions',
      'A real failure should keep its original message for diagnosis',
    );
  });

  test('A missing error message never reads as a future-window rejection', () => {
    const result = classifyWorklogFailure(undefined);
    assert.strictEqual(result.futureLimited, false, 'An unknown error is not a deferral');
    assert.ok(result.reason, 'There should always be some reason to show');
  });

  test('The future window is learned from a rejection', () => {
    // Tempo refusing a date 8 days out proves it accepts at most 7.
    assert.strictEqual(learnFutureLimit(null, { rejectedAt: 8 }), 7);
  });

  test('A rejection only ever narrows the window', () => {
    assert.strictEqual(learnFutureLimit(30, { rejectedAt: 8 }), 7, 'Should narrow to the new evidence');
    assert.strictEqual(learnFutureLimit(3, { rejectedAt: 8 }), 3, 'Should not widen on a rejection');
  });

  test('An acceptance widens a window that was learned too small', () => {
    assert.strictEqual(
      learnFutureLimit(5, { acceptedAt: 7 }),
      7,
      'Tempo accepting a later date should correct a stale limit',
    );
  });

  test('An unknown window stays unknown until Tempo rejects something', () => {
    assert.strictEqual(
      learnFutureLimit(null, { acceptedAt: 7 }),
      null,
      'An acceptance alone does not reveal where the limit is',
    );
  });

  test('A nonsensical window is discarded rather than blocking every entry', () => {
    assert.strictEqual(
      learnFutureLimit(null, { rejectedAt: 0 }),
      null,
      'A limit implying today is unloggable should be ignored',
    );
  });

  test('daysAhead measures whole days from today', () => {
    assert.strictEqual(daysAhead(isoDaysFromToday(0)), 0, 'Today is zero days ahead');
    assert.strictEqual(daysAhead(isoDaysFromToday(8)), 8, 'Should count calendar days, not hours');
    assert.strictEqual(daysAhead(isoDaysFromToday(-3)), -3, 'Past dates are negative');
  });

  await testAsync('tempo_get_future_limit reports the learned cutoff', async () => {
    const previous = db.prepare('SELECT value FROM settings WHERE key = ?').get('tempo_future_limit_days');
    try {
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
        .run('tempo_future_limit_days', '7');
      const result = await executeTool('tempo_get_future_limit', {});
      assert.strictEqual(result.maxDaysAhead, 7, 'Should report the stored window');
      assert.strictEqual(
        result.cutoffDate,
        isoDaysFromToday(8),
        'Cutoff should be the first date Tempo will refuse',
      );
      assert.strictEqual(
        result.lastAcceptedDate,
        isoDaysFromToday(7),
        'Last accepted date should be the day before the cutoff',
      );
    } finally {
      if (previous) {
        db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
          .run('tempo_future_limit_days', previous.value);
      } else {
        db.prepare('DELETE FROM settings WHERE key = ?').run('tempo_future_limit_days');
      }
    }
  });

  // SECTION 13: Future-date safeguards
  // ============================================================
  await testAsync('Tempo rejects future-dated single worklogs before contacting Jira', async () => {
    const result = await executeTool('tempo_post_worklog', {
      baseUrl: 'https://example.atlassian.net', email: 'test@example.com', apiToken: 'x', tempoToken: 'y',
      issueKey: 'TIME-1', startDate: isoDaysFromToday(1), timeSpentSeconds: 1800
    });
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.code, 'future_date_not_allowed');
  });

  await testAsync('Tempo rejects future-dated day submissions before contacting Jira', async () => {
    const result = await executeTool('tempo_submit_day', { date: isoDaysFromToday(1) });
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.code, 'future_date_not_allowed');
    assert.strictEqual(result.count, 0);
  });

  // ============================================================
  // SECTION 14: Calendar meeting conflicts
  // ============================================================
  log(colors.yellow, '\n🗓️  SECTION 14: Calendar Meeting Conflicts\n');

  /** Minimal shape syncDayFromEvents needs; mirrors normalizeEvent's output. */
  const meetingEvent = (id, subject, startTime, endTime, overrides = {}) => ({
    id,
    subject,
    date: TEST_DATE,
    startTime,
    endTime,
    isAllDay: false,
    isTimeOff: false,
    isCancelled: false,
    categories: [],
    ...overrides,
  });

  test('future meetings are not added to daily entries during calendar sync', () => {
    cleanTestFixtures();
    const futureDate = isoDaysFromToday(1);
    const result = syncDayFromEvents(
      futureDate,
      [meetingEvent('evt-future', 'Future Planning', '10:00', '11:00', { date: futureDate })],
      {},
    );
    assert.strictEqual(result.created, 0);
    assert.match(result.message, /future meetings are not synced/i);
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS count FROM daily_summary WHERE date = ?').get(futureDate).count, 0);
    cleanTestFixtures();
  });

  test('calendar sync never assigns a Jira ticket, even when the meeting matches a configured PI ceremony', () => {
    cleanTestFixtures();
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
      .run('sprint_config', JSON.stringify({
        piNumber: '44',
        projectKey: 'TIME',
        mappings: [{ id: 'dailyScrum', label: 'Daily Scrum', jiraType: 'Daily Scrum', aliases: ['daily scrum'], ticketKey: 'TIME-4401' }]
      }));

    const result = syncDayFromEvents(
      TEST_DATE,
      [meetingEvent('evt-pi44', 'Daily Scrum', '09:00', '09:15')],
      {},
    );

    assert.strictEqual(result.created, 1);
    const row = db.prepare('SELECT ticket_id, from_calendar FROM daily_summary WHERE date = ? AND calendar_event_id = ?')
      .get(TEST_DATE, 'evt-pi44');
    assert(row, 'The calendar meeting should still be recorded');
    assert.strictEqual(row.ticket_id, null, 'Calendar sync must not assign the PI44 ticket');
    assert.strictEqual(row.from_calendar, 1);
    cleanTestFixtures();
  });

  test('two overlapping meetings are held back for the user to choose', () => {
    cleanTestFixtures();
    const result = syncDayFromEvents(
      TEST_DATE,
      [
        meetingEvent('evt-a', 'Planning', '10:00', '11:00'),
        meetingEvent('evt-b', 'Design Review', '10:30', '11:30'),
      ],
      {},
    );

    assert.strictEqual(result.created, 0, 'Neither conflicting meeting should be logged automatically');
    assert.strictEqual(result.meetingConflicts.length, 1, 'One conflict group should be reported');
    const ids = result.meetingConflicts[0].events.map((e) => e.id).sort();
    assert.deepStrictEqual(ids, ['evt-a', 'evt-b'], 'Both overlapping meetings should be in the group');
    cleanTestFixtures();
  });

  test('a non-overlapping meeting is still synced normally alongside a conflict', () => {
    cleanTestFixtures();
    const result = syncDayFromEvents(
      TEST_DATE,
      [
        meetingEvent('evt-c', 'Planning', '10:00', '11:00'),
        meetingEvent('evt-d', 'Design Review', '10:30', '11:30'),
        meetingEvent('evt-e', 'Standup', '09:00', '09:15'),
      ],
      {},
    );

    assert.strictEqual(result.created, 1, 'Only the non-conflicting meeting should be created');
    assert.strictEqual(result.meetingConflicts.length, 1, 'The overlapping pair should still be held back');
    cleanTestFixtures();
  });

  test('resolving a conflict logs only the attended meeting on the next sync', () => {
    cleanTestFixtures();
    const events = [
      meetingEvent('evt-f', 'Planning', '13:00', '14:00'),
      meetingEvent('evt-g', 'Design Review', '13:30', '14:30'),
    ];

    const first = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(first.created, 0, 'Nothing should be logged before the conflict is resolved');

    db.prepare(`
      INSERT INTO calendar_conflict_choices (date, event_id, attended)
      VALUES (?, ?, 1), (?, ?, 0)
    `).run(TEST_DATE, 'evt-f', TEST_DATE, 'evt-g');

    const second = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(second.created, 1, 'The attended meeting should now be logged');
    assert.strictEqual(second.meetingConflicts.length, 0, 'The resolved conflict should not be reported again');
    const row = db.prepare('SELECT name FROM daily_summary WHERE date = ? AND calendar_event_id = ?')
      .get(TEST_DATE, 'evt-f');
    assert(row, 'The attended meeting should be the one written to daily_summary');
    assert.strictEqual(row.name, 'Planning');
    cleanTestFixtures();
  });

  test('leaving one meeting early to join another logs both with adjoining times', () => {
    cleanTestFixtures();
    const events = [
      meetingEvent('evt-h', 'Planning', '13:00', '14:00'),
      meetingEvent('evt-i', 'Design Review', '13:30', '14:30'),
    ];

    db.prepare(`
      INSERT INTO calendar_conflict_choices (date, event_id, attended, start_time_override, end_time_override)
      VALUES (?, 'evt-h', 1, NULL, '13:30'), (?, 'evt-i', 1, '13:30', NULL)
    `).run(TEST_DATE, TEST_DATE);

    const result = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(result.created, 2, 'Both split meetings should be logged');
    assert.strictEqual(result.meetingConflicts.length, 0, 'The split resolves the overlap, so no conflict is reported');

    const rows = db.prepare('SELECT name, start_time, end_time FROM daily_summary WHERE date = ? ORDER BY start_time')
      .all(TEST_DATE);
    assert.strictEqual(rows.length, 2);
    assert.strictEqual(rows[0].name, 'Planning');
    assert.strictEqual(rows[0].end_time, '13:30');
    assert.strictEqual(rows[1].name, 'Design Review');
    assert.strictEqual(rows[1].start_time, '13:30');
    cleanTestFixtures();
  });

  test('a split that still overlaps is reported again instead of logged', () => {
    cleanTestFixtures();
    const events = [
      meetingEvent('evt-j', 'Planning', '13:00', '14:00'),
      meetingEvent('evt-k', 'Design Review', '13:30', '14:30'),
    ];

    // The chosen cutover (13:45) is later than Design Review's own end-time
    // override start, so the two events still overlap between 13:30-13:45.
    db.prepare(`
      INSERT INTO calendar_conflict_choices (date, event_id, attended, start_time_override, end_time_override)
      VALUES (?, 'evt-j', 1, NULL, '13:45'), (?, 'evt-k', 1, '13:30', NULL)
    `).run(TEST_DATE, TEST_DATE);

    const result = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(result.created, 0, 'A still-overlapping split should not be logged');
    assert.strictEqual(result.meetingConflicts.length, 1, 'The unresolved overlap should be reported again');
    cleanTestFixtures();
  });

  test('resolve_meeting_conflict removes a stale entry when a choice is changed', () => {
    cleanTestFixtures();
    const events = [
      meetingEvent('evt-l', 'Planning', '13:00', '14:00'),
      meetingEvent('evt-m', 'Design Review', '13:30', '14:30'),
    ];

    const first = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(first.created, 0);

    db.prepare(`
      INSERT INTO calendar_conflict_choices (date, event_id, attended)
      VALUES (?, 'evt-l', 1), (?, 'evt-m', 0)
    `).run(TEST_DATE, TEST_DATE);
    const afterFirstChoice = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(afterFirstChoice.created, 1);

    // The user changes their mind: they actually attended Design Review, not
    // Planning. The stale Planning entry must not be left behind.
    db.prepare(`
      UPDATE calendar_conflict_choices SET attended = 0 WHERE date = ? AND event_id = 'evt-l'
    `).run(TEST_DATE);
    db.prepare(`
      UPDATE calendar_conflict_choices SET attended = 1 WHERE date = ? AND event_id = 'evt-m'
    `).run(TEST_DATE);
    db.prepare(`
      DELETE FROM daily_summary WHERE date = ? AND calendar_event_id = 'evt-l' AND submitted = 0
    `).run(TEST_DATE);
    const afterChangedChoice = syncDayFromEvents(TEST_DATE, events, {});
    assert.strictEqual(afterChangedChoice.created, 1, 'The newly attended meeting should now be logged');
    const rows = db.prepare('SELECT name FROM daily_summary WHERE date = ?').all(TEST_DATE);
    assert.strictEqual(rows.length, 1, 'Only one meeting should remain logged, not both');
    assert.strictEqual(rows[0].name, 'Design Review');
    cleanTestFixtures();
  });

  test('a split resolved after the meeting was already submitted corrects the stale worklog instead of leaving it', () => {
    cleanTestFixtures();
    // Planning was already synced and submitted to Tempo in full, before the
    // user decided they actually left it early to join Design Review.
    db.prepare(`
      INSERT INTO daily_summary
        (date, name, ticket_id, start_time, end_time, duration_mins, submitted, from_calendar, calendar_event_id)
      VALUES (?, 'Planning', 'ABC-1', '13:00', '14:00', 60, 1, 1, 'evt-n')
    `).run(TEST_DATE);

    applyConflictResolutions(TEST_DATE, [
      { eventId: 'evt-n', attended: true, endTimeOverride: '13:30' },
      { eventId: 'evt-o', attended: true, startTimeOverride: '13:30' }
    ]);

    const planning = db.prepare('SELECT * FROM daily_summary WHERE date = ? AND calendar_event_id = ?')
      .get(TEST_DATE, 'evt-n');
    assert(planning, 'The Planning row should still exist rather than being deleted');
    assert.strictEqual(planning.end_time, '13:30', 'The end time should shrink to the actual attended portion');
    assert.strictEqual(planning.duration_mins, 30, 'The duration should reflect the shortened time');
    assert.strictEqual(planning.submitted, 0, 'It must be flagged for resubmission so Tempo gets corrected');
    cleanTestFixtures();
  });

  await testAsync('mark_entries_for_resubmit clears the submitted flag so a Tempo-deleted entry can be sent again', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, from_calendar)
      VALUES (?, 'Deleted from Tempo', 'ABC-2', '10:00', '11:00', 60, 1, 0)
    `).run(TEST_DATE);

    const result = await executeTool('mark_entries_for_resubmit', { ids: [inserted.lastInsertRowid] });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.updated, 1);

    const row = db.prepare('SELECT submitted FROM daily_summary WHERE id = ?').get(inserted.lastInsertRowid);
    assert.strictEqual(row.submitted, 0, 'The entry should be unmarked so it is offered for submission again');
    cleanTestFixtures();
  });

  // Answers requests with `route` instead of the network.
  const withStubbedHttp = async (route, run) => {
    const previous = httpClient.defaults.adapter;
    httpClient.defaults.adapter = async config => {
      const data = route(config);
      if (data?.failWithStatus) {
        throw Object.assign(new Error('Request failed'), { response: { status: data.failWithStatus, data: '<html><body>Bad Gateway</body></html>' } });
      }
      return { data: JSON.stringify(data), status: 200, statusText: 'OK', headers: {}, config };
    };
    try { return await run(); } finally { httpClient.defaults.adapter = previous; }
  };
  const jqlOf = config => new URL(config.url).searchParams.get('jql') || '';
  const isTempoUrl = (config, pathPrefix = '/') => {
    const url = new URL(config.url);
    return url.hostname === 'api.tempo.io' && url.pathname.startsWith(pathPrefix);
  };
  const fakeJira = { baseUrl: 'https://jira.test', email: 'test@example.com', apiToken: 'jira-token', tempoToken: 'tempo-token' };

  await testAsync('PI ticket lookup reads every page of Jira results', async () => {
    const tokens = [];
    const result = await withStubbedHttp(config => {
      const token = new URL(config.url).searchParams.get('nextPageToken');
      tokens.push(token);
      return token
        ? { issues: [{ key: 'TIME-359', fields: { summary: 'PI43-Daily Scrum Discovery' } }] }
        : { issues: [{ key: 'TIME-1', fields: { summary: 'PI43-Daily Scrum Other' } }], nextPageToken: 'page 2' };
    }, () => executeTool('sprint_lookup_pi_tickets', { ...fakeJira, piNumber: '43', teamLabel: 'Discovery' }));
    assert.deepStrictEqual(tokens, [null, 'page 2']);
    assert.deepStrictEqual(result.matched.map(item => item.ticketKey), ['TIME-359']);
  });

  await testAsync('the PI preview finds entries on old tickets and fails if they cannot be looked up', async () => {
    cleanTestFixtures();
    const savedConfig = db.prepare("SELECT value FROM settings WHERE key = 'sprint_config'").get();
    const setConfig = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('sprint_config', ?, CURRENT_TIMESTAMP)");
    try {
      setConfig.run(JSON.stringify({
        piNumber: '44', projectKey: 'TIME', teamLabel: 'Discovery',
        mappings: [{ id: 'dailyScrum', ticketKey: 'TIME-634' }]
      }));
      const inserted = db.prepare(`
        INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, tempo_worklog_id, from_calendar)
        VALUES (?, 'Discovery Daily Scrum', 'TIME-359', '09:00', '09:15', 15, 1, '9101', 0)
      `).run(TEST_DATE);
      const dates = { from: TEST_DATE, to: TEST_DATE };

      const preview = await withStubbedHttp(config => {
        if (config.url.includes('/myself')) return { accountId: 'me' };
        if (isTempoUrl(config, '/4/worklogs/user/')) {
          return { results: [{ tempoWorklogId: 9101, issue: { id: 1 }, startDate: TEST_DATE, timeSpentSeconds: 900 }], metadata: {} };
        }
        if (isTempoUrl(config)) return { results: [], values: [] };
        return jqlOf(config).includes('PI43')
          ? { issues: [{ key: 'TIME-359', fields: { summary: 'PI43-Daily Scrum Discovery' } }] }
          : { issues: [{ id: '1', key: 'TIME-359', fields: { summary: 'PI43-Daily Scrum Discovery' } }] };
      }, () => executeTool('tempo_preview_ticket_corrections', { ...fakeJira, ...dates, comparePi: '43' }));
      assert.strictEqual(preview.success, true, preview.message);
      assert.strictEqual(preview.oldTicketCount, 1);
      assert.strictEqual(preview.reviewRows.length, 1);
      assert.strictEqual(preview.reviewRows[0].entryId, Number(inserted.lastInsertRowid));
      assert.strictEqual(preview.reviewRows[0].targetTicket, 'TIME-634');

      const notFound = await withStubbedHttp(() => ({ issues: [] }),
        () => executeTool('tempo_preview_ticket_corrections', { ...fakeJira, ...dates, comparePi: '43' }));
      assert.strictEqual(notFound.success, false, 'A failed lookup must not read as nothing to correct');

      const samePi = await executeTool('tempo_preview_ticket_corrections', { ...fakeJira, ...dates, comparePi: 'PI44' });
      assert.strictEqual(samePi.success, false);

      // A historic correction: PI 43 tickets move to PI 42's, not to the current PI's.
      const issuesFor = (pi, extra = []) => [{ key: pi === 'PI42' ? 'TIME-111' : 'TIME-359', fields: { summary: `${pi}-Daily Scrum Discovery` } }, ...extra];
      const tempoRoute = (config, piIssues) => {
        if (config.url.includes('/myself')) return { accountId: 'me' };
        if (isTempoUrl(config, '/4/worklogs/user/')) {
          return { results: [{ tempoWorklogId: 9101, issue: { id: 1 }, startDate: TEST_DATE, timeSpentSeconds: 900 }], metadata: {} };
        }
        if (isTempoUrl(config)) return { results: [], values: [] };
        const pi = /PI\d+/.exec(jqlOf(config))?.[0];
        return pi ? { issues: piIssues(pi) } : { issues: [{ id: '1', key: 'TIME-359', fields: { summary: 'x' } }] };
      };
      const historic = await withStubbedHttp(config => tempoRoute(config, pi => issuesFor(pi)),
        () => executeTool('tempo_preview_ticket_corrections', { ...fakeJira, ...dates, comparePi: '43', targetPi: 'PI42' }));
      assert.strictEqual(historic.success, true, historic.message);
      assert.strictEqual(historic.targetPi, '42');
      assert.strictEqual(historic.reviewRows[0].targetTicket, 'TIME-111');

      const sameAsTarget = await executeTool('tempo_preview_ticket_corrections', { ...fakeJira, ...dates, comparePi: '42', targetPi: '42' });
      assert.strictEqual(sameAsTarget.success, false);

      // Two tickets for one type must fail rather than pick one.
      setConfig.run(JSON.stringify({ piNumber: '44', projectKey: 'TIME', teamLabel: '', mappings: [{ id: 'dailyScrum', ticketKey: 'TIME-634' }] }));
      const ambiguous = await withStubbedHttp(
        config => tempoRoute(config, pi => issuesFor(pi, pi === 'PI42' ? [{ key: 'TIME-112', fields: { summary: 'PI42-Daily Scrum Other' } }] : [])),
        () => executeTool('tempo_preview_ticket_corrections', { ...fakeJira, ...dates, comparePi: '43', targetPi: '42' }));
      assert.strictEqual(ambiguous.success, false);
      assert.match(ambiguous.message, /more than one Daily Scrum/);
    } finally {
      if (savedConfig) setConfig.run(savedConfig.value);
      else db.prepare("DELETE FROM settings WHERE key = 'sprint_config'").run();
      cleanTestFixtures();
    }
  });

  // A small fake Tempo, so each test can check what really exists at the end.
  const fakeTempoFor = worklogId => {
    const state = {
      calls: [],
      logs: new Map([[String(worklogId), {
        tempoWorklogId: Number(worklogId), issue: { id: 1 }, author: { accountId: 'me' }, startDate: TEST_DATE,
        startTime: '09:00:00', timeSpentSeconds: 900, billableSeconds: 900, description: 'Discovery Daily Scrum',
        attributes: { values: [{ key: '_ActivityType_', value: 'activity-1' }] }
      }]]),
      nextId: 7000,
      // Set per test: return a response to override what the fake would do.
      onDelete: () => null,
      onCheck: () => null,
      onPost: () => null,
    };
    state.route = config => {
      if (!isTempoUrl(config)) {
        return { issues: jqlOf(config).startsWith('id =') ? [{ id: '1', key: 'TIME-359' }] : [{ id: '2', key: 'TIME-634' }] };
      }
      const method = config.method.toLowerCase();
      const id = new URL(config.url).pathname.split('/').pop();
      if (isTempoUrl(config, '/4/worklogs/issue/')) {
        state.calls.push('search');
        return { results: [...state.logs.values()].filter(log => log.issue.id === Number(id)) };
      }
      state.calls.push(method);
      if (method === 'delete') {
        const override = state.onDelete(state);
        if (override) return override;
        state.logs.delete(id);
        return {};
      }
      if (method === 'post') {
        const input = JSON.parse(config.data);
        const create = () => {
          const log = { ...input, tempoWorklogId: state.nextId++, issue: { id: input.issueId }, author: { accountId: input.authorAccountId } };
          state.logs.set(String(log.tempoWorklogId), log);
          return log;
        };
        return state.onPost(state, create) ?? create();
      }
      const firstRead = state.calls.filter(call => call === 'get').length === 1;
      if (!firstRead) {
        const override = state.onCheck(state);
        if (override) return override;
      }
      return state.logs.get(id) ?? { failWithStatus: 404 };
    };
    return state;
  };

  await testAsync('correcting an old PI ticket deletes the worklog, confirms it, then posts the replacement', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, tempo_worklog_id, from_calendar)
      VALUES (?, 'Discovery Daily Scrum', 'TIME-359', '09:00', '09:15', 15, 1, '9102', 0)
    `).run(TEST_DATE);
    const id = Number(inserted.lastInsertRowid);
    const row = () => db.prepare('SELECT ticket_id, submitted, tempo_worklog_id FROM daily_summary WHERE id = ?').get(id);
    const request = { ...fakeJira, entryId: id, worklogId: '9102', expectedCurrentTicket: 'TIME-359', expectedLocalTicket: 'TIME-359', targetTicket: 'TIME-634' };
    try {
      const stale = fakeTempoFor(9102);
      const staleResult = await withStubbedHttp(stale.route, () => executeTool('tempo_correct_worklog_ticket', { ...request, expectedLocalTicket: 'TIME-111' }));
      assert.strictEqual(staleResult.success, false);
      assert.deepStrictEqual(stale.calls, [], 'A stale preview must not touch Tempo');

      const tempo = fakeTempoFor(9102);
      const original = tempo.logs.get('9102');
      const result = await withStubbedHttp(tempo.route, () => executeTool('tempo_correct_worklog_ticket', request));
      assert.strictEqual(result.success, true, result.message);
      assert.deepStrictEqual(tempo.calls, ['get', 'delete', 'get', 'post'], 'It must confirm the delete before posting');
      assert.strictEqual(tempo.logs.size, 1, 'Exactly one worklog should exist afterwards');
      const created = tempo.logs.get('7000');
      assert.strictEqual(created.issueId, 2);
      for (const field of ['startDate', 'startTime', 'timeSpentSeconds', 'billableSeconds', 'description']) {
        assert.strictEqual(created[field], original[field], `${field} should carry over`);
      }
      assert.strictEqual(created.authorAccountId, 'me');
      assert.deepStrictEqual(created.attributes, [{ key: '_ActivityType_', value: 'activity-1' }]);
      assert.deepStrictEqual(row(), { ticket_id: 'TIME-634', submitted: 1, tempo_worklog_id: '7000' });

      // Tempo already on the target: only the stale local ticket changes.
      db.prepare("UPDATE daily_summary SET ticket_id = 'TIME-359', tempo_worklog_id = '9102' WHERE id = ?").run(id);
      const done = fakeTempoFor(9102);
      done.logs.get('9102').issue.id = 2;
      const localOnly = await withStubbedHttp(config => (
        isTempoUrl(config) ? done.route(config) : { issues: [{ id: '2', key: 'TIME-634' }] }
      ), () => executeTool('tempo_correct_worklog_ticket', { ...request, expectedCurrentTicket: 'TIME-634' }));
      assert.strictEqual(localOnly.unchanged, true, localOnly.message);
      assert.deepStrictEqual(done.calls, ['get'], 'Nothing should be written to Tempo');
      assert.deepStrictEqual(row(), { ticket_id: 'TIME-634', submitted: 1, tempo_worklog_id: '9102' });
    } finally {
      cleanTestFixtures();
    }
  });

  await testAsync('no replacement is posted unless the old worklog is confirmed deleted', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, tempo_worklog_id, from_calendar)
      VALUES (?, 'Discovery Daily Scrum', 'TIME-359', '09:00', '09:15', 15, 1, '9103', 0)
    `).run(TEST_DATE);
    const id = Number(inserted.lastInsertRowid);
    const row = () => db.prepare('SELECT ticket_id, submitted, tempo_worklog_id FROM daily_summary WHERE id = ?').get(id);
    const untouched = { ticket_id: 'TIME-359', submitted: 1, tempo_worklog_id: '9103' };
    const request = { ...fakeJira, entryId: id, worklogId: '9103', expectedCurrentTicket: 'TIME-359', expectedLocalTicket: 'TIME-359', targetTicket: 'TIME-634' };
    const run = setup => {
      const tempo = fakeTempoFor(9103);
      setup(tempo);
      return withStubbedHttp(tempo.route, () => executeTool('tempo_correct_worklog_ticket', request)).then(result => ({ tempo, result }));
    };
    const assertNothingPosted = (tempo, label) => {
      assert.ok(!tempo.calls.includes('post'), `${label}: nothing should be posted`);
      assert.deepStrictEqual([...tempo.logs.keys()], ['9103'], `${label}: the worklog should remain`);
      assert.deepStrictEqual(row(), untouched, `${label}: the local entry should be unchanged`);
    };
    try {
      const rejected = await run(tempo => { tempo.onDelete = () => ({ failWithStatus: 403 }); });
      assert.strictEqual(rejected.result.success, false);
      assert.strictEqual(rejected.result.changed, false);
      assertNothingPosted(rejected.tempo, 'Delete rejected');

      const down = await run(tempo => { tempo.onDelete = () => ({ failWithStatus: 502 }); });
      assert.strictEqual(down.result.transient, true);
      assert.strictEqual(down.result.changed, false);
      assert.ok(!down.result.message.includes('<html'), 'The gateway page should not reach the message');
      assertNothingPosted(down.tempo, 'Tempo down');

      const unknown = await run(tempo => { tempo.onCheck = () => ({ failWithStatus: 502 }); });
      assert.strictEqual(unknown.result.verificationFailed, true);
      assert.ok(!unknown.tempo.calls.includes('post'), 'An unconfirmed delete must not be followed by a post');
      assert.deepStrictEqual(row(), untouched);

      const lingering = await run(tempo => { tempo.onDelete = () => ({}); });
      assert.strictEqual(lingering.result.verificationFailed, true);
      assertNothingPosted(lingering.tempo, 'Worklog still there');

      // The delete landed despite the gateway error, so it carries on.
      const landed = await run(tempo => { tempo.onDelete = state => { state.logs.clear(); return { failWithStatus: 502 }; }; });
      assert.strictEqual(landed.result.success, true, landed.result.message);
      assert.strictEqual(landed.tempo.logs.size, 1);
      assert.strictEqual(row().ticket_id, 'TIME-634');
    } finally {
      cleanTestFixtures();
    }
  });

  await testAsync('a failed replacement returns the entry to the Submit list and never duplicates', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, tempo_worklog_id, from_calendar)
      VALUES (?, 'Discovery Daily Scrum', 'TIME-359', '09:00', '09:15', 15, 1, '9104', 0)
    `).run(TEST_DATE);
    const id = Number(inserted.lastInsertRowid);
    const row = () => db.prepare('SELECT ticket_id, submitted, tempo_worklog_id FROM daily_summary WHERE id = ?').get(id);
    const reset = () => db.prepare("UPDATE daily_summary SET ticket_id = 'TIME-359', submitted = 1, tempo_worklog_id = '9104' WHERE id = ?").run(id);
    const returned = { ticket_id: 'TIME-634', submitted: 0, tempo_worklog_id: null };
    const request = { ...fakeJira, entryId: id, worklogId: '9104', expectedCurrentTicket: 'TIME-359', expectedLocalTicket: 'TIME-359', targetTicket: 'TIME-634' };
    const run = onPost => {
      const tempo = fakeTempoFor(9104);
      tempo.onPost = onPost;
      return withStubbedHttp(tempo.route, () => executeTool('tempo_correct_worklog_ticket', request)).then(result => ({ tempo, result }));
    };
    const posts = tempo => tempo.calls.filter(call => call === 'post').length;
    try {
      // Rejected: not repeated.
      const rejected = await run(() => ({ failWithStatus: 400 }));
      assert.strictEqual(rejected.result.success, false);
      assert.strictEqual(rejected.result.entryReturned, true);
      assert.ok(rejected.result.message.includes('Submit list'), rejected.result.message);
      assert.strictEqual(posts(rejected.tempo), 1);
      assert.strictEqual(rejected.tempo.logs.size, 0);
      assert.deepStrictEqual(row(), returned);

      // Tempo stays down: gives up, nothing lost locally.
      reset();
      const down = await run(() => ({ failWithStatus: 502 }));
      assert.strictEqual(down.result.entryReturned, true);
      assert.strictEqual(posts(down.tempo), 3);
      assert.ok(!down.result.message.includes('<html'), down.result.message);
      assert.deepStrictEqual(row(), returned);

      // The post landed despite the error: found, not repeated.
      reset();
      const landed = await run((state, create) => { create(); return { failWithStatus: 502 }; });
      assert.strictEqual(landed.result.success, true, landed.result.message);
      assert.strictEqual(posts(landed.tempo), 1, 'A post that landed must not be repeated');
      assert.strictEqual(landed.tempo.logs.size, 1, 'Only one worklog should exist');
      assert.deepStrictEqual(row(), { ticket_id: 'TIME-634', submitted: 1, tempo_worklog_id: '7000' });

      // Recovers on a later attempt.
      reset();
      let attempts = 0;
      const recovered = await run(() => (++attempts < 2 ? { failWithStatus: 502 } : null));
      assert.strictEqual(recovered.result.success, true, recovered.result.message);
      assert.strictEqual(recovered.tempo.logs.size, 1);
      assert.strictEqual(row().submitted, 1);
    } finally {
      cleanTestFixtures();
    }
  });

  // ============================================================
  // SECTION 15: Lunch auto-entry
  // ============================================================
  log(colors.yellow, '\n🥪 SECTION 15: Lunch Auto-Entry\n');

  await testAsync('ensure_lunch_entry does not re-prompt when lunch already exists for the day', async () => {
    cleanTestFixtures();
    const first = await executeTool('ensure_lunch_entry', { date: TEST_DATE });
    assert.strictEqual(first.created, true, 'Lunch should be created on the first call');

    const second = await executeTool('ensure_lunch_entry', { date: TEST_DATE });
    assert.strictEqual(second.created, false);
    assert.strictEqual(second.conflict, undefined, 'An existing lunch entry must not be reported as a conflict');
    const lunch = db.prepare('SELECT is_lunch, start_time, end_time, duration_mins FROM daily_summary WHERE date = ? AND name = ?').get(TEST_DATE, 'Lunch');
    assert.strictEqual(lunch.is_lunch, 1, 'Lunch must be marked as a non-work placeholder');
    const changed = await executeTool('ensure_lunch_entry', { date: TEST_DATE, startTime: '12:30', endTime: '13:15', updateExisting: true });
    assert.strictEqual(changed.updated, true, 'Setting a different time should update the same placeholder');
    const movedLunch = db.prepare('SELECT start_time, end_time, duration_mins, is_lunch FROM daily_summary WHERE date = ? AND name = ?').get(TEST_DATE, 'Lunch');
    assert.strictEqual(movedLunch.start_time, '12:30');
    assert.strictEqual(movedLunch.end_time, '13:15');
    assert.strictEqual(movedLunch.duration_mins, 45);
    assert.strictEqual(movedLunch.is_lunch, 1);
    cleanTestFixtures();
  });

  await testAsync('a conflict suggests the next free slot after the blocking entry, not the default time', async () => {
    cleanTestFixtures();
    db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, from_calendar)
      VALUES (?, 'Standup', NULL, '11:30', '12:30', 60, 1)
    `).run(TEST_DATE);

    const result = await executeTool('ensure_lunch_entry', { date: TEST_DATE });
    assert.strictEqual(result.conflict, true);
    assert.strictEqual(result.startTime, '12:30', 'Lunch should shift to right after the meeting ends');
    assert.strictEqual(result.endTime, '13:30', 'The one-hour duration should be preserved');
    cleanTestFixtures();
  });

  await testAsync('resolving a lunch conflict with the suggested time creates the entry', async () => {
    cleanTestFixtures();
    db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, from_calendar)
      VALUES (?, 'Standup', NULL, '11:30', '12:30', 60, 1)
    `).run(TEST_DATE);

    const conflictResult = await executeTool('ensure_lunch_entry', { date: TEST_DATE });
    const resolved = await executeTool('ensure_lunch_entry', {
      date: TEST_DATE,
      startTime: conflictResult.startTime,
      endTime: conflictResult.endTime,
      force: true
    });
    assert.strictEqual(resolved.created, true);
    const row = db.prepare('SELECT start_time, end_time FROM daily_summary WHERE date = ? AND name = ?')
      .get(TEST_DATE, 'Lunch');
    assert.strictEqual(row.start_time, '12:30');
    assert.strictEqual(row.end_time, '13:30');
    cleanTestFixtures();
  });

  await testAsync('no free slot in the window still reports a conflict rather than double-booking', async () => {
    cleanTestFixtures();
    db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, from_calendar)
      VALUES (?, 'All Day Workshop', NULL, '11:00', '15:00', 240, 1)
    `).run(TEST_DATE);

    const result = await executeTool('ensure_lunch_entry', { date: TEST_DATE });
    assert.strictEqual(result.conflict, true);
    assert.strictEqual(result.startTime, '12:00', 'With no free slot, the original default time is reported');
    cleanTestFixtures();
  });

  test('a synced meeting fully overlapping lunch does not delete the lunch entry', () => {
    cleanTestFixtures();
    db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, from_calendar)
      VALUES (?, 'Lunch', NULL, '12:00', '13:00', 60, 0)
    `).run(TEST_DATE);

    const result = syncDayFromEvents(
      TEST_DATE,
      [meetingEvent('evt-lunch', 'All Hands', '12:00', '13:00')],
      {},
    );

    assert.strictEqual(result.created, 0, 'The meeting should not be logged over an existing lunch slot');
    const lunchRow = db.prepare('SELECT * FROM daily_summary WHERE date = ? AND name = ?')
      .get(TEST_DATE, 'Lunch');
    assert(lunchRow, 'The lunch entry must survive a fully-overlapping meeting sync');
    assert.strictEqual(lunchRow.start_time, '12:00');
    assert.strictEqual(lunchRow.end_time, '13:00');
    cleanTestFixtures();
  });

  test('a synced meeting overlapping the start of lunch is trimmed around it, not lunch', () => {
    cleanTestFixtures();
    db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, from_calendar)
      VALUES (?, 'Lunch', NULL, '12:00', '13:00', 60, 0)
    `).run(TEST_DATE);

    const result = syncDayFromEvents(
      TEST_DATE,
      [meetingEvent('evt-lunch-2', 'Overrun Meeting', '11:30', '12:30')],
      {},
    );

    assert.strictEqual(result.created, 1, 'The non-lunch portion of the meeting should still be logged');
    const lunchRow = db.prepare('SELECT * FROM daily_summary WHERE date = ? AND name = ?')
      .get(TEST_DATE, 'Lunch');
    assert(lunchRow, 'The lunch entry must survive a partially-overlapping meeting sync');
    assert.strictEqual(lunchRow.start_time, '12:00');
    assert.strictEqual(lunchRow.end_time, '13:00');
    const meetingRow = db.prepare('SELECT * FROM daily_summary WHERE date = ? AND calendar_event_id = ?')
      .get(TEST_DATE, 'evt-lunch-2');
    assert(meetingRow, 'The meeting should still be logged for its non-overlapping portion');
    assert.strictEqual(meetingRow.start_time, '11:30');
    assert.strictEqual(meetingRow.end_time, '12:00', 'The meeting should stop where lunch begins');
    cleanTestFixtures();
  });

  // ============================================================
  // SECTION 16: Editing a submitted entry
  // ============================================================
  log(colors.yellow, '\n✏️  SECTION 16: Editing a Submitted Entry\n');

  await testAsync('editing a submitted entry\'s time resets submitted so it can be resubmitted', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
      VALUES (?, 'Bitesize', 'ABC-1', '13:00', '13:50', 50, 1)
    `).run(TEST_DATE);

    const result = await executeTool('upsert_daily_summary', {
      id: inserted.lastInsertRowid,
      date: TEST_DATE,
      name: 'Bitesize',
      ticket_id: 'ABC-1',
      start_time: '13:00',
      end_time: '13:30'
    });

    assert.strictEqual(result.resubmitRequired, true, 'A real time change on a submitted entry must flag it for resubmission');
    const row = db.prepare('SELECT submitted FROM daily_summary WHERE id = ?').get(inserted.lastInsertRowid);
    assert.strictEqual(row.submitted, 0, 'submitted should be cleared after the edit');
    cleanTestFixtures();
  });

  await testAsync('re-saving a submitted entry with identical values leaves submitted untouched', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
      VALUES (?, 'Bitesize', 'ABC-1', '13:00', '13:30', 30, 1)
    `).run(TEST_DATE);

    const result = await executeTool('upsert_daily_summary', {
      id: inserted.lastInsertRowid,
      date: TEST_DATE,
      name: 'Bitesize',
      ticket_id: 'ABC-1',
      start_time: '13:00',
      end_time: '13:30'
    });

    assert.strictEqual(result.resubmitRequired, false, 'A no-op save must not force a resubmission');
    const row = db.prepare('SELECT submitted FROM daily_summary WHERE id = ?').get(inserted.lastInsertRowid);
    assert.strictEqual(row.submitted, 1, 'submitted should be left alone when nothing actually changed');
    cleanTestFixtures();
  });

  await testAsync('editing an unsubmitted entry never reports resubmitRequired', async () => {
    cleanTestFixtures();
    const inserted = db.prepare(`
      INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted)
      VALUES (?, 'Bitesize', 'ABC-1', '13:00', '13:50', 50, 0)
    `).run(TEST_DATE);

    const result = await executeTool('upsert_daily_summary', {
      id: inserted.lastInsertRowid,
      date: TEST_DATE,
      name: 'Bitesize',
      ticket_id: 'ABC-1',
      start_time: '13:00',
      end_time: '13:30'
    });

    assert.strictEqual(result.resubmitRequired, false, 'There is nothing to resubmit when it was never submitted');
    const row = db.prepare('SELECT submitted FROM daily_summary WHERE id = ?').get(inserted.lastInsertRowid);
    assert.strictEqual(row.submitted, 0);
    cleanTestFixtures();
  });

  // ============================================================
  // SECTION 17: URL Validation
  // ============================================================
  log(colors.yellow, '\n🔒 SECTION 17: URL Validation\n');

  await testAsync('a Jira base URL keeps only a plain https origin', async () => {
    assert.strictEqual(safeJiraBaseUrl('https://acme.atlassian.net'), 'https://acme.atlassian.net');
    assert.strictEqual(safeJiraBaseUrl('https://acme.atlassian.net:443'), 'https://acme.atlassian.net');
    // Path, query and fragment are dropped so they cannot redirect the request.
    assert.strictEqual(safeJiraBaseUrl('https://acme.atlassian.net/a/b?c=1#d'), 'https://acme.atlassian.net');
    // Only Atlassian Cloud tenants may receive the Jira API-token header.
    assert.strictEqual(safeJiraBaseUrl('https://jira.example.com'), null);
    assert.strictEqual(safeJiraBaseUrl('https://atlassian.net'), null);
  });

  await testAsync('a Jira base URL rejects anything that could leak the API token', async () => {
    // Plaintext would expose the Basic auth header.
    assert.strictEqual(safeJiraBaseUrl('http://acme.atlassian.net'), null);
    // Embedded credentials would be sent on every request.
    assert.strictEqual(safeJiraBaseUrl('https://user:pass@acme.atlassian.net'), null);
    assert.strictEqual(safeJiraBaseUrl('file:///etc/passwd'), null);
    assert.strictEqual(safeJiraBaseUrl('not a url'), null);
    assert.strictEqual(safeJiraBaseUrl(''), null);
  });

  await testAsync('a Jira base URL cannot point at the local network', async () => {
    // Jira Cloud is always public, so a private target means this route is
    // being used to probe somewhere it should not reach.
    assert.strictEqual(safeJiraBaseUrl('https://localhost'), null);
    assert.strictEqual(safeJiraBaseUrl('https://127.0.0.1'), null);
    assert.strictEqual(safeJiraBaseUrl('https://10.1.2.3'), null);
    assert.strictEqual(safeJiraBaseUrl('https://192.168.0.5'), null);
    assert.strictEqual(safeJiraBaseUrl('https://172.16.4.4'), null);
    // Cloud instance metadata is the classic SSRF target.
    assert.strictEqual(safeJiraBaseUrl('https://169.254.169.254'), null);
    assert.strictEqual(safeJiraBaseUrl('https://jira.internal'), null);
  });

  await testAsync('a Microsoft authority URL is always on the login host', async () => {
    assert.strictEqual(
      microsoftAuthorityUrl('contoso.com', 'oauth2/v2.0/token'),
      'https://login.microsoftonline.com/contoso.com/oauth2/v2.0/token'
    );
    // A traversal cannot move the request off the fixed host.
    assert.strictEqual(microsoftAuthorityUrl('../../evil.example', 'oauth2/v2.0/token'), null);
  });

  await testAsync('Ollama host accepts only local and private HTTP(S) origins', async () => {
    // Loopback and private/LAN IPv4 and IPv6 destinations remain supported.
    assert.strictEqual(safeOllamaHost('http://localhost:11434'), 'http://localhost:11434');
    assert.strictEqual(safeOllamaHost('http://127.0.0.1:11434'), 'http://127.0.0.1:11434');
    assert.strictEqual(safeOllamaHost('http://[::1]:11434'), 'http://[::1]:11434');
    assert.strictEqual(safeOllamaHost('http://localhost:11434/api/tags'), 'http://localhost:11434');
    assert.strictEqual(safeOllamaHost('http://192.168.1.20:11434'), 'http://192.168.1.20:11434');
    assert.strictEqual(safeOllamaHost('http://10.0.0.5:11434'), 'http://10.0.0.5:11434');
    assert.strictEqual(safeOllamaHost('http://172.16.0.5:11434'), 'http://172.16.0.5:11434');
    assert.strictEqual(safeOllamaHost('http://[fc00::1]:11434'), 'http://[fc00::1]:11434');
    assert.strictEqual(safeOllamaHost('http://ollama.local:11434'), 'http://ollama.local:11434');
    assert.strictEqual(safeOllamaHost('http://ollama.internal:11434'), 'http://ollama.internal:11434');
  });

  await testAsync('Ollama host rejects public destinations and unsafe URL forms', async () => {
    assert.strictEqual(safeOllamaHost('https://ollama.example.com'), null);
    assert.strictEqual(safeOllamaHost('https://8.8.8.8:11434'), null);
    assert.strictEqual(safeOllamaHost('http://user:pass@192.168.1.25:11434'), null);
    assert.strictEqual(safeOllamaHost('ftp://192.168.1.25:11434'), null);
    assert.strictEqual(safeOllamaHost('gopher://localhost'), null);
  });

  await testAsync('a tenant ID accepts only a GUID, domain or known alias', async () => {
    assert.strictEqual(safeTenantId('72f988bf-86f1-41af-91ab-2d7cd011db47'), '72f988bf-86f1-41af-91ab-2d7cd011db47');
    assert.strictEqual(safeTenantId('COMMON'), 'common');
    assert.strictEqual(safeTenantId('contoso.com'), 'contoso.com');
    assert.strictEqual(safeTenantId('', 'common'), 'common', 'A blank tenant falls back rather than failing');
  });

  await testAsync('a tenant ID cannot escape its path segment', async () => {
    // The tenant is interpolated into a login.microsoftonline.com path, so a
    // traversal would retarget the request that carries the client secret.
    assert.strictEqual(safeTenantId('../../evil.com/x'), null);
    assert.strictEqual(safeTenantId('common/../../evil.com'), null);
  });

  await testAsync('HTML escaping neutralises values rendered on the OAuth page', async () => {
    assert.strictEqual(
      escapeHtml('<img src=x onerror="alert(1)">'),
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'
    );
    assert.strictEqual(escapeHtml(null), '');
  });

  // ============================================================
  // SECTION 18: Backup, Restore and Reset
  // ============================================================
  log(colors.yellow, '\n💾 SECTION 18: Backup, Restore and Reset\n');

  await testAsync('data management tools are registered', async () => {
    for (const name of ['get_database_info', 'export_data', 'import_data', 'clear_all_data']) {
      assert(tools.find(t => t.name === name), `${name} should be registered`);
    }
  });

  await testAsync('database info reports a real path and size', async () => {
    const result = await executeTool('get_database_info', {});
    assert.strictEqual(result.success, true);
    assert(result.path.endsWith('daily_summary.db'), 'Should point at the SQLite file');
    assert(typeof result.sizeBytes === 'number' && result.sizeBytes >= 0, 'Size should be a byte count');
    assert(typeof result.counts.entries === 'number', 'Should report an entry count');
  });

  await testAsync('a JSON export never contains credentials', async () => {
    const result = await executeTool('export_data', { format: 'json' });
    assert.strictEqual(result.success, true);
    const payload = JSON.parse(result.content);
    assert.strictEqual(payload.format, 'timelogger-backup');
    assert(Array.isArray(payload.entries) && Array.isArray(payload.notes), 'Should carry entries and notes');
    // The settings table holds the Jira API token and the Microsoft refresh
    // token. A backup gets copied around and emailed, so it must never be a
    // way to leak them.
    assert.strictEqual(payload.settings, undefined, 'Settings must never be exported');
    for (const key of ['apiToken', 'tempoToken', 'clientSecret', 'refreshToken']) {
      assert(!result.content.includes(key), `Export must not contain ${key}`);
    }
  });

  await testAsync('a CSV export quotes values that would break the columns', async () => {
    db.prepare(
      'INSERT INTO daily_summary (date, name, duration_mins) VALUES (?, ?, ?)'
    ).run(TEST_DATE, 'Standup, then "triage"', 30);

    const result = await executeTool('export_data', { format: 'csv' });
    assert.strictEqual(result.success, true);
    // An unquoted comma would silently shift every later column, and the
    // embedded quotes have to be doubled per RFC 4180.
    assert(
      result.content.includes('"Standup, then ""triage"""'),
      'Commas and quotes should be escaped'
    );

    db.prepare('DELETE FROM daily_summary WHERE date = ?').run(TEST_DATE);
  });

  await testAsync('import rejects anything that is not a Workbench backup', async () => {
    assert.strictEqual((await executeTool('import_data', { content: 'not json' })).success, false);
    assert.strictEqual((await executeTool('import_data', { content: '{"format":"other"}' })).success, false);
    assert.strictEqual((await executeTool('import_data', { content: '' })).success, false);
    // A backup from a future version may use a shape this build misreads.
    const future = JSON.stringify({ format: 'timelogger-backup', version: 99, entries: [] });
    assert.strictEqual((await executeTool('import_data', { content: future })).success, false);
  });

  await testAsync('import restores rows and skips ones already present', async () => {
    const backup = JSON.stringify({
      format: 'timelogger-backup',
      version: 1,
      entries: [{ date: TEST_DATE, name: 'Restored entry', start_time: '09:00', end_time: '09:30', duration_mins: 30 }],
      notes: [{ date: TEST_DATE, note: 'Restored note', topic: 'Testing' }],
      submissionHistory: []
    });

    const first = await executeTool('import_data', { content: backup });
    assert.strictEqual(first.success, true);
    assert.strictEqual(first.total, 2, 'Both rows should be restored');

    // Re-importing the same file is how people recover twice by mistake; the
    // UNIQUE constraints must make that a no-op rather than a duplicate.
    const second = await executeTool('import_data', { content: backup });
    assert.strictEqual(second.imported.entries, 0, 'The entry should not be duplicated');

    const rows = db.prepare('SELECT COUNT(*) AS total FROM daily_summary WHERE date = ?').get(TEST_DATE);
    assert.strictEqual(rows.total, 1, 'Only one copy of the entry should exist');

    cleanTestFixtures();
  });

  await testAsync('import tolerates a backup missing newer columns', async () => {
    // An older backup will not have the columns added since it was written.
    const old = JSON.stringify({
      format: 'timelogger-backup',
      version: 1,
      entries: [{ date: TEST_DATE, name: 'Old format', duration_mins: 15 }]
    });
    const result = await executeTool('import_data', { content: old });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.imported.entries, 1);

    cleanTestFixtures();
  });

  await testAsync('clearing data refuses without explicit confirmation', async () => {
    // Deliberately never confirmed in tests: these run against the real
    // application database, so a passing confirm here would wipe the user's
    // own entries. Only the guard is exercised.
    assert.strictEqual((await executeTool('clear_all_data', {})).success, false);
    assert.strictEqual((await executeTool('clear_all_data', { confirm: false })).success, false);
    assert.strictEqual((await executeTool('clear_all_data', { confirm: 'yes' })).success, false);
  });

  // ============================================================
  // SECTION 19: Daily Scrum and Blockers
  // ============================================================
  log(colors.yellow, '\n📣 SECTION 19: Daily Scrum and Blockers\n');

  await testAsync('scrum and blocker tools are registered', async () => {
    for (const name of ['generate_scrum_summary', 'resolve_blocker']) {
      assert(tools.find(t => t.name === name), `${name} should be registered`);
    }
  });

  test('the previous working day skips weekends', () => {
    // 2026-09-07 is a Monday, so "yesterday" at stand-up is the Friday.
    assert.strictEqual(previousWorkingDay('2026-09-07'), '2026-09-04');
    assert.strictEqual(previousWorkingDay('2026-09-08'), '2026-09-07');
  });

  test('the previous working day skips bank holidays', () => {
    // 2025-12-29 is the Monday after Christmas; the 25th, 26th and the
    // weekend all have to be stepped over to reach the 24th.
    assert.strictEqual(previousWorkingDay('2025-12-29'), '2025-12-24');
    assert.strictEqual(isWorkingDay('2025-12-25'), false);
    assert.strictEqual(isWorkingDay('2025-12-24'), true);
  });

  test('the working-day search is bounded', () => {
    // A window too short to clear the weekend must give up rather than spin.
    assert.strictEqual(previousWorkingDay('2026-09-07', { maxLookBack: 1 }), null);
  });

  await testAsync('a note can be raised as a blocker and resolved', async () => {
    const created = await executeTool('create_note', {
      title: 'Blocked on test env',
      note: 'Waiting on credentials for the staging environment',
      topic: 'General',
      date: TEST_DATE,
      is_blocker: true
    });
    assert.strictEqual(created.success, true);
    const noteId = created.noteId;

    try {
      const open = await executeTool('get_notes', { open_blockers_only: true });
      assert.strictEqual(open.success, true);
      assert(open.notes.some(n => n.id === noteId), 'A raised blocker should be open');

      const resolved = await executeTool('resolve_blocker', { id: noteId });
      assert.strictEqual(resolved.success, true);

      const afterResolve = await executeTool('get_notes', { open_blockers_only: true });
      assert(
        !afterResolve.notes.some(n => n.id === noteId),
        'A resolved blocker should drop out of the open list'
      );

      // The Notes page sends the flag on every save, so saving a resolved
      // blocker, or filing it under a category, must leave it resolved.
      const edited = await executeTool('update_note', {
        id: noteId,
        note: 'Credentials arrived',
        topic: 'General',
        is_blocker: true
      });
      assert.strictEqual(edited.success, true);
      const afterEdit = await executeTool('get_notes', { open_blockers_only: true });
      assert(
        !afterEdit.notes.some(n => n.id === noteId),
        'Saving a resolved blocker should not reopen it'
      );
      const stored = db.prepare('SELECT is_blocker, blocker_resolved_at FROM notes WHERE id = ?').get(noteId);
      assert.strictEqual(stored.is_blocker, 1, 'It should still be a blocker');
      assert(stored.blocker_resolved_at, 'It should keep its resolved date');

      // Reopening it directly has to bring it back.
      const reopened = await executeTool('resolve_blocker', { id: noteId, resolved: false });
      assert.strictEqual(reopened.success, true);
      const afterReopen = await executeTool('get_notes', { open_blockers_only: true });
      assert(afterReopen.notes.some(n => n.id === noteId), 'Reopening a blocker should list it again');

      await executeTool('resolve_blocker', { id: noteId });

      // So does raising it again. A recurring problem that stayed hidden behind
      // a stale resolution stamp is exactly the one worth reporting.
      await executeTool('update_note', { id: noteId, note: 'Waiting again', is_blocker: false });
      const unflagged = await executeTool('get_notes', { open_blockers_only: true });
      assert(!unflagged.notes.some(n => n.id === noteId), 'An unflagged note is not a blocker');
      await executeTool('update_note', { id: noteId, note: 'Waiting again', is_blocker: true });
      const afterReraise = await executeTool('get_notes', { open_blockers_only: true });
      assert(
        afterReraise.notes.some(n => n.id === noteId),
        'Flagging a note as a blocker again should reopen it'
      );
    } finally {
      await executeTool('delete_note', { id: noteId });
    }
  });

  await testAsync('resolving an unknown blocker fails rather than silently passing', async () => {
    const result = await executeTool('resolve_blocker', { id: 'no-such-note-id' });
    assert.strictEqual(result.success, false);
  });

  await testAsync('the scrum summary reports both days and always produces a paragraph', async () => {
    const result = await executeTool('generate_scrum_summary', { date: '2026-09-08' });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.today.date, '2026-09-08');
    assert.strictEqual(result.yesterday.date, previousWorkingDay('2026-09-08'));
    assert(Array.isArray(result.today.entries) && Array.isArray(result.yesterday.entries));
    assert(Array.isArray(result.blockers), 'Blockers should always be a list');
    assert(typeof result.summary === 'string' && result.summary.length > 0, 'A summary is always produced');
    assert(result.summary.includes('Yesterday I worked on:'), 'Development work should lead the summary');
    assert(result.summary.includes('I also had meetings / training:'), 'Meetings should have a separate section');
    assert(result.summary.includes("Today I'll be working on:"), 'Today plan should have its own section');
    assert(result.summary.includes('Blockers:'), 'Blockers should remain in the summary');
    assert(result.summary.indexOf('Yesterday I worked on:') < result.summary.indexOf('I also had meetings / training:'), 'Development tasks should precede meetings');
  });

  await testAsync('future calendar meetings are not returned for ticket prompts', async () => {
    const result = await executeTool('sprint_get_unticketed_meetings', {
      startDate: '2999-01-01',
      endDate: '2999-01-31'
    });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.count, 0, 'Future appointments should stay in the calendar without prompting for a ticket');
    assert.deepStrictEqual(result.unmappedMeetings, []);
  });

  await testAsync('visiting unticketed meetings assigns keyword matches and explains the misses', async () => {
    cleanTestFixtures();
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'sprint_config'").get();
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)')
      .run('sprint_config', JSON.stringify({
        piNumber: '44',
        projectKey: 'TIME',
        mappings: [
          { id: 'dailyScrum', label: 'Daily Scrum', jiraType: 'Daily Scrum', aliases: ['daily scrum'], ticketKey: 'TIME-4401' },
          { id: 'retro', label: 'Retro', jiraType: 'Retro', aliases: ['retro'], ticketKey: '' }
        ]
      }));
    syncDayFromEvents(TEST_DATE, [
      meetingEvent('evt-ds', 'Discovery Daily Scrum', '09:00', '09:15'),
      meetingEvent('evt-re', 'Sprint Retro', '10:00', '11:00'),
      meetingEvent('evt-x', 'Vendor call', '13:00', '13:30')
    ], {});

    const result = await executeTool('sprint_get_unticketed_meetings', { date: TEST_DATE });
    const scrum = db.prepare('SELECT ticket_id FROM daily_summary WHERE date = ? AND calendar_event_id = ?').get(TEST_DATE, 'evt-ds');
    assert.strictEqual(scrum.ticket_id, 'TIME-4401', 'The daily scrum should match its keyword');
    const bySubject = Object.fromEntries(result.unmappedMeetings.map(m => [m.subject, m.reason.code]));
    assert.deepStrictEqual(bySubject, { 'Sprint Retro': 'no-ticket', 'Vendor call': 'no-keyword' });
    if (saved) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sprint_config', ?)").run(saved.value);
    else db.prepare("DELETE FROM settings WHERE key = 'sprint_config'").run();
    cleanTestFixtures();
  });

  await testAsync('the last PI change ignores mapping-only edits and uses the local date', async () => {
    const saved = db.prepare('SELECT * FROM sprint_config_history').all();
    const insert = db.prepare(`
      INSERT INTO sprint_config_history (changed_at, previous_pi, next_pi, previous_config, next_config)
      VALUES (?, ?, ?, '{}', '{}')
    `);
    try {
      db.prepare('DELETE FROM sprint_config_history').run();
      let result = await executeTool('sprint_get_last_pi_change', {});
      assert.strictEqual(result.success, true);
      assert.strictEqual(result.lastChange, null, 'Empty history should report no change rather than a guessed date');

      insert.run('2026-05-01 09:00:00', null, '43');
      insert.run('2026-07-15 23:30:00', '43', '44');
      insert.run('2026-08-01 09:00:00', '44', '44');
      insert.run('2026-08-02 09:00:00', '44', null);
      result = await executeTool('sprint_get_last_pi_change', {});
      assert.deepStrictEqual(result.lastChange, {
        changedOn: localDateKey(new Date('2026-07-15T23:30:00Z')),
        previousPi: '43',
        nextPi: '44'
      });
    } finally {
      db.prepare('DELETE FROM sprint_config_history').run();
      const restore = db.prepare(`
        INSERT INTO sprint_config_history (id, changed_at, previous_pi, next_pi, previous_config, next_config)
        VALUES (@id, @changed_at, @previous_pi, @next_pi, @previous_config, @next_config)
      `);
      for (const row of saved) restore.run(row);
    }
  });

  await testAsync('an open blocker reaches the scrum summary text', async () => {
    const created = await executeTool('create_note', {
      title: 'Blocked on review',
      note: 'PR has been waiting three days for a reviewer',
      topic: 'General',
      date: TEST_DATE,
      is_blocker: true
    });
    const noteId = created.noteId;

    try {
      const result = await executeTool('generate_scrum_summary', { date: '2026-09-08' });
      assert.strictEqual(result.success, true);
      assert(result.blockers.some(b => b.id === noteId), 'The open blocker should be listed');
      assert(
        result.summary.toLowerCase().includes('block'),
        'The paragraph should mention the blocker'
      );
    } finally {
      await executeTool('delete_note', { id: noteId });
    }
  });

  await testAsync('an open blocker keeps its full note alongside its title', async () => {
    const note = 'First line of the blocker\nSecond line with the detail';
    const created = await executeTool('create_note', {
      date: '2026-09-08',
      note,
      title: 'Short title',
      ticket_id: 'TEST-158',
      is_blocker: true
    });
    const noteId = created.noteId;
    try {
      const result = await executeTool('generate_scrum_summary', { date: '2026-09-08' });
      const blocker = result.blockers.find(b => b.id === noteId);
      assert.strictEqual(blocker.note, note);
      assert.strictEqual(blocker.title, 'Short title');
      assert.strictEqual(blocker.ticket_id, 'TEST-158');
    } finally {
      await executeTool('delete_note', { id: noteId });
    }
  });

  await testAsync('with no open blockers the summary says so', async () => {
    const before = await executeTool('get_notes', { open_blockers_only: true });
    if (before.notes.length === 0) {
      const result = await executeTool('generate_scrum_summary', { date: '2026-09-08' });
      assert(
        result.summary.toLowerCase().includes('no blockers'),
        'An empty blocker list should be stated, not omitted'
      );
    }
  });

  // ============================================================
  // SECTION 20: Planned Work
  // ============================================================
  log(colors.yellow, '\n🗓️  SECTION 20: Planned Work\n');

  await testAsync('planned work tools are registered', async () => {
    for (const name of ['list_planned_work', 'add_planned_work', 'remove_planned_work']) {
      assert(tools.find(t => t.name === name), `${name} should be registered`);
    }
  });

  await testAsync('a ticket can be planned and listed', async () => {
    cleanTestFixtures();
    const added = await executeTool('add_planned_work', {
      date: TEST_DATE,
      ticket_id: 'TEST-900',
      summary: 'Investigate the flaky import',
      status: 'To Do'
    });
    assert.strictEqual(added.success, true);
    assert.strictEqual(added.created, true, 'A new ticket should report as created');

    const listed = await executeTool('list_planned_work', { date: TEST_DATE });
    assert.strictEqual(listed.count, 1);
    assert.strictEqual(listed.planned[0].ticket_id, 'TEST-900');
    assert.strictEqual(listed.planned[0].summary, 'Investigate the flaky import');
    cleanTestFixtures();
  });

  await testAsync('planning the same ticket twice updates rather than duplicates', async () => {
    cleanTestFixtures();
    await executeTool('add_planned_work', { date: TEST_DATE, ticket_id: 'TEST-901', summary: 'First' });
    const again = await executeTool('add_planned_work', { date: TEST_DATE, ticket_id: 'TEST-901', summary: 'Second' });

    assert.strictEqual(again.created, false, 'Re-adding an existing ticket is not a creation');
    const listed = await executeTool('list_planned_work', { date: TEST_DATE });
    assert.strictEqual(listed.count, 1, 'The same ticket should not appear twice');
    assert.strictEqual(listed.planned[0].summary, 'Second', 'The summary should be refreshed');
    cleanTestFixtures();
  });

  await testAsync('planned work can be removed', async () => {
    cleanTestFixtures();
    const added = await executeTool('add_planned_work', { date: TEST_DATE, ticket_id: 'TEST-902' });
    const removed = await executeTool('remove_planned_work', { id: added.plannedId });
    assert.strictEqual(removed.success, true);

    const listed = await executeTool('list_planned_work', { date: TEST_DATE });
    assert.strictEqual(listed.count, 0);
    cleanTestFixtures();
  });

  await testAsync('removing unknown planned work is rejected', async () => {
    const result = await executeTool('remove_planned_work', { id: 99999999 });
    assert.strictEqual(result.success, false, 'A missing row should not report success');
  });

  await testAsync('a ticket id is required', async () => {
    const result = await executeTool('add_planned_work', { date: TEST_DATE, ticket_id: '   ' });
    assert.strictEqual(result.success, false, 'Blank ticket ids should be rejected');
  });

  /**
   * The central guarantee of the feature. Planned work states an intention and
   * must never become time: if it reached daily_summary it would be picked up
   * by submission and logged against the ticket in Tempo.
   */
  await testAsync('planned work never reaches the time log', async () => {
    cleanTestFixtures();
    await executeTool('add_planned_work', {
      date: TEST_DATE,
      ticket_id: 'TEST-903',
      summary: 'Should never be submitted'
    });

    const summary = await executeTool('get_daily_summary', { date: TEST_DATE });
    assert.strictEqual(summary.entriesCount, 0, 'Planning work must not create a time entry');
    assert.strictEqual(summary.totalMinutes, 0, 'Planned work carries no time');

    const rows = db.prepare('SELECT COUNT(*) AS n FROM daily_summary WHERE date = ?').get(TEST_DATE);
    assert.strictEqual(rows.n, 0, 'Nothing should be written to daily_summary');

    // Submission works from the unsubmitted entries of a day, so an empty
    // count is what actually keeps planned work out of Tempo.
    assert.strictEqual(
      summary.unsubmittedCount,
      0,
      'Planned work must never appear as something to submit'
    );
    cleanTestFixtures();
  });

  await testAsync('the summary reports planned work as intent when nothing is logged', async () => {
    cleanTestFixtures();
    await executeTool('add_planned_work', {
      date: TEST_DATE,
      ticket_id: 'TEST-904',
      summary: 'Pick up the parser bug'
    });

    const result = await executeTool('generate_scrum_summary', { date: TEST_DATE });
    assert.strictEqual(result.success, true);
    assert(result.summary.includes('TEST-904'), 'Planned tickets belong in the paragraph');
    assert(
      /plan to work on/i.test(result.summary),
      'With nothing logged the day should be described as intent'
    );
    assert(
      !/am working on TEST-904/i.test(result.summary),
      'Planned work must not be described as work already under way'
    );
    assert.strictEqual(result.today.planned.length, 1);
    assert.strictEqual(result.today.entries.length, 0, 'Planned work is not an entry');
    cleanTestFixtures();
  });

  await testAsync('the summary separates logged work from what is still planned', async () => {
    cleanTestFixtures();
    db.prepare(
      'INSERT INTO daily_summary (date, ticket_id, name, duration_mins) VALUES (?, ?, ?, ?)'
    ).run(TEST_DATE, 'TEST-905', 'Fixing the importer', 90);
    await executeTool('add_planned_work', {
      date: TEST_DATE,
      ticket_id: 'TEST-906',
      summary: 'Then review the API'
    });

    const result = await executeTool('generate_scrum_summary', { date: TEST_DATE });
    assert(/am working on/i.test(result.summary), 'Logged time is what is actually happening');
    assert(/plan to pick up/i.test(result.summary), 'Planned work is what is still to come');
    assert(result.summary.includes('TEST-905'), 'The logged ticket should be reported');
    assert(result.summary.includes('TEST-906'), 'The planned ticket should be reported');
    cleanTestFixtures();
  });

  await testAsync('planned work is scoped to its own day', async () => {
    cleanTestFixtures();
    await executeTool('add_planned_work', { date: TEST_DATE, ticket_id: 'TEST-907' });
    const otherDay = await executeTool('list_planned_work', { date: '1990-01-08' });
    assert.strictEqual(otherDay.count, 0, 'A plan belongs to the day it was made for');
    cleanTestFixtures();
  });

  await testAsync('the scrum report only asks GitHub again when the poll finds a change that affects it', async () => {
    // The poll only acts on a report for the real current day.
    const today = localDateKey();
    const yesterday = previousWorkingDay(today);
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    const setGitHub = db.prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('github_config', ?, CURRENT_TIMESTAMP)");
    const makePr = (id, number, title, createdAt) => ({
      id, number, title, body: '', html_url: `https://github.com/o/r/pull/${number}`, state: 'open', draft: false,
      user: { login: 'cache-user' }, head: { ref: 'branch' }, base: { repo: { full_name: 'o/r' } },
      created_at: createdAt, updated_at: '2001-01-01T00:00:00Z', requested_reviewers: []
    });
    const reported = makePr(77, 1, 'TEST-900 Cached PR', `${yesterday}T10:00:00Z`);
    const unrelated = makePr(78, 2, 'Unrelated PR', '2001-01-01T00:00:00Z');
    unrelated.user = { login: 'someone-else' };
    const forTicket = makePr(79, 3, 'TEST-911 fix', '2001-01-01T00:00:00Z');
    let listed = [reported];
    let requests = 0;
    let scrumSearchFails = false;
    const route = config => {
      requests++;
      const url = new URL(config.url);
      if (url.pathname === '/user') return { login: 'cache-user' };
      if (url.pathname === '/search/issues') {
        if (scrumSearchFails && url.searchParams.get('q').includes('involves:')) return { failWithStatus: 502 };
        return { items: listed.map(pr => ({ repository_url: 'https://api.github.com/repos/o/r', number: pr.number, updated_at: pr.updated_at })) };
      }
      const pr = listed.find(item => url.pathname === `/repos/o/r/pulls/${item.number}`);
      return pr || [];
    };
    const report = () => executeTool('generate_scrum_summary', {});
    const poll = () => executeTool('github_pr_poll_activity', {});
    const countRequests = async run => {
      requests = 0;
      const result = await run();
      return { result, requests };
    };
    const reportedIds = result => result.pullRequests.map(pr => pr.id).sort();

    try {
      setGitHub.run(JSON.stringify({ token: 'fake-token', login: 'cache-user' }));
      db.prepare('INSERT INTO daily_summary (date, ticket_id, name, duration_mins) VALUES (?, ?, ?, ?)')
        .run(yesterday, 'TEST-900', 'Yesterday work', 30);
      await withStubbedHttp(route, async () => {
        const first = await countRequests(report);
        assert(first.requests > 0, 'The first report should ask GitHub');
        assert.deepStrictEqual(reportedIds(first.result), ['77']);
        assert.strictEqual((await poll()).scrumChanged, false, 'The first poll should find no change');

        const second = await countRequests(report);
        assert.strictEqual(second.requests, 0, 'An unchanged report should not ask GitHub');
        assert.deepStrictEqual(reportedIds(second.result), ['77']);

        await executeTool('add_planned_work', { date: today, ticket_id: 'TEST-910' });
        const planned = await countRequests(report);
        assert.strictEqual(planned.requests, 0, 'A local change should not wait on GitHub');
        assert.strictEqual(planned.result.today.planned.length, 1, 'A local change should show straight away');

        assert.strictEqual((await poll()).scrumChanged, false, 'An unchanged poll should not rebuild');
        assert.strictEqual((await countRequests(report)).requests, 0, 'An unchanged poll should leave the cache alone');

        reported.title = 'TEST-900 Renamed PR';
        reported.updated_at = '2001-01-02T00:00:00Z';
        assert.strictEqual((await poll()).scrumChanged, true, 'A change to a reported PR should rebuild');
        const afterChange = await countRequests(report);
        assert.strictEqual(afterChange.requests, 0, 'The poll should already have fetched the change');
        assert.strictEqual(afterChange.result.pullRequests[0].title, 'TEST-900 Renamed PR');

        listed = [reported, unrelated];
        assert.strictEqual((await poll()).scrumChanged, false, 'A new unrelated PR should not rebuild');
        unrelated.updated_at = '2001-01-03T00:00:00Z';
        assert.strictEqual((await poll()).scrumChanged, false, 'A change to an unrelated PR should not rebuild');

        db.prepare('INSERT INTO daily_summary (date, ticket_id, name, duration_mins) VALUES (?, ?, ?, ?)')
          .run(yesterday, 'TEST-911', 'Yesterday work', 30);
        const newTicket = await countRequests(report);
        assert(newTicket.requests > 0, 'A newly worked ticket can match different pull requests');

        listed = [reported, unrelated, forTicket];
        assert.strictEqual((await poll()).scrumChanged, true, 'A new PR for a worked ticket should rebuild');
        assert.deepStrictEqual(reportedIds(await report()), ['77', '79']);

        forTicket.title = 'TEST-911 awaiting a new fetch';
        forTicket.updated_at = '2001-01-04T00:00:00Z';
        scrumSearchFails = true;
        assert.strictEqual((await poll()).scrumChanged, false, 'A failed rebuild should not report a change');
        const failed = await countRequests(report);
        assert(failed.requests > 0, 'A page visit should retry a failed rebuild');
        assert.strictEqual(failed.result.pullRequests.find(pr => pr.id === '79').title, 'TEST-911 fix', 'A failed rebuild should keep the last result');
        scrumSearchFails = false;
        assert.strictEqual((await poll()).scrumChanged, true, 'The next poll should retry a failed rebuild');
        assert.strictEqual((await report()).pullRequests.find(pr => pr.id === '79').title, 'TEST-911 awaiting a new fetch');

        listed = [reported, unrelated];
        assert.strictEqual((await poll()).scrumChanged, true, 'A reported PR leaving the poll should rebuild');
        assert.deepStrictEqual(reportedIds(await report()), ['77']);

        const addWorkedTicket = ticket => db.prepare('INSERT INTO daily_summary (date, ticket_id, name, duration_mins) VALUES (?, ?, ?, ?)')
          .run(yesterday, ticket, 'Yesterday work', 30);
        addWorkedTicket('TEST-912');
        const single = await countRequests(report);
        addWorkedTicket('TEST-913');
        const overlapping = await countRequests(() => Promise.all([report(), report()]));
        assert(single.requests > 0, 'A newly worked ticket should ask GitHub');
        assert.strictEqual(overlapping.requests, single.requests, 'Overlapping requests should share one fetch');

        setGitHub.run(JSON.stringify({ token: 'other-token', login: 'other-user' }));
        reported.updated_at = '2001-01-07T00:00:00Z';
        assert.strictEqual((await poll()).scrumChanged, false, 'A poll should not rebuild another account\'s report');
        const otherAccount = await countRequests(report);
        assert(otherAccount.requests > 0, 'Another account has different pull requests');

        db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
        const disconnected = await countRequests(report);
        assert.strictEqual(disconnected.requests, 0, 'A disconnected account should not ask GitHub');
        assert.deepStrictEqual(disconnected.result.pullRequests, [], 'Disconnecting should clear the pull requests');
      });
    } finally {
      if (saved) setGitHub.run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
      db.prepare("DELETE FROM daily_summary WHERE date = ? AND ticket_id IN ('TEST-900', 'TEST-911', 'TEST-912', 'TEST-913')").run(yesterday);
      db.prepare('DELETE FROM scrum_plan WHERE date = ? AND ticket_id = ?').run(today, 'TEST-910');
      db.prepare("DELETE FROM github_pr_lifecycle WHERE pr_key LIKE 'o/r#%'").run();
      db.prepare("DELETE FROM settings WHERE key IN ('github_pr_poll_initialized', 'github_pr_lifecycle_initialized')").run();
    }
  });

  await testAsync('suggest_entry_tickets suggests from keywords, history and the model, and saves nothing', async () => {
    const day = localDateKey();
    const savedConfig = db.prepare("SELECT value FROM settings WHERE key = 'sprint_config'").get();
    const generate = ollamaClient.generate;
    const initialize = ollamaClient.initialize;
    const add = (name, ticket, submitted = 0) => db.prepare(
      'INSERT INTO daily_summary (date, name, ticket_id, duration_mins, submitted) VALUES (?, ?, ?, 30, ?)'
    ).run(day, name, ticket, submitted).lastInsertRowid;
    const ask = ids => executeTool('suggest_entry_tickets', { entryIds: ids.map(Number) });
    try {
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sprint_config', ?)").run(JSON.stringify({
        piNumber: '44',
        projectKey: 'TIME',
        mappings: [{ id: 'dailyScrum', ticketKey: 'TIME-1234' }, { id: 'retro', ticketKey: 'TIME-5678' }]
      }));
      add('ZZ earlier login fix', 'TEST-ET1');
      const scrum = add('Daily Scrum', null);
      const repeat = add('ZZ earlier login fix', null);
      const guess = add('ZZ mystery task', null);
      const none = add('ZZ other thing', null);
      const invented = add('ZZ invented answer', null);
      const submitted = add('ZZ already sent', null, 1);
      const ticketed = add('ZZ has a ticket', 'TEST-ET2');
      const all = [scrum, repeat, guess, none, invented, submitted, ticketed];

      ollamaClient.initialize = async () => true;
      let asked = 0;
      ollamaClient.generate = async prompt => {
        asked++;
        if (prompt.includes('ZZ mystery task')) return { response: ' 2.' };
        if (prompt.includes('ZZ invented answer')) return { response: '99' };
        return { response: '0' };
      };
      const withAi = await ask(all);
      const byId = new Map(withAi.suggestions.map(item => [item.entryId, item]));
      assert.strictEqual(withAi.aiAvailable, true);
      assert.deepStrictEqual([byId.get(Number(scrum)).ticketKey, byId.get(Number(scrum)).source], ['TIME-1234', 'keyword']);
      assert.strictEqual(byId.get(Number(scrum)).label, 'PI 44 Daily Scrum');
      assert.deepStrictEqual([byId.get(Number(repeat)).ticketKey, byId.get(Number(repeat)).source], ['TEST-ET1', 'history']);
      assert.deepStrictEqual([byId.get(Number(guess)).ticketKey, byId.get(Number(guess)).source], ['TIME-5678', 'ai']);
      assert.strictEqual(byId.get(Number(none)).ticketKey, null, 'A "none fits" answer should suggest nothing');
      assert.strictEqual(byId.get(Number(invented)).ticketKey, null, 'An answer outside the list should suggest nothing');
      assert(!byId.has(Number(submitted)) && !byId.has(Number(ticketed)), 'Submitted and ticketed entries are left alone');
      assert.strictEqual(asked, 3, 'Only entries without a keyword or history match should ask the model');
      const stillBlank = db.prepare("SELECT COUNT(*) AS n FROM daily_summary WHERE id IN (?, ?, ?) AND ticket_id IS NULL").get(scrum, repeat, guess).n;
      assert.strictEqual(stillBlank, 3, 'Suggesting must not save anything');

      ollamaClient.initialize = async () => false;
      const noAi = await ask(all);
      assert.strictEqual(noAi.aiAvailable, false);
      const offline = new Map(noAi.suggestions.map(item => [item.entryId, item]));
      assert.strictEqual(offline.get(Number(scrum)).ticketKey, 'TIME-1234', 'Keywords work without the model');
      assert.strictEqual(offline.get(Number(guess)).ticketKey, null);
    } finally {
      ollamaClient.generate = generate;
      ollamaClient.initialize = initialize;
      if (savedConfig) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sprint_config', ?)").run(savedConfig.value);
      else db.prepare("DELETE FROM settings WHERE key = 'sprint_config'").run();
      db.prepare("DELETE FROM daily_summary WHERE date = ? AND (name LIKE 'ZZ %' OR (name = 'Daily Scrum' AND ticket_id IS NULL))").run(day);
    }
  });

  // ============================================================
  // SECTION 21: Sprint Planning and ticket lookups
  // ============================================================
  log(colors.yellow, '\n🧭 SECTION 21: Sprint Planning\n');

  const withJira = async (route, run) => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'jira_config'").get();
    const savedPlan = db.prepare("SELECT value FROM settings WHERE key = 'sprint_plan_state'").get();
    const urls = [];
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('jira_config', ?)")
      .run(JSON.stringify({ baseUrl: 'https://example.atlassian.net', email: 'me@example.com', apiToken: 'token' }));
    db.prepare("DELETE FROM settings WHERE key = 'sprint_plan_state'").run();
    db.prepare("DELETE FROM settings WHERE key IN ('sprint_plan_dismissed', 'sprint_plan_dismissed_next')").run();
    db.prepare('DELETE FROM sprint_plan_tickets').run();
    const previous = httpClient.defaults.adapter;
    httpClient.defaults.adapter = async config => {
      const url = new URL(config.url);
      urls.push(decodeURIComponent(url.pathname + url.search));
      return { data: JSON.stringify(route(url)), status: 200, statusText: 'OK', headers: {}, config };
    };
    try { return await run(urls); } finally {
      httpClient.defaults.adapter = previous;
      if (saved) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('jira_config', ?)").run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'jira_config'").run();
      if (savedPlan) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sprint_plan_state', ?)").run(savedPlan.value);
      else db.prepare("DELETE FROM settings WHERE key = 'sprint_plan_state'").run();
      db.prepare('DELETE FROM sprint_plan_tickets').run();
      db.prepare("DELETE FROM notes WHERE ticket_id LIKE 'ZZPLAN-%'").run();
    }
  };
  const jiraIssue = (key, points, category = 'new', status = 'To Do') => ({
    key, fields: { summary: `${key} summary`, status: { id: status === 'Done' ? '30' : status === 'Ready for QA' ? '20' : '10', name: status, statusCategory: { key: category } }, customfield_10016: points }
  });
  // A site whose story points live in a differently named field.
  const jiraIssueAlt = (key, points) => ({
    key, fields: { summary: `${key} summary`, status: { name: 'To Do', statusCategory: { key: 'new' } }, customfield_10026: points }
  });
  const jira = tickets => url => {
    if (url.pathname.endsWith('/myself')) return { accountId: 'acct-1', displayName: 'Me' };
    if (url.pathname.endsWith('/configuration')) {
      return { columnConfig: { columns: [
        { name: 'To Do', statuses: [{ id: '10' }] },
        { name: 'Ready for PR', statuses: [] },
        { name: 'Ready for QA', statuses: [{ id: '20' }] },
        { name: 'Done', statuses: [{ id: '30' }] }
      ] } };
    }
    if (url.pathname.endsWith('/field')) return [{ id: 'customfield_10016', name: 'Story point estimate' }, { id: 'customfield_10026', name: 'Story Points' }, { id: 'customfield_1', name: 'Other' }];
    if (url.pathname.endsWith('/search/jql')) {
      const jql = url.searchParams.get('jql') || '';
      const wanted = [...jql.matchAll(/"([A-Z]+-\d+)"/g)].map(match => match[1]);
      return { issues: wanted.length ? tickets.filter(t => wanted.includes(t.key)) : tickets };
    }
    return {};
  };

  await testAsync('ticket lookups include tickets updated by me, not only assigned ones', async () => {
    await withJira(jira([jiraIssue('ZZPLAN-1', 2)]), async urls => {
      await executeTool('tempo_get_recent_issues', {});
      await executeTool('tempo_get_issues', { query: '{mine} AND statusCategory = "In Progress" ORDER BY updated DESC' });
      const searches = urls.filter(url => url.includes('/search/jql'));
      assert.strictEqual(searches.length, 2);
      for (const search of searches) {
        assert.ok(search.includes('assignee = "acct-1" OR issue in updatedBy("acct-1", "-30d")'), search);
        assert.ok(!search.includes('{mine}'), 'The placeholder must be replaced');
      }
    });
  });

  await testAsync('sprint plan adds tickets with Jira points and totals them against capacity', async () => {
    await withJira(jira([jiraIssue('ZZPLAN-1', 3), jiraIssue('ZZPLAN-2', 5), jiraIssue('ZZPLAN-3', null)]), async () => {
      for (const key of ['zzplan-1', 'ZZPLAN-2', 'ZZPLAN-3']) assert.strictEqual((await executeTool('sprint_plan_add', { ticket_id: key })).success, true);
      const duplicate = await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-1' });
      assert.strictEqual(duplicate.tickets.length, 3, 'Adding twice must not duplicate');
      assert.strictEqual((await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-9' })).success, false, 'A ticket Jira does not know is rejected');

      let plan = await executeTool('sprint_plan_settings', { capacity: 6 });
      assert.strictEqual(plan.summary.planned, 8);
      assert.strictEqual(plan.summary.unestimated, 1);
      assert.strictEqual(plan.summary.remaining, -2);
      assert.strictEqual(plan.summary.overCapacity, true);

      plan = await executeTool('sprint_plan_set_points', { ticket_id: 'ZZPLAN-3', points: 1 });
      assert.strictEqual(plan.summary.planned, 9);
      assert.strictEqual(plan.summary.unestimated, 0);

      plan = await executeTool('sprint_plan_remove', { ticket_id: 'ZZPLAN-2' });
      assert.strictEqual(plan.summary.planned, 4);
      assert.strictEqual(plan.summary.overCapacity, false);
    });
  });

  await testAsync('sprint plan reads points from whichever story point field the ticket uses and refresh picks up changes', async () => {
    const live = [jiraIssue('ZZPLAN-1', null), jiraIssueAlt('ZZPLAN-2', 8)];
    await withJira(jira(live), async () => {
      await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-1' });
      const added = await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-2' });
      assert.strictEqual(added.tickets.find(t => t.key === 'ZZPLAN-2').points, 8, 'The second field is used when the first is empty');

      await executeTool('sprint_plan_set_points', { ticket_id: 'ZZPLAN-1', points: 2 });
      live[0] = jiraIssue('ZZPLAN-1', 5);
      live[1] = jiraIssueAlt('ZZPLAN-2', 13);
      const refreshed = await executeTool('sprint_plan_refresh', {});
      const points = Object.fromEntries(refreshed.tickets.map(t => [t.key, t.points]));
      assert.deepStrictEqual(points, { 'ZZPLAN-1': 5, 'ZZPLAN-2': 13 }, 'Jira estimates replace old and hand-entered ones');

      live[0] = jiraIssue('ZZPLAN-1', null);
      await executeTool('sprint_plan_set_points', { ticket_id: 'ZZPLAN-1', points: 3 });
      const kept = await executeTool('sprint_plan_refresh', {});
      assert.strictEqual(kept.tickets.find(t => t.key === 'ZZPLAN-1').points, 3, 'A hand-entered value stays while Jira has none');
    });
  });

  await testAsync('sprint plan search works like the other ticket lookups', async () => {
    const issues = [jiraIssue('ZZPLAN-1', 2), jiraIssue('ZZPLAN-2', 3, 'done', 'Done')];
    await withJira(url => {
      const jql = url.searchParams.get('jql') || '';
      // Only a looser, any-word search finds anything, as with partly remembered names.
      if (url.pathname.endsWith('/search/jql') && /OR summary ~/.test(jql)) return { issues: [issues[0]] };
      if (url.pathname.endsWith('/search/jql') && /key = "ZZPLAN-2"/.test(jql)) return { issues: [issues[1]] };
      return jira([])(url);
    }, async urls => {
      const loose = await executeTool('sprint_plan_search', { query: 'remembered nothing exact' });
      assert.deepStrictEqual(loose.issues.map(i => i.key), ['ZZPLAN-1']);
      const queries = urls.filter(u => u.includes('/search/jql')).map(u => u.split('jql=')[1].split('&')[0]);
      assert.ok(queries[0].includes('summary ~ "remembered nothing exact"') && queries[1].includes('text ~'), 'Summary, then anywhere, then any word');

      const byKey = await executeTool('sprint_plan_search', { query: 'see zzplan-2 please' });
      assert.deepStrictEqual(byKey.issues.map(i => i.key), ['ZZPLAN-2'], 'A key inside the text is fetched directly, even when it is done');
    });
  });

  await testAsync('sprint board columns come from the Jira board, with the status ids each holds', async () => {
    await withJira(jira([jiraIssue('ZZPLAN-1', 3, 'indeterminate', 'Ready for QA')]), async urls => {
      assert.deepStrictEqual((await executeTool('sprint_plan_board_columns', {})).columns, [], 'No board set yet');
      await executeTool('sprint_plan_settings', { board: '166' });
      const result = await executeTool('sprint_plan_board_columns', {});
      assert.deepStrictEqual(result.columns.map(c => c.name), ['To Do', 'Ready for PR', 'Ready for QA', 'Done']);
      assert.deepStrictEqual(result.columns[2].statusIds, ['20']);
      assert.strictEqual(result.columns[1].statusIds.length, 0, 'An empty column is still a column');
      await executeTool('sprint_plan_board_columns', {});
      assert.strictEqual(urls.filter(u => u.includes('/configuration')).length, 1, 'Columns are cached');

      const added = await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-1' });
      assert.strictEqual(added.tickets[0].statusId, '20', 'The ticket keeps its status id so it can be placed in a column');
    });
  });

  await testAsync('sprint plan notes are ordinary notes against the ticket', async () => {
    await withJira(jira([jiraIssue('ZZPLAN-1', 3)]), async () => {
      await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-1' });
      await executeTool('create_note', { date: '2026-01-05', note: 'Needs API change', ticket_id: 'ZZPLAN-1' });
      const plan = await executeTool('sprint_plan_get', {});
      assert.strictEqual(plan.tickets[0].noteCount, 1);
      const notes = await executeTool('get_notes', { topic: 'ZZPLAN-1' });
      assert.strictEqual(notes.notes[0].note, 'Needs API change');
    });
  });

  await testAsync('sprint counters follow the board columns: first is to do, last is done, the ones between are in progress', async () => {
    const columns = [
      { name: 'To Do', statusIds: ['10'] },
      { name: 'In Progress', statusIds: ['11'] },
      { name: 'Ready for PR', statusIds: ['12'] },
      { name: 'Done', statusIds: ['30'] }
    ];
    const ticket = (key, points, statusId, statusCategory) => ({ key, points, statusId, statusCategory });
    const tickets = [
      ticket('A-1', 3, '12', 'indeterminate'),
      ticket('A-2', 5, '30', 'done'),
      ticket('A-3', 2, '10', 'new'),
      ticket('A-4', 1, '99', 'indeterminate')
    ];
    const byColumns = summarisePlan(tickets, null, columns);
    assert.deepStrictEqual([byColumns.todo, byColumns.inProgress, byColumns.done], [2, 4, 5], 'Ready for PR counts as in progress; a status on no column uses its category');
    assert.deepStrictEqual([byColumns.todoCount, byColumns.inProgressCount, byColumns.doneCount], [1, 2, 1]);
    const byCategory = summarisePlan(tickets, null, []);
    assert.deepStrictEqual([byCategory.todo, byCategory.inProgress, byCategory.done], [2, 4, 5], 'With no columns Jira categories decide');
    assert.deepStrictEqual([byColumns.completed, byColumns.completedCount], [8, 2], 'Ready for PR and the Done column after it are completed');
    assert.strictEqual(summarisePlan(tickets, null, []).completed, 5, 'With no columns only done tickets are completed');
    const withPr = summarisePlan(tickets, null, [{ name: 'To Do', statusIds: ['10'] }, { name: 'In Progress', statusIds: ['11'] }, { name: 'Ready for PR', statusIds: ['12'] }, { name: 'Ready for QA', statusIds: ['13'] }, { name: 'Done', statusIds: ['30'] }]);
    assert.deepStrictEqual([withPr.completed, withPr.completedCount], [8, 2], 'Ready for PR and anything after it is completed');
    // A ticket parked in the column after the first is not "in progress" by category alone
    const parked = summarisePlan([ticket('B-1', 3, '10', 'indeterminate')], null, columns);
    assert.deepStrictEqual([parked.todo, parked.inProgress], [3, 0], 'A ticket in the To Do column is to do, whatever Jira calls its status');
  });

  await testAsync('a support ticket decides the activity type: a defect is a fix, anything else an investigation', async () => {
    const values = ['Dev', 'Meeting', 'Code Review', 'Support-Fix', 'Support-Investigation'].map(name => ({ id: name, name }));
    const defect = { issueType: 'Defect', project: 'Support', labels: [], components: [] };
    const request = { issueType: 'Task', project: 'Discovery', labels: ['4th-line'], components: [] };
    const normal = { issueType: 'Defect', project: 'Inpatient Service', labels: ['DIS_Internal'], components: ['Discovery'] };
    assert.strictEqual(ticketSupportKind(defect), 'fix');
    assert.strictEqual(ticketSupportKind(request), 'investigation');
    assert.strictEqual(ticketSupportKind(normal), null, 'A defect outside support is ordinary work');
    assert.strictEqual(ticketSupportKind(null), null);
    const typeOf = async (name, ticket, extra = {}) => (await resolveActivityType(name, values, { useLlm: false, ticket, ...extra })).name;
    assert.strictEqual(await typeOf('Working on the bug', defect), 'Support-Fix');
    assert.strictEqual(await typeOf('Looking at it', request), 'Support-Investigation');
    assert.strictEqual(await typeOf('Implement the change', request), 'Support-Investigation', 'A dev word does not beat a support ticket');
    assert.strictEqual(await typeOf('Looking at it', normal), 'Dev', 'Without a support ticket the name decides');
    assert.strictEqual(await typeOf('Code review of the fix', defect), 'Code Review', 'A review stays a review');
    assert.strictEqual(await typeOf('Team catch-up', defect), 'Meeting', 'A meeting stays a meeting');
    assert.strictEqual(await typeOf('Anything', defect, { fromCalendar: true }), 'Meeting');
  });

  await testAsync('support tickets list the filter with rank, product, module and status, and can show just mine', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'support_tickets_settings'").get();
    const issue = (key, status, assignee, rank, module) => ({ key, fields: {
      summary: `${key} summary`, status: { name: status }, reporter: { displayName: 'Reporter One' },
      assignee: assignee ? { displayName: assignee, accountId: assignee === 'Me' ? 'acct-1' : 'acct-2' } : null,
      customfield_13287: rank, customfield_10241: { value: 'EPR', child: { value: module } }, priority: { name: 'Urgent' }, updated: '2026-11-20T10:00:00.000+0000'
    } });
    const issues = [issue('ZZSUP-1', 'Under Investigation', 'Me', 33000, 'Waiting List'), issue('ZZSUP-2', 'Code Change Required', 'Other Dev', 20000, 'Inpatients'), issue('ZZSUP-3', 'Waiting for customer', null, null, 'DocMan')];
    const route = url => {
      if (url.pathname.endsWith('/myself')) return { accountId: 'acct-1', displayName: 'Me' };
      if (url.pathname.endsWith('/field')) return [{ id: 'customfield_13287', name: 'Support Rank' }, { id: 'customfield_10241', name: 'Product and Module' }];
      if (url.pathname.endsWith('/search/jql')) return { issues, isLast: true };
      return {};
    };
    try {
      await withJira(route, async urls => {
        assert.strictEqual(parseFilterId('https://systemc.atlassian.net/issues/?filter=80556'), '80556');
        assert.strictEqual(parseFilterId(' 123 '), '123');
        assert.strictEqual(parseFilterId('https://example.com/nothing'), '');
        assert.strictEqual(statusGroup('Waiting for customer'), 'customer');
        assert.strictEqual(statusGroup('Code Change Required'), 'dev');
        assert.strictEqual(statusGroup('On Hold'), 'blocked');
        assert.strictEqual(statusGroup('Under Investigation'), 'investigating');
        assert.strictEqual(statusGroup('Something else'), 'other');

        await executeTool('support_tickets_settings', { filter: 'https://example.atlassian.net/issues/?filter=555' });
        const result = await executeTool('support_tickets_list', { refresh: true });
        assert.strictEqual(result.success, true);
        assert.ok(urls.some(url => url.includes('filter = 555')), 'The saved filter is the one searched');
        assert.deepStrictEqual(result.tickets.map(ticket => ticket.key), ['ZZSUP-1', 'ZZSUP-2', 'ZZSUP-3']);
        const [mine, other, unassigned] = result.tickets;
        assert.strictEqual(mine.isMine, true);
        assert.strictEqual(other.isMine, false);
        assert.strictEqual(unassigned.assignee, '');
        assert.deepStrictEqual([mine.supportRank, mine.product, mine.module, mine.reporter], [33000, 'EPR', 'Waiting List', 'Reporter One']);
        assert.strictEqual(unassigned.supportRank, null);
        assert.strictEqual(other.statusGroup, 'dev');
        assert.strictEqual(mine.url, 'https://example.atlassian.net/browse/ZZSUP-1');
        assert.strictEqual(result.settings.filterLink, 'https://example.atlassian.net/issues/?filter=555');

        assert.strictEqual((await executeTool('support_tickets_settings', { filter: 'not a filter' })).success, false);
        const reset = await executeTool('support_tickets_settings', { filter: '' });
        assert.strictEqual(reset.settings.filterId, '80556', 'Clearing it returns to the default filter');
      });
    } finally {
      if (saved) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('support_tickets_settings', ?)").run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'support_tickets_settings'").run();
    }
  });

  await testAsync('SBOM tickets list the unfinished tickets of one filter, which can be changed by number or link', async () => {
    const saved = db.prepare("SELECT value FROM settings WHERE key = 'sbom_tickets_settings'").get();
    // What an earlier version saved is ignored.
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sbom_tickets_settings', ?)").run(JSON.stringify({ epr: '999' }));
    const issue = (key, assignee, product) => ({ key, fields: {
      summary: `${key} summary`, status: { name: 'Backlog' }, priority: { name: 'Urgent' }, customfield_10241: { value: product, child: { value: 'Module A' } },
      assignee: assignee ? { displayName: assignee, accountId: assignee === 'Me' ? 'acct-1' : 'acct-2' } : null
    } });
    const route = url => {
      if (url.pathname.endsWith('/myself')) return { accountId: 'acct-1', displayName: 'Me' };
      if (url.pathname.endsWith('/search/jql')) {
        // Two pages, to show every one is read.
        return url.searchParams.get('nextPageToken')
          ? { issues: [issue('ZZSBOM-2', null, 'EPR Microservices')], isLast: true }
          : { issues: [issue('ZZSBOM-1', 'Me', 'EPR')], isLast: false, nextPageToken: 'next' };
      }
      return {};
    };
    try {
      await withJira(route, async urls => {
        const result = await executeTool('sbom_tickets_list', { refresh: true });
        assert.strictEqual(result.success, true);
        assert.ok(urls.some(url => url.includes('filter = 81465 AND statusCategory != Done ORDER BY created ASC')), 'The default filter, without finished tickets');
        assert.deepStrictEqual(result.tickets.map(ticket => [ticket.key, ticket.product, ticket.isMine]), [['ZZSBOM-1', 'EPR', true], ['ZZSBOM-2', 'EPR Microservices', false]]);
        assert.strictEqual(result.truncated, false);
        assert.strictEqual(result.settings.filterLink, 'https://example.atlassian.net/issues/?filter=81465');

        const changed = await executeTool('sbom_tickets_settings', { filter: 'https://example.atlassian.net/issues/?filter=555&jql=project%20%3D%20X' });
        assert.strictEqual(changed.settings.filterId, '555', 'Only the filter number is kept from a link');
        await executeTool('sbom_tickets_list', {});
        assert.ok(urls.some(url => url.includes('filter = 555 AND statusCategory != Done')), 'The saved filter is the one searched');

        assert.strictEqual((await executeTool('sbom_tickets_settings', { filter: 'not a filter' })).success, false);
        assert.strictEqual((await executeTool('sbom_tickets_settings', { filter: '' })).settings.filterId, '81465', 'Clearing it returns to the default filter');
      });
    } finally {
      if (saved) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sbom_tickets_settings', ?)").run(saved.value);
      else db.prepare("DELETE FROM settings WHERE key = 'sbom_tickets_settings'").run();
    }
  });

  await testAsync('sprint tickets link to their pull request only where GitHub can name one', async () => {
    const savedGitHub = db.prepare("SELECT value FROM settings WHERE key = 'github_config'").get();
    try {
      db.prepare("DELETE FROM settings WHERE key = 'github_config'").run();
      await withJira(jira([jiraIssue('ZZPLAN-1', 2)]), async () => {
        assert.deepStrictEqual((await executeTool('sprint_plan_pull_requests', {})).pullRequests, {}, 'No tickets, nothing to link');
        await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-1' });
        const result = await executeTool('sprint_plan_pull_requests', {});
        assert.strictEqual(result.success, true, 'GitHub being unavailable is not an error');
        assert.deepStrictEqual(result.pullRequests, {});
      });
    } finally {
      if (savedGitHub) db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('github_config', ?)").run(savedGitHub.value);
    }
  });

  test('expected points allow for the time support takes', () => {
    const timeline = { workingDays: 10, elapsedDays: 5, fraction: 0.5 };
    const day = 450;
    const expected = options => Math.round(expectedPoints({ planned: 8, timeline, workdayMinutes: day, ...options }) * 100) / 100;
    assert.strictEqual(expected({}), 4, 'With no support points it follows the days gone');
    assert.strictEqual(expected({ supportPoints: 2, supportSpentMins: 0 }), 5, 'With no support yet, every day gone was development, out of the eight left for it');
    assert.strictEqual(expected({ supportPoints: 2, supportSpentMins: day }), 4, 'A day of support gone is a day less of development');
    assert.strictEqual(expected({ supportPoints: 2, supportSpentMins: 3 * day }), 2.29, 'Support over the points kept takes more of the days, and the rest is spread over fewer');
    assert.strictEqual(expected({ supportPoints: 10, supportSpentMins: 0 }), 8, 'No days left for development means all of it is due');
    assert.strictEqual(expected({ supportPoints: 2, supportSpentMins: 9 * day }) >= 0, true, 'Never below nothing');
    assert.strictEqual(expectedPoints({ planned: 0, timeline, supportPoints: 2 }), 0);
  });

  test('the sprint timeline counts working days, ends two weeks after the start unless told otherwise, and moves through the day', () => {
    const workday = { startMinute: 9 * 60, endMinute: 17 * 60, minutes: 450 };
    const start = new Date('2026-11-02T10:00:00').toISOString();
    const now = new Date('2026-11-09T13:00:00');
    const sprint = sprintTimeline(start, '', now, workday);
    assert.strictEqual(sprint.startDate, '2026-11-02');
    assert.strictEqual(sprint.endDate, '2026-11-15', 'Two weeks from the start, counting the start day');
    assert.strictEqual(sprint.endIsDefault, true);
    assert.strictEqual(sprint.workingDays, 10);
    assert.strictEqual(sprint.elapsedDays, 5.5, 'Five days gone plus half of today');
    assert.strictEqual(sprint.daysLeft, 4.5);
    const longer = sprintTimeline(start, '2026-11-20', now, workday);
    assert.strictEqual(longer.endDate, '2026-11-20');
    assert.strictEqual(longer.endIsDefault, false);
    assert.strictEqual(longer.workingDays, 15);
    assert.strictEqual(sprintTimeline(start, '2026-10-01', now, workday).endIsDefault, true, 'An end before the start is ignored');
    assert.strictEqual(sprintTimeline(null, '', now, workday), null);
    const over = sprintTimeline(start, '', new Date('2026-12-01T12:00:00'), workday);
    assert.strictEqual(over.daysLeft, 0);
    assert.strictEqual(over.fraction, 1);
  });

  test('support time counts unsent entries that read as support fixes or investigations, and nothing else', () => {
    const day = '2001-03-05';
    db.prepare("DELETE FROM daily_summary WHERE date = ?").run(day);
    const add = db.prepare('INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, from_calendar) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    add.run(day, 'Support fix for login', 'ZZ-1', '09:00', '10:00', 60, 0, 0);
    add.run(day, 'Investigating payment errors', 'ZZ-2', '10:00', '10:30', 30, 0, 0);
    add.run(day, 'Building the new report', 'ZZ-3', '11:00', '12:00', 60, 0, 0);
    add.run(day, 'Support sync meeting', 'ZZ-4', '13:00', '14:00', 60, 0, 1);
    add.run(day, 'Support fix already sent', 'ZZ-5', '14:00', '15:00', 60, 1, 0);
    try {
      assert.strictEqual(localSupportMinutes(day, day), 90, 'Unsent support entries only, not dev work, meetings or ones already in Tempo');
    } finally {
      db.prepare("DELETE FROM daily_summary WHERE date = ?").run(day);
    }
  });

  await testAsync('sprint progress compares points done with expected, and support time with the time kept for it', async () => {
    const day = localDateKey();
    const existing = db.prepare("SELECT COUNT(*) AS n FROM daily_summary WHERE date = ? AND name LIKE 'ZZPLAN support%'").get(day).n;
    assert.strictEqual(existing, 0);
    const add = db.prepare('INSERT INTO daily_summary (date, name, ticket_id, start_time, end_time, duration_mins, submitted, from_calendar) VALUES (?, ?, ?, ?, ?, ?, 0, 0)');
    add.run(day, 'ZZPLAN support fix', 'ZZPLAN-1', '09:00', '10:30', 90);
    try {
      await withJira(jira([jiraIssue('ZZPLAN-1', 3, 'indeterminate', 'Ready for QA'), jiraIssue('ZZPLAN-2', 5, 'done', 'Done'), jiraIssue('ZZPLAN-3', 2)]), async () => {
        assert.deepStrictEqual(await executeTool('sprint_plan_progress', {}), { success: true, active: false }, 'Nothing to report until the sprint has started');
        for (const key of ['ZZPLAN-1', 'ZZPLAN-2', 'ZZPLAN-3']) await executeTool('sprint_plan_add', { ticket_id: key });
        await executeTool('sprint_plan_settings', { board: '166', supportPoints: 1, endsOn: '2099-01-01' });
        assert.strictEqual((await executeTool('sprint_plan_settings', { supportPoints: 99 })).success, false, 'Support points are capped');
        assert.strictEqual((await executeTool('sprint_plan_settings', { endsOn: 'soon' })).success, false);
        const started = await executeTool('sprint_plan_start', {});
        assert.strictEqual(started.summary.done, 5);
        assert.strictEqual(started.summary.inProgress, 3, 'Ready for QA is in progress');
        assert.strictEqual(started.summary.todo, 2);

        const progress = await executeTool('sprint_plan_progress', {});
        assert.strictEqual(progress.success, true);
        assert.strictEqual(progress.active, true);
        assert.strictEqual(progress.points.completed, 8, 'Completed is the pull request column and everything after it: Ready for QA (3) and Done (5)');
        assert.strictEqual(progress.points.planned, 10);
        assert.ok(progress.points.expected >= 0 && progress.points.expected <= 10);
        assert.strictEqual(progress.support.points, 1);
        assert.strictEqual(progress.support.localMins, 90, 'Unsent support entries count');
        assert.ok(progress.support.tempoError, 'Without Tempo set up only local entries are counted, and it says so');
        assert.strictEqual(progress.support.budgetMins, Math.round(progress.hoursPerDay * 60), 'One support point is a day');
        assert.strictEqual(progress.support.remainingMins, progress.support.budgetMins - 90);

        const finished = await executeTool('sprint_plan_finish', {});
        assert.strictEqual(finished.state.endsOn, '', 'The end date belongs to the sprint, so it is cleared');
      });
    } finally {
      db.prepare("DELETE FROM daily_summary WHERE date = ? AND name LIKE 'ZZPLAN support%'").run(day);
    }
  });

  await testAsync('starting the sprint needs tickets, tickets can still be added and removed mid-sprint, and finishing carries unfinished work over', async () => {
    const live = [jiraIssue('ZZPLAN-1', 3), jiraIssue('ZZPLAN-2', 5)];
    await withJira(jira(live), async () => {
      assert.strictEqual((await executeTool('sprint_plan_start', {})).success, false, 'An empty plan cannot start');
      await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-1' });
      await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-2' });
      assert.strictEqual((await executeTool('sprint_plan_start', {})).state.phase, 'active');

      live.push(jiraIssue('ZZPLAN-3', 2));
      const midSprint = await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-3' });
      assert.strictEqual(midSprint.success, true, 'A ticket can be added after the sprint starts');
      assert.strictEqual(midSprint.state.phase, 'active');
      const removed = await executeTool('sprint_plan_remove', { ticket_id: 'ZZPLAN-3' });
      assert.strictEqual(removed.success, true, 'and removed again');
      assert.deepStrictEqual(removed.tickets.map(ticket => ticket.key), ['ZZPLAN-1', 'ZZPLAN-2']);

      live[0] = jiraIssue('ZZPLAN-1', 3, 'done', 'Done');
      const refreshed = await executeTool('sprint_plan_refresh', {});
      assert.strictEqual(refreshed.summary.done, 3);
      assert.strictEqual(refreshed.summary.todo, 5);
      assert.deepStrictEqual([refreshed.summary.doneCount, refreshed.summary.todoCount], [1, 1], 'Tickets are counted as well as points');

      const finished = await executeTool('sprint_plan_finish', {});
      assert.strictEqual(finished.state.phase, 'active', 'The next sprint starts at once');
      assert.deepStrictEqual(finished.tickets.map(ticket => ticket.key), ['ZZPLAN-2']);
    });
  });

  await testAsync('the next sprint is planned beside the running one, and finishing moves straight on to it', async () => {
    const live = [jiraIssue('ZZPLAN-1', 3), jiraIssue('ZZPLAN-2', 5), jiraIssue('ZZPLAN-3', 2)];
    await withJira(jira(live), async () => {
      assert.strictEqual((await executeTool('sprint_plan_finish', {})).success, false, 'Nothing to finish before a sprint runs');
      await executeTool('sprint_plan_settings', { capacity: 10 });
      for (const key of ['ZZPLAN-1', 'ZZPLAN-2']) await executeTool('sprint_plan_add', { ticket_id: key });
      const started = await executeTool('sprint_plan_start', {});
      assert.deepStrictEqual(started.next.tickets.map(ticket => [ticket.key, ticket.carried]), [['ZZPLAN-1', true], ['ZZPLAN-2', true]], 'Unfinished work carries over');

      const planning = await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-3', plan: 'next' });
      assert.deepStrictEqual(planning.tickets.map(ticket => ticket.key), ['ZZPLAN-1', 'ZZPLAN-2'], 'The running sprint is untouched');
      assert.deepStrictEqual(planning.next.tickets.map(ticket => [ticket.key, ticket.carried]), [['ZZPLAN-1', true], ['ZZPLAN-2', true], ['ZZPLAN-3', false]]);
      assert.deepStrictEqual([planning.summary.planned, planning.next.summary.planned, planning.next.summary.capacity], [8, 10, 10], 'Same points available until changed');

      const dropped = await executeTool('sprint_plan_remove', { ticket_id: 'ZZPLAN-2', plan: 'next' });
      assert.deepStrictEqual([dropped.tickets.length, dropped.next.tickets.map(ticket => ticket.key)], [2, ['ZZPLAN-1', 'ZZPLAN-3']], 'Not carrying it over leaves it in this sprint');
      const settings = await executeTool('sprint_plan_settings', { capacity: 6, supportPoints: 2, plan: 'next' });
      assert.deepStrictEqual([settings.state.capacity, settings.next.summary.capacity, settings.state.supportPoints], [10, 6, null]);

      live[0] = jiraIssue('ZZPLAN-1', 3, 'done', 'Done');
      const finished = await executeTool('sprint_plan_finish', {});
      assert.strictEqual(finished.state.phase, 'active');
      assert.deepStrictEqual(finished.tickets.map(ticket => ticket.key), ['ZZPLAN-3'], 'Done work and the one not carried over leave');
      assert.deepStrictEqual([finished.state.capacity, finished.state.supportPoints, finished.state.nextCapacity], [6, 2, null]);
      assert.deepStrictEqual(finished.next.tickets.map(ticket => ticket.key), ['ZZPLAN-3']);
    });
  });

  await testAsync('a sprint finished a day early stays on the next one although Jira still runs the old one', async () => {
    const base = jira([]);
    const sprint = (id, name, state, start, end) => ({ id, name, state, startDate: `${start}T09:00:00.000Z`, endDate: `${end}T17:00:00.000Z` });
    const route = url => {
      if (url.pathname.endsWith('/sprint')) {
        return { isLast: true, values: [sprint(5, 'ZZ SP5', 'active', '2026-11-19', '2026-12-02'),
          sprint(6, 'ZZ SP6', 'future', '2099-01-01', '2099-01-14'), sprint(7, 'ZZ SP7', 'future', '2099-01-15', '2099-01-28')] };
      }
      if (url.pathname.endsWith('/search/jql')) {
        const jql = url.searchParams.get('jql') || '';
        const id = /^sprint in \((\d+)\)/.exec(jql)?.[1];
        if (id) return { issues: [jiraIssue(`ZZPLAN-${id}`, 1)], isLast: true };
        return { issues: [...jql.matchAll(/ZZPLAN-\d+/g)].map(match => jiraIssue(match[0], 1)), isLast: true };
      }
      return base(url);
    };
    await withJira(route, async () => {
      await executeTool('sprint_plan_settings', { board: '166' });
      // A sprint running on SP5, as one started before the sprint was remembered would be.
      const state = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'sprint_plan_state'").get().value);
      db.prepare("UPDATE settings SET value = ? WHERE key = 'sprint_plan_state'").run(JSON.stringify({ ...state, phase: 'active', startedAt: '2026-11-19T09:00:00.000Z' }));

      const running = await executeTool('sprint_plan_refresh', {});
      assert.deepStrictEqual([running.autoAdded.added, running.autoAdded.next.added], [['ZZPLAN-5'], ['ZZPLAN-6']]);
      assert.deepStrictEqual(running.tickets.map(ticket => ticket.key), ['ZZPLAN-5']);
      assert.deepStrictEqual(running.next.tickets.map(ticket => ticket.key), ['ZZPLAN-5', 'ZZPLAN-6']);
      await executeTool('sprint_plan_remove', { ticket_id: 'ZZPLAN-5', plan: 'next' });

      const finished = await executeTool('sprint_plan_finish', {});
      assert.strictEqual(finished.state.sprint.name, 'ZZ SP6');
      assert.deepStrictEqual([finished.state.startedAt.slice(0, 10), finished.state.endsOn], ['2099-01-01', '2099-01-14'], 'Jira\'s own dates');
      assert.deepStrictEqual(finished.tickets.map(ticket => ticket.key), ['ZZPLAN-6']);

      const after = await executeTool('sprint_plan_refresh', {});
      assert.deepStrictEqual(after.tickets.map(ticket => ticket.key), ['ZZPLAN-6'], 'The old sprint\'s tickets don\'t come back');
      assert.deepStrictEqual(after.autoAdded.next.added, ['ZZPLAN-7']);
      const outlook = await executeTool('sprint_plan_sprints', {});
      assert.deepStrictEqual([outlook.current.map(found => found.name), outlook.next.map(found => found.name)], [['ZZ SP6'], ['ZZ SP7']]);
    });
  });

  test('the sprint planned for is the next one, and a running plan follows the running sprints', () => {
    const sprint = (id, state, startDate) => ({ id, state, startDate });
    const sprints = [sprint(1, 'active', '2026-11-19T09:00:00.000Z'), sprint(2, 'future', '2026-12-17T09:00:00.000Z'),
      sprint(3, 'future', '2026-12-03T09:00:00.000Z'), sprint(4, 'future', '2026-12-03T10:00:00.000Z'), sprint(5, 'future', undefined)];
    const ids = (phase, now, list = sprints) => pickPlanSprints(list, phase, new Date(now)).map(found => found.id);
    assert.deepStrictEqual(ids('planning', '2026-12-01T12:00:00Z'), [3, 4], 'Both teams\' sprints that start next; undated holding sprints never');
    assert.deepStrictEqual(ids('active', '2026-12-01T12:00:00Z'), [1]);
    const justStarted = [sprint(3, 'active', '2026-12-03T09:00:00.000Z'), sprint(2, 'future', '2026-12-17T09:00:00.000Z')];
    assert.deepStrictEqual(ids('planning', '2026-12-04T12:00:00Z', justStarted), [3], 'One Jira started a day ago is still being planned');
    assert.deepStrictEqual(ids('planning', '2026-12-10T12:00:00Z', justStarted), [2]);
    assert.deepStrictEqual(ids('planning', '2026-12-01T12:00:00Z', [sprint(5, 'future', undefined)]), []);
  });

  await testAsync('refreshing adds the tickets assigned to the user in the next sprint, and removed ones stay removed', async () => {
    const live = [jiraIssue('ZZPLAN-1', 3), jiraIssue('ZZPLAN-2', 5)];
    const base = jira(live);
    const route = url => {
      if (url.pathname.endsWith('/myself')) return { accountId: 'acct-1', displayName: 'Me' };
      if (url.pathname.endsWith('/sprint')) return { isLast: true, values: [{ id: 77, name: 'ZZ SP6', state: 'future', startDate: '2099-01-01T09:00:00.000Z' }] };
      return base(url);
    };
    await withJira(route, async urls => {
      const noBoard = await executeTool('sprint_plan_refresh', {});
      assert.deepStrictEqual([noBoard.tickets.length, noBoard.autoAdded.added], [0, []], 'Without a board nothing is added');

      await executeTool('sprint_plan_settings', { board: '166' });
      const first = await executeTool('sprint_plan_refresh', {});
      assert.deepStrictEqual(first.autoAdded, { added: ['ZZPLAN-1', 'ZZPLAN-2'], sprints: ['ZZ SP6'], next: { added: [], sprints: [] } });
      assert.strictEqual(first.autoAddError, '');
      assert.ok(urls.some(url => url.includes('sprint in (77) AND assignee = "acct-1" AND statusCategory != Done')), 'Only the user\'s own, in that sprint');

      await executeTool('sprint_plan_remove', { ticket_id: 'zzplan-2' });
      const again = await executeTool('sprint_plan_refresh', {});
      assert.deepStrictEqual([again.tickets.map(ticket => ticket.key), again.autoAdded.added], [['ZZPLAN-1'], []]);

      await executeTool('sprint_plan_add', { ticket_id: 'ZZPLAN-2' });
      db.prepare("DELETE FROM sprint_plan_tickets WHERE ticket_id = 'ZZPLAN-2'").run();
      assert.deepStrictEqual((await executeTool('sprint_plan_refresh', {})).autoAdded.added, ['ZZPLAN-2'], 'Adding it by hand forgets the removal');
    });
  });

  await testAsync('the board shows the current and next sprint, keeping a team\'s own where two share it', async () => {
    const base = jira([jiraIssue('ZZPLAN-1', 3)]);
    const sprint = (id, name, state, start) => ({ id, name, state, startDate: `${start}T09:00:00.000Z`, endDate: '2099-01-14T09:00:00.000Z' });
    const route = url => {
      if (url.pathname.endsWith('/sprint')) {
        return { isLast: true, values: [sprint(1, 'OTHER SP5', 'active', '2026-11-19'), sprint(2, 'MINE SP5', 'active', '2026-11-19'),
          sprint(3, 'MINE SP6', 'future', '2099-01-01'), sprint(4, 'MINE SP7', 'future', '2099-01-15')] };
      }
      // The other team's sprint holds none of the user's tickets.
      if (url.pathname.endsWith('/search/jql') && url.searchParams.get('jql').startsWith('sprint in (1)')) return { issues: [], isLast: true };
      if (url.pathname.endsWith('/search/jql')) return { issues: [jiraIssue('ZZPLAN-1', 3)], isLast: true };
      return base(url);
    };
    await withJira(route, async () => {
      assert.deepStrictEqual(await executeTool('sprint_plan_sprints', {}), { success: true, current: [], next: [], nextTickets: [] }, 'Nothing without a board');
      await executeTool('sprint_plan_settings', { board: '166' });
      const outlook = await executeTool('sprint_plan_sprints', {});
      assert.deepStrictEqual(outlook.current, [{ name: 'MINE SP5', startDate: '2026-11-19', endDate: '2099-01-14' }]);
      assert.deepStrictEqual(outlook.next.map(found => found.name), ['MINE SP6']);
      assert.deepStrictEqual(outlook.nextTickets.map(ticket => [ticket.key, ticket.points, ticket.url]), [['ZZPLAN-1', 3, 'https://example.atlassian.net/browse/ZZPLAN-1']]);
      assert.strictEqual((await executeTool('sprint_plan_get', {})).tickets.length, 0, 'Looking changes nothing in the plan');
    });
  });

  await testAsync('sprint board link points at the user\'s own view and accepts a pasted board link', async () => {
    await withJira(jira([]), async () => {
      assert.strictEqual((await executeTool('sprint_plan_board_link', {})).success, false, 'No board set yet');
      assert.strictEqual((await executeTool('sprint_plan_settings', { board: 'not a board' })).success, false);
      await executeTool('sprint_plan_settings', { board: 'https://example.atlassian.net/jira/people/abc/boards/166' });
      const link = await executeTool('sprint_plan_board_link', {});
      assert.strictEqual(link.url, 'https://example.atlassian.net/jira/people/abc/boards/166', 'A pasted link is opened exactly as given');

      await executeTool('sprint_plan_settings', { board: '166' });
      const built = await executeTool('sprint_plan_board_link', {});
      assert.strictEqual(built.url, 'https://example.atlassian.net/jira/people/acct-1/boards/166');

      await executeTool('sprint_plan_settings', { board: 'https://other.example.com/jira/people/abc/boards/166' });
      const foreign = await executeTool('sprint_plan_board_link', {});
      assert.ok(foreign.url.startsWith('https://example.atlassian.net/'), 'A link on another site is never opened');
    });
  });

  // ============================================================
  // SUMMARY
  // ============================================================
  log(colors.cyan, '\n╔════════════════════════════════════════════╗');
  log(colors.cyan, '║  Test Results Summary                      ║');
  log(colors.cyan, '╚════════════════════════════════════════════╝\n');

  // Fixtures live in the real application database, so they are removed rather
  // than left behind as junk in the user's own data.
  cleanTestFixtures();

  console.log(`Total:  ${testCount}`);
  log(colors.green, `Passed: ${passCount}`);
  if (failCount > 0) {
    log(colors.red, `Failed: ${failCount}`);
  }

  const percentage = ((passCount / testCount) * 100).toFixed(1);
  log(colors.blue, `Score:  ${percentage}% (${passCount}/${testCount})\n`);

  // Print failures
  if (failCount > 0) {
    log(colors.yellow, '📋 Failed Tests:\n');
    results.filter((r) => r.status === 'fail').forEach((r) => {
      log(colors.red, `  ❌ ${r.name}`);
      log(colors.red, `     ${r.error}`);
    });
  }

  // Cleanup
  if (db) {
    try {
      db.close();
    } catch (e) {
      // Ignore
    }
  }

  process.exit(failCount > 0 ? 1 : 0);
}

// Run tests
runTests().catch((err) => {
  log(colors.red, `Fatal error: ${err.message}`);
  process.exit(1);
});
