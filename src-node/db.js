import Database from 'better-sqlite3';
import { join } from 'path';
import os from 'os';
import { existsSync, mkdirSync } from 'fs';

export const APP_DATA_DIR = process.env.TIMELOGGER_DATA_DIR || join(os.homedir(), '.timelogger-app');
const DB_PATH = join(APP_DATA_DIR, 'daily_summary.db');

if (!existsSync(APP_DATA_DIR)) {
  mkdirSync(APP_DATA_DIR, { recursive: true });
}

export const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');
// WAL lets the reads that back the UI run while a write is in flight, and is
// the recommended mode for a single-application local database. NORMAL is the
// matching durability setting: safe against process crashes, and only at risk
// from a power loss mid-write, which would cost at most the last transaction.
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS daily_summary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    ticket_id TEXT,
    name TEXT NOT NULL,
    start_time TEXT,
    end_time TEXT,
    duration_mins INTEGER,
    submitted INTEGER DEFAULT 0,
    from_calendar INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(date, name, start_time, end_time)
  );
  CREATE INDEX IF NOT EXISTS idx_daily_summary_date ON daily_summary(date);
  CREATE INDEX IF NOT EXISTS idx_daily_summary_ticket ON daily_summary(ticket_id);
  CREATE INDEX IF NOT EXISTS idx_daily_summary_submitted ON daily_summary(submitted);
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    ticket_id TEXT,
    note TEXT NOT NULL,
    topic TEXT,
    title TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_notes_date ON notes(date);
  CREATE INDEX IF NOT EXISTS idx_notes_topic ON notes(topic);
  CREATE INDEX IF NOT EXISTS idx_notes_ticket ON notes(ticket_id);
  CREATE TABLE IF NOT EXISTS note_topics (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  INSERT OR IGNORE INTO note_topics (name) VALUES ('General');
  CREATE TABLE IF NOT EXISTS submission_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    count INTEGER,
    submitted_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_submission_history_date ON submission_history(date);
  CREATE TABLE IF NOT EXISTS sprint_config_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    previous_pi TEXT,
    next_pi TEXT,
    previous_config TEXT NOT NULL,
    next_config TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sprint_config_history_changed
    ON sprint_config_history(changed_at DESC);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS calendar_conflict_choices (
    date TEXT NOT NULL,
    event_id TEXT NOT NULL,
    attended INTEGER NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (date, event_id)
  );
  -- Work intended for the day but not yet done. Deliberately kept out of
  -- daily_summary: planned work carries no time and must never reach Tempo,
  -- and a separate table makes that a structural guarantee rather than a
  -- convention that a later query could quietly break.
  CREATE TABLE IF NOT EXISTS scrum_plan (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL,
    ticket_id TEXT NOT NULL,
    summary TEXT,
    status TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (date, ticket_id)
  );
  -- The tickets chosen for the next sprint. Local only: nothing here is ever
  -- written back to Jira. points_manual marks a value typed in by the user so a
  -- refresh from Jira does not overwrite it.
  CREATE TABLE IF NOT EXISTS sprint_plan_tickets (
    ticket_id TEXT PRIMARY KEY COLLATE NOCASE,
    summary TEXT,
    status TEXT,
    status_category TEXT,
    points REAL,
    points_manual INTEGER NOT NULL DEFAULT 0,
    added_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
const dailySummaryColumns = columns('daily_summary');
if (!dailySummaryColumns.includes('calendar_event_id')) db.exec('ALTER TABLE daily_summary ADD COLUMN calendar_event_id TEXT');
if (!dailySummaryColumns.includes('is_holiday')) db.exec('ALTER TABLE daily_summary ADD COLUMN is_holiday INTEGER DEFAULT 0');
if (!dailySummaryColumns.includes('is_lunch')) {
  db.exec('ALTER TABLE daily_summary ADD COLUMN is_lunch INTEGER DEFAULT 0');
  // Older app versions stored lunch as an ordinary row; tag the configured lunch name on upgrade.
  let lunchName = 'Lunch';
  try {
    const config = db.prepare("SELECT value FROM settings WHERE key = 'app_config'").get();
    lunchName = JSON.parse(config?.value || '{}').lunch?.name || lunchName;
  } catch { /* keep the default label */ }
  db.prepare('UPDATE daily_summary SET is_lunch = 1 WHERE name = ? AND ticket_id IS NULL').run(lunchName);
}
if (!dailySummaryColumns.includes('tempo_worklog_id')) db.exec('ALTER TABLE daily_summary ADD COLUMN tempo_worklog_id TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_daily_summary_tempo_worklog ON daily_summary(tempo_worklog_id)');
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_summary_calendar_event
    ON daily_summary(date, calendar_event_id)
    WHERE calendar_event_id IS NOT NULL;
`);

const notesColumns = columns('notes');
if (!notesColumns.includes('one_note_page_id')) db.exec('ALTER TABLE notes ADD COLUMN one_note_page_id TEXT');
if (!notesColumns.includes('one_note_synced_at')) db.exec('ALTER TABLE notes ADD COLUMN one_note_synced_at DATETIME');
if (!notesColumns.includes('title')) db.exec('ALTER TABLE notes ADD COLUMN title TEXT');
// A blocker is a note flagged as one. It stays open until it is explicitly
// resolved rather than expiring with its date, because a blocker raised on
// Tuesday is normally still a blocker at Wednesday's stand-up.
if (!notesColumns.includes('is_blocker')) db.exec('ALTER TABLE notes ADD COLUMN is_blocker INTEGER DEFAULT 0');
if (!notesColumns.includes('blocker_resolved_at')) db.exec('ALTER TABLE notes ADD COLUMN blocker_resolved_at DATETIME');
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_notes_open_blockers
    ON notes(is_blocker, blocker_resolved_at)
    WHERE is_blocker = 1 AND blocker_resolved_at IS NULL;
`);

const submissionHistoryColumns = columns('submission_history');
if (!submissionHistoryColumns.includes('status')) db.exec("ALTER TABLE submission_history ADD COLUMN status TEXT DEFAULT 'success'");
if (!submissionHistoryColumns.includes('failed_count')) db.exec('ALTER TABLE submission_history ADD COLUMN failed_count INTEGER DEFAULT 0');

// The status id maps a ticket onto the Jira board column that holds its status.
if (!columns('sprint_plan_tickets').includes('status_id')) db.exec('ALTER TABLE sprint_plan_tickets ADD COLUMN status_id TEXT');
// The next sprint can be planned while one runs, and a ticket can be in both:
// in_next marks one chosen for it, skip_carry an unfinished one not to take over.
const sprintPlanColumns = columns('sprint_plan_tickets');
if (!sprintPlanColumns.includes('in_current')) db.exec('ALTER TABLE sprint_plan_tickets ADD COLUMN in_current INTEGER NOT NULL DEFAULT 1');
if (!sprintPlanColumns.includes('in_next')) db.exec('ALTER TABLE sprint_plan_tickets ADD COLUMN in_next INTEGER NOT NULL DEFAULT 0');
if (!sprintPlanColumns.includes('skip_carry')) db.exec('ALTER TABLE sprint_plan_tickets ADD COLUMN skip_carry INTEGER NOT NULL DEFAULT 0');

const calendarConflictColumns = columns('calendar_conflict_choices');
// Overrides let a resolution say "left this one early" instead of only an
// all-or-nothing attended/declined choice, so a real half-and-half meeting
// pair can be logged as two adjoining, non-overlapping blocks.
if (!calendarConflictColumns.includes('start_time_override')) db.exec('ALTER TABLE calendar_conflict_choices ADD COLUMN start_time_override TEXT');
if (!calendarConflictColumns.includes('end_time_override')) db.exec('ALTER TABLE calendar_conflict_choices ADD COLUMN end_time_override TEXT');

db.exec(`
  INSERT OR IGNORE INTO note_topics (name)
  SELECT DISTINCT TRIM(topic) FROM notes
  WHERE topic IS NOT NULL AND TRIM(topic) <> ''
    AND (ticket_id IS NULL OR TRIM(ticket_id) = '' OR TRIM(topic) <> TRIM(ticket_id));
`);

db.exec(`
  UPDATE notes
  SET topic = ticket_id
  WHERE ticket_id IS NOT NULL AND TRIM(ticket_id) <> '' AND topic <> ticket_id
`);
db.exec(`
  UPDATE notes
  SET topic = TRIM(SUBSTR(topic, 7))
  WHERE topic LIKE 'Topic:%' AND TRIM(SUBSTR(topic, 7)) <> ''
`);

try {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'ollama_config'").get();
  if (row?.value) {
    const config = JSON.parse(row.value);
    if (config.model === 'llama2' && !config.modelDefaultReleased) {
      delete config.model;
      config.modelDefaultReleased = true;
      db.prepare("UPDATE settings SET value = ? WHERE key = 'ollama_config'").run(JSON.stringify(config));
    }
  }
} catch (error) {
  console.error('Failed to migrate Ollama model setting:', error.message);
}
