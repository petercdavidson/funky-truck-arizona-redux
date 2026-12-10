-- Medal times for each Stages track, from the run results players share (server/worker.js).
-- Each player counts once, by their best finishing time; only runs with damage on and not in 2006
-- Mode. Times are seconds. Gold is the time 10% of players beat, silver 35%, bronze 65%: change
-- the 0.10 / 0.35 / 0.65 below to taste. Change the 0 in `at >= 0` to the time (ms since 1970)
-- of the last change to the truck's physics or the stages, so older runs don't count.
--
-- Run it (from the repo, signed in to Cloudflare with `npx wrangler login`):
--   npx wrangler d1 execute funky-truck-runs --remote --file tools/medal-times.sql
WITH now_runs AS (SELECT * FROM stage_runs WHERE damage = 1 AND retro = 0 AND at >= 0),
best AS (SELECT track, pid, MIN(time) AS t FROM now_runs WHERE result = 'finish' GROUP BY track, pid),
ranked AS (SELECT track, t, PERCENT_RANK() OVER (PARTITION BY track ORDER BY t) AS p FROM best),
tried AS (SELECT track, COUNT(DISTINCT pid) AS players FROM now_runs GROUP BY track)
SELECT
  CASE WHEN r.track = 9 THEN 'All Nine' ELSE 'Stage ' || (r.track + 1) END AS track,
  tried.players,
  COUNT(*) AS finishers,
  ROUND(100.0 * COUNT(*) / tried.players) AS finished_pct,
  ROUND(MIN(r.t) / 70.0, 2) AS fastest,
  ROUND(MIN(CASE WHEN r.p >= 0.10 THEN r.t END) / 70.0, 2) AS gold,
  ROUND(MIN(CASE WHEN r.p >= 0.35 THEN r.t END) / 70.0, 2) AS silver,
  ROUND(MIN(CASE WHEN r.p >= 0.65 THEN r.t END) / 70.0, 2) AS bronze
FROM ranked r JOIN tried USING (track)
GROUP BY r.track
ORDER BY r.track;
