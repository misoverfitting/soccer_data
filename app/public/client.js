import { responseDefendingTeam } from './response-metrics.js';
import { blameSamples, rankBlame, blameReplayPhase } from './blame.js';
import {clipSamples, plausibleSamples, plausiblePlaybackStep, plausibleArrowPhase, summarizePath, pathFormation, drawPathChart, distanceThreshold} from './optimizer-path.js';
import {optimizerSnapshot} from './optimizer-scene.js';
import {playbackPitchHeight, optimizerPitchWidth} from './layout.js';
import {SETTING_HELP,settingHelp} from './settings-help.js';
import {buildIntegrity,integrityColour} from './integrity.js';
import {PassPlayback,passOverlayOpacity} from './pass-playback.js';
import {buildPassing,haloColour} from './passing.js';
import {buildAccess,accessColour} from './access.js';
import {possessionSource,POSSESSION_HOLD_FRAMES} from './possession.js';
import {buildDanger,dangerColour,teamScaleColour} from './danger.js';
import {vertices,area,inside} from './geometry.js';
import {createSpatialMarkovView} from './spatial-markov-view.js';
import {createGridMarkovView} from './grid-markov-view.js';
import {createJointMarkovView} from './joint-markov-view.js';
import {createPassValueView} from './pass-value-view.js';
import {passFlightPoint,passInTransit} from './pass-value.js';
const $=id=>document.getElementById(id),canvas=$('pitch'),ctx=canvas.getContext('2d');
const spatialMarkovView=createSpatialMarkovView(url=>get(url),$);
const gridMarkovView=createGridMarkovView(url=>get(url),$);
const jointMarkovView=createJointMarkovView(url=>get(url),$);
const passValueView=createPassValueView(url=>get(url),$);
let frames=[],meta,phases=[],index=0,playing=false,last=0,triangles=[],selected=null,transform,request=0;
let chances=[],loadedChance=null,passingData=null,currentView='tiling';
const passPlayback=new PassPlayback();let passSnapshot=null;
let integrityCacheFrame=null,integrityCacheData=null,integrityModel=null,integrityGrid=null,integrityDiagnostics=null;
const integrityCanvas=document.createElement('canvas'),integrityCtx=integrityCanvas.getContext('2d');
let integrityPaintKey='';
function notebookModel(f,i=index,forceTeam=null){
 const event=forceTeam;
 const held=possessionSource(frames,i);
 const possession=held.index!=null?frames[held.index].possession:f.possession;
 const adjusted=event?{...f,possession:{player_id:event.carrier,group:event.team===meta.home_team.id?'home team':'away team'}}:{...f,possession};
 return buildIntegrity(adjusted,frames[i-2],frames[i+2],meta,passingData);
}
function currentIntegrity(f){
 if(integrityCacheFrame!==f||integrityCacheData!==passingData){integrityCacheFrame=f;integrityCacheData=passingData;integrityModel=notebookModel(f);integrityGrid=null;integrityDiagnostics=null;integrityPaintKey='';}
 return integrityModel;
}
function resetPassAdvice(){passPlayback.reset();passSnapshot=null;}
function passRecommendation(event){
 if(!event){passSnapshot=null;return null;}
 if(passSnapshot?.id===event.id)return passSnapshot;
 const i=frames.findIndex(f=>f.period===event.period&&f.frame>=event.release);
 if(i<0)return null;
 const model=notebookModel(frames[i],i,event);
 if(model.reason)return null;
 const receiver=model.receivers.find(player=>player.player_id===event.target);
 const option=passingData?.options?.find(entry=>entry.possession===event.id&&entry.player_id===event.target);
 const intended=receiver?model.projectedOption(receiver,option):null;
 passSnapshot={id:event.id,ball:model.ball,intended,...model.recommendations(event)};return passSnapshot;
}
function ballForecastPhase(frame){
 const event=passInTransit(passingData?.passes,frame);
 if(event){
  // The release must be present. A later tracking frame cannot stand in for it.
  if(!frames.some(candidate=>candidate.period===event.period&&candidate.frame===event.release))return {mode:'unavailable'};
  const advice=passRecommendation(event),target=advice?.intended??advice?.options[0];
  if(!target)return {mode:'unavailable'};
  return {mode:'pass',release:advice.ball,target,next:passFlightPoint(advice.ball,target,event,frame.frame+10),
   success:target.success,receiver:target.name,annotationTarget:Boolean(advice.intended)};
 }
 const possession=frame?.possession;
 return {mode:possession?.player_id!=null||['home team','away team'].includes(possession?.group)?'joint':'unavailable'};
}
function drawPassAdvice(px){
 const recommendation=passRecommendation(passPlayback.active);
 if(!recommendation?.options.length)return;
 const opacity=passOverlayOpacity(passPlayback.active,frames[index]);
 const opts=recommendation.options,maximum=Math.max(...opts.map(o=>o.gain)),minimum=Math.min(...opts.map(o=>o.gain));
 ctx.save();ctx.globalAlpha=opacity;
 for(let i=opts.length-1;i>=0;i--){const o=opts[i],t=maximum===minimum?1:(o.gain-minimum)/(maximum-minimum),[x,y]=px(o.x,o.y),[bx,by]=px(recommendation.ball.x,recommendation.ball.y);
  ctx.beginPath();ctx.moveTo(bx,by);ctx.lineTo(x,y);ctx.setLineDash([8,6]);ctx.strokeStyle=i===0?'#ffd34d':'#ffffff';ctx.lineWidth=3;ctx.stroke();
  const shade=Math.round(165*(1-t));ctx.strokeStyle=`rgb(${shade},${shade},${shade})`;ctx.lineWidth=1.8;ctx.stroke();ctx.setLineDash([]);
  const angle=Math.atan2(y-by,x-bx);ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x-11*Math.cos(angle-.45),y-11*Math.sin(angle-.45));ctx.lineTo(x-11*Math.cos(angle+.45),y-11*Math.sin(angle+.45));ctx.closePath();
  ctx.fillStyle=`rgb(${shade},${shade},${shade})`;ctx.fill();ctx.strokeStyle=i===0?'#ffd34d':'#ffffff';ctx.lineWidth=1.5;ctx.stroke();
 }
 ctx.restore();
}
function renderIntegrity(f,px,L,W,scale,poly){
 const model=currentIntegrity(f),kind=$('integrityColour').value;
 if(model.reason){$('inspect').textContent=model.reason;return;}
 $('danger').textContent=model.ballValue.toFixed(3);$('dangerQuality').textContent='Fitted notebook EPV at the ball · 15 training matches / 5 held out';
 const g=integrityGrid??=model.grid();
 const diagnostic=integrityDiagnostics??=model.diagnostics(d=>d3.Delaunay.from(d,p=>p.x,p=>p.y));
 const key=kind+':'+$('legacyDanger').checked;
 if(key!==integrityPaintKey){
  const legacy=kind==='danger'&&$('legacyDanger').checked?buildDanger(f,frames[index-1],meta):null;
  const pixels=new Uint8ClampedArray(g.width*g.height*4);
  g.cells.forEach((c,i)=>{const value=kind==='control'?c.control:kind==='pass'?c.passValue:legacy?legacy.potential(c):c.gain;pixels.set(kind==='tiles'?[0,0,0,0]:legacy?[...dangerColour(value).match(/\d+/g).map(Number),185]:integrityColour(value,kind==='control'?'control':'gain'),i*4);});
  integrityCanvas.width=g.width;integrityCanvas.height=g.height;integrityCtx.putImageData(new ImageData(pixels,g.width,g.height),0,0);integrityPaintKey=key;
 }
 if(kind!=='tiles'){ctx.save();ctx.imageSmoothingEnabled=false;ctx.globalAlpha=1;ctx.drawImage(integrityCanvas,...px(-L/2,W/2),L*scale,W*scale);ctx.restore();}
 if(kind==='tiles'||$('integrityTiles').checked)for(const tile of diagnostic.tiles){poly(tile.vs);ctx.fillStyle=tile.stretched?'rgba(180,180,180,.13)':`hsla(${120*(tile.strength??.5)},75%,48%,.5)`;ctx.fill();ctx.strokeStyle=tile.stretched?'#c8ced1':'#a6ead0';ctx.lineWidth=1;ctx.setLineDash(tile.stretched?[3,5]:[]);ctx.stroke();}
 if(kind==='tiles'||$('integrityConnections').checked)for(const link of diagnostic.links){ctx.beginPath();ctx.moveTo(...px(link.a.x,link.a.y));ctx.lineTo(...px(link.b.x,link.b.y));ctx.strokeStyle=link.strength>=.5?'#49ef91':'#ff625c';ctx.lineWidth=2.5;ctx.setLineDash(link.strength>=.5?[]:[6,4]);ctx.stroke();}
 if($('integrityMarking').checked)for(const mark of diagnostic.marks){
  const [x,y]=px(mark.attacker.x,mark.attacker.y);ctx.beginPath();ctx.arc(x,y,10,0,Math.PI*2);ctx.strokeStyle=`hsl(${120*mark.covered},85%,60%)`;ctx.lineWidth=2;ctx.setLineDash([]);ctx.stroke();
  if(mark.defender){ctx.beginPath();ctx.moveTo(...px(mark.defender.x,mark.defender.y));ctx.lineTo(x,y);ctx.setLineDash([2,5]);ctx.stroke();}
 }
 if($('integrityFacing').checked)for(const p of model.players){const norm=Math.hypot(p.fx,p.fy)||1;ctx.beginPath();ctx.moveTo(...px(p.x,p.y));ctx.lineTo(...px(p.x+p.fx/norm*2.5,p.y+p.fy/norm*2.5));ctx.strokeStyle='#ffe5a3';ctx.lineWidth=2;ctx.setLineDash([]);ctx.stroke();}
 ctx.setLineDash([]);
 const n=v=>v==null?'—':v.toFixed(3);
 $('inspect').textContent=`Integrity (value-weighted protection): ${n(g.integrity)} · Threat available: ${n(g.threat)} · Assignment marking: ${n(diagnostic.marking)} · Nearest-attacker marking: ${n(diagnostic.nearestMarking)} · Most dangerous free attacker: ${diagnostic.free??'—'} · Orientation: ${n(diagnostic.orientation)} · Old tile integrity: ${n(diagnostic.oldIntegrity)} · Broken links: ${diagnostic.links.filter(l=>l.strength<.5).length}/${diagnostic.links.length} · Stretched tiles: ${diagnostic.tiles.filter(t=>t.stretched).length}`;
 $('fillLegend').textContent=kind==='control'?'Pitch control: blue defence · neutral 50% · red attack':kind==='tiles'?'Defensive tiles / links: red weak · green strong':kind==='pass'?'Receiver-specific pass value: blue EPV loss · red EPV gain':$('legacyDanger').checked?'Legacy potential danger · original spatial EPV proxy':'Notebook potential danger · net EPV gain after interception and turnover risk';
}

const haloCanvas=document.createElement('canvas'),haloCtx=haloCanvas.getContext('2d');
let haloCacheFrame=null,haloCacheData=null,haloModel=null,haloOutlines=[];
function receivingOverlay(f){
 if(haloCacheFrame===f&&haloCacheData===passingData)return;
 haloCacheFrame=f;haloCacheData=passingData;
 haloModel=buildPassing(f,frames[index-2],frames[index+2],meta,passingData);
 if(haloModel.reason)return;
 const grid=haloModel.grid();haloOutlines=grid.outlines;
 const pixels=new Uint8ClampedArray(grid.width*grid.height*4);
 grid.values.forEach((p,i)=>{const c=haloColour(p);if(c)pixels.set(c,i*4);});
 haloCanvas.width=grid.width;haloCanvas.height=grid.height;haloCtx.putImageData(new ImageData(pixels,grid.width,grid.height),0,0);
}
const say=s=>{$('status').textContent=s;$('viewerStatus').textContent=s;};
function positionReceivingLegend(){
 const help=$('receivingHelp').getBoundingClientRect(),tip=$('receivingLegend'),box=tip.getBoundingClientRect();
 const left=Math.max(8,Math.min(help.left,(document.documentElement?.clientWidth??window.innerWidth)-box.width-8));
 const top=help.bottom+8+box.height<=window.innerHeight?help.bottom+8:Math.max(8,help.top-box.height-8);
 tip.style.left=`${left}px`;tip.style.top=`${top}px`;
}
$('receivingLegend').addEventListener('toggle',e=>{if(e.newState==='open')positionReceivingLegend();});
window.addEventListener('resize',()=>{if($('receivingLegend').matches(':popover-open'))positionReceivingLegend();});
let activeSettingHelp=null,helpPinned=false,helpCloseTimer;
const helpButton=id=>$('help-'+id);
function updateSettingHelp(){
 if(!activeSettingHelp)return;
 const info=settingHelp(activeSettingHelp,$(activeSettingHelp).value,$('legacyDanger').checked);
 $('settingHelpTitle').textContent=info.title;$('settingHelpText').textContent=info.text;
 $('settingHelpEquation').textContent=info.equation??'';$('settingHelpEquation').hidden=!info.equation;
}
function positionSettingHelp(){
 if(!activeSettingHelp)return;
 const button=helpButton(activeSettingHelp).getBoundingClientRect(),tip=$('settingTooltip'),box=tip.getBoundingClientRect();
 let left=button.left-box.width-8;
 if(left<8)left=Math.max(button.right,$(activeSettingHelp).getBoundingClientRect().right)+8;
 left=Math.max(8,Math.min(left,(document.documentElement?.clientWidth??window.innerWidth)-box.width-8));
 const top=Math.max(8,Math.min(button.top,(document.documentElement?.clientHeight??window.innerHeight)-box.height-8));
 tip.style.left=`${left}px`;tip.style.top=`${top}px`;
}
function closeSettingHelp(){if(activeSettingHelp)helpButton(activeSettingHelp).setAttribute('aria-expanded','false');const tip=$('settingTooltip');if(tip.matches(':popover-open'))tip.hidePopover();activeSettingHelp=null;helpPinned=false;}
function openSettingHelp(id,pinned=false){
 clearTimeout(helpCloseTimer);if(activeSettingHelp&&activeSettingHelp!==id)helpButton(activeSettingHelp).setAttribute('aria-expanded','false');activeSettingHelp=id;helpButton(id).setAttribute('aria-expanded','true');helpPinned=pinned;updateSettingHelp();
 const tip=$('settingTooltip');if(!tip.matches(':popover-open'))tip.showPopover();positionSettingHelp();
}
function scheduleHelpClose(){
 if(helpPinned)return;
 helpCloseTimer=setTimeout(()=>{const tip=$('settingTooltip'),button=activeSettingHelp&&helpButton(activeSettingHelp);if(!tip.matches(':hover')&&document.activeElement!==button)closeSettingHelp();},180);
}
for(const id of Object.keys(SETTING_HELP)){
 const button=helpButton(id);
 button.setAttribute('aria-label','About '+SETTING_HELP[id].title);button.title='Explain '+SETTING_HELP[id].title;
 button.onclick=event=>{event?.preventDefault?.();if(helpPinned&&activeSettingHelp===id){closeSettingHelp();}else openSettingHelp(id,true);};
 button.onpointerenter=event=>{if(event.pointerType==='mouse'&&!helpPinned&&(id!=='viewIntegrity'||currentView==='integrity'))openSettingHelp(id);};
 button.onpointerleave=scheduleHelpClose;button.onfocus=()=>{if(!helpPinned&&(id!=='viewIntegrity'||currentView==='integrity'))openSettingHelp(id);};button.onblur=scheduleHelpClose;
 $(id).addEventListener('change',()=>{updateSettingHelp();if(activeSettingHelp)positionSettingHelp();});
}
$('settingTooltip').onpointerenter=()=>clearTimeout(helpCloseTimer);
$('settingTooltip').onpointerleave=scheduleHelpClose;
$('settingTooltip').addEventListener('toggle',e=>{if(e.newState==='closed'){if(activeSettingHelp)helpButton(activeSettingHelp).setAttribute('aria-expanded','false');activeSettingHelp=null;helpPinned=false;}});
window.addEventListener('resize',()=>{if(activeSettingHelp)positionSettingHelp();});
window.addEventListener('scroll',()=>{if(activeSettingHelp)positionSettingHelp();},true);
$('meshControls').open=false;
$('meshControls').addEventListener('toggle',()=>requestAnimationFrame(draw));
function showClipPanel(which){
 const chance=which==='chance';$('chancePanel').hidden=!chance;$('clipDetails').hidden=chance;
 $('showChances').setAttribute('aria-expanded',String(chance));$('showClipDetails').setAttribute('aria-expanded',String(!chance));
 $('showChances').classList.toggle('secondary',!chance);$('showClipDetails').classList.toggle('secondary',chance);
}
$('showChances').onclick=()=>showClipPanel('chance');
$('showClipDetails').onclick=()=>showClipPanel('details');
showClipPanel('chance');
$('toggleDanger').onclick=()=>{const open=$('toggleDanger').getAttribute('aria-expanded')!=='true';$('toggleDanger').setAttribute('aria-expanded',String(open));$('dangerPanel').hidden=!open;requestAnimationFrame(draw);};
function leaveFocus(){document.body.classList.remove('pitch-focus');$('focusPitch').textContent='Expand pitch';$('focusPitch').setAttribute('aria-pressed','false');requestAnimationFrame(draw);}
$('focusPitch').onclick=()=>{if(document.body.classList.contains('pitch-focus')){leaveFocus();return;}document.body.classList.add('pitch-focus');$('focusPitch').textContent='Exit expanded view';$('focusPitch').setAttribute('aria-pressed','true');requestAnimationFrame(draw);};
window.addEventListener('keydown',e=>{if(e.key==='Escape'){if(selected)closeTile();else leaveFocus();}});
function fitPlaybackViewport(){
 if(!canvas.parentElement||!Number.isFinite(window.innerHeight))return;
 if(document.body.classList.contains('pitch-focus')){canvas.style.height='';return;}
 const pitch=canvas.parentElement,transport=$('play').closest('.transport'),style=getComputedStyle(transport);
 const mobile=window.matchMedia('(max-width: 900px)').matches;
 const optimizerLayout=['optimizer','responses'].includes(currentView)&&meta&&!mobile;
 const main=pitch.closest('main');
 let canvasWidth=canvas.getBoundingClientRect().width;
 if(optimizerLayout){
  const gridStyle=getComputedStyle(main);
  canvasWidth=main.clientWidth-parseFloat(gridStyle.paddingLeft)-parseFloat(gridStyle.paddingRight)
   -parseFloat(gridStyle.columnGap)-parseFloat(gridStyle.getPropertyValue('--optimizer-charts-min'))-2;
 }
 const height=playbackPitchHeight({
  viewportHeight:window.visualViewport?.height??document.documentElement.clientHeight,
  pitchWidth:canvasWidth,
  pitchTop:Math.max(0,pitch.getBoundingClientRect().top+window.scrollY),
  controlsHeight:transport.getBoundingClientRect().height,
  controlsMargins:(parseFloat(style.marginTop)||0)+(parseFloat(style.marginBottom)||0),
  mobile
 });
 if(optimizerLayout){
  const width=optimizerPitchWidth(canvasWidth,height,meta.pitch_length,meta.pitch_width);
  main.style.setProperty('--optimizer-viewer-width',`${Math.max(0,width+2)}px`);
 }
 if(canvas.style.height!==`${height}px`)canvas.style.height=`${height}px`;
}
function revealPlayback(behavior='instant'){
 if(!frames.length)return;
 requestAnimationFrame(()=>{draw();$('play').scrollIntoView({block:'nearest',inline:'nearest',behavior});});
}
window.visualViewport?.addEventListener('resize',()=>requestAnimationFrame(draw));
requestAnimationFrame(fitPlaybackViewport);
async function get(url){const r=await fetch(url);const data=await r.json();if(!r.ok)throw Error(data.error||'Request failed');return data;}
function configure(m){meta=m;$('title').textContent=`${m.home_team.name} vs ${m.away_team.name}`;$('dimensions').textContent=`${m.pitch_length} × ${m.pitch_width} m`;$('team').replaceChildren(new Option('Both teams','all'),new Option(m.home_team.name,String(m.home_team.id)),new Option(m.away_team.name,String(m.away_team.id)));}
function install(data){clearBlameReplay();clearClipOptimizer();resetJointPlayback();resetPassAdvice();$('startupLoading').hidden=true;$('play').disabled=false;$('scrub').disabled=false;loadedChance=null;frames=data;index=0;playing=false;$('play').textContent='▶ Play';$('scrub').max=frames.length-1;selected=null;draw();}
async function demo(){const token=++request;clearClipOptimizer();draw();try{const d=await get('/demo.json');if(token!==request)return;configure(d.metadata);passingData=await get(`/api/matches/${d.metadata.id}/passing`).catch(()=>null);if(token!==request)return;install(d.frames);say('Demo ready. Select a match and phase to explore another clip.');}catch(e){say(e.message);}}
function teamColour(team){return teamScaleColour(team,meta,frames[index]?.period);}
function drawSoccerBall(x,y,tint,detected){
 const r=4.6;
 ctx.save();ctx.translate(x,y);ctx.setLineDash([]);
 ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);ctx.fillStyle=tint;ctx.fill();
 ctx.save();ctx.clip();
 // The light panels carry danger colour; black panels and seams stay neutral.
 ctx.fillStyle='#101820';ctx.strokeStyle='#101820';ctx.lineWidth=.45;
 function pentagon(cx,cy,size,rotation){ctx.beginPath();for(let i=0;i<5;i++){const a=rotation+i*Math.PI*2/5;const p=[cx+Math.cos(a)*size,cy+Math.sin(a)*size];i?ctx.lineTo(...p):ctx.moveTo(...p);}ctx.closePath();ctx.fill();}
 for(let i=0;i<5;i++){const angle=-Math.PI/2+i*Math.PI*2/5;ctx.beginPath();ctx.moveTo(Math.cos(angle)*r*.36,Math.sin(angle)*r*.36);ctx.lineTo(Math.cos(angle)*r,Math.sin(angle)*r);ctx.stroke();pentagon(Math.cos(angle)*r*.98,Math.sin(angle)*r*.98,r*.32,angle+Math.PI);}
 pentagon(0,0,r*.4,-Math.PI/2);
 ctx.restore();ctx.beginPath();ctx.arc(0,0,r+.4,0,Math.PI*2);ctx.strokeStyle='#000000';ctx.lineWidth=1.8;ctx.setLineDash([]);ctx.stroke();
 if(!detected&&$('showEstimates').checked){ctx.beginPath();ctx.arc(0,0,r+1.8,0,Math.PI*2);ctx.strokeStyle='#ffcc81';ctx.lineWidth=.8;ctx.setLineDash([2,2]);ctx.stroke();}
 ctx.restore();
}
let optimizerState = null;
let clipOptimizer = null;
let plausibleHold = null, plausibleTime = 0;
const jointHoldDuration = 3000;
let jointHold = null, jointTime = 0, previousJointProjection = null;
function resetJointPlayback(){
 jointHold=null;
 previousJointProjection=null;
}
function jointViewActive(){
 return currentView==='markov'&&!['grid','spatial'].includes($('markovModel').value);
}
const optimizerLabels = { integrity:'Integrity', danger:'Danger', epv:'EPV' };

function clearClipOptimizer() {
 clipOptimizer?.worker?.terminate();
 clipOptimizer = null;
 plausibleHold = null;
}

$('findClipOptimum').onclick = () => findClipOptimums(false);
$('findPlausibleOptimum').onclick = () => findClipOptimums(true);

function findClipOptimums(plausible) {
 if ($('findClipOptimum').disabled || currentView !== 'optimizer' || !frames.length) return;
 clearOptimizer();
 clearClipOptimizer();
 const metric = $('optimizerMetric').value;
 const sampleClip = plausible ? plausibleSamples : clipSamples;
 const samples = sampleClip(frames, meta, passingData.physical);
 const state = clipOptimizer = { request, plausible, completed:0, total:samples.length };
 if (!samples.some(sample => sample.scene)) {
  state.error = 'No frames have enough tracking data to calculate clip optimums.';
  draw();
  return;
 }
 const finish = ({ results, error }) => {
  if (clipOptimizer !== state) return;
  state.worker?.terminate();
  state.worker = null;
  state.error = error;
  if (results) {
   state.available = results.filter(Boolean).length;
   if (state.available) state.path = summarizePath(samples, results);
   else state.error = 'No clip optimums could be calculated.';
   if (state.available && plausible) {
    state.stops = samples.flatMap(({ index, priorTracked, keeper }, i) => {
     const result = results[i];
     if (!result) return [];
     const arrows = result.defenders.filter(p => p.id !== keeper.id && priorTracked.has(p.id))
      .map(to => ({ from:priorTracked.get(to.id), to }));
     return [{ index, arrows }];
    });
    index = 0;
    playing = false;
    $('play').textContent = '▶ Play';
    plausibleHold = null;
   }
  }
  draw();
 };
 try {
  const worker = state.worker = new Worker('/optimizer-worker.js', {type:'module'});
  worker.onmessage = ({ data }) => {
   if (clipOptimizer !== state || state.request !== request) return;
   if (data.completed != null) {
    state.completed = data.completed;
    updateOptimizerProgress();
   } else finish(data);
  };
  worker.onerror = () => finish({ error:'The clip optimizer could not run.' });
  worker.postMessage({
   scenes:samples.map(({ scene }) => scene ? { ...scene, metric } : null),
   fitted:{ settings:passingData.settings, valueModel:passingData.valueModel },
  });
 } catch (error) {
  finish({ error:error.message });
 }
 draw();
}

function updateOptimizerProgress() {
 const progress = $('optimizerProgress');
 progress.hidden = !clipOptimizer?.worker;
 if (progress.hidden) return;
 progress.max = clipOptimizer.total;
 progress.value = clipOptimizer.completed;
 $('optimizerStatus').textContent = `Calculating ${clipOptimizer.plausible ? 'plausible' : 'clip'} optimums… ${clipOptimizer.completed}/${clipOptimizer.total} seconds`;
}

function renderOptimizerPath(frame, metric) {
 const path = clipOptimizer?.path;
 $('optimizerCharts').hidden = !path;
 if (!path) return;
 const elapsed = Math.floor((frame.frame - path[0].frame) / 10);
 const label = optimizerLabels[metric];
 $('optimizerMetricTitle').textContent = label;
 drawPathChart($('optimizerMetricChart'), path, elapsed, label);
 const movementLabel = 'exceeded their top speed';
 const offsetLabel = `were more than ${distanceThreshold} m from optimum`;
 drawPathChart($('optimizerMovementChart'), path, elapsed, 'Total defender movement', {
  field:'movement', countLabel:movementLabel,
 });
 drawPathChart($('optimizerOffsetChart'), path, elapsed, 'Distance from optimum', {
  field:'offset', countLabel:offsetLabel,
 });
 drawPathChart($('optimizerAlignmentChart'), path, elapsed, 'Movement toward optimum', {
  alignment:true, secondsLabel:true,
 });
}

function clearOptimizer() {
 optimizerState?.worker?.terminate();
 optimizerState = null;
}

function optimizerControls(frame, snapshot) {
 const metric = $('optimizerMetric').value;
 if (optimizerState && (playing || optimizerState.frame !== frame || optimizerState.metric !== metric
     || optimizerState.request !== request)) clearOptimizer();
 const busy = Boolean(clipOptimizer?.worker || optimizerState?.worker);
 $('findOptimum').disabled = Boolean(playing || snapshot.reason || !passingData?.valueModel || busy);
 $('findClipOptimum').disabled = Boolean(!passingData?.valueModel || busy);
 $('findPlausibleOptimum').disabled = $('findClipOptimum').disabled;
 const result = optimizerState?.result;
 updateOptimizerProgress();
 if (!clipOptimizer?.worker) {
  $('optimizerStatus').textContent = optimizerState?.worker ? 'Searching defensive positions…'
   : optimizerState?.error ?? (result
    ? optimizerLabels[metric] + ' ' + result.value.toFixed(3) + ' · ' + (result.defenders.length - 1) + ' optimized outfield defenders'
    : clipOptimizer?.error ?? (clipOptimizer?.stops
     ? `Plausible optimums ready · ${clipOptimizer.available} recommendations · press Play`
     : clipOptimizer?.path
     ? `Clip optimums ready · ${clipOptimizer.available}/${clipOptimizer.total} seconds`
     : snapshot.reason ?? (!passingData?.valueModel ? 'Fitted model unavailable.' : '')));
 }
 renderOptimizerPath(frame, metric);
 return result ?? (clipOptimizer?.path && !clipOptimizer.plausible
  ? pathFormation(clipOptimizer.path, frame, snapshot) : null);
}

$('findOptimum').onclick = () => {
 const frame = frames[index];
 if (currentView !== 'optimizer' || !frame || playing || $('findOptimum').disabled) return;
 const snapshot = optimizerSnapshot(frames, index, meta, passingData?.physical);
 if (!snapshot.scene || !passingData?.valueModel) return;
 if (clipOptimizer?.plausible) clearClipOptimizer();
 clearOptimizer();
 const state = optimizerState = {frame, metric:$('optimizerMetric').value, request};
 try {
  const worker = state.worker = new Worker('/optimizer-worker.js', {type:'module'});
  const finish = ({result, error}) => {
   if (optimizerState !== state) return;
   worker.terminate();
   Object.assign(state, {worker:null, result, error});
   draw();
  };
  worker.onmessage = event => finish(event.data);
  worker.onerror = () => finish({error:'The optimizer could not run.'});
  worker.postMessage({scene:{...snapshot.scene, metric:state.metric}, fitted:{
   settings:passingData.settings, valueModel:passingData.valueModel,
  }});
 } catch (error) {
  state.worker?.terminate();
  Object.assign(state, {worker:null, error:error.message});
 }
 draw();
};
$('optimizerMetric').onchange = () => { clearOptimizer(); clearClipOptimizer(); draw(); };

function drawOptimizedDefenders(result, keeper, px, scale) {
 if (!result) return;
 const outfield = result.defenders.filter(p => p.id !== keeper.id);
 for (const p of [...outfield, keeper]) {
  const isKeeper = p.id === keeper.id;
  const [x,y] = px(p.x,p.y);
  const label = isKeeper ? 'GK' : meta.players.find(player=>player.id===p.id)?.number ?? '';
  ctx.beginPath();
  ctx.arc(x,y,Math.max(7,scale*1.25),0,Math.PI*2);
  ctx.fillStyle = '#281f13';
  ctx.fill();
  ctx.strokeStyle = isKeeper ? '#b6e8ff' : '#ffcf79';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = isKeeper ? '#b6e8ff' : '#ffdf9e';
  ctx.font = 'bold 9px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label,x,y);
 }
}

function drawPlausibleArrows(px, { arrows, opacity, progress } = plausibleArrowPhase(plausibleHold, plausibleTime)) {
 if (!arrows?.length || !opacity || !progress) return;
 ctx.save();
 ctx.globalAlpha=opacity;
 ctx.strokeStyle='#102321';
 ctx.fillStyle='#ffcf79';
 ctx.lineWidth=2;
 ctx.lineJoin='round';
 for (const { from, to, inset = 0 } of arrows) {
  const [originX,originY]=px(from.x,from.y);
  const [tx,ty]=px(to.x,to.y);
  const dx=tx-originX,dy=ty-originY,length=Math.hypot(dx,dy);
  if (length<2) continue;
  // Nearby recommendations still need a readable direction outside the ring.
  const arrowLength=inset?Math.max(8,length-inset):length;
  const visibleLength=arrowLength*progress;
  if (visibleLength<2) continue;
  const ux=dx/length,uy=dy/length;
  const x=originX+ux*inset,y=originY+uy*inset;
  const tipX=x+ux*visibleLength,tipY=y+uy*visibleLength;
  const headLength=Math.min(12,visibleLength*0.8);
  const headWidth=Math.max(3,headLength*0.55);
  const neckX=tipX-ux*headLength,neckY=tipY-uy*headLength;
  const shaftWidth=1.25;
  ctx.beginPath();
  ctx.moveTo(x-uy*shaftWidth,y+ux*shaftWidth);
  ctx.lineTo(neckX-uy*shaftWidth,neckY+ux*shaftWidth);
  ctx.lineTo(neckX-uy*headWidth,neckY+ux*headWidth);
  ctx.lineTo(tipX,tipY);
  ctx.lineTo(neckX+uy*headWidth,neckY-ux*headWidth);
  ctx.lineTo(neckX+uy*shaftWidth,neckY-ux*shaftWidth);
  ctx.lineTo(x+uy*shaftWidth,y-ux*shaftWidth);
  ctx.closePath();
  ctx.stroke();
  ctx.fill();
 }
 ctx.restore();
}

let blameState = null;
let blameReplay = null;
const blameHoldDuration = 5000;
const formatBlame = new Intl.NumberFormat('en', { maximumFractionDigits:3 }).format;
const formatSignedBlame = new Intl.NumberFormat('en', { maximumFractionDigits:3, signDisplay:'always' }).format;

function clearBlameReplay() {
 if (blameReplay) {
  playing = false;
  $('play').textContent = '▶ Play';
  blameReplay.button.setAttribute('aria-pressed', 'false');
 }
 blameReplay = null;
}

function playBlame(run, button) {
 clearBlameReplay();
 blameReplay = { run, button, hold:null, time:0,
  stops:run.moves.map(move => ({ index:move.index, arrows:move })) };
 index = run.start;
 last = performance.now();
 playing = true;
 button.setAttribute('aria-pressed', 'true');
 $('play').textContent = 'Ⅱ Pause';
 draw();
 if (window.matchMedia('(max-width: 900px)').matches) $('pitchStage').scrollIntoView({ block:'start' });
}

function syncBlame() {
 const metric = $('optimizerMetric').value;
 if (blameState?.frames === frames && blameState.metric === metric) return;
 blameState?.worker?.terminate();
 clearBlameReplay();
 const state = blameState = { frames, metric };
 const status = $('blameStatus');
 $('blameList').replaceChildren();
 if (!frames.length || !passingData?.valueModel) {
  status.textContent = frames.length ? 'The fitted metric model is unavailable for this clip.' : 'Load a clip to analyze player movements.';
  return;
 }
 const samples = blameSamples(frames, meta, passingData.physical);
 const usable = samples.filter(Boolean).length;
 if (!usable) {
  status.textContent = 'No consecutive seconds have enough tracking data.';
  return;
 }
 const finish = ({ results, error }) => {
  if (blameState !== state) return;
  state.worker?.terminate();
  state.worker = null;
  if (error || !results?.some(Array.isArray)) {
   status.textContent = error ?? 'No movements could be scored for this clip.';
   return;
  }
  const players = new Map(meta.players.map(player => [player.id, player]));
  const runs = rankBlame(samples, results);
  const covered = results.filter(Array.isArray).length;
  status.textContent = runs.length ? `Scored ${covered} of ${samples.length - 1} one-second intervals. Select a movement to replay it.`
   : 'No reachable alternatives improved this metric in the scored intervals.';
  const entries = runs.map(run => {
   const player = players.get(run.id);
   const item = document.createElement('li');
   const button = document.createElement('button');
   button.type = 'button';
   button.className = run.standout ? 'secondary blame-standout' : 'secondary';
   button.setAttribute('aria-pressed', 'false');
   const name = document.createElement('strong');
   const fullName = [player?.first_name, player?.last_name].filter(Boolean).join(' ');
   const number = player?.number == null ? '' : ` #${player.number}`;
   name.textContent = (fullName || player?.short_name || `Player ${run.id}`) + number;
   const summary = document.createElement('span');
   const start = (frames[run.start].frame - frames[0].frame) / 10;
   const length = (frames[run.end].frame - frames[run.start].frame) / 10;
   summary.textContent = `St: ${formatBlame(start)} s\nLn: ${formatBlame(length)} s\nDiff: ${formatBlame(run.total)}`;
   button.append(name, summary);
   button.onclick = () => playBlame(run, button);
   item.append(button);
   return item;
  });
  $('blameList').replaceChildren(...entries);
 };
 try {
  const worker = state.worker = new Worker('/optimizer-worker.js', {type:'module'});
  status.textContent = `Scoring ${usable} one-second intervals…`;
  worker.onmessage = ({ data }) => {
   if (blameState !== state) return;
   if (data.completed != null) status.textContent = `Analyzing clip… ${data.completed}/${samples.length} samples`;
   else finish(data);
  };
  worker.onerror = () => finish({ error:'Movement analysis could not run.' });
  worker.postMessage({ individual:true, scenes:samples.map(sample => sample && { ...sample.scene, metric }),
   fitted:{ settings:passingData.settings, valueModel:passingData.valueModel } });
 } catch (error) {
  finish({ error:error.message });
 }
}

function drawBlame(frame, px, scale) {
 const label = $('blameImpact');
 const { hold, time, run } = blameReplay ?? {};
 const phase = blameReplayPhase(hold, time, blameHoldDuration);
 const ringRadius = Math.max(6,scale*1.2)+4;
 label.hidden = !phase.opacity;
 if (phase.opacity) {
  const move = hold.current;
  drawPlausibleArrows(px, { ...phase, arrows:[{ from:move.from, to:move.to, inset:ringRadius+1.5 }] });
  const metric = optimizerLabels[blameState.metric];
  const difference = blameState.metric === 'integrity'
   ? `(${formatSignedBlame(move.observed - move.value)})`
   : `DIFF ${formatBlame(move.impact)}`;
  const text = `${metric}\n${formatBlame(move.value)} → ${formatBlame(move.observed)}\n${difference}`;
  if (label.textContent !== text) label.textContent = text;
  label.style.opacity = phase.opacity;
 }
 const player = run && frame.player_data?.find(point => point.player_id === run.id);
 drawGoldRing(player, px, ringRadius);
}

function drawGoldRing(player, px, radius) {
 if (!Number.isFinite(player?.x) || !Number.isFinite(player?.y)) return;
 ctx.save();
 ctx.beginPath();
 ctx.arc(...px(player.x,player.y),radius,0,Math.PI*2);
 ctx.strokeStyle='#102321';
 ctx.lineWidth=6;
 ctx.stroke();
 ctx.strokeStyle='#ffda39';
 ctx.lineWidth=3;
 ctx.stroke();
 ctx.restore();
}

let responseCatalogue, responseCatalogueRequest, responseState;
const responseMetrics = [
 ['integrity','Integrity','responseIntegrity'],
 ['danger','Danger faced','responseDanger'],
 ['epv','Net EPV','responseEpv'],
];

function setResponseClips() {
 const clips = responseCatalogue.clips.filter(clip => clip.type === $('responsePattern').value);
 const picker = $('responseClip');
 picker.replaceChildren(...clips.map(clip =>
  new Option(`P${clip.period} ${clip.time} · ${clip.teamName} · Match ${clip.match}`, clip.id)));
 picker.disabled = !clips.length;
 $('openPatternInsights').disabled = !clips.length;
 const preferred = clips.find(clip => clip.match === Number($('match').value));
 if (preferred) picker.value = preferred.id;
 if (!clips.length) $('responseStatus').textContent='No clips were found for this pattern.';
}

async function openResponses() {
 if (!responseCatalogue) {
  $('responseStatus').textContent='Finding attacking patterns…';
  responseCatalogueRequest ??= get('/api/attacking-patterns').catch(error => {
   responseCatalogueRequest = null;
   throw error;
  });
  try {
   const catalogue = await responseCatalogueRequest;
   if (currentView !== 'responses') return false;
   responseCatalogue = catalogue;
   $('responsePattern').replaceChildren(...catalogue.types.map(([key,label])=>new Option(label,key)));
   $('responsePattern').disabled = !catalogue.types.length;
   setResponseClips();
  } catch (error) {
   $('responseStatus').textContent=error.message;
   return false;
  }
 }
 return responseState?.frames===frames ? true : loadResponseClip();
}

async function loadResponseClip() {
 const clip = responseCatalogue.clips.find(candidate => candidate.id === $('responseClip').value);
 if (!clip) return false;
 responseState?.worker?.terminate();
 const state = responseState = { clip, players:new Set(clip.players), values:Array(15).fill(null) };
 const token = ++request;
 clearClipOptimizer();
 playing=false;
 $('play').textContent='▶ Play';
 $('play').disabled=$('scrub').disabled=true;
 $('responseStatus').textContent='Loading 15-second clip…';
 $('responsePerspective').textContent='';
 draw();
 const matchUrl = `/api/matches/${clip.match}`;
 try {
  const [tracking, metadata, fitted] = await Promise.all([
   get(`${matchUrl}/clip?start=${clip.start}&count=150&end=${clip.end}&period=${clip.period}`),
   pendingMeta?.id===clip.match ? pendingMeta : get(`${matchUrl}/metadata`),
   get(`${matchUrl}/passing`).catch(()=>null),
  ]);
  if (responseState!==state||currentView!=='responses'||token!==request) return false;
  if (!tracking.some(frame => frame.frame>=clip.first && frame.frame<=clip.last)) {
   throw new Error('Tracking does not cover this pattern. Choose another clip.');
  }
  configure(metadata);
  const defence=responseDefendingTeam(metadata,clip);
  $('responsePerspective').textContent=defence?`Defending team · ${defence.name}`:'';
  passingData=fitted;
  state.frames=tracking;
  install(tracking);
  $('responseStatus').textContent=fitted?'Calculating metrics…':'Metric models are unavailable for this clip.';
  if (!fitted) return true;
  const worker = state.worker = new Worker('/optimizer-worker.js', {type:'module'});
  worker.onmessage=({data})=>{
   if (responseState!==state) return;
   if (data.second!=null) {
    state.values[data.second]=data.values;
   } else {
    worker.terminate();
    state.worker=null;
    $('responseStatus').textContent=data.error??(state.values.some(Boolean)?'':'No tracked attacking possession to score.');
   }
   if (currentView==='responses') draw();
  };
  worker.onerror=()=>{
   worker.terminate();
   state.worker=null;
   if (responseState===state) $('responseStatus').textContent='The response charts could not be calculated.';
  };
  worker.postMessage({ response:{ frames:tracking, meta:metadata, clip }, fitted });
  return true;
 } catch (error) {
  if (responseState===state && currentView==='responses') {
   $('responseStatus').textContent=error.message;
   $('play').disabled=$('scrub').disabled=!frames.length;
  }
  return state.frames===frames;
 }
}

$('responsePattern').onchange=()=>{setResponseClips();return loadResponseClip();};
$('responseClip').onchange=loadResponseClip;

const patternResponseNames = { compacted:'Compact or supported', stretched:'Stretched or isolated', mixed:'Mixed' };
const formatPatternDelta = value => Number.isFinite(value) ? formatSignedBlame(value) : '—';
const formatPatternRate = (count, n) => n ? `${Math.round(100*count/n)}% (${count}/${n})` : '—';

function patternInsightRow(label, cells) {
 const row=document.createElement('tr');
 const heading=document.createElement('th');
 heading.setAttribute('scope','row');
 heading.textContent=label;
 row.append(heading);
 for (const value of cells) {
  const cell=document.createElement('td');
  if (typeof value==='string') cell.textContent=value;
  else cell.append(value);
  row.append(cell);
 }
 return row;
}

function renderPatternInsights(data) {
 $('patternInsightsStatus').textContent=`${data.clips} clips across ${data.matches} matches · ${data.measured} with scores at both times`;
 $('patternMetricRows').replaceChildren(...responseMetrics.map(([key,title])=>{
  const metric=data.metrics[key];
  return patternInsightRow(title,[formatPatternDelta(metric.median),formatPatternDelta(metric.average),
   formatPatternRate(metric.improved,metric.n),String(metric.n)]);
 }));
 $('patternCoverageRows').replaceChildren(...data.coverage.map(group=>{
  let example='—';
  if (group.example) {
   example=document.createElement('button');
   example.type='button';
   example.className='secondary';
   example.textContent='View';
   example.setAttribute('aria-label',`View a ${patternResponseNames[group.key].toLowerCase()} example`);
   example.onclick=()=>{
    $('patternInsights').close();
    $('responseClip').value=group.example;
    return loadResponseClip();
   };
  }
  return patternInsightRow(patternResponseNames[group.key],[String(group.clips),
   ...responseMetrics.map(([key])=>{
    const metric=group.metrics[key];
    return metric.n ? `${formatPatternDelta(metric.median)} (n=${metric.n})` : '—';
   }),formatPatternRate(group.regain.count,group.regain.n),formatPatternRate(group.shot.count,group.shot.n),example]);
 }));
 const compact=data.coverage.find(group=>group.key==='compacted');
 const stretched=data.coverage.find(group=>group.key==='stretched');
 const compare=(label,key)=>compact?.[key].n>=10&&stretched?.[key].n>=10
  ? `${label} ${formatPatternRate(compact[key].count,compact[key].n)} in compact or supported clips and ${formatPatternRate(stretched[key].count,stretched[key].n)} in stretched or isolated clips.`
  : '';
 const takeaway=$('patternTakeaway');
 takeaway.textContent=[compare('The defending team regained possession in','regain'),
  compare('The defending team faced a shot in','shot')].filter(Boolean).join(' ');
 takeaway.hidden=!takeaway.textContent;
 const grouped=data.coverage.reduce((count,group)=>count+group.clips,0);
 $('patternCoverageNote').textContent=`Group changes are medians. ${grouped} of ${data.clips} clips had enough tracking to classify the response. Metric sample sizes vary, including gaps after a regain.`;
 $('patternInsightsContent').hidden=false;
}

const insightRequests=new Map();
$('openPatternInsights').onclick=async()=>{
 const type=$('responsePattern').value;
 const dialog=$('patternInsights');
 const name=responseCatalogue?.types.find(([key])=>key===type)?.[1];
 if (!name||dialog.open) return;
 $('patternInsightsTitle').textContent=`${name} · pattern insights`;
 $('patternInsightsContent').hidden=true;
 $('patternInsightsStatus').textContent='Loading pattern insights…';
 dialog.showModal();
 if (!insightRequests.has(type)) {
  insightRequests.set(type,get(`/api/pattern-insights?type=${encodeURIComponent(type)}`).catch(error=>{
   insightRequests.delete(type);
   throw error;
  }));
 }
 try {
  const data=await insightRequests.get(type);
  if (dialog.open&&$('responsePattern').value===type) renderPatternInsights(data);
 } catch (error) {
  if (dialog.open&&$('responsePattern').value===type) $('patternInsightsStatus').textContent=error.message;
 }
};

function drawResponses(frame, px, scale) {
 const state=responseState;
 const active=state?.frames===frames;
 const second=active?Math.max(0,Math.min(14,Math.floor((frame.frame-state.clip.start)/10))):0;
 for (const [key,title,id] of responseMetrics) {
  const chart=$(id);
  chart.hidden=!active;
  if (!active) continue;
  const path=state.values.map(values=>({team:state.clip.team,period:state.clip.period,result:{value:values?.[key]}}));
  drawPathChart(chart,path,second,title,{secondsLabel:true,showFullSeries:true});
 }
 if (active&&frame.frame<=state.clip.last+5) {
  for (const player of frame.player_data??[]) {
   if (state.players.has(player.player_id)) drawGoldRing(player,px,Math.max(6,scale*1.2)+4);
  }
 }
}

function draw(){
 if (clipOptimizer && clipOptimizer.request !== request) clearClipOptimizer();
 const hideOptimizer=currentView!=='optimizer'||!frames.length;
 if (hideOptimizer) $('optimizerCharts').hidden = true;
 $('optimizerControls').hidden=hideOptimizer||(playing&&!clipOptimizer?.worker);
 const isMarkov=currentView==='markov';
 const isBlame=currentView==='blame';
 const isResponses=currentView==='responses';
 if (isBlame) syncBlame();
 else $('blameImpact').hidden = true;
 const stateModel=$('markovModel').value;
 const isSpatial=isMarkov&&stateModel==='spatial';
 const isGrid=isMarkov&&stateModel==='grid';
 const isJoint=jointViewActive();
 const jointElapsed=jointHold?jointTime-jointHold.started:Infinity;
 const jointReplay=playing||jointElapsed<jointHoldDuration;
 if(isSpatial){
  const seconds=Number($('markovHorizon').value);
  $('markovSeconds').textContent=`${seconds} s`;
  spatialMarkovView.render(frames,index,meta,seconds,$('markovMode').value==='backward');
 }else if(isGrid)gridMarkovView.render(frames,index,meta,$('markovMode').value==='backward');
 else if(isJoint){
  const forecastIndex=jointReplay&&jointHold?jointHold.index:index;
  jointMarkovView.render(frames,forecastIndex,meta,$('markovMode').value==='backward',ballForecastPhase(frames[forecastIndex]));
  passValueView.render(frames,index,meta,passingData);
 }
 fitPlaybackViewport();if(!meta||!frames.length)return;const rect=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);const pixelWidth=Math.round(rect.width*dpr),pixelHeight=Math.round(rect.height*dpr);if(canvas.width!==pixelWidth)canvas.width=pixelWidth;if(canvas.height!==pixelHeight)canvas.height=pixelHeight;ctx.setTransform(dpr,0,0,dpr,0,0);const w=rect.width,h=rect.height,L=meta.pitch_length,W=meta.pitch_width,sidePadding=currentView==='optimizer'||isResponses?24:48,scale=Math.min((w-sidePadding)/L,(h-40)/W);transform={scale,ox:w/2,oy:h/2};const px=(x,y)=>[w/2+x*scale,h/2-y*scale];
 ctx.fillStyle='#102b29';ctx.fillRect(0,0,w,h);const f=frames[index],isIntegrity=currentView==='integrity',isOptimizer=currentView==='optimizer';
 const snapshot=isOptimizer?optimizerSnapshot(frames,index,meta,passingData?.physical):null;
 const plausible=isOptimizer&&Boolean(clipOptimizer?.stops);
 const optimizerTeam=plausible?'all':snapshot?.team==null?'unknown':String(snapshot.team);
 const points=vertices(f,meta,{team:isBlame||isResponses?'all':isOptimizer?optimizerTeam:$('team').value,ball:isOptimizer||isBlame||isResponses||$('ball').checked,detectedOnly:!isOptimizer&&!isBlame&&!isResponses&&$('detected').checked});
 let danger,holdLabel='';
 if(!isOptimizer&&!isMarkov&&!isBlame&&!isResponses){
 const source=possessionSource(frames,index),calculationIndex=source.index??index;
 const calculationFrame=frames[calculationIndex];
 danger=buildDanger(calculationFrame,frames[calculationIndex-1],meta);
 let access=buildAccess(calculationFrame,frames[calculationIndex-1],meta);
 if(source.index==null){danger={...danger,current:null,potential:()=>null,knownPossession:false};access={...access,reason:source.reason,at:()=>({score:null}),triangle:()=>({score:null,pass:null,carry:null,reason:source.reason})};}
 // Hold scores at their last known geometry while player/ball markers keep moving.
 const heldSites=new Map(source.heldFrames?vertices(calculationFrame,meta,{ball:true}).flatMap(p=>p.members.map(m=>[m.id,p])):[]);
 const scoringSite=p=>source.heldFrames?heldSites.get(p.id)??p:p;
 holdLabel=source.heldFrames?` · held during transit (${source.heldFrames}/${POSSESSION_HOLD_FRAMES} frames)` : '';
 $('danger').textContent=danger.current==null?'Unavailable':danger.current.toFixed(3);
 $('dangerTeams').textContent=danger.left?('−1 Blue: '+danger.left.name+' (attacks →) | +1 Red: '+danger.right.name+' (attacks ←)'):'Attacking directions unavailable';
 $('teamLegend').textContent=danger.left?('● Blue: '+danger.left.name+' · ● Red: '+danger.right.name):'Team directions unavailable';
 $('fillLegend').textContent=$('colour').value==='access'?(access.reason?'Ball access unavailable: '+access.reason:'Ball access: 0 hard (red) → 100 easy (green) · best direct route in 5 s'):$('colour').value==='danger'?'Fill: potential danger · fixed log contrast':$('colour').value==='area'?'Fill: area · teal → amber':'Fill: team composition';
 $('dangerQuality').textContent=(danger.knownPossession?'Known possession':'Possession inferred from reach')+(danger.estimated?' · includes estimated positions':'')+' · uncalibrated spatial EPV proxy';
 if(source.index==null)$('dangerQuality').textContent=source.reason;
 else if(source.heldFrames)$('dangerQuality').textContent='Previous calculated values'+holdLabel+' · uncalibrated spatial EPV proxy';
 $('fillLegend').textContent+=holdLabel;
 const delaunay=d3.Delaunay.from(points,p=>p.x,p=>p.y);triangles=[];ctx.save();ctx.beginPath();ctx.rect(...px(-L/2,W/2),L*scale,W*scale);ctx.clip();
 const poly=(arr)=>{ctx.beginPath();arr.forEach((p,i)=>{const q=px(p.x,p.y);i?ctx.lineTo(...q):ctx.moveTo(...q);});ctx.closePath();};
 if(isIntegrity){renderIntegrity(f,px,L,W,scale,poly);}
 else {
 if($('mode').value==='voronoi'&&points.length){const v=delaunay.voronoi([-L/2,-W/2,L/2,W/2]);points.forEach((p,i)=>{const polygon=v.cellPolygon(i);if(!polygon)return;poly(polygon.map(([x,y])=>({x,y})));ctx.fillStyle=$('colour').value==='access'?accessColour(access.at(scoringSite(p)).score):$('colour').value==='danger'?dangerColour(danger.potential(scoringSite(p))):teamColour(p.team);ctx.globalAlpha=['danger','access'].includes($('colour').value)?.72:.35;ctx.fill();ctx.globalAlpha=.6;ctx.strokeStyle=teamColour(p.team);ctx.setLineDash(p.is_detected?[]:[4,4]);ctx.stroke();});}
 else{for(let i=0;i<delaunay.triangles.length;i+=3){const vs=Array.from(delaunay.triangles.slice(i,i+3),j=>points[j]);const a=area(...vs);if(a<1e-6)continue;const key=vs.flatMap(v=>v.members.map(p=>p.id)).sort().join(':');const ball=vs.some(v=>v.members.some(p=>p.id==='ball')),estimated=vs.some(v=>!v.is_detected);const scoreVertices=vs.map(scoringSite);const centroid={x:scoreVertices.reduce((s,p)=>s+p.x,0)/3,y:scoreVertices.reduce((s,p)=>s+p.y,0)/3};const potential=danger.potential(centroid),entry=access.triangle(scoreVertices);triangles.push({vs,area:a,key,ball,estimated,potential,entry});poly(vs);const teams=new Set(vs.flatMap(v=>v.members.filter(p=>p.id!=='ball').map(p=>p.team)));const colour=$('colour').value==='access'?accessColour(entry.score):$('colour').value==='danger'?dangerColour(potential):$('colour').value==='area'?`hsl(${170-Math.min(a/350,1)*130} 62% 60%)`:teams.size===1?teamColour([...teams][0]):'#baabc9';ctx.fillStyle=colour;ctx.globalAlpha=$('ballOnly').checked&&!ball?.035:(['danger','access'].includes($('colour').value)?.72:.2);ctx.fill();ctx.strokeStyle=selected===key?'#ffffff':colour;ctx.globalAlpha=$('ballOnly').checked&&!ball?.08:.65;ctx.lineWidth=selected===key?3:1.5;ctx.setLineDash(estimated&&$('showEstimates').checked?[4,4]:[]);ctx.stroke();
 // Team edges are drawn independently of the tile fill/score.
 for(let e=0;e<3;e++){const p=vs[e],q=vs[(e+1)%3];const pt=new Set(p.members.filter(m=>m.id!=='ball').map(m=>m.team)),qt=new Set(q.members.filter(m=>m.id!=='ball').map(m=>m.team));const same=pt.size===1&&qt.size===1&&[...pt][0]=== [...qt][0];ctx.beginPath();ctx.moveTo(...px(p.x,p.y));ctx.lineTo(...px(q.x,q.y));ctx.globalAlpha=.95;ctx.strokeStyle=same?teamColour([...pt][0]):'#f4d292';ctx.lineWidth=same?2.5:1.8;ctx.setLineDash(same?[]:[5,3]);ctx.stroke();}ctx.setLineDash([]);}}
 }
 const chosen=triangles.find(t=>t.key===selected);
 if(chosen){poly(chosen.vs);ctx.globalAlpha=1;ctx.setLineDash([]);ctx.strokeStyle='#071219';ctx.lineWidth=6;ctx.stroke();ctx.strokeStyle='#ffffff';ctx.lineWidth=3;ctx.stroke();}
 ctx.restore();
 // Independent foreground pass: above all tile fills, edges and selection outlines.
 // Reset compositing/opacity so mesh settings cannot hide the receiving surface.
 if($('showReceiving').checked){
  receivingOverlay(f);
  if(!haloModel.reason){
   ctx.save();ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';ctx.imageSmoothingEnabled=false;
   ctx.beginPath();ctx.rect(...px(-L/2,W/2),L*scale,W*scale);ctx.clip();
   ctx.drawImage(haloCanvas,...px(-L/2,W/2),L*scale,W*scale);
   ctx.beginPath();
   for(const edges of haloOutlines)for(const [x1,y1,x2,y2] of edges){
    ctx.moveTo(...px(-L/2+x1,W/2-y1));ctx.lineTo(...px(-L/2+x2,W/2-y2));
   }
   ctx.setLineDash([]);ctx.lineJoin='round';
   ctx.strokeStyle='#06250e';ctx.lineWidth=4.5;ctx.stroke();
   ctx.strokeStyle='#d0ff85';ctx.lineWidth=2.5;ctx.stroke();ctx.restore();
  }
 }
 }
 ctx.globalAlpha=1;ctx.setLineDash([]);ctx.strokeStyle='#6c9690';ctx.lineWidth=1;ctx.strokeRect(...px(-L/2,W/2),L*scale,W*scale);ctx.beginPath();ctx.moveTo(...px(0,-W/2));ctx.lineTo(...px(0,W/2));ctx.stroke();ctx.beginPath();ctx.arc(...px(0,0),9.15*scale,0,Math.PI*2);ctx.stroke();for(const side of [-1,1]){const x=side<0?-L/2:L/2-16.5;ctx.strokeRect(...px(x,20.16),16.5*scale,40.32*scale);const gx=side<0?-L/2:L/2-5.5;ctx.strokeRect(...px(gx,9.16),5.5*scale,18.32*scale);}
 vertices(f,meta,{team:isOptimizer?optimizerTeam:isIntegrity||isMarkov||isBlame||isResponses?'all':$('team').value,ball:true,detectedOnly:!isOptimizer&&!isMarkov&&!isBlame&&!isResponses&&$('detected').checked}).forEach(p=>{const ball=p.members.some(v=>v.id==='ball');if(ball){drawSoccerBall(...px(p.x,p.y),dangerColour(danger?.current),p.is_detected);return;}ctx.beginPath();ctx.arc(...px(p.x,p.y),Math.max(6,scale*1.2),0,Math.PI*2);ctx.fillStyle=teamColour(p.team);ctx.fill();const showEstimate=!isOptimizer&&!p.is_detected&&$('showEstimates').checked;ctx.strokeStyle=showEstimate?'#ffcc81':'#102321';ctx.setLineDash(showEstimate?[2,2]:[]);ctx.lineWidth=2;ctx.stroke();ctx.setLineDash([]);if(!ball){ctx.fillStyle='#ffffff';ctx.font='bold 9px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(p.number??'?',...px(p.x,p.y));}});
 if(isOptimizer){
  const result=optimizerControls(f,snapshot);
  if(plausible)drawPlausibleArrows(px);
  else drawOptimizedDefenders(result,snapshot.keeper,px,scale);
  $('teamLegend').textContent=plausible?'Tracked players · gold arrows = recommended moves over the next second'
   :'Tracked attackers · gold rings = optimized defenders · GK = tracked goalkeeper';
  $('fillLegend').textContent='';
 }else if(isResponses){
  drawResponses(f,px,scale);
 }else if(isBlame){
  drawBlame(f,px,scale);
  $('teamLegend').textContent='Gold ring = selected player · Gold arrow = recommended movement';
  $('fillLegend').textContent='';
 }else if(isMarkov){
  if(isSpatial)spatialMarkovView.paint(ctx,px,scale,L,W,teamColour);
  if(isGrid)gridMarkovView.paint(ctx,px,scale,L,W);
  if(isJoint){
   const fading=jointElapsed<1000;
   const projection=fading?previousJointProjection:
    !jointReplay||jointHold?jointMarkovView.projection():null;
   jointMarkovView.paint(ctx,px,scale,L,W,teamColour,projection,fading?1-jointElapsed/1000:1);
  }
  $('teamLegend').textContent=isJoint?($('markovJointShowSamples').checked
   ?'Circles show the tracked frame · squares show a sampled frame one second ahead'
   :'Circles show the tracked frame · colors show the focused entity’s forecast')
   :isGrid?'Tracked frame · brighter cells have higher probability one second ahead'
   :isSpatial?'Solid markers show the tracked frame · dotted paths lead to forecast means'
   :'Tracked players and ball at the selected frame';
  $('fillLegend').textContent='';
 }else drawPassAdvice(px);
 $('estimateLegend').hidden=!$('showEstimates').checked;
 $('jumpShot').hidden=!loadedChance;
 if(loadedChance){const seconds=(f.frame-loadedChance.anchorFrame)/10;$('chanceStage').textContent=`${loadedChance.outcome==='goal'?'Confirmed goal':'Recorded shot'} at ${loadedChance.time} · ${seconds<0?Math.abs(seconds).toFixed(1)+' s before marker':seconds.toFixed(1)+' s after marker'} · ${loadedChance.team}`;}else $('chanceStage').textContent='';
 $('scrub').value=index;$('frame').textContent=f.frame;$('clock').textContent=(f.timestamp??'').replace(/^00:/,'');$('vertices').textContent=points.length;$('estimated').textContent=points.filter(p=>!p.is_detected).length;
 if(selected){const t=triangles.find(t=>t.key===selected);if(t){const edges=t.vs.map((p,i)=>{const q=t.vs[(i+1)%3];return Math.hypot(p.x-q.x,p.y-q.y).toFixed(1);});$('inspect').textContent=`${t.area.toFixed(1)} m²${holdLabel} · ball access ${t.entry.score==null?t.entry.reason:Math.round(t.entry.score*100)+"/100 via "+t.entry.route+(t.entry.seconds?" (~"+t.entry.seconds.toFixed(1)+" s)":"")} · pass ${t.entry.pass==null?"—":Math.round(t.entry.pass*100)+"/100"} · carry ${t.entry.carry==null?"—":Math.round(t.entry.carry*100)+"/100"} · potential danger ${t.potential==null?"unavailable":t.potential.toFixed(3)} · edges ${edges.join(' / ')} m · ${t.vs.flatMap(v=>v.members.map(p=>p.name+(p.is_detected?'':' (estimated)'))).join(' ↔ ')}${t.ball?' · ball-adjacent':''}.`; }else $('inspect').textContent='Selected triangle is no longer present in this frame.';}
 const popup=$('tileFeedback');
 if(selected){
  const t=triangles.find(t=>t.key===selected);
  if(t){
   $('tileSummary').textContent=$('inspect').textContent;
   $('tileArea').textContent=`${t.area.toFixed(1)} m²`;
   $('tileAccess').textContent=t.entry.score==null?'—':`${Math.round(t.entry.score*100)}/100`;
   $('tileDanger').textContent=t.potential==null?'—':t.potential.toFixed(3);
   $('tileRoute').textContent=t.entry.score==null?t.entry.reason:`Best route: ${t.entry.route}${t.entry.seconds?' · '+t.entry.seconds.toFixed(1)+' s':''} · Pass ${t.entry.pass==null?'—':Math.round(t.entry.pass*100)} / Carry ${t.entry.carry==null?'—':Math.round(t.entry.carry*100)}${holdLabel}`;
   $('tilePlayers').textContent=t.vs.flatMap(v=>v.members.map(p=>p.name)).join(' · ');
   $('tileEdges').textContent='Edges: '+t.vs.map((p,i)=>{const q=t.vs[(i+1)%3];return Math.hypot(p.x-q.x,p.y-q.y).toFixed(1);}).join(' / ')+' m';
   popup.hidden=false;if(!popup.open)popup.show();positionTilePopup(t);
  }else closeTile();
 }
 else{if(popup.open)popup.close();popup.hidden=true;}
}
function positionTilePopup(t){
 const popup=$('tileFeedback'),rect=canvas.getBoundingClientRect(),size=popup.getBoundingClientRect();
 const x=rect.left+transform.ox+t.vs.reduce((s,p)=>s+p.x,0)/3*transform.scale;
 const y=rect.top+transform.oy-t.vs.reduce((s,p)=>s+p.y,0)/3*transform.scale;
 const viewportWidth=window.innerWidth??rect.width;
 const left=Math.max(8,Math.min(x-size.width/2,viewportWidth-size.width-8));
 popup.style.left=`${left}px`;popup.style.top=`${Math.max(8,y-size.height-14)}px`;
 popup.style.setProperty('--anchor-x',`${Math.max(16,Math.min(size.width-16,x-left))}px`);
}
function selectTriangle(clientX,clientY){
 if(!transform||currentView!=='tiling'||$('mode').value!=='triangles')return;
 const r=canvas.getBoundingClientRect(),p={x:(clientX-r.left-transform.ox)/transform.scale,y:-(clientY-r.top-transform.oy)/transform.scale};
 if(Math.abs(p.x)>meta.pitch_length/2||Math.abs(p.y)>meta.pitch_width/2)return;
 const hit=triangles.find(t=>inside(p,...t.vs));if(!hit)return;
 playing=false;$('play').textContent='▶ Play';selected=hit.key;draw();
}
let touchTap=null,lastTouchSelection=-Infinity;
canvas.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse')return;if(!e.isPrimary){touchTap=null;return;}touchTap={id:e.pointerId,x:e.clientX,y:e.clientY};});
canvas.addEventListener('pointermove',e=>{if(touchTap?.id===e.pointerId&&Math.hypot(e.clientX-touchTap.x,e.clientY-touchTap.y)>10)touchTap=null;});
canvas.addEventListener('pointercancel',()=>touchTap=null);
canvas.addEventListener('pointerup',e=>{if(touchTap?.id!==e.pointerId)return;const tap=touchTap;touchTap=null;if(Math.hypot(e.clientX-tap.x,e.clientY-tap.y)>10)return;lastTouchSelection=performance.now();selectTriangle(e.clientX,e.clientY);});
canvas.addEventListener('click',e=>{if(performance.now()-lastTouchSelection<600)return;selectTriangle(e.clientX,e.clientY);});
function closeTile(){selected=null;draw();}
$('clearTile').onclick=closeTile;
$('tileFeedback').addEventListener('cancel',e=>{e.preventDefault();closeTile();});
document.addEventListener('pointerdown',e=>{if(selected&&!$('tileFeedback').contains(e.target)&&e.target!==canvas)closeTile();});
window.addEventListener('scroll',()=>{const t=triangles.find(t=>t.key===selected);if(t)positionTilePopup(t);},{passive:true});

function chanceLabel(c){return `${c.outcome==='goal'?'GOAL':'SHOT'} · P${c.period} ${c.time} · ${c.team} · ${c.player??'goal marker'} · peak EPV ${c.peakEpv==null?'unavailable':c.peakEpv.toFixed(3)}`;}
function fillChances(){
 const filter=$('chanceFilter').value;
 const shown=chances.filter(c=>filter==='all'||filter==='goals'&&c.outcome==='goal'||filter==='high'&&c.highDanger);
 $('chance').replaceChildren(new Option(`Select a chance (${shown.length} available)…`,''),...shown.map(c=>new Option(chanceLabel(c),c.id)));
 $('chanceInfo').textContent=`${shown.length} clips · 20 s build-up + 8 s aftermath, bounded to the half. High = recorded attacking EPV ≥ 0.10 or a confirmed goal; this is not shot xG. Selecting loads the clip.`;
}
async function choose(){
 const token=++request;clearClipOptimizer();resetJointPlayback();playing=false;$('play').textContent='▶ Play';draw();$('chance').disabled=true;$('load').disabled=true;pendingMeta=null;
 say('Reading match metadata, phases and pre-identified chances…');
 try{const id=$('match').value;const [m,p,c]=await Promise.all([get(`/api/matches/${id}/metadata`),get(`/api/matches/${id}/phases`),get(`/api/matches/${id}/chances`)]);
 if(token!==request)return;phases=p;chances=c.chances;fillChances();$('phase').replaceChildren(new Option('Opening clip',''));
 for(let i=0;i<p.length;i++){const x=p[i];$('phase').add(new Option(`P${x.period} ${x.time_start} · ${x.team_in_possession_phase_type} / ${x.team_out_of_possession_phase_type}`,String(i)));}
 $('start').value=10;say('Select a danger chance, or load a custom tracking clip.');pendingMeta=m;
 }catch(e){if(token===request)say(e.message);}finally{if(token===request){$('chance').disabled=false;$('load').disabled=false;}}
}
let pendingMeta;
$('chanceFilter').onchange=fillChances;
$('phase').onchange=()=>{$('chance').value='';const p=phases[$('phase').value];$('start').value=p?.frame_start??10;};
$('start').oninput=()=>$('chance').value='';$('duration').onchange=()=>$('chance').value='';
async function loadClip(chance=null,initial=false){
 const token=++request,id=$('match').value;clearClipOptimizer();resetJointPlayback();playing=false;$('play').textContent='▶ Play';draw();$('load').disabled=true;
 say('Streaming real tracking data… later clips may take up to 90 seconds.');
 try{const m=(pendingMeta?.id===Number(id)?pendingMeta:null)??await get(`/api/matches/${id}/metadata`);
 const query=chance?`start=${chance.startFrame}&count=${chance.count}&end=${chance.endFrame}&period=${chance.period}`:`start=${encodeURIComponent($('start').value)}&count=${Number($('duration').value)*10}`;
 const [data,model]=await Promise.all([get(`/api/matches/${id}/clip?${query}`),get(`/api/matches/${id}/passing`).catch(()=>null)]);if(token!==request)return;configure(m);passingData=model;install(data);loadedChance=chance;
 draw();
 if(chance){const covers=data[0].frame<=chance.anchorFrame&&data.at(-1).frame>=chance.anchorFrame;const exact=data.some(f=>f.frame===chance.anchorFrame);say(covers?`Chance ready · ${data.length} frames${exact?'':' · exact outcome frame missing; surrounding tracking shown'}.`:'Tracking does not cover the outcome marker for this chance.');if(!initial)revealPlayback('smooth');}
 else say(`Ready · ${data.length} frames. Dashed marks indicate estimates.`);
 return true;
 }catch(e){if(token===request){say(e.message);return false;}}finally{if(token===request)$('load').disabled=false;}
}
$('load').onclick=()=>loadClip(chances.find(c=>c.id===$('chance').value)??null);
$('chance').onchange=()=>{const c=chances.find(c=>c.id===$('chance').value);if(c){$('start').value=c.startFrame;$('phase').value='';return loadClip(c);}};
$('jumpShot').onclick=()=>{if(!loadedChance)return;clearBlameReplay();plausibleHold=null;resetJointPlayback();resetPassAdvice();index=frames.reduce((best,f,i)=>Math.abs(f.frame-loadedChance.anchorFrame)<Math.abs(frames[best].frame-loadedChance.anchorFrame)?i:best,0);playing=false;$('play').textContent='▶ Play';draw();};
$('match').onchange=choose;$('demo').onclick=demo;
$('play').onclick=()=>{
 selected=null;
 if(blameReplay && !playing && index===blameReplay.run.end
    && blameReplay.time-blameReplay.hold?.started>=blameHoldDuration){
  playBlame(blameReplay.run, blameReplay.button);
  return;
 }
 if(!blameReplay&&index>=frames.length-1){index=0;plausibleHold=null;resetJointPlayback();resetPassAdvice();}
 playing=!playing;last=performance.now();
 if(playing&&plausibleHold)plausibleHold.started+=last-plausibleTime;
 if(playing&&blameReplay?.hold)blameReplay.hold.started+=last-blameReplay.time;
 if(playing&&jointHold){jointHold.started+=last-jointTime;jointTime=last;}
 $('play').textContent=playing?'Ⅱ Pause':'▶ Play';draw();
};
$('scrub').oninput=()=>{clearBlameReplay();plausibleHold=null;resetJointPlayback();index=Number($('scrub').value);passPlayback.seek(frames[index].frame,frames[index].period,passingData?.passes??[]);passSnapshot=null;playing=false;$('play').textContent='▶ Play';draw();};
for(const id of ['mode','team','colour','ball','ballOnly','detected','showEstimates','showReceiving'])$(id).onchange=()=>{selected=null;$('inspect').textContent=$('mode').value==='voronoi'?'Cells show proximity to each selected site; ball cells are neutral.':'Pause and click a triangle to inspect it.';draw();};
function tick(now){
 if(playing&&frames.length){
  if(currentView==='blame'&&blameReplay){
   const replay=blameReplay;
   const dt=100/Number($('speed').value);
   const resume=replay.hold?Math.max(last,replay.hold.started+blameHoldDuration):last;
   const proposed=Math.min(replay.run.end,index+Math.max(0,Math.floor((now-resume)/dt)));
   const next=plausiblePlaybackStep(replay.stops,replay.hold,index,proposed,now,blameHoldDuration);
   const holdFinished=replay.hold&&replay.time<resume&&now>=resume;
   if(next.waiting||holdFinished||next.index!==index||index===replay.run.end){
    replay.hold=next.hold;replay.time=now;index=next.index;last=now;
    if(index===replay.run.end&&!next.waiting){playing=false;$('play').textContent='▶ Replay';}
    draw();
   }
  }else if(jointViewActive()){
   const dt=100/Number($('speed').value);
   const resume=jointHold?Math.max(last,jointHold.started+jointHoldDuration):last;
   const advance=Math.max(0,Math.floor((now-resume)/dt));
   const proposed=Math.min(frames.length-1,index+advance);
   const next=plausiblePlaybackStep(jointMarkovView.playbackStops(frames,meta,passingData?.passes),jointHold,index,proposed,now,jointHoldDuration);
   if(next.waiting||next.index!==index){
    if(next.hold!==jointHold)previousJointProjection=jointHold?jointMarkovView.projection():null;
    jointHold=next.hold;jointTime=now;index=next.index;last=now;
    if(index===frames.length-1&&!next.waiting){playing=false;resetJointPlayback();$('play').textContent='▶ Replay';}
    draw();
   }
  }else if(currentView==='optimizer'&&clipOptimizer?.stops){
   const dt=100/Number($('speed').value);
   const proposed=Math.min(frames.length-1,index+Math.floor((now-last)/dt));
   const next=plausiblePlaybackStep(clipOptimizer.stops,plausibleHold,index,proposed,now);
   if(next.waiting||next.index!==index){
    plausibleHold=next.hold;plausibleTime=now;index=next.index;last=now;
    if(index===frames.length-1&&!next.waiting){playing=false;$('play').textContent='▶ Replay';}
    draw();
   }
  }else if(now<passPlayback.until){last=now;}else{
   const dt=100/Number($('speed').value);
   if(now-last>=dt){
    const proposed=Math.min(frames.length-1,index+Math.floor((now-last)/dt));
    const next=['optimizer','blame','responses'].includes(currentView)?{index:proposed,waiting:false}:passPlayback.advance(index,proposed,frames,passingData?.passes??[],now);
    index=next.index;last=now;
    if(next.waiting)passPlayback.until=performance.now()+1000;
    if(index===frames.length-1&&!next.waiting){playing=false;$('play').textContent='▶ Replay';}
    draw();
   }
  }
 }
 requestAnimationFrame(tick);
}
requestAnimationFrame(tick);window.addEventListener('resize',draw);
let tilingHalos=true,integrityHalos=false;
function setViewMode(value){
 if(currentView===value)return;
 closeSettingHelp();
 clearBlameReplay();
 plausibleHold=null;
 resetJointPlayback();
 clearOptimizer();
 resetPassAdvice();
 if(currentView==='tiling')tilingHalos=$('showReceiving').checked;
 if(currentView==='integrity')integrityHalos=$('showReceiving').checked;
 currentView=value;
 const integrity=value==='integrity', optimizer=value==='optimizer', markov=value==='markov', blame=value==='blame', responses=value==='responses';
 $('viewTiling').setAttribute('aria-pressed',String(value==='tiling'));
 $('viewIntegrity').setAttribute('aria-pressed',String(integrity));
 $('viewOptimizer').setAttribute('aria-pressed',String(optimizer));
 $('viewResponses').setAttribute('aria-pressed',String(responses));
 $('responseSettings').hidden=!responses;
 $('responseCharts').hidden=!responses;
 if(!responses&&frames.length)$('play').disabled=$('scrub').disabled=false;
 $('viewBlame').setAttribute('aria-pressed',String(blame));
 $('blameResults').hidden=!blame;
 if(blame||responses)$('meshControls').open=true;
 $('viewMarkov').setAttribute('aria-pressed',String(markov));
 $('markovPanel').hidden=!markov;
 $('tileInspector').hidden=markov||blame||responses;
 $('help-viewIntegrity').hidden=!integrity;
 if(!optimizer)$('showReceiving').checked=integrity?integrityHalos:tilingHalos;
 document.body.classList.toggle('integrity-view',integrity);
 document.body.classList.toggle('optimizer-view',optimizer);
 document.body.classList.toggle('markov-view',markov);
 document.body.classList.toggle('blame-view',blame);
 document.body.classList.toggle('responses-view',responses);
 $('meshSummary').textContent=optimizer||blame||responses?'Settings':'Mesh & colour settings';
 $('meshOptions').hidden=optimizer||markov||blame||responses;
 $('optimizerSettings').hidden=!(optimizer||blame);
 $('optimizerControls').hidden=!optimizer||!frames.length;
 $('tilingSettings').hidden=value!=='tiling';
 $('integritySettings').hidden=!integrity;
 $('toggleDanger').disabled=optimizer||markov||blame||responses;
 $('dangerPanel').hidden=true;
 $('toggleDanger').setAttribute('aria-expanded','false');
 canvas.setAttribute('aria-label',markov||blame||responses?'Pitch showing the selected tracking frame':optimizer?'Pitch showing the attack and any optimized defensive positions':'Interactive pitch: click a triangle to inspect its vertices and area');
 selected=null;
 $('inspectorTitle').textContent=integrity?'Defensive integrity diagnostics':'Tile inspector';
 $('inspect').textContent='Pause and click a triangle to inspect it.';
 draw();
};
$('viewTiling').onclick=()=>setViewMode('tiling');
$('viewIntegrity').onclick=()=>setViewMode('integrity');
$('viewOptimizer').onclick=()=>setViewMode('optimizer');
$('viewResponses').onclick=()=>{setViewMode('responses');return openResponses();};
$('viewBlame').onclick=()=>setViewMode('blame');
$('viewMarkov').onclick=()=>{
 setViewMode('markov');
 return selectMarkovModel();
};
function selectMarkovModel(){
 resetJointPlayback();
 const spatial=$('markovModel').value==='spatial';
 const grid=$('markovModel').value==='grid';
 $('markovJoint').hidden=spatial||grid;
 $('markovGrid').hidden=!grid;
 $('markovSpatial').hidden=!spatial;
 $('markovHorizonField').hidden=!spatial;
 draw();
 if(spatial||grid)return (spatial?spatialMarkovView:gridMarkovView).load(draw);
 return Promise.all([jointMarkovView.load(draw),passValueView.load(draw)]);
}
$('markovModel').onchange=selectMarkovModel;
for(const id of ['markovMode','markovHorizon','markovEntity','markovSpatialTarget','markovGridEntity','markovGridTarget','markovJointEntity','markovJointScenario','markovJointTarget','markovJointShowSamples']){
 $(id).oninput=draw;
}
for(const id of ['integrityColour','legacyDanger','integrityTiles','integrityConnections','integrityMarking','integrityFacing'])$(id).onchange=()=>{$('legacySetting').hidden=$('integrityColour').value!=='danger';draw();};
async function startup(){
 let expected=++request;
 say('Loading the default high-danger chance…');
 try{
  const matches=await get('/api/matches');if(request!==expected)return;
  $('match').replaceChildren(...matches.map(m=>new Option(m.label,String(m.id))));$('match').value='1886347';
  expected=request+1;await choose();if(request!==expected)return;
  const first=pendingMeta?.id===1886347?chances.find(c=>c.highDanger):null;
  if(first){$('chance').value=first.id;$('start').value=first.startFrame;}
  if(currentView==='responses'){
   const loadedResponse=await openResponses();
   if(loadedResponse||currentView!=='responses')return;
   expected=request;
  }
  if(!first)throw Error('No default high-danger chance available.');
  expected=request+1;const loaded=await loadClip(first,true);if(request!==expected)return;
  if(!loaded)throw Error('The default chance could not be loaded.');
  revealPlayback();
 }catch(e){
  if(request!==expected)return;
  await demo();revealPlayback();
  if(frames.length)say(`${e.message} Showing the bundled fallback clip.`);
  else $('startupLoading').textContent='Unable to load tracking. Please try Return to bundled demo.';
 }
}
setViewMode('responses');
await startup();
