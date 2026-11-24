// One worker per model version. It computes every frame of the loaded clip, starting at the playhead
// ("focus") and working forwards, and sends back all six surfaces quantised to Int16 (value × 32767),
// plus the frame's one-action and two-action integrity and both danger scores.
import {createModel} from './model.js';

let model = null, version = null, states = [], done = [], clipId = -1, focus = 0, busy = false;

self.onmessage = e => {
  const m = e.data;
  if (m.type === 'init') { model = createModel(m.models); version = m.version; }
  else if (m.type === 'clip') { clipId = m.clipId; states = m.states; done = new Array(states.length).fill(false); focus = 0; schedule(); }
  else if (m.type === 'focus' && m.clipId === clipId) { focus = m.i; schedule(); }
};

function nextIndex() {
  for (let k = 0; k < states.length; k++) { const i = (focus + k) % states.length; if (!done[i]) return i; }
  return -1;
}
function schedule() { if (!busy) { busy = true; setTimeout(step, 0); } }
function step() {
  busy = false;
  const i = nextIndex();
  if (i < 0 || !model) return;
  done[i] = true;
  const s = states[i];
  if (!s) self.postMessage({clipId, version, i, q: null, integrity: null, danger: null});
  else {
    const out = model.compute(s, version), N = model.N, q = new Int16Array(7 * N);
    const put = (arr, off) => { for (let k = 0; k < N; k++) q[off + k] = Math.round(Math.max(-1, Math.min(1, arr[k])) * 32767); };
    put(out.pAtt, 0); put(out.pSucc, N); put(out.value, 2 * N); put(out.gain, 3 * N); put(out.protect, 4 * N); put(out.keepView, 5 * N);
    let integrity2 = null;
    if (version === 'v3') {
      const lookahead = model.integrityTwoActions(s, out);
      integrity2 = lookahead.integrity;
      put(lookahead.protect, 6 * N);
    }
    // danger: the frame's score, the attackers behind it, and each attacker's projected spot and share of it
    // (attacking frame, player ids). ext = Section 8f (top two free attackers, 3 s ahead); d8 = Section 8d (most dangerous, 1 s ahead)
    const pack = (D, who, list) => Number.isFinite(D) ? {D, who: who.map(i => s.ids[i]),
      list: list.map(a => ({id: s.ids[a.i], x: a.x, y: a.y, c: a.contrib, def: a.def >= 0 ? s.ids[a.def] : null}))} : null;
    const danger = {ext: pack(out.dangerExt, out.dangerExtWho, out.dangerExtList),
                    d8: pack(out.danger, out.dangerWho >= 0 ? [out.dangerWho] : [], out.dangerList)};
    self.postMessage({clipId, version, i, q, vBall: out.vBall, integrity: out.integrity, integrity2, danger, carrier: out.carrier}, [q.buffer]);
  }
  schedule();
}
