import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { attackingPatternCatalogue, classifyPatterns } from '../attacking-patterns.mjs';
import { passingData } from '../passing-data.mjs';
import { buildIntegrity, FREE_DANGER } from '../public/integrity.js';
import { responseScores } from '../public/response-metrics.js';
import { summarizePattern, worstResponseScores } from '../pattern-insights.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('the real annotations provide all nine patterns and exact 15-second clip windows', async () => {
  const { types, clips } = await attackingPatternCatalogue(root);
  assert.equal(types.length, 9);
  for (const [type] of types) assert.ok(clips.some(clip => clip.type === type), type);
  assert.equal(new Set(clips.map(clip => clip.id)).size, clips.length);
  for (const clip of clips) {
    assert.equal(clip.first - clip.start, 10);
    assert.equal(clip.end - clip.start + 1, 150);
    assert.ok(clip.last <= clip.end);
    assert.equal(new Set(clip.players).size, clip.players.length);
    assert.ok(clip.players.length > 0);
    if (clip.type === 'third-man') assert.equal(clip.players.length, 3);
  }
});

test('direct long passes include failed attempts and apply the criteria at release', () => {
  const pass = {
    event_type:'player_possession', event_id:'1', frame_start:'100', frame_end:'110', period:'1',
    team_id:'1', player_id:'10', player_targeted_id:'11', end_type:'pass', pass_outcome:'unsuccessful',
    third_start:'defensive_third', third_end:'defensive_third', x_end:'-40', y_end:'0',
    player_targeted_x_pass:'-10', player_targeted_y_pass:'0', player_targeted_position:'CF',
  };
  const bounds = new Map([[1, { start:0, end:400 }]]);
  const direct = overrides => classifyPatterns([{ ...pass, ...overrides }], bounds, 1)
    .filter(clip => clip.type === 'direct-long-pass');
  const [clip] = direct({});
  assert.deepEqual(clip.players, [10, 11]);
  assert.equal(clip.first, 110);
  for (const overrides of [
    { third_end:'middle_third' }, { player_targeted_x_pass:'-11' }, { player_targeted_x_pass:'-75' },
    { player_targeted_y_pass:'31' }, { player_targeted_position:'CB' },
  ]) assert.equal(direct(overrides).length, 0);
});

test('third-man runs require a quick link pass and a run underway before the link receives', () => {
  const phase = { period:'1', team_id:'1', phase_index:'2' };
  const possession = (id, first, last, target) => ({
    ...phase, event_type:'player_possession', event_id:id, player_id:id,
    frame_start:first, frame_end:last, player_targeted_id:target, end_type:'pass', pass_outcome:'successful',
  });
  const a = possession('1', '100', '110', '2');
  const b = possession('2', '120', '150', '3');
  const c = possession('3', '160', '170', '4');
  const run = { ...phase, event_type:'off_ball_run', event_id:'run', player_id:'3',
    frame_start:'119', frame_end:'160' };
  const bounds = new Map([[1, { start:0, end:400 }]]);
  const thirdMan = (runner = run, link = b) => classifyPatterns([a, link, c, runner], bounds, 1)
    .filter(clip => clip.type === 'third-man');
  const [clip] = thirdMan();
  assert.deepEqual(clip.players, [1, 2, 3]);
  assert.equal(clip.first, 110);
  assert.equal(clip.last, 160);
  assert.equal(thirdMan({ ...run, frame_start:'120' }).length, 0);
  assert.equal(thirdMan(run, { ...b, frame_end:'151' }).length, 0);
});

test('pattern insights pick independent worst values and expose missing pairs', () => {
  const worst = worstResponseScores([
    { integrity:0.5, danger:0.2, epv:-0.08 },
    null,
    { integrity:0.7, danger:0.3, epv:-0.06 },
    { integrity:null, danger:0.1, epv:-0.12 },
  ]);
  assert.deepEqual(worst, { integrity:0.5, danger:0.3, epv:-0.12 });
  const clips = [{ id:'first',match:1 }, { id:'second',match:1 }, { id:'third',match:1 }];
  const data = {
    first:{ before:{ integrity:0.8, danger:0.1, epv:-0.04 }, after:worst, coverage:'compacted' },
    second:{ before:{ epv:-0.03 }, after:worst, coverage:'compacted' },
    third:{ before:{ integrity:0.8, danger:0.1, epv:-0.04 }, after:{}, coverage:'mixed' },
  };
  const summary = summarizePattern(clips,data);
  assert.equal(summary.metrics.integrity.n,1);
  assert.equal(summary.metrics.integrity.missingBaseline,1);
  assert.equal(summary.metrics.integrity.missingClip,1);
  assert.ok(Math.abs(summary.metrics.integrity.median - (-0.3)) < 1e-9);
  assert.equal(summary.coverage[0].metrics.epv.n,2);
  assert.equal(summary.coverage[0].metrics.integrity.n,1);
});

test('response samples use carry-aware protection, extended danger and ball EPV', async () => {
  const demo = JSON.parse(await readFile(new URL('../public/demo.json', import.meta.url), 'utf8'));
  const { frames, metadata } = demo;
  const fitted = { ...await passingData(root, metadata.id, metadata), onBall:[] };
  const roster = new Map(metadata.players.map(player => [player.id, player.team_id]));
  const i = frames.findIndex((frame, index) => index >= 2 && frame.possession?.player_id
    && frame.player_data.some(player => player.player_id === frame.possession.player_id
      && Math.hypot(player.x - frame.ball_data?.x, player.y - frame.ball_data?.y) <= 1.5));
  assert.ok(i >= 2, 'demo has an on-ball frame');
  const frame = frames[i], clip = { start:frame.frame, period:frame.period, team:roster.get(frame.possession.player_id) };
  const result = responseScores(frames, metadata, fitted, clip);
  assert.equal(result.length, 15);
  const model = buildIntegrity(frame, frames[i - 2], frames[i + 2], metadata, fitted);
  assert.ok(model.carrier);
  assert.deepEqual(FREE_DANGER, { ahead:3, top:2 });
  assert.deepEqual(result[0], { integrity:model.grid().integrity, danger:model.freeDanger().danger, epv:-model.ballValue });
  assert.notEqual(result[0].integrity,
    buildIntegrity(frame, frames[i - 2], frames[i + 2], metadata, { ...fitted, carryModel:null }).grid({ metricsOnly:true }).integrity);
  const opposingTeam = clip.team === metadata.home_team.id ? metadata.away_team.id : metadata.home_team.id;
  const regained = responseScores([frame], metadata, fitted, { ...clip, team:opposingTeam })[0];
  assert.equal(regained.integrity, null);
  assert.equal(regained.danger, null);
  assert.ok(regained.epv > 0);
  const eventCarrier = frame.player_data.find(player => roster.get(player.player_id) === opposingTeam);
  const afterEventRegain = responseScores([frame], metadata, { ...fitted, onBall:[{
    player_id:eventCarrier.player_id, team:opposingTeam, period:frame.period, start:frame.frame, end:frame.frame,
  }] }, clip)[0];
  assert.equal(afterEventRegain.integrity, null);
  assert.equal(afterEventRegain.danger, null);
  assert.ok(afterEventRegain.epv > 0);
});
