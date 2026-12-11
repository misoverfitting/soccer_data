import { showExamples } from './examples.mjs';

const teamSelect = document.querySelector('#team');
const report = document.querySelector('#report');
const intro = document.querySelector('#intro');
const pct = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', minimumFractionDigits: 3, maximumFractionDigits: 3 });
const metrics = { high: 'High danger', shots: 'Shot within 10 s', regains: 'Regain within 5 s' };
const escape = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const ratio = (data, key) => {
  const denominator = key === 'high' ? data.scored : data.actions;
  return denominator ? data[key] / denominator : null;
};
const rate = value => value === null ? '—' : pct.format(value);
const score = value => value === null ? '—' : signed.format(value);

let snapshot;
try {
  const response = await fetch('/reports.json');
  if (!response.ok) throw new Error('Report bundle unavailable');
  snapshot = await response.json();
  teamSelect.replaceChildren(new Option('Choose a team', ''), ...snapshot.teams.map(team => new Option(team.name, team.id)));
  teamSelect.disabled = false;
  document.querySelector('#edition').textContent = `${snapshot.competition} · ${snapshot.season}`;
  document.querySelector('#coverage').textContent =
    `${snapshot.teams.length} teams / ${snapshot.league.matches} matches / ${snapshot.league.actions.toLocaleString('en')} tagged actions`;
  teamSelect.addEventListener('change', () => {
    const url = new URL(location.href);
    if (teamSelect.value) url.searchParams.set('team', teamSelect.value);
    else url.searchParams.delete('team');
    history.pushState(null, '', url);
    render(true);
  });
  window.addEventListener('popstate', () => render(true));
  render(false);
} catch (error) {
  console.error(error);
  teamSelect.options[0].textContent = 'Teams unavailable';
  const message = document.querySelector('#load-error');
  message.textContent = 'The reports could not load. Refresh to try again.';
  message.hidden = false;
}

function render(moveFocus) {
  const requested = new URL(location.href).searchParams.get('team');
  const team = snapshot.teams.find(candidate => candidate.id === requested);
  teamSelect.value = team?.id ?? '';
  document.body.classList.toggle('report-open', Boolean(team));
  intro.hidden = Boolean(team);
  report.hidden = !team;
  if (!team) {
    report.replaceChildren();
    document.title = 'Opposition Scout';
    if (moveFocus) teamSelect.focus();
    return;
  }
  document.title = `${team.name} | Opposition Scout`;
  report.innerHTML = `
    <div class="report-content">
      <section class="report-hero">
        <p class="eyebrow">Defensive scouting report</p>
        <h1 tabindex="-1">${escape(team.name)}<span>.</span></h1>
        <p class="deck">${team.summary.actions} patterns faced across ${team.summary.matches} sampled matches</p>
        <div class="stat-grid">${Object.entries(metrics).map(([key, label]) => `
          <div class="stat"><span>${label}</span><strong>${rate(ratio(team.summary, key))}</strong>
          <small>${rate(ratio(snapshot.league, key))} across the sample</small></div>`).join('')}</div>
      </section>
      <section class="section">
        <h2>Match preparation</h2>
        <div class="insights">${team.insights.length ? team.insights.map(insight => `
          <article><p class="eyebrow">${escape(insight.title)}</p>
          <h3>${escape(team.patterns.find(pattern => pattern.id === insight.pattern).name)}</h3>
          <p>${escape(insight.text)}</p>
          <button class="jump" data-pattern="${escape(insight.pattern)}">Explore pattern <span aria-hidden="true">↘</span></button></article>
        `).join('') : '<p>There are no above- or below-benchmark leads that meet the sample minimum.</p>'}</div>
      </section>
      <section class="section" aria-labelledby="patterns-title">
        <h2 id="patterns-title">Patterns faced</h2>
        <p class="section-note">Compare the team with the full sample for the same play type.</p>
        <div class="patterns">${team.patterns.map(patternCard).join('')}</div>
      </section>
      <section class="section" aria-labelledby="attribution-title">
        <h2 id="attribution-title">Defender attribution</h2>
        <p class="section-note">The model identifies who could have reduced danger most by the end of the move, using positions reachable from its start. Danger projects three seconds ahead. A defender was named in ${team.attributed} of ${team.summary.actions} tagged actions.</p>
        ${defenderTable(team.defenders)}
      </section>
      <details class="method"><summary>Data and methodology</summary>
        <p>Based on SkillCorner tracking and event data from ${snapshot.league.matches} sampled ${escape(snapshot.competition)} matches in ${escape(snapshot.season)}. League benchmarks pool observed actions, including the selected team.</p>
        <p>High danger means the end-of-action score reaches the 90th percentile of ordinary actions (${snapshot.threshold.toFixed(3)}). That rate uses scored actions. Shot and regain rates use all tagged actions. Adjusted changes account for ball movement and location using ordinary actions of the same kind as the baseline. For cutbacks, prioritize the observed shot rate.</p>
        <p>Pattern leads require at least ${snapshot.sampleMinimum} actions across three matches, with at least ${snapshot.sampleMinimum} scored actions for danger leads. The leads are descriptive. Repeated patterns and match context can influence the rates.</p>
        <p>Attribution opportunities count team actions with a named defender in games where the player was named at least once. Cutbacks need a linked run that starts by the time the option opens. Carries need a reviewed take-on timestamp. Same-position multipliers use pooled player opportunities. Attribution ranks by cumulative modeled danger reduction. Rates depend on both positioning and physical reach.</p>
      </details>
    </div>`;
  report.querySelectorAll('[data-pattern]').forEach(button => button.addEventListener('click', () => {
    const details = document.getElementById(`pattern-${button.dataset.pattern}`);
    details.open = true;
    details.querySelector('summary').focus({ preventScroll: true });
    details.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }));
  report.querySelectorAll('[data-examples]').forEach(button => button.addEventListener('click', () => {
    const pattern = team.patterns.find(candidate => candidate.id === button.dataset.examples);
    showExamples(pattern, button);
  }));
  if (moveFocus) {
    window.scrollTo(0, 0);
    report.querySelector('h1').focus({ preventScroll: true });
  }
}

function patternCard(pattern) {
  const primary = pattern.id === 'cutback' ? 'shots' : 'high';
  const limited = pattern.team.actions < snapshot.sampleMinimum || pattern.team.matches < 3;
  const comparisons = Object.entries(metrics).map(([key, label]) => `
    <div class="comparison"><div>${label}</div>
      ${['team', 'league'].map(group => {
        const value = ratio(pattern[group], key);
        return `<div class="bar-line"><span>${group === 'team' ? 'Team' : 'Sample'}</span>
          <span class="track" aria-hidden="true"><i class="${group}" style="--value:${100 * (value ?? 0)}%"></i></span>
          <strong>${rate(value)}</strong></div>`;
      }).join('')}
    </div>`).join('');
  return `<details class="pattern" id="pattern-${escape(pattern.id)}">
    <summary><span><strong>${escape(pattern.name)}</strong><small>${pattern.team.actions} actions · ${pattern.team.matches} matches${limited ? ' · Small sample' : ''}</small></span>
    <span class="pattern-rate"><strong>${rate(ratio(pattern.team, primary))}</strong><small>${metrics[primary]}</small></span></summary>
    <div class="pattern-body">
      <div class="comparisons">${comparisons}</div>
      <div class="model-scores">
        <span>Adjusted danger <strong>${score(pattern.team.danger)}</strong> <small>vs ${score(pattern.league.danger)}</small></span>
        <span>Adjusted integrity <strong>${score(pattern.team.integrity)}</strong> <small>vs ${score(pattern.league.integrity)}</small></span>
        <span>${pattern.team.scored} actions scored</span>
      </div>
      <button class="jump" data-examples="${escape(pattern.id)}" ${pattern.examples?.length ? '' : 'disabled'}>See examples</button>
    </div></details>`;
}

function defenderTable(defenders) {
  if (!defenders.length) return '<p>Defender attribution is unavailable for this team.</p>';
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="Defender attribution table">
    <table><thead><tr><th scope="col">Defender</th><th scope="col">Named / faced</th><th scope="col">Vs position</th>
    <th scope="col">Mean danger reduction</th><th scope="col">High danger</th><th scope="col">Most frequent high-danger patterns</th></tr></thead>
    <tbody>${defenders.slice(0, 6).map(player => `<tr><th scope="row">${escape(player.name)} <small>${escape(player.position)}</small></th>
    <td>${player.named} / ${player.faced} <small>· ${player.matches} matches</small></td>
    <td>${player.vsPosition === null ? '—' : `${player.vsPosition.toFixed(1)}×`}</td><td>${player.meanCut?.toFixed(3) ?? '—'}</td><td>${player.high}</td>
    <td>${player.patterns.map(pattern => `${escape(pattern.name)} (${pattern.count})`).join(', ') || '—'}</td></tr>`).join('')}</tbody></table></div>`;
}
