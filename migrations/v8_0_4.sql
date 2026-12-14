-- v8.0.4 (OPTIONAL): the Worker creates these two tables by itself the first time it needs them, so you do NOT
-- have to run this file. It is here so a fresh database made from schema.sql matches, and so you can see what
-- the new features store.
--
-- ai_stats      one row per hour per metric: which AI provider marked each part, how many calls to each provider
--               worked or failed, and how many re-marks succeeded. Rows older than 35 days are deleted by the job.
--               No pupil names, answers or API keys are ever stored here.
-- remark_tries  how many times the automatic re-mark has failed on one part of one submission, so it can give up
--               on a part that keeps failing instead of retrying it forever.
CREATE TABLE IF NOT EXISTS ai_stats (
  bucket  INTEGER NOT NULL,            -- whole hours since 1970 (UTC)
  metric  TEXT    NOT NULL,            -- u.<marker> | a.<provider>.ok|fail | f.<provider>.<reason> | rm.manual|auto.ok|fail
  n       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, metric)
);
CREATE TABLE IF NOT EXISTS remark_tries (
  sub_id       TEXT    NOT NULL,
  round_index  INTEGER NOT NULL,
  tries        INTEGER NOT NULL DEFAULT 0,
  last_try_at  INTEGER,
  PRIMARY KEY (sub_id, round_index)
);
