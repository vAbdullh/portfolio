CREATE TABLE incidents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  actor           TEXT    NOT NULL,           -- HMAC(ip); a source, not necessarily one attacker
  first_seen      INTEGER NOT NULL,
  last_seen       INTEGER NOT NULL,
  score           INTEGER NOT NULL DEFAULT 0,
  severity        TEXT    NOT NULL DEFAULT 'LOW',
  classification  TEXT    NOT NULL DEFAULT 'Automated reconnaissance',
  kinds           TEXT    NOT NULL DEFAULT '',  -- CSV of distinct event kinds
  event_count     INTEGER NOT NULL DEFAULT 0,
  country         TEXT,
  asn             TEXT,
  ua              TEXT,
  status          TEXT    NOT NULL DEFAULT 'active',
  issue_number    INTEGER,
  issue_severity  TEXT,
  synced_at       INTEGER,
  dirty           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_incidents_actor_seen ON incidents(actor, last_seen);
CREATE INDEX idx_incidents_dirty ON incidents(dirty, issue_number);

CREATE TABLE events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,
  incident_id INTEGER NOT NULL REFERENCES incidents(id),
  actor       TEXT    NOT NULL,
  ip          TEXT    NOT NULL,                -- raw evidence: private, purged by retention
  method      TEXT    NOT NULL,
  path        TEXT    NOT NULL,
  query       TEXT,
  ua          TEXT,
  kind        TEXT    NOT NULL,
  stage       INTEGER NOT NULL,
  weight      INTEGER NOT NULL,
  detail      TEXT
);
CREATE INDEX idx_events_incident ON events(incident_id, id);
CREATE INDEX idx_events_ts ON events(ts);

CREATE TABLE hourly (
  hour     INTEGER PRIMARY KEY,               -- epoch ms truncated to the hour
  requests INTEGER NOT NULL DEFAULT 0,
  triggers INTEGER NOT NULL DEFAULT 0
);
