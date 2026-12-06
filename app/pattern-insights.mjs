const metrics = ['integrity', 'danger', 'epv'];
const finite = Number.isFinite;

export function hasCompletePatternScores(observation) {
  return metrics.every(key => finite(observation?.before?.[key]) && finite(observation?.after?.[key]));
}

export function worstResponseScores(samples) {
  return Object.fromEntries(metrics.map(key => {
    const values = samples.map(sample => sample?.[key]).filter(finite);
    return [key, values.length ? (key === 'danger' ? Math.max(...values) : Math.min(...values)) : null];
  }));
}
const median = values => {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null;
};

export function defensiveShape(frame, defenderIds) {
  if (!finite(frame?.ball_data?.x) || !finite(frame?.ball_data?.y)) return null;
  const defenders = (frame.player_data ?? []).filter(player =>
    defenderIds.has(player.player_id) && finite(player.x) && finite(player.y));
  if (defenders.length < 8) return null;
  const ball = frame.ball_data;
  let spread = 0;
  for (const [i, player] of defenders.entries()) {
    for (const teammate of defenders.slice(i + 1)) spread += Math.hypot(player.x - teammate.x, player.y - teammate.y);
  }
  return {
    spread: spread / (defenders.length * (defenders.length - 1) / 2),
    support: defenders.filter(player => Math.hypot(player.x - ball.x, player.y - ball.y) <= 8).length,
  };
}

export function responseCoverage(before, after) {
  if (!before || !after) return null;
  const spread = after.spread - before.spread;
  const support = after.support - before.support;
  if (spread <= 1 && (support > 0 || (support === 0 && spread <= -1))) return 'compacted';
  if (spread >= 1 && (support < 0 || (support === 0 && spread >= 2))) return 'stretched';
  return 'mixed';
}

function metricSummary(rows, key) {
  const pairs = rows.filter(row => finite(row.before?.[key]) && finite(row.after?.[key]));
  const deltas = pairs.map(row => row.after[key] - row.before[key]);
  const average = deltas.length ? deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length : null;
  return { n:pairs.length, median:median(deltas), average,
    missingBaseline:rows.filter(row => !finite(row.before?.[key])).length,
    missingClip:rows.filter(row => finite(row.before?.[key]) && !finite(row.after?.[key])).length };
}

export function summarizePattern(clips, observations) {
  const rows = clips.map(clip => observations[clip.id] ?? {});
  const outcome = (group, key) => {
    const known = group.filter(row => typeof row[key] === 'boolean');
    return { n:known.length, count:known.filter(row => row[key]).length };
  };
  return {
    clips:clips.length, matches:new Set(clips.map(clip => clip.match)).size,
    metrics:Object.fromEntries(metrics.map(key => [key, metricSummary(rows, key)])),
    coverage:['compacted','stretched','mixed'].map(key => {
      const ids = clips.filter(clip => observations[clip.id]?.coverage === key);
      const group = ids.map(clip => observations[clip.id]);
      const paired = ids.map(clip => {
        const row = observations[clip.id];
        return { id:clip.id, delta:finite(row.before?.epv) && finite(row.after?.epv) ? row.after.epv - row.before.epv : null };
      }).filter(row => finite(row.delta)).sort((a, b) => a.delta - b.delta);
      const example = paired[Math.floor(paired.length / 2)]?.id ?? ids[0]?.id ?? null;
      return { key, clips:group.length, example, metrics:Object.fromEntries(metrics.map(metric => [metric, metricSummary(group, metric)])),
        regain:outcome(group, 'regain'), shot:outcome(group, 'shot') };
    }),
  };
}
