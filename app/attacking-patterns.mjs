import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { parseCsv } from './csv.mjs';

export const patternTypes = [
  ['behind', 'Off the ball run'], ['overlap', 'Overlap'], ['underlap', 'Underlap'],
  ['line-pass', 'Line breaking pass'], ['direct-long-pass', 'Direct long pass'], ['carry', 'Defender beating carries'],
  ['cutback', 'Cutback'], ['one-two', '1-2s'], ['third-man', 'Third man runs'],
];

const yes = value => value === 'True';
const number = value => value == null || value === '' ? NaN : Number(value);
const start = row => number(row.frame_start);
const end = row => number(row.frame_end);
const advance = row => number(row.x_end) - number(row.x_start);
const option = row => ['predicted_passing_option', 'passing_option_at_start', 'targeted', 'received'].some(key => yes(row[key]));
const forwardPass = row => number(row.player_targeted_x_reception || row.player_targeted_x_pass) > number(row.x_end);
const forwards = new Set(['CF', 'LF', 'RF', 'LW', 'RW', 'LM', 'RM']);
function directLongPass(row) {
  if (row.end_type !== 'pass' || (row.third_end || row.third_start) !== 'defensive_third'
      || !row.player_targeted_id || !forwards.has(row.player_targeted_position)) return false;
  const dx = number(row.player_targeted_x_pass) - number(row.x_end);
  const dy = number(row.player_targeted_y_pass) - number(row.y_end);
  // Match main's forward cone of 45 degrees either side of the attacking axis.
  return dx > 0 && Math.abs(dy) <= dx && Math.hypot(dx, dy) >= 30;
}
const breaksLine = row => forwardPass(row) && row.furthest_line_break_type === 'through';
function clockAt(row, frame) {
  const components = row.time_start?.split(':').map(Number) ?? [];
  if (!components.length || !components.every(Number.isFinite)) return row.time_start;
  const seconds = components.reduce((total, component) => total * 60 + component, 0) + (frame - start(row)) / 10;
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

const sameAttack = (a, b) => a && b && a.period === b.period && a.team_id === b.team_id && a.phase_index === b.phase_index;
const completedPass = (a, b) => sameAttack(a, b) && a.end_type === 'pass' && a.pass_outcome === 'successful'
  && a.player_targeted_id === b.player_id && start(b) >= end(a) && start(b) - end(a) <= 50;

export function classifyPatterns(events, bounds, match) {
  const rows = events.filter(row => row.team_in_possession_phase_type !== 'set_play');
  const possessions = rows.filter(row => row.event_type === 'player_possession').sort((a, b) => start(a) - start(b));
  const runs = rows.filter(row => row.event_type === 'off_ball_run');
  const byPossession = new Map(), runsByPlayer = new Map(), cutbacks = new Map();
  const clips = [];
  function add(type, row, first, last, players) {
    const period = Number(row.period), window = bounds.get(period);
    const clipStart = first - 10, clipEnd = clipStart + 149;
    if (!window || clipStart < window.start || clipEnd > window.end || !(first <= last && last <= clipEnd)) return;
    clips.push({ id:`${match}:${type}:${row.event_id}`, type, match, period, team:Number(row.team_id),
      teamName:row.team_shortname, time:clockAt(row, first), first, last, start:clipStart, end:clipEnd,
      players:[...new Set(players.filter(Boolean).map(Number))] });
  }
  for (const row of rows) {
    const key = row.associated_player_possession_event_id;
    if (row.event_type === 'on_ball_engagement') {
      const engagements = byPossession.get(key) ?? [];
      engagements.push(row);
      byPossession.set(key, engagements);
    }
    if (row.event_type !== 'passing_option' || !option(row)) continue;
    // An option available for a low cross pulled back from a wide, advanced ball carrier.
    const x = number(row.player_in_possession_x_start), y = number(row.player_in_possession_y_start);
    const receiverX = number(row.x_start), receiverY = number(row.y_start);
    if (!(x >= 40 && Math.abs(y) >= 8 && receiverX >= 32 && receiverX <= x - 2
        && Math.abs(receiverY) <= 13 && Math.abs(receiverY) < Math.abs(y))) continue;
    const options = cutbacks.get(key) ?? [];
    options.push(row);
    cutbacks.set(key, options);
  }
  for (const options of cutbacks.values()) {
    options.sort((a, b) => start(a) - start(b));
    const groups = [];
    for (const row of options) {
      const previous = groups.at(-1);
      if (previous && start(row) - start(previous[0]) <= 10) previous.push(row);
      else groups.push([row]);
    }
    for (const [first, ...others] of groups) {
      add('cutback', first, start(first), Math.max(...[first, ...others].map(end)),
        [first.player_in_possession_id, first.player_id, ...others.map(row => row.player_id)]);
    }
  }
  for (const run of runs) {
    const key = `${run.period}:${run.player_id}`;
    const playerRuns = runsByPlayer.get(key) ?? [];
    playerRuns.push(run);
    runsByPlayer.set(key, playerRuns);
    if (!run.player_in_possession_id || run.player_in_possession_id === run.player_id || !option(run)) continue;
    const kind = run.event_subtype;
    if (kind === 'overlap' || kind === 'underlap') {
      add(kind, run, start(run), end(run), [run.player_id]);
    } else if (kind === 'behind' && advance(run) > 0 && (yes(run.break_defensive_line)
      || (number(run.x_start) <= number(run.last_defensive_line_x_start)
        && number(run.x_end) > number(run.last_defensive_line_x_end)))) {
      add('behind', run, start(run), end(run), [run.player_id]);
    }
  }
  for (const [i, a] of possessions.entries()) {
    const [b, c] = [possessions[i + 1], possessions[i + 2]];
    const engagements = byPossession.get(a.event_id) ?? [];
    const close = row => number(row.interplayer_distance_min) <= 3;
    if (yes(a.carry) && advance(a) > 0 && engagements.some(row => close(row)
      && (yes(row.beaten_by_possession) || yes(row.beaten_by_movement)))) {
      add('carry', a, start(a), end(a), [a.player_id]);
    }
    if (directLongPass(a)) {
      const flightEnd = b?.period === a.period && start(b) >= end(a) && start(b) - end(a) <= 50
        ? start(b) : end(a) + 10;
      add('direct-long-pass', a, end(a), flightEnd, [a.player_id, a.player_targeted_id]);
    }
    if (!completedPass(a, b)) continue;
    if (breaksLine(a)) add('line-pass', a, end(a), start(b), [a.player_id, b.player_id]);
    if (!completedPass(b, c) || end(b) - start(b) > 30) continue;
    if (a.player_id === c.player_id) {
      const run = (runsByPlayer.get(`${a.period}:${a.player_id}`) ?? []).find(row => sameAttack(a, row)
        && yes(row.give_and_go) && start(row) >= end(a) - 5 && start(row) <= end(b)
        && end(row) >= start(c) - 20);
      if (run && number(c.x_start) > number(a.x_end)) {
        add('one-two', a, end(a), start(c), [a.player_id, b.player_id]);
      }
    } else if (a.player_id !== b.player_id && b.player_id !== c.player_id
        && forwardPass(b) && (breaksLine(a) || breaksLine(b)) && engagements.some(close)) {
      const run = (runsByPlayer.get(`${a.period}:${c.player_id}`) ?? []).find(row => sameAttack(a, row)
        && yes(row.received) && advance(row) > 0 && number(row.speed_avg) >= 16
        && start(row) >= end(a) - 30 && start(row) <= start(b) + 5 && end(row) >= start(c) - 20);
      if (run) add('third-man', a, Math.min(start(run), end(a)), start(c), [a.player_id, b.player_id, c.player_id]);
    }
  }
  return clips.sort((a, b) => a.first - b.first);
}

const eventColumns = new Set(`event_id event_type event_subtype frame_start frame_end period team_id team_shortname time_start
 team_in_possession_phase_type phase_index end_type pass_outcome player_id player_targeted_id player_targeted_x_reception
 player_targeted_x_pass player_targeted_y_pass player_targeted_position third_start third_end furthest_line_break_type x_start x_end y_start y_end predicted_passing_option passing_option_at_start targeted
 received associated_player_possession_event_id player_in_possession_x_start player_in_possession_y_start player_in_possession_id
 break_defensive_line last_defensive_line_x_start last_defensive_line_x_end interplayer_distance_min carry beaten_by_possession
 beaten_by_movement give_and_go speed_avg`.split(/\s+/));

export async function attackingPatternCatalogue(root) {
  const directory = path.join(root, 'data/matches');
  const clips = [];
  for (const id of (await readdir(directory)).filter(name => /^\d+$/.test(name)).sort()) {
    const base = path.join(directory, id, id);
    const [events, phases] = await Promise.all([
      readFile(base + '_dynamic_events.csv', 'utf8'), readFile(base + '_phases_of_play.csv', 'utf8'),
    ]);
    const bounds = new Map();
    for (const row of parseCsv(phases)) {
      const period = Number(row.period), range = bounds.get(period);
      bounds.set(period, { start:Math.min(range?.start ?? Infinity, start(row)),
        end:Math.max(range?.end ?? -Infinity, end(row)) });
    }
    clips.push(...classifyPatterns(parseCsv(events, eventColumns), bounds, Number(id)));
  }
  return { types:patternTypes, clips };
}
