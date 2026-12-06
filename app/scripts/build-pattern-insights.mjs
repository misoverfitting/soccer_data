import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { attackingPatternCatalogue } from '../attacking-patterns.mjs';
import { parseCsv } from '../csv.mjs';
import { passingData } from '../passing-data.mjs';
import { trackingStream } from '../tracking-stream.mjs';
import { defensiveShape, responseCoverage, worstResponseScores } from '../pattern-insights.mjs';
import { responseDefendingTeam, responseScores } from '../public/response-metrics.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const trackingVersion = '4340d274572876239c154c90bc507a9b3250a656';
const afterFrame = clip => Math.min(clip.last + 10, clip.end);
const sampleFrames = clip => [...new Set([
  ...Array.from({ length:15 }, (_, i) => clip.start + i * 10), clip.last, clip.end,
])];
const baselineFrames = clip => Array.from({ length:10 }, (_, i) => clip.first - 1 - i);

async function analyzeMatch(match, clips) {
  const base = path.join(root, 'data/matches', String(match), String(match));
  const metadata = JSON.parse(await readFile(base + '_match.json', 'utf8'));
  const fitted = await passingData(root, match, metadata);
  const periods = new Map();
  for (const clip of clips) {
    const captures = periods.get(clip.period) ?? new Set();
    for (const target of [...baselineFrames(clip), ...sampleFrames(clip), afterFrame(clip)]) {
      for (let offset = -4; offset <= 2; offset++) captures.add(target + offset);
    }
    periods.set(clip.period, captures);
  }
  const snapshots = new Map();
  const lastInPeriod = new Map();
  const input = await trackingStream(base + '_tracking_extrapolated.jsonl', match, path.join(root, '.git'), trackingVersion);
  let lastKnown, previous;
  for await (const line of createInterface({ input, crlfDelay:Infinity })) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    const { frame:number, period } = frame;
    if (frame.timestamp == null) continue;
    lastInPeriod.set(period, number);
    if (previous?.period !== period || previous.frame + 1 !== number) lastKnown = null;
    previous = frame;
    if (frame.possession?.player_id != null || ['home team','away team'].includes(frame.possession?.group)) {
      lastKnown = frame;
    }
    if (!periods.get(period)?.has(number)) continue;
    const possession = lastKnown?.period === period && number - lastKnown.frame < 30 ? lastKnown.possession : frame.possession;
    snapshots.set(`${period}:${number}`, { ...frame, possession });
  }
  const eventFields = new Set(['event_type','frame_start','frame_end','period','team_id','end_type']);
  const events = parseCsv(await readFile(base + '_dynamic_events.csv', 'utf8'), eventFields)
    .filter(row => row.event_type === 'player_possession')
    .map(row => ({ start:Number(row.frame_start), end:Number(row.frame_end), period:Number(row.period),
      team:Number(row.team_id), shot:row.end_type === 'shot' }));
  const defenderIds = new Map([metadata.home_team, metadata.away_team].map(team => [team.id,
    new Set(metadata.players.filter(player => player.team_id === team.id && player.player_role?.name !== 'Goalkeeper').map(player => player.id))]));
  const scoreCache = new Map();
  function frameAt(clip, target) {
    return snapshots.get(`${clip.period}:${target}`) ?? snapshots.get(`${clip.period}:${target - 1}`)
      ?? snapshots.get(`${clip.period}:${target - 2}`);
  }
  function scoreAt(clip, target) {
    const key = `${clip.period}:${clip.team}:${target}`;
    if (!scoreCache.has(key)) {
      const localFrames = [-4,-3,-2,-1,0,1,2].map(offset => snapshots.get(`${clip.period}:${target + offset}`)).filter(Boolean);
      scoreCache.set(key, responseScores(localFrames, metadata, fitted, clip, undefined, [target])[0]);
    }
    return scoreCache.get(key);
  }
  const observations = {};
  for (const clip of clips) {
    const end = afterFrame(clip);
    const defenders = responseDefendingTeam(metadata, clip);
    const ids = defenderIds.get(defenders?.id);
    const found = {};
    // Use the closest available pre-action snapshot for each metric, without
    // assigning a defensive score while the defending team has possession.
    for (const target of baselineFrames(clip)) {
      const values = scoreAt(clip, target);
      for (const key of ['integrity','danger','epv']) {
        if (!(key in found) && Number.isFinite(values?.[key])) found[key] = values[key];
      }
      if (Object.keys(found).length === 3) break;
    }
    const before = found;
    const after = worstResponseScores(sampleFrames(clip).map(target => {
      const scores = scoreAt(clip, target);
      return scores?.epv > 0 ? null : scores;
    }));
    const coverage = ids ? responseCoverage(defensiveShape(frameAt(clip, clip.start), ids), defensiveShape(frameAt(clip, end), ids)) : null;
    const outcomeEnd = clip.last + 50;
    const observed = lastInPeriod.get(clip.period) >= outcomeEnd;
    observations[clip.id] = { before, after, coverage,
      regain:observed ? events.some(event => event.period === clip.period && event.team === defenders?.id
        && event.start >= clip.first && event.start <= outcomeEnd) : null,
      shot:observed ? events.some(event => event.period === clip.period && event.team === clip.team
        && event.shot && event.end >= clip.first && event.end <= outcomeEnd) : null,
    };
  }
  return observations;
}

if (!isMainThread) {
  const { match, clips, cacheFile } = workerData;
  const result = await analyzeMatch(match, clips);
  await writeFile(cacheFile, JSON.stringify(result));
  parentPort.postMessage(Object.keys(result).length);
} else {
  const { clips } = await attackingPatternCatalogue(root);
  const cache = process.argv[2];
  if (!cache) throw Error('Usage: node app/scripts/build-pattern-insights.mjs <scratch-directory>');
  await mkdir(cache, { recursive:true });
  const matches = [...new Set(clips.map(clip => clip.match))];
  const clipsByMatch = matches.map(match => clips.filter(clip => clip.match === match));
  const files = matches.map((match, index) => {
    const fingerprint = createHash('sha256').update(JSON.stringify([2, trackingVersion, clipsByMatch[index]])).digest('hex').slice(0,12);
    return path.resolve(cache, `${match}-${fingerprint}.json`);
  });
  const failures = [];
  let next = 0;
  await Promise.all(Array.from({ length:Math.min(availableParallelism(), 6) }, async () => {
    while (next < matches.length) {
      const index = next++;
      const match = matches[index], cacheFile = files[index];
      try {
        await readFile(cacheFile);
      } catch {
        try {
          await new Promise((resolve, reject) => {
            const worker = new Worker(new URL(import.meta.url), { workerData:{ match, clips:clipsByMatch[index], cacheFile } });
            worker.once('message', resolve);
            worker.once('error', reject);
            worker.once('exit', code => { if (code) reject(Error(`Worker exited with code ${code}`)); });
          });
        } catch (error) {
          failures.push(match);
          console.error(match, error.message);
          continue;
        }
      }
      console.log('Scored match', match);
    }
  }));
  if (failures.length) throw Error(`Tracking unavailable for ${failures.join(', ')}. Retry with the same scratch directory.`);
  const observations = Object.assign({}, ...await Promise.all(files.map(async file => JSON.parse(await readFile(file, 'utf8')))));
  if (clips.some(clip => !Object.hasOwn(observations, clip.id))) throw Error('Scratch files do not cover the current catalogue.');
  await writeFile(path.join(root, 'app/pattern-observations.json'), '{\n'+Object.entries(observations).map(([key, value]) =>
    `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n')+'\n}\n');
}
