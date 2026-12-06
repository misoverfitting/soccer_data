import { buildIntegrity } from './integrity.js';
import { possessionSource } from './possession.js';

export function responseDefendingTeam(meta, clip) {
  if (clip.team === meta.home_team.id) return meta.away_team;
  if (clip.team === meta.away_team.id) return meta.home_team;
  return null;
}

export function responseScores(frames, meta, fitted, clip, onSample = () => {}, targets = Array.from({length:15}, (_, second) => clip.start + second * 10)) {
  const roster = new Map(meta.players.map(player => [player.id, player.team_id]));
  const defendingTeam = responseDefendingTeam(meta, clip)?.id;
  const possessionTeams = { 'home team':meta.home_team.id, 'away team':meta.away_team.id };
  const samples = [];
  let index = 0;
  for (const [second, target] of targets.entries()) {
    while (index + 1 < frames.length && frames[index + 1].frame <= target) index++;
    const frame = frames[index];
    let values = null;
    if (frame && frame.period === clip.period && Math.abs(frame.frame - target) <= 2) {
      const previous = possessionSource(frames, index).index;
      const event = fitted.onBall?.findLast(row => row.period === frame.period
        && row.start <= frame.frame && frame.frame <= row.end);
      const eventGroup = event && Object.keys(possessionTeams).find(group => possessionTeams[group] === event.team);
      const possession = eventGroup ? { player_id:event.player_id, group:eventGroup } : frames[previous]?.possession;
      const possessionTeam = roster.get(possession?.player_id) ?? possessionTeams[possession?.group];
      if (defendingTeam != null && (possessionTeam === clip.team || possessionTeam === defendingTeam)) {
        const model = buildIntegrity({ ...frame, possession }, frames[index - 2], frames[index + 2], meta, fitted);
        if (!model.reason) {
          const defending = possessionTeam === clip.team;
          values = {
            integrity:defending ? model.grid({ metricsOnly:true }).integrity : null,
            danger:defending ? model.freeDanger().danger : null,
            epv:defending ? -model.ballValue : model.ballValue,
          };
        }
      }
    }
    samples.push(values);
    onSample(second, values);
  }
  return samples;
}
