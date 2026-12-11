const SHAPES = {
  high_block: '#e8b16e', medium_block: '#8bbde8', low_block: '#b8a2e0',
  chaotic: '#e8956e', defending_direct: '#92cfbe', defending_set_play: '#d9a7c6',
  defending_transition: '#ead38b', defending_quick_break: '#a6ce7c',
};
const FALLBACK = ['#92cfbe', '#e8ba91', '#adb9e1', '#d5b2dc'];
const nameOf = shape => shape ? shape.replaceAll('_', ' ') : 'No shape tag';
function colorOf(shape) {
  if (!shape) return '#697876';
  const index = [...shape].reduce((sum, letter) => sum + letter.charCodeAt(0), 0);
  return SHAPES[shape] ?? FALLBACK[index % FALLBACK.length];
}

function drawPitch(canvas, frame) {
  const ctx = canvas.getContext('2d');
  ctx.setTransform(7.5, 0, 0, 7.5, 420, 285);
  ctx.fillStyle = '#142b27';
  ctx.fillRect(-56, -38, 112, 76);
  ctx.strokeStyle = '#61857a';
  ctx.lineWidth = 0.23;
  ctx.strokeRect(-52.5, -34, 105, 68);
  ctx.strokeRect(-52.5, -20.16, 16.5, 40.32);
  ctx.strokeRect(36, -20.16, 16.5, 40.32);
  ctx.beginPath();
  ctx.moveTo(0, -34);
  ctx.lineTo(0, 34);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 9.15, 0, Math.PI * 2);
  ctx.stroke();
  for (const [x, y, attacking] of frame.players) {
    ctx.fillStyle = attacking ? '#f1bc85' : '#9ae1cd';
    ctx.beginPath();
    ctx.arc(x, -y, 0.95, 0, Math.PI * 2);
    ctx.fill();
  }
  if (frame.ball) {
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(frame.ball[0], -frame.ball[1], 0.55, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawChart(canvas, clip, frame, metric, color) {
  const ctx = canvas.getContext('2d');
  const { width, height } = canvas;
  const samples = clip.frames;
  const duration = samples.at(-1).t || 1;
  const values = samples.flatMap(sample => sample.scores ? [sample.scores[metric]] : []);
  const low = Math.min(...values);
  const high = Math.max(...values);
  ctx.clearRect(0, 0, width, height);
  const x = t => 12 + (width - 24) * t / duration;
  const y = v => height - 12 - (height - 24) * (high > low ? (v - low) / (high - low) : 0.5);
  if (clip.exactWindow) {
    ctx.fillStyle = '#7fb8a228';
    ctx.fillRect(x(clip.start), 0, x(clip.end) - x(clip.start), height);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  let connected = false;
  for (const sample of samples) {
    if (!sample.scores) { connected = false; continue; }
    if (connected) ctx.lineTo(x(sample.t), y(sample.scores[metric]));
    else ctx.moveTo(x(sample.t), y(sample.scores[metric]));
    connected = true;
  }
  ctx.stroke();
  ctx.strokeStyle = '#81938d';
  ctx.beginPath();
  ctx.moveTo(x(frame.t), 0);
  ctx.lineTo(x(frame.t), height);
  ctx.stroke();
}

export function showExamples(pattern, trigger) {
  const dialog = document.createElement('dialog');
  dialog.className = 'examples-dialog';
  dialog.innerHTML = `
    <header><div><p class="eyebrow">Tracking replay</p><h2 id="replay-title"></h2></div>
      <button class="jump" data-close aria-label="Close examples">Close</button></header>
    <div class="replay-nav"><button class="jump" data-prev>Previous</button>
      <span data-counter></span><button class="jump" data-next>Next</button></div>
    <p data-status role="status"></p>
    <div data-view hidden>
      <p data-meta></p>
      <canvas width="840" height="570" data-pitch aria-label="Player and ball positions"></canvas>
      <div class="replay-controls"><button class="jump" data-play>Play</button>
        <input data-seek type="range" min="0" value="0" step="0.05" aria-label="Replay time">
        <output data-time></output></div>
      <div data-shapes class="shape-timeline" aria-hidden="true"></div>
      <p data-shape></p><p data-change></p>
      <div class="replay-charts">
        <figure><figcaption data-danger>Danger</figcaption><canvas width="420" height="100" data-d-chart aria-label="Danger across the replay"></canvas></figure>
        <figure><figcaption data-integrity>Integrity</figcaption><canvas width="420" height="100" data-i-chart aria-label="Integrity across the replay"></canvas></figure>
      </div>
    </div>`;
  const el = selector => dialog.querySelector(selector);
  const seek = el('[data-seek]');
  const play = el('[data-play]');
  const status = el('[data-status]');
  const view = el('[data-view]');
  let index = 0, clip, timer, request;
  const signed = value => `${value >= 0 ? '+' : ''}${value.toFixed(3)}`;
  dialog.setAttribute('aria-labelledby', 'replay-title');
  el('h2').textContent = pattern.name;

  function render() {
    const time = Number(seek.value);
    const frame = clip.frames.findLast(sample => sample.t <= time) ?? clip.frames[0];
    el('[data-time]').value = `${time.toFixed(1)} s`;
    el('[data-shape]').textContent = `Defensive shape · ${nameOf(frame.shape)}`;
    el('[data-shape]').style.borderColor = colorOf(frame.shape);
    const timeline = el('[data-shapes]');
    timeline.style.setProperty('--replay-position', (100 * time / (Number(seek.max) || 1)) + '%');
    drawPitch(el('[data-pitch]'), frame);
    for (const [metric, label, selector, color] of [
      [0, 'Danger', 'd', '#f1bc85'], [1, 'Integrity', 'i', '#9ae1cd'],
    ]) {
      el(`[data-${label.toLowerCase()}]`).textContent = frame.scores
        ? `${label} · ${frame.scores[metric].toFixed(3)}` : `${label} · unavailable`;
      drawChart(el(`[data-${selector}-chart]`), clip, frame, metric, color);
    }
  }

  function pause() {
    clearInterval(timer);
    timer = undefined;
    play.textContent = 'Play';
  }

  async function load() {
    pause();
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    el('[data-counter]').textContent = `${index + 1} / ${pattern.examples.length}`;
    el('[data-prev]').disabled = el('[data-next]').disabled = pattern.examples.length < 2;
    view.hidden = true;
    status.textContent = 'Loading replay…';
    try {
      const response = await fetch(`/examples/${pattern.examples[index]}.json`, { signal });
      if (!response.ok) throw new Error('Replay unavailable');
      const loaded = await response.json();
      if (signal.aborted) return;
      clip = loaded;
      seek.max = clip.frames.at(-1).t;
      seek.value = 0;
      el('[data-meta]').textContent = `${clip.attack} attacking · ${clip.defense} defending · ${clip.clock}`;
      el('[data-change]').textContent = clip.change
        ? `During the move · Danger ${signed(clip.change[0])} · Integrity ${signed(clip.change[1])}`
        : 'Move-window change unavailable for this example.';
      el('[data-shapes]').replaceChildren(...clip.frames.slice(0, -1).map((sample, i) => {
        const segment = document.createElement('span');
        segment.style.background = colorOf(sample.shape);
        segment.style.flexGrow = clip.frames[i + 1].t - sample.t;
        segment.title = nameOf(sample.shape);
        return segment;
      }));
      status.textContent = '';
      view.hidden = false;
      render();
    } catch (error) {
      if (!signal.aborted) status.textContent = 'This replay could not load.';
    }
  }

  seek.addEventListener('input', render);
  play.addEventListener('click', () => {
    if (timer) { pause(); return; }
    if (Number(seek.value) >= Number(seek.max)) seek.value = 0;
    const start = performance.now() - Number(seek.value) * 1000;
    play.textContent = 'Pause';
    timer = setInterval(() => {
      seek.value = Math.min((performance.now() - start) / 1000, Number(seek.max));
      render();
      if (Number(seek.value) >= Number(seek.max)) pause();
    }, 50);
  });
  for (const [selector, step] of [['[data-prev]', -1], ['[data-next]', 1]]) {
    el(selector).addEventListener('click', () => {
      index = (index + step + pattern.examples.length) % pattern.examples.length;
      load();
    });
  }
  el('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    pause();
    request?.abort();
    dialog.remove();
    if (trigger.isConnected) trigger.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  load();
}
