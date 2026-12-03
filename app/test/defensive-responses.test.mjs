import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { attackingPatternCatalogue } from '../attacking-patterns.mjs';
import { passingData } from '../passing-data.mjs';
import { buildIntegrity, FREE_DANGER } from '../public/integrity.js';
import { responseScores } from '../public/response-metrics.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('the real annotations provide all eight patterns and exact 15-second clip windows', async () => {
  const { types, clips } = await attackingPatternCatalogue(root);
  assert.equal(types.length, 8);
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
