import { buildIntegrity } from './integrity.js';
import { possessionSource } from './possession.js';

export function responseScores(frames, meta, fitted, clip, onSample = () => {}) {
  const roster = new Map(meta.players.map(player => [player.id, player.team_id]));
  const samples = [];
  let index = 0;
  for (let second = 0; second < 15; second++) {
    const target = clip.start + second * 10;
    while (index + 1 < frames.length && frames[index + 1].frame <= target) index++;
    const frame = frames[index];
    let values = null;
    if (frame && frame.period === clip.period && Math.abs(frame.frame - target) <= 2) {
      const previous = possessionSource(frames, index).index;
      const possession = frames[previous]?.possession;
      const team = roster.get(possession?.player_id)
        ?? ({ 'home team':meta.home_team.id, 'away team':meta.away_team.id })[possession?.group];
      // Keep the comparison on the selected attack; a turnover breaks the plotted line.
      if (team === clip.team) {
        const model = buildIntegrity({ ...frame, possession }, frames[index - 2], frames[index + 2], meta, fitted);
        if (!model.reason) values = {
          integrity:model.grid({ metricsOnly:true }).integrity,
          danger:model.freeDanger().danger,
          epv:model.ballValue,
        };
      }
    }
    samples.push(values);
    onSample(second, values);
  }
  return samples;
}
