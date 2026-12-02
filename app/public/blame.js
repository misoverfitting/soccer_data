import { clipSamples, reachablePositions } from './optimizer-path.js';

export function blameSamples(frames, meta, physical) {
  const byFrame = new Map(frames.map((frame, index) => [frame.frame, { frame, index }]));
  return clipSamples(frames, meta, physical).map((sample, i, samples) => {
    const prior = samples[i - 1];
    if (!sample.scene || !prior?.scene || sample.frame - prior.frame !== 10
        || sample.period !== prior.period || sample.team !== prior.team) return null;
    const start = byFrame.get(prior.frame);
    const end = byFrame.get(sample.frame);
    const previousFrame = byFrame.get(prior.frame - 2)?.frame;
    const previous = new Map(previousFrame?.period === prior.period
      ? previousFrame.player_data?.map(player => [player.player_id, player]) : []);
    const { scene } = sample;
    const defenders = scene.defenders.map(profile => {
      const { x, y } = sample.tracked.get(profile.id) ?? {};
      const from = prior.tracked.get(profile.id);
      const earlier = previous.get(profile.id);
      const momentum = Number.isFinite(earlier?.x) && Number.isFinite(earlier?.y) ? earlier : null;
      const reachable = from && profile.id !== sample.keeper.id
        ? reachablePositions(from, momentum, profile, scene) : [];
      return { ...profile, x, y, reachable: reachable.length ? reachable : undefined };
    });
    if (!defenders.some(player => player.reachable) || defenders.some(({ x, y }) =>
      !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > scene.pitchLength / 2
      || Math.abs(y) > scene.pitchWidth / 2)) return null;
    return { start: start.index, end: end.index, second: sample.second, team: sample.team,
      period: sample.period, from: prior.tracked, actual: sample.tracked,
      scene: { ...scene, defenders, searchGridStep: 4 } };
  });
}

export function rankBlame(samples, results) {
  const runs = [];
  const active = new Map();
  for (const [i, sample] of samples.entries()) {
    for (const result of results[i] ?? []) {
      const { id, impact } = result;
      const last = active.get(id);
      const continues = last?.end === sample.start && last.team === sample.team && last.period === sample.period;
      const run = continues ? last : { id, start: sample.start, team: sample.team,
        period: sample.period, moves: [], total: 0 };
      run.end = sample.end;
      run.total += impact;
      run.moves.push({ ...result, index: sample.end, from: sample.from.get(id), actual: sample.actual.get(id) });
      if (!continues) runs.push(run);
      active.set(id, run);
    }
  }
  // Favor sustained impact, with a spot for an exceptional isolated move.
  const ranked = runs.sort((a, b) => b.total - a.total || b.moves.length - a.moves.length);
  const top = ranked.slice(0, 10);
  const isolated = ranked.find(run => run.moves.length === 1);
  if (!isolated || top.includes(isolated)) return top;
  const strongerMoves = ranked.reduce((count, run) =>
    count + run.moves.filter(move => move.impact > isolated.total).length, 0);
  if (strongerMoves < 10) {
    isolated.standout = true;
    top[9] = isolated;
  }
  return top;
}

export function blameReplayPhase(hold, now, duration) {
  if (!hold) return { progress: 0, opacity: 0 };
  const elapsed = Math.max(0, now - hold.started);
  return { progress: Math.min(1, elapsed / 450),
    opacity: Math.max(0, Math.min(1, (duration - elapsed) / 650)) };
}
