-- Play stats: queries over the `plays` table (server/worker.js has what each column is). Each one
-- stands alone: run the whole file, or copy one into the D1 console (Cloudflare dashboard → D1 →
-- funky-truck-runs → Console) or a command:
--   npx wrangler d1 execute funky-truck-runs --remote --file tools/play-stats.sql
--   npx wrangler d1 execute funky-truck-runs --remote --command "SELECT ..."
-- Times are in steps (70 a second), positions in px (32 a tile). `self = 0` leaves out trucks
-- wrecked on purpose (Delete / Backspace); `damage = 1` leaves out Practice Mode.

-- 1. Players and plays per mode, the last 30 days, with hours played.
SELECT mode, COUNT(DISTINCT pid) AS players, COUNT(*) AS plays, ROUND(SUM(steps) / 70.0 / 3600, 1) AS hours
FROM plays WHERE at >= (strftime('%s', 'now') - 30 * 86400) * 1000
GROUP BY mode ORDER BY plays DESC;

-- 2. The hardest parts of the nine stages: where runs are wrecked or given up on, in Stages and
-- Classic (damage on), in blocks of 10 tiles from the stage's left edge. The most at the top.
SELECT level + 1 AS stage, (x / 320) * 10 AS from_tile, (x / 320) * 10 + 9 AS to_tile,
  SUM(result = 'wreck') AS wrecks, SUM(result IN ('quit', 'close')) AS left_runs, COUNT(DISTINCT pid) AS players
FROM plays
WHERE mode IN ('stages', 'classic') AND result <> 'finish' AND damage = 1 AND self = 0 AND x IS NOT NULL
GROUP BY level, x / 320
ORDER BY wrecks + left_runs DESC
LIMIT 30;

-- 3. Each stage: how many runs got there, finished it, were wrecked on it or left on it (Stages
-- runs on that stage, All Nine and Classic, damage on). A run that ends on a later stage finished this one.
WITH r AS (SELECT * FROM plays WHERE mode IN ('stages', 'classic') AND damage = 1 AND level IS NOT NULL),
s(stage) AS (VALUES (0), (1), (2), (3), (4), (5), (6), (7), (8))
SELECT s.stage + 1 AS stage,
  (SELECT COUNT(*) FROM r WHERE r.level >= s.stage AND (r.mode = 'classic' OR r.track IN (s.stage, 9))) AS reached,
  (SELECT COUNT(*) FROM r WHERE (r.level > s.stage OR (r.level = s.stage AND r.result = 'finish')) AND (r.mode = 'classic' OR r.track IN (s.stage, 9))) AS finished,
  (SELECT COUNT(*) FROM r WHERE r.level = s.stage AND r.result = 'wreck' AND r.self = 0) AS wrecked,
  (SELECT COUNT(*) FROM r WHERE r.level = s.stage AND r.result IN ('quit', 'close')) AS left_runs
FROM s;

-- 4. Classic: how far runs get (the stage each ended on), and the best scores.
SELECT level + 1 AS ended_on_stage, result, COUNT(*) AS runs, MAX(score) AS best_score,
  CASE WHEN retro = 1 THEN '2006 Mode' WHEN tricks = 1 THEN 'tricks on' ELSE 'tricks off' END AS rules
FROM plays WHERE mode = 'classic'
GROUP BY level, result, rules ORDER BY rules, level, result;

-- 5. Endless: how far runs go and how long they last.
SELECT COUNT(*) AS runs, COUNT(DISTINCT pid) AS players,
  ROUND(AVG(metres)) AS avg_metres, MAX(metres) AS best_metres,
  ROUND(AVG(steps) / 70.0 / 60, 1) AS avg_minutes, ROUND(MAX(steps) / 70.0 / 60, 1) AS longest_minutes
FROM plays WHERE mode = 'endless';

-- 6. The stunt tracks: plays, play time and trick scores, each track (damage on: not Practice Mode).
SELECT track + 1 AS stunt_track, COUNT(*) AS plays, COUNT(DISTINCT pid) AS players,
  ROUND(AVG(steps) / 70.0 / 60, 1) AS avg_minutes, ROUND(AVG(score)) AS avg_score, MAX(score) AS best_score,
  SUM(result = 'wreck') AS wrecks
FROM plays WHERE mode = 'stunt' AND damage = 1
GROUP BY track ORDER BY track;

-- 7. Sandbox: sessions on each Track setting, and how long they last. (Slow Motion plays fewer
-- steps a second, so minutes here are game time: real time is longer by 1/speed.)
SELECT track, COUNT(*) AS sessions, COUNT(DISTINCT pid) AS players,
  ROUND(AVG(steps) / 70.0 / 60, 1) AS avg_minutes, ROUND(SUM(steps) / 70.0 / 3600, 1) AS hours
FROM plays WHERE mode = 'sandbox'
GROUP BY track ORDER BY sessions DESC;

-- 8. Sandbox: how often each setting's choices are played, weighted by time (the share of play
-- time with it). Choice numbers are SANDBOX_ROWS's (src/sandbox.js), counting from 0.
SELECT j.key AS setting, j.value AS choice, COUNT(*) AS sessions,
  ROUND(100.0 * SUM(p.steps) / (SELECT SUM(steps) FROM plays WHERE mode = 'sandbox'), 1) AS pct_of_time
FROM plays p, json_each(p.settings) j
WHERE p.mode = 'sandbox' AND j.key <> 'course'
GROUP BY j.key, j.value ORDER BY j.key, pct_of_time DESC;

-- 9. Versions in use, the last 7 days.
SELECT v, COUNT(DISTINCT pid) AS players, COUNT(*) AS plays
FROM plays WHERE at >= (strftime('%s', 'now') - 7 * 86400) * 1000
GROUP BY v ORDER BY v DESC;
