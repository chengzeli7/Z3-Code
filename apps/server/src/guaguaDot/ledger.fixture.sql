-- Task ledger. The manager owns tasks, questions and bindings; refreshers own facts.
-- Placement in the panel is never stored: the `rail` view derives it from those four tables.
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY CHECK (id GLOB 'T[0-9]*'),
  category TEXT NOT NULL DEFAULT '工作',
  project TEXT,
  title TEXT NOT NULL CHECK (trim(title) <> ''),
  note TEXT,
  intent TEXT NOT NULL CHECK (intent IN ('memo', 'do', 'done', 'dropped')),
  wait_kind TEXT CHECK (wait_kind IN ('ci', 'review', 'build', 'qa', 'person', 'other')),
  wait_for TEXT,
  resource TEXT NOT NULL DEFAULT 'none' CHECK (resource IN ('none', 'build', 'device')),
  done_when TEXT NOT NULL DEFAULT 'manual'
    CHECK (done_when IN ('manual', 'pr_merged', 'linear_done', 'build_success')),
  rank INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  -- Results that changed before this moment have been dealt with.
  collected_at TEXT NOT NULL,
  intent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  outcome TEXT,
  logged INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks (id),
  question TEXT NOT NULL CHECK (trim(question) <> ''),
  options_json TEXT NOT NULL CHECK (json_valid(options_json) AND json_array_length(options_json) >= 2),
  recommended TEXT NOT NULL CHECK (trim(recommended) <> ''),
  source TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'withdrawn')),
  answer TEXT,
  answered_by TEXT,
  asked_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS questions_one_open ON questions (task_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS bindings (
  task_id TEXT NOT NULL REFERENCES tasks (id),
  kind TEXT NOT NULL CHECK (kind IN ('thread', 'pr', 'build', 'linear')),
  ref TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'auto')),
  bound_at TEXT NOT NULL,
  released_at TEXT,
  PRIMARY KEY (task_id, kind, ref)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bindings_ref ON bindings (kind, ref);

CREATE TABLE IF NOT EXISTS facts (
  kind TEXT NOT NULL CHECK (kind IN ('thread', 'pr', 'build', 'linear')),
  ref TEXT NOT NULL,
  state TEXT NOT NULL,
  title TEXT,
  url TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
  changed_at TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  -- A failed read keeps the last value and only records that it is stale.
  error TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  retry_at TEXT,
  PRIMARY KEY (kind, ref)
) WITHOUT ROWID;

-- Reminders for the manager, written before they are sent so a crash cannot repeat one.
CREATE TABLE IF NOT EXISTS notices (
  key TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  urgent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'failed', 'moot'))
) WITHOUT ROWID;

-- What was promised to someone in Feishu ("我查一下") and has not been answered yet.
CREATE TABLE IF NOT EXISTS promises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT REFERENCES tasks (id),
  -- The task exists only for this promise, so answering it closes the task.
  owns_task INTEGER NOT NULL DEFAULT 0,
  conv TEXT NOT NULL,
  person TEXT NOT NULL,
  todo TEXT NOT NULL CHECK (trim(todo) <> ''),
  quote TEXT NOT NULL DEFAULT '',
  link TEXT,
  source_id TEXT,
  ai_ready INTEGER NOT NULL DEFAULT 0,
  promised_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  reminded_at TEXT,
  chased_at TEXT,
  asked_at TEXT,
  finding TEXT,
  draft TEXT,
  ready_at TEXT,
  closed_at TEXT,
  outcome TEXT
);
CREATE INDEX IF NOT EXISTS promises_open ON promises (task_id) WHERE closed_at IS NULL;

-- Feishu messages worth knowing about that nobody expects an answer to.
CREATE TABLE IF NOT EXISTS feishu_notes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('know', 'answer', 'alert')),
  place TEXT NOT NULL,
  person TEXT NOT NULL,
  summary TEXT NOT NULL,
  link TEXT,
  task_id TEXT,
  at TEXT NOT NULL,
  read_at TEXT
) WITHOUT ROWID;

-- An instruction is never reusable, including after closure or cancellation.
CREATE TABLE IF NOT EXISTS conditional_grants (
  message_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  thread_id TEXT NOT NULL,
  quote TEXT NOT NULL,
  scope TEXT NOT NULL,
  boundary TEXT NOT NULL,
  refs TEXT NOT NULL CHECK(json_valid(refs) AND json_array_length(refs) > 0),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  state TEXT NOT NULL CHECK(state IN ('active', 'claimed', 'expired', 'revoked', 'closed')),
  ended_at TEXT
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS one_grant_per_task ON conditional_grants(task_id) WHERE state = 'active';

DROP VIEW IF EXISTS rail;
DROP VIEW IF EXISTS task_signals;
DROP VIEW IF EXISTS linear_inbox;

CREATE VIEW task_signals AS
SELECT
  t.id,
  max(b.kind = 'thread' AND f.state = 'approval') AS approval,
  max(b.kind = 'thread' AND f.state = 'running') AS running,
  max(b.kind = 'thread' AND f.state = 'queued') AS queued,
  max(b.kind = 'linear' AND f.state = 'bounced' AND f.changed_at > t.collected_at) AS bounced,
  max(f.changed_at > t.collected_at AND (
    (b.kind = 'thread' AND f.state = 'failed')
    OR (b.kind = 'pr' AND f.state IN ('failing', 'conflict'))
    OR (b.kind = 'build' AND f.state = 'failed'))) AS failed,
  max(f.changed_at > t.collected_at AND (
    (b.kind = 'thread' AND f.state IN ('completed', 'interrupted'))
    OR (b.kind = 'pr' AND f.state = 'closed')
    OR (b.kind = 'build' AND f.state = 'success')
    OR (b.kind = 'linear' AND f.state IN ('done', 'canceled')))) AS result,
  -- Merges are terminal. Their first local observation and the task's acknowledgement
  -- share a clock, while GitHub's mergedAt may be rounded down or skewed.
  max(b.kind = 'pr' AND f.state = 'merged' AND f.observed_at > t.collected_at) AS merged,
  max(b.kind = 'pr' AND (coalesce(f.state, 'unknown') <> 'merged' OR f.error IS NOT NULL)) AS open_pr,
  -- When the oldest thing nobody has dealt with happened.
  min(CASE WHEN b.kind = 'pr' AND f.state = 'merged' AND f.observed_at > t.collected_at THEN f.observed_at
    WHEN f.changed_at > t.collected_at AND (
    (b.kind = 'thread' AND f.state IN ('failed', 'completed', 'interrupted'))
    OR (b.kind = 'pr' AND f.state IN ('failing', 'conflict', 'closed'))
    OR (b.kind = 'build' AND f.state IN ('failed', 'success'))
    OR (b.kind = 'linear' AND f.state IN ('bounced', 'done', 'canceled')))
    THEN f.changed_at END) AS owed_since,
  max((b.kind = 'pr' AND f.state IN ('draft', 'pending', 'review', 'ready'))
    OR (b.kind = 'build' AND f.state = 'running')
    OR (b.kind = 'linear' AND f.state IN ('review', 'test'))) AS external,
  -- Linear review normally ends during manual wrap-up; QA and builds remain independent.
  max((b.kind = 'build' AND (coalesce(f.state, 'unknown') <> 'success' OR f.error IS NOT NULL))
    OR (b.kind = 'linear' AND f.state = 'test')) AS post_merge_wait,
  max(f.changed_at) AS changed_at
FROM tasks t
LEFT JOIN bindings b ON b.task_id = t.id AND b.released_at IS NULL
LEFT JOIN facts f ON f.kind = b.kind AND f.ref = b.ref
WHERE t.intent IN ('memo', 'do')
GROUP BY t.id;

CREATE VIEW rail AS
WITH placed AS (
  SELECT
    t.*,
    q.id AS question_id,
    s.owed_since,
    s.changed_at AS fact_changed_at,
    p.id AS promise_id,
    p.chased_at > t.collected_at AS chased,
    p.due_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS promise_due,
    CASE
      WHEN q.id IS NOT NULL THEN 'question'
      WHEN s.approval THEN 'approval'
      WHEN t.intent = 'memo' THEN 'memo'
      WHEN s.running THEN 'running'
      WHEN s.queued THEN 'queued'
      WHEN s.bounced THEN 'bounced'
      WHEN s.failed THEN 'failed'
      WHEN p.id IS NOT NULL AND (s.result OR s.merged OR p.ready_at > t.collected_at) THEN 'reply'
      WHEN s.open_pr AND EXISTS (SELECT 1 FROM conditional_grants g
        WHERE g.task_id=t.id AND g.state='active') THEN 'waiting'
      -- A merge can leave dependencies pending without hiding their subsequent results.
      WHEN s.result THEN 'collect'
      WHEN s.merged AND (s.open_pr OR s.post_merge_wait OR t.wait_kind IS NOT NULL) THEN 'waiting'
      WHEN s.merged THEN 'collect'
      WHEN p.owns_task AND p.chased_at > t.collected_at THEN 'promise'
      WHEN t.wait_kind IS NOT NULL OR s.external THEN 'waiting'
      WHEN p.owns_task AND p.asked_at > t.collected_at THEN 'asked'
      WHEN p.owns_task THEN 'promise'
      -- Missing evidence says nothing about whether work has already started.
      ELSE 'unknown'
    END AS phase
  FROM tasks t
  JOIN task_signals s ON s.id = t.id
  LEFT JOIN questions q ON q.task_id = t.id AND q.status = 'open'
  LEFT JOIN promises p ON p.id = (
    SELECT max(id) FROM promises WHERE task_id = t.id AND closed_at IS NULL)
)
SELECT
  p.*,
  (p.phase IN ('bounced', 'failed', 'collect')
    AND p.owed_since <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 minutes'))
    OR (p.phase = 'promise' AND p.promise_due) AS overdue,
  CASE
    WHEN p.phase IN ('question', 'approval', 'reply') THEN 'decision'
    -- One that is merely late gets a single nudge. Only being asked again puts it on top.
    WHEN p.phase = 'promise' AND p.chased THEN 'decision'
    WHEN p.phase = 'memo' THEN 'memo'
    WHEN p.phase = 'waiting' THEN 'waiting'
    -- Overdue work prompts the manager without requiring user action.
    ELSE 'working'
  END AS grp
FROM placed p;

-- Changes on issues no open task tracks. Handling one clears its change, not the issue.
CREATE VIEW linear_inbox AS
SELECT
  f.ref AS key,
  coalesce(f.title, f.ref) AS title,
  f.url,
  json_extract(f.detail_json, '$.status') AS status,
  json_extract(f.detail_json, '$.priority') AS priority,
  json_extract(f.detail_json, '$.change.kind') AS kind,
  json_extract(f.detail_json, '$.change.detail') AS detail,
  json_extract(f.detail_json, '$.change.at') AS changed_at,
  json_extract(f.detail_json, '$.priority') = 1
    OR json_extract(f.detail_json, '$.change.kind') = 'bounced' AS urgent,
  f.error IS NOT NULL AS stale
FROM facts f
WHERE f.kind = 'linear'
  AND json_type(f.detail_json, '$.change') = 'object'
  AND json_extract(f.detail_json, '$.mine')
  AND NOT EXISTS (
    SELECT 1 FROM bindings b JOIN tasks t ON t.id = b.task_id
    WHERE b.kind = 'linear' AND b.ref = f.ref AND b.released_at IS NULL AND t.intent IN ('memo', 'do'))
ORDER BY urgent DESC, CASE priority WHEN 0 THEN 9 ELSE priority END, key;
