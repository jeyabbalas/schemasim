/**
 * The check report as one self-contained HTML document: no external scripts, styles, fonts or
 * images, so it can be saved, mailed, or shown in a frame.
 *
 * Reading the pictures: blue is what was simulated, a dark marker or line is what the
 * specification asked for. Orange marks missing codes and grey marks "not applicable".
 */
import type { Issue } from '../spec/issues.js';
import type { CheckReport, LevelReport, NumericReport, VariableReport } from './report.js';
import { niceStep } from './stats.js';
import { numberText, percentText } from './text.js';

export interface HtmlOptions {
  /** Document title. Default: "Specification check — " and the schema's title. */
  title?: string;
  /** Leave out the variables the specification does not mention. Default false. */
  specifiedOnly?: boolean;
}

function esc(text: unknown): string {
  return String(text).replace(/[&<>"']/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'));
}

const STYLE = `
.viz-root{color-scheme:light;--surface:#ffffff;--page:#f9f9f9;--ink:#191919;--ink-2:#666666;--grid:#e7e7e7;--axis:#c2c2c2;--border:rgba(11,11,11,.10);
--value:#257de0;--missing:#f47230;--na:#b4b4b4;--absent:#e2e2e2;--target:#191919;--good:#0aac23;--good-ink:#006c10;--warning:#fbb315;--critical:#dc3c3d;--wash:rgba(37,125,224,.08)}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .viz-root{color-scheme:dark;--surface:#191919;--page:#0b0b0b;--ink:#efefef;--ink-2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);
--value:#338ced;--missing:#e76624;--na:#5c5c5c;--absent:#383838;--target:#efefef;--good-ink:#53c556;--wash:rgba(51,140,237,.12)}}
:root[data-theme="dark"] .viz-root{color-scheme:dark;--surface:#191919;--page:#0b0b0b;--ink:#efefef;--ink-2:#9c9c9c;--grid:#303030;--axis:#474747;--border:rgba(255,255,255,.10);
--value:#338ced;--missing:#e76624;--na:#5c5c5c;--absent:#383838;--target:#efefef;--good-ink:#53c556;--wash:rgba(51,140,237,.12)}
*{box-sizing:border-box}
html,body{margin:0}
body{background:var(--page,#f9f9f9)}
.viz-root{background:var(--page);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px;min-height:100vh}
.wrap{max-width:1240px;margin:0 auto}
h1{font-size:22px;margin:0 0 2px;font-weight:650}
h2{font-size:16px;margin:32px 0 10px;font-weight:650}
h3{font-size:14px;margin:0;font-weight:650;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
p{margin:0}
.sub{color:var(--ink-2)}
.verdict{display:flex;gap:10px;align-items:flex-start;margin:16px 0;padding:12px 14px;background:var(--surface);border:1px solid var(--border);border-radius:8px}
.verdict .mark{flex:none;width:22px;height:22px;border-radius:50%;color:#fff;font-weight:700;display:grid;place-items:center;font-size:13px}
.verdict.ok .mark{background:var(--good)}.verdict.bad .mark{background:var(--critical)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.tile{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px 14px}
.tile .label{color:var(--ink-2);font-size:12px}
.tile .value{font-size:22px;font-weight:600;margin-top:2px}
.tile .note{color:var(--ink-2);font-size:12px}
.issues{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.issue{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:10px 12px;display:grid;grid-template-columns:auto 1fr;gap:4px 10px}
.badge{font-size:11px;font-weight:650;border-radius:10px;padding:1px 8px;align-self:start;white-space:nowrap;border:1px solid var(--border)}
.badge.error::before{content:"\\2715  "}.badge.warning::before{content:"\\26A0  "}.badge.info::before{content:"\\2139  "}
.badge.error{background:var(--critical);color:#fff;border-color:transparent}
.badge.warning{background:var(--warning);color:#0b0b0b;border-color:transparent}
.issue code,.where{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;color:var(--ink-2);overflow-wrap:anywhere}
.hint{color:var(--ink-2);grid-column:2}
.filters{display:flex;flex-wrap:wrap;gap:14px;align-items:center;margin:0 0 10px}
.filters input[type=search]{font:inherit;color:inherit;background:var(--surface);border:1px solid var(--axis);border-radius:6px;padding:6px 10px;min-width:240px}
.filters label{display:inline-flex;gap:6px;align-items:center;color:var(--ink-2)}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--ink-2);font-size:12px;margin:0 0 12px}
.legend span{display:inline-flex;align-items:center;gap:6px}
.sw{display:inline-block;width:12px;height:10px;border-radius:2px}
.sw.value{background:var(--value)}.sw.missing{background:var(--missing)}.sw.na{background:var(--na)}.sw.absent{background:var(--absent);border:1px solid var(--axis)}
.sw.target{width:2px;height:14px;border-radius:0;background:var(--target)}
.sw.line{width:16px;height:2px;border-radius:1px;background:var(--target)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:12px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:14px;display:grid;gap:8px;align-content:start;min-width:0}
.card header{display:flex;justify-content:space-between;gap:10px;align-items:baseline}
.card .type{color:var(--ink-2);font-size:12px;white-space:nowrap}
.card .title{color:var(--ink-2)}
.spec{font-size:13px}.spec b{font-weight:600}
.spec.none{color:var(--ink-2)}
.kinds{display:grid;gap:4px}
.strip{display:flex;gap:2px;height:8px}
.strip span{display:block;height:8px;border-radius:4px;min-width:2px}
.kinds .key{display:flex;flex-wrap:wrap;gap:2px 12px;font-size:12px;color:var(--ink-2)}
.kinds .key span{display:inline-flex;gap:5px;align-items:center}
.levels{display:grid;gap:3px}
.row{display:grid;grid-template-columns:minmax(90px,42%) 1fr 52px;gap:8px;align-items:center;font-size:12.5px;border-radius:4px;padding:1px 2px;outline:none}
.row:hover,.row:focus-visible{background:var(--wash)}
.row .lab{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row .lab code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--ink-2);margin-right:4px}
.track{position:relative;height:16px}
.bar{position:absolute;left:0;top:3px;height:10px;border-radius:0 4px 4px 0;background:var(--value);min-width:1px}
.bar.missing{background:var(--missing)}.bar.structural{background:var(--na)}
.tick{position:absolute;top:0;width:2px;height:16px;margin-left:-1px;background:var(--target);box-shadow:0 0 0 2px var(--surface)}
.row .val{text-align:right;font-variant-numeric:tabular-nums}
.more{color:var(--ink-2);font-size:12px}
svg.hist{display:block;width:100%;height:auto;overflow:visible}
svg.hist .col{fill:var(--value)}
svg.hist .hit{fill:transparent}
svg.hist .hit:hover,svg.hist .hit:focus-visible{fill:var(--wash);outline:none}
svg.hist .base{stroke:var(--axis);stroke-width:1}
svg.hist .want{fill:none;stroke:var(--target);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
svg.hist text{fill:var(--ink-2);font-size:10px;font-variant-numeric:tabular-nums}
.stats{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:12px;color:var(--ink-2);margin:0}
.stats b{color:var(--ink);font-weight:600;font-variant-numeric:tabular-nums}
.flag{font-size:12.5px;border-left:3px solid var(--warning);padding:2px 0 2px 8px}
.flag.info{border-left-color:var(--axis)}
.flag::before{content:"\\26A0  ";}.flag.info::before{content:"\\2139  "}
details{font-size:12px}
details summary{cursor:pointer;color:var(--ink-2)}
table{border-collapse:collapse;width:100%;font-size:12.5px}
th,td{text-align:left;padding:5px 10px 5px 0;border-bottom:1px solid var(--grid);vertical-align:top}
th{color:var(--ink-2);font-weight:600}
td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:12px 14px;overflow-x:auto}
.meter{display:inline-block;width:80px;height:8px;border-radius:4px;background:var(--absent);vertical-align:middle;margin-right:8px;overflow:hidden}
.meter i{display:block;height:8px;background:var(--value);border-radius:4px}
pre{margin:0;font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
#tip{position:fixed;z-index:10;pointer-events:none;background:var(--ink);color:var(--surface);border-radius:6px;padding:6px 9px;font-size:12px;max-width:320px;box-shadow:0 4px 14px rgba(0,0,0,.25)}
#tip .tv{font-weight:650;font-size:13px}
[hidden]{display:none!important}
footer{margin-top:28px;color:var(--ink-2);font-size:12px}
@media print{.filters{display:none}.viz-root{padding:0}}
`;

const SCRIPT = `
(function(){
  var tip=document.getElementById('tip');
  function place(e,t){
    var lines=t.getAttribute('data-tip').split('\\n');tip.textContent='';
    lines.forEach(function(line,i){var d=document.createElement('div');if(i===0)d.className='tv';d.textContent=line;tip.appendChild(d);});
    tip.hidden=false;
    var r=tip.getBoundingClientRect(),x,y;
    if(e.clientX!==undefined&&e.type!=='focusin'){x=e.clientX+14;y=e.clientY+14;}
    else{var b=t.getBoundingClientRect();x=b.left+b.width/2;y=b.bottom+6;}
    if(x+r.width>window.innerWidth-8)x=window.innerWidth-r.width-8;
    if(y+r.height>window.innerHeight-8)y=y-r.height-28;
    tip.style.left=Math.max(8,x)+'px';tip.style.top=Math.max(8,y)+'px';
  }
  function over(e){var t=e.target&&e.target.closest?e.target.closest('[data-tip]'):null;if(t)place(e,t);else tip.hidden=true;}
  document.addEventListener('pointermove',over);
  document.addEventListener('focusin',over);
  document.addEventListener('focusout',function(){tip.hidden=true;});
  document.addEventListener('pointerleave',function(){tip.hidden=true;});
  window.addEventListener('scroll',function(){tip.hidden=true;},{passive:true});
  var q=document.getElementById('q'),os=document.getElementById('only-spec'),of=document.getElementById('only-flag'),count=document.getElementById('shown');
  function filter(){
    var text=(q.value||'').toLowerCase(),n=0;
    document.querySelectorAll('.card').forEach(function(card){
      var ok=(!text||card.getAttribute('data-search').indexOf(text)>=0)&&(!os.checked||card.getAttribute('data-spec')==='1')&&(!of.checked||card.getAttribute('data-flag')==='1');
      card.hidden=!ok;if(ok)n++;
    });
    count.textContent=n+' shown';
  }
  if(q){q.addEventListener('input',filter);os.addEventListener('change',filter);of.addEventListener('change',filter);filter();}
})();
`;

function tile(label: string, value: string, note = ''): string {
  return `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</div>`;
}

function issueItem(issue: Issue): string {
  return `<li class="issue"><span class="badge ${issue.severity}">${issue.severity}</span><div>${issue.path ? `<span class="where">${esc(issue.path)}</span><br>` : ''}${esc(issue.message)}</div>${issue.hint ? `<div class="hint">${esc(issue.hint)}</div>` : ''}</li>`;
}

function levelLabel(level: LevelReport): string {
  return `${JSON.stringify(level.value)}${level.label ? ` ${level.label}` : ''}`;
}

function levelRows(variable: VariableReport): string {
  const levels = variable.levels.filter((level) => level.count > 0 || (level.expected ?? 0) > 0);
  if (levels.length === 0) return '';
  const limit = 14;
  const shown = levels.length > limit ? [...levels].sort((a, b) => b.share - a.share).slice(0, limit) : levels;
  let peak = 0;
  for (const level of shown) peak = Math.max(peak, level.share, level.expected ?? 0);
  const scale = peak > 0 ? 100 / (peak * 1.04) : 0;
  const rows = shown.map((level) => {
    const tip = [
      `${percentText(level.share)} of ${variable.n.toLocaleString('en-US')} (${level.count.toLocaleString('en-US')})`,
      levelLabel(level),
      level.kind === 'value' ? '' : level.kind === 'structural' ? 'a "not applicable" code' : 'a missing code',
      level.specified !== undefined ? `asked ${percentText(level.specified)}, simulated ${percentText(level.simulated ?? 0)} where the specification applies` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const tick = level.expected !== undefined && level.expected > 0 ? `<span class="tick" style="left:${(level.expected * scale).toFixed(2)}%"></span>` : '';
    return `<div class="row" tabindex="0" data-tip="${esc(tip)}"><span class="lab"><code>${esc(JSON.stringify(level.value))}</code>${esc(level.label ?? '')}</span><span class="track"><span class="bar ${level.kind}" style="width:${(level.share * scale).toFixed(2)}%"></span>${tick}</span><span class="val">${esc(percentText(level.share))}</span></div>`;
  });
  const more = levels.length > shown.length ? `<div class="more">… and ${levels.length - shown.length} more levels (the ${limit} most frequent are shown)</div>` : '';
  return `<div class="levels">${rows.join('')}${more}</div>`;
}

/** Columns over an ordered axis, with an optional line for what was asked. */
function columns(
  bins: Array<{ label: string; count: number; expected?: number }>,
  total: number,
  ticks: Array<{ at: number; label: string }>,
  caption: string,
  discrete = false,
): string {
  const width = 330;
  const height = 96;
  const top = 6;
  const bottom = 16;
  const plot = height - top - bottom;
  let peak = 1;
  for (const bin of bins) peak = Math.max(peak, bin.count, bin.expected ?? 0);
  const step = width / bins.length;
  const gap = step >= 5 ? 2 : step >= 3 ? 1 : 0;
  const body: string[] = [];
  const points: string[] = [];
  bins.forEach((bin, i) => {
    const x = i * step;
    const h = (bin.count / peak) * plot;
    // Counts of a few separate values are bars, kept thin; a histogram's columns fill their bins.
    const w = discrete ? Math.min(Math.max(step - gap, 0.5), 24) : Math.max(step - gap, 0.5);
    const left = x + (step - w) / 2;
    const r = Math.min(4, w / 2, h);
    if (h > 0) {
      const y = top + plot - h;
      // Rounded at the data end, square on the baseline.
      body.push(`<path class="col" d="M${left.toFixed(2)},${(top + plot).toFixed(2)}V${(y + r).toFixed(2)}q0,${(-r).toFixed(2)} ${r.toFixed(2)},${(-r).toFixed(2)}h${(w - 2 * r).toFixed(2)}q${r.toFixed(2)},0 ${r.toFixed(2)},${r.toFixed(2)}V${(top + plot).toFixed(2)}z"/>`);
    }
    if (bin.expected !== undefined) points.push(`${(x + step / 2).toFixed(2)},${(top + plot - (bin.expected / peak) * plot).toFixed(2)}`);
  });
  const line = points.length > 1 ? `<polyline class="want" points="${points.join(' ')}"/>` : '';
  const hits = bins
    .map((bin, i) => {
      const tip = [`${bin.count.toLocaleString('en-US')} (${percentText(total > 0 ? bin.count / total : 0)})`, bin.label, bin.expected !== undefined ? `asked: about ${percentText(total > 0 ? bin.expected / total : 0)}` : ''].filter(Boolean).join('\n');
      return `<rect class="hit" tabindex="0" x="${(i * step).toFixed(2)}" y="0" width="${step.toFixed(2)}" height="${top + plot}" data-tip="${esc(tip)}"><title>${esc(tip.replace(/\n/g, ' — '))}</title></rect>`;
    })
    .join('');
  const labels = ticks
    .map((tick) => {
      const x = Math.min(Math.max(tick.at * width, 0), width);
      const anchor = x < 24 ? 'start' : x > width - 24 ? 'end' : 'middle';
      return `<text x="${x.toFixed(1)}" y="${height - 3}" text-anchor="${anchor}">${esc(tick.label)}</text>`;
    })
    .join('');
  return `<svg class="hist" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(caption)}">${body.join('')}<line class="base" x1="0" x2="${width}" y1="${top + plot}" y2="${top + plot}"/>${line}${hits}${labels}</svg>`;
}

function histogram(variable: VariableReport, numeric: NumericReport): string {
  const { edges, counts } = numeric.histogram;
  const f = (x: number): string => numberText(x, numeric.isDate);
  const whole = numeric.integers && edges.length > 1 && Math.abs(edges[1]! - edges[0]! - 1) < 1e-9;
  const bins = counts.map((count, i) => {
    const lo = edges[i]!;
    const hi = edges[i + 1]!;
    const label = whole ? f(lo + 0.5) : numeric.integers ? `${f(Math.ceil(lo))} to ${f(Math.floor(hi))}` : `${f(lo)} to ${f(hi)}`;
    const bin: { label: string; count: number; expected?: number } = { label, count };
    if (numeric.expected) bin.expected = numeric.expected[i]!;
    return bin;
  });
  const first = edges[0]!;
  const last = edges[edges.length - 1]!;
  const span = last - first;
  const ticks: Array<{ at: number; label: string }> = [];
  if (span > 0) {
    if (numeric.isDate) {
      for (const share of [0, 0.5, 1]) ticks.push({ at: share, label: f(first + share * span) });
    } else {
      const step = niceStep(span / 4);
      for (let x = Math.ceil(first / step) * step; x <= last + 1e-9; x += step) ticks.push({ at: (x - first) / span, label: f(Number(x.toPrecision(12))) });
    }
  } else {
    ticks.push({ at: 0.5, label: f(first + 0.5) });
  }
  const caption = `Histogram of ${variable.path}: ${numeric.n} values from ${f(numeric.min)} to ${f(numeric.max)}, mean ${f(numeric.mean)}`;
  const table = `<details><summary>Table</summary><table><thead><tr><th>Values</th><th class="num">Simulated</th>${numeric.expected ? '<th class="num">Asked (about)</th>' : ''}</tr></thead><tbody>${bins
    .map((bin) => `<tr><td>${esc(bin.label)}</td><td class="num">${bin.count}</td>${bin.expected !== undefined ? `<td class="num">${numberText(bin.expected)}</td>` : ''}</tr>`)
    .join('')}</tbody></table></details>`;
  const specified = numeric.specified;
  const stats = [
    `n <b>${numeric.n.toLocaleString('en-US')}</b>`,
    `mean <b>${esc(f(numeric.mean))}</b>${specified ? ` (asked ${esc(f(specified.mean))})` : ''}`,
    `sd <b>${esc(numberText(numeric.sd))}</b>${specified ? ` (asked ${esc(numberText(specified.sd))})` : ''}`,
    `median <b>${esc(f(numeric.median))}</b>`,
    `quartiles <b>${esc(f(numeric.p25))} – ${esc(f(numeric.p75))}</b>`,
    `range <b>${esc(f(numeric.min))} – ${esc(f(numeric.max))}</b>`,
  ];
  return `${columns(bins, numeric.n, ticks, caption)}<p class="stats">${stats.map((item) => `<span>${item}</span>`).join('')}</p>${numeric.histogram.clamped ? '<p class="more">The few most extreme values are counted in the end bars.</p>' : ''}${table}`;
}

function lengths(variable: VariableReport): string {
  const length = variable.length!;
  if (length.max - length.min > 60) {
    return `<p class="stats"><span>entries: mean <b>${numberText(length.mean)}</b></span><span>range <b>${length.min} – ${length.max}</b></span></p>`;
  }
  const byCount = new Map(length.counts);
  let total = 0;
  for (const [, count] of length.counts) total += count;
  const bins: Array<{ label: string; count: number }> = [];
  for (let size = length.min; size <= length.max; size++) bins.push({ label: `${size} entr${size === 1 ? 'y' : 'ies'}`, count: byCount.get(size) ?? 0 });
  const span = Math.max(length.max - length.min + 1, 1);
  const step = Math.max(1, niceStep(span / 6));
  const ticks: Array<{ at: number; label: string }> = [];
  for (let size = Math.ceil(length.min / step) * step; size <= length.max; size += step) ticks.push({ at: (size - length.min + 0.5) / span, label: String(size) });
  return `${columns(bins, total, ticks, `Number of entries of ${variable.path}`, true)}<p class="stats"><span>entries: mean <b>${numberText(length.mean)}</b></span><span>range <b>${length.min} – ${length.max}</b></span></p>`;
}

function kinds(variable: VariableReport): string {
  const n = variable.n;
  const parts: Array<[string, string, number]> = [
    ['value', 'a value', variable.kinds.value],
    ['missing', 'missing', variable.kinds.missing],
    ['na', 'not applicable', variable.kinds.structural],
    ['absent', 'left out', variable.absent],
  ];
  const present = parts.filter(([, , count]) => count > 0);
  if (present.length <= 1 && variable.kinds.value === n) return '';
  const strip = present.map(([name, , count]) => `<span class="sw ${name}" style="flex:${count} 0 0"></span>`).join('');
  const key = present.map(([name, label, count]) => `<span><i class="sw ${name}"></i>${label} ${percentText(count / n)}</span>`).join('');
  const tip = present.map(([, label, count]) => `${label}: ${percentText(count / n)} (${count.toLocaleString('en-US')})`).join('\n');
  return `<div class="kinds" tabindex="0" data-tip="${esc(`${n.toLocaleString('en-US')} observations\n${tip}`)}"><div class="strip">${strip}</div><div class="key">${key}</div></div>`;
}

function card(variable: VariableReport): string {
  const mentioned = variable.how !== 'schema' || variable.missingSpecified !== undefined || variable.countSpecified !== undefined || variable.correlated !== undefined;
  const type = [variable.type, variable.unit, variable.role].filter(Boolean).join(' · ');
  const parts: string[] = [];
  parts.push(`<header><h3>${esc(variable.path)}</h3><span class="type">${esc(type)}</span></header>`);
  if (variable.title) parts.push(`<p class="title">${esc(variable.title)}</p>`);
  if (variable.specified.length > 0) parts.push(`<p class="spec"><b>Asked</b> (${esc(variable.how)}): ${esc(variable.specified.join('; '))}</p>`);
  else if (variable.how === 'schema') parts.push('<p class="spec none">Not specified: any value the schema allows.</p>');
  if (variable.countSpecified) parts.push(`<p class="spec"><b>Entries</b>: ${esc(variable.countSpecified)}</p>`);
  if (variable.missingSpecified) parts.push(`<p class="spec"><b>Missing</b>: ${esc(variable.missingSpecified)}</p>`);
  if (variable.correlated) parts.push(`<p class="spec"><b>Correlated</b>: ${esc(variable.correlated.join('; '))}</p>`);
  if (variable.n === 0) {
    parts.push('<p class="spec none">Not observed in the pilot sample.</p>');
  } else {
    parts.push(kinds(variable));
    if (variable.numeric) parts.push(histogram(variable, variable.numeric));
    parts.push(levelRows(variable));
    if (variable.length) parts.push(lengths(variable));
    if (variable.text && !variable.levels.some((level) => typeof level.value === 'string' && level.kind === 'value')) {
      parts.push(`<p class="stats"><span>${variable.text.capped ? 'more than ' : ''}<b>${variable.text.distinct}</b> different texts, e.g. ${variable.text.examples.slice(0, 4).map((text) => `<code>${esc(text)}</code>`).join(', ')}</span></p>`);
    }
    const extra: string[] = [];
    if (variable.missing?.specified !== undefined) extra.push(`<span>missing where it applies <b>${percentText(variable.missing.simulated)}</b> (asked ${percentText(variable.missing.specified)})</span>`);
    if (variable.calibrated) {
      const { calibrated } = variable;
      const isShare = variable.levels.length > 0 && !variable.numeric;
      extra.push(`<span>fitted to ${esc(calibrated.describe)}: simulated <b>${isShare ? percentText(calibrated.simulated) : numberText(calibrated.simulated)}</b></span>`);
    }
    if (extra.length > 0) parts.push(`<p class="stats">${extra.join('')}</p>`);
  }
  for (const flag of variable.flags) parts.push(`<p class="flag ${flag.severity}">${esc(flag.message)}</p>`);
  const search = `${variable.path} ${variable.title ?? ''} ${variable.group ?? ''}`.toLowerCase();
  return `<article class="card" data-search="${esc(search)}" data-spec="${mentioned ? 1 : 0}" data-flag="${variable.flags.length > 0 ? 1 : 0}">${parts.filter(Boolean).join('')}</article>`;
}

/** Render a check report as a self-contained HTML document. */
export function renderReportHtml(report: CheckReport, options: HtmlOptions = {}): string {
  const title = options.title ?? `Specification check${report.title ? ` — ${report.title}` : ''}`;
  const generation = report.generation;
  const out: string[] = [];
  out.push(`<h1>Specification check</h1><p class="sub">${esc([report.title, report.specDescription].filter(Boolean).join(' — ') || 'schemasim')}</p>`);
  const flagged = report.variables.filter((variable) => variable.flags.some((flag) => flag.severity === 'warning')).length;
  out.push(
    `<div class="verdict ${report.ok ? 'ok' : 'bad'}"><span class="mark" aria-hidden="true">${report.ok ? '&#10003;' : '&#10005;'}</span><div><strong>${
      report.ok ? 'The specification can be simulated.' : 'The specification cannot be simulated as it is.'
    }</strong><br><span class="sub">${
      report.ok
        ? `${report.counts.warnings === 0 ? 'Nothing to remark.' : `${report.counts.warnings} remark${report.counts.warnings === 1 ? '' : 's'} to look at (${flagged} variable${flagged === 1 ? '' : 's'}).`} Every record of the pilot is valid against the schema.`
        : 'Fix the errors listed below; nothing that follows them can be trusted until then.'
    }</span></div></div>`,
  );
  const tiles: string[] = [];
  if (generation) tiles.push(tile('Pilot sample', `${generation.records.toLocaleString('en-US')}`, `records · seed ${generation.seed}`));
  tiles.push(tile('Variables specified', `${report.counts.specified} of ${report.counts.variables}`, 'the rest follow the schema'));
  tiles.push(tile('Errors', String(report.counts.errors)), tile('Warnings', String(report.counts.warnings)));
  if (generation) {
    tiles.push(tile('Speed', `${Math.round(generation.recordsPerSecond).toLocaleString('en-US')}/s`, generation.plannedSeconds !== undefined ? `about ${numberText(generation.plannedSeconds)} s for ${generation.planned!.toLocaleString('en-US')} records` : 'records per second'));
    tiles.push(tile('Second attempts', `${generation.retries}`, generation.records > 0 ? `${percentText(generation.retries / generation.records)} of records` : ''));
  }
  out.push(`<div class="tiles">${tiles.join('')}</div>`);

  if (report.issues.length > 0) {
    const order = { error: 0, warning: 1, info: 2 } as const;
    const sorted = [...report.issues].sort((a, b) => order[a.severity] - order[b.severity]);
    out.push(`<h2>Remarks on the specification (${report.issues.length})</h2><ul class="issues">${sorted.map(issueItem).join('')}</ul>`);
  }

  const variables = options.specifiedOnly
    ? report.variables.filter((variable) => variable.how !== 'schema' || variable.flags.length > 0 || variable.missingSpecified !== undefined || variable.countSpecified !== undefined)
    : report.variables;
  if (variables.length > 0) {
    out.push(`<h2>Variables: asked and simulated</h2>`);
    out.push(
      `<div class="filters"><input id="q" type="search" placeholder="Filter by name or title" aria-label="Filter variables"><label><input id="only-spec" type="checkbox"> only those the specification mentions</label><label><input id="only-flag" type="checkbox"> only those with remarks</label><span id="shown" class="sub"></span></div>`,
    );
    out.push(
      `<div class="legend"><span><i class="sw value"></i>simulated value</span><span><i class="sw missing"></i>missing code</span><span><i class="sw na"></i>not applicable (skipped by design)</span><span><i class="sw absent"></i>property left out</span><span><i class="sw target"></i>asked, as a share of all records</span><span><i class="sw line"></i>asked distribution</span></div>`,
    );
    out.push(`<div class="cards">${variables.map(card).join('')}</div>`);
  }

  if (report.correlations.length > 0) {
    out.push(
      `<h2>Correlations</h2><div class="panel"><table><thead><tr><th>Variables</th><th>Asked</th><th class="num">Asked value</th><th class="num">Simulated (Spearman)</th><th class="num">Pairs</th></tr></thead><tbody>${report.correlations
        .map((item) => `<tr><td>${esc(item.a)} and ${esc(item.b)}</td><td>${esc(item.method)}</td><td class="num">${item.specified}</td><td class="num">${item.simulated.toFixed(3)}</td><td class="num">${item.n.toLocaleString('en-US')}</td></tr>`)
        .join('')}</tbody></table></div>`,
    );
  }

  if (report.rules.length > 0) {
    const never = report.rules.filter((rule) => rule.n > 0 && rule.applies === 0).length;
    out.push(
      `<h2>Rules of the schema (${report.rules.length})</h2><p class="sub" style="margin-bottom:8px">How often each rule's condition held in the pilot. ${never > 0 ? `${never} never applied: the values that trigger them were not simulated.` : 'Every rule applied at least once.'}</p><div class="panel"><table><thead><tr><th>Applies in</th><th>Kind</th><th>When</th><th>Decides</th><th>Rule</th></tr></thead><tbody>${report.rules
        .map(
          (rule) =>
            `<tr><td style="white-space:nowrap"><span class="meter"><i style="width:${(rule.applies * 100).toFixed(1)}%"></i></span>${percentText(rule.applies)}</td><td>${esc(rule.type)}</td><td>${esc(rule.gates.join(', '))}</td><td>${esc(rule.targets.join(', '))}</td><td>${esc((rule.comment ?? '').slice(0, 260))}${(rule.comment ?? '').length > 260 ? '…' : ''}</td></tr>`,
        )
        .join('')}</tbody></table></div>`,
    );
  }

  if (generation && (generation.deadEnds.length > 0 || generation.outOfRange.length > 0 || generation.unmasked.length > 0)) {
    const rows: string[] = [];
    for (const [path, count] of generation.deadEnds) rows.push(`<tr><td>${esc(path)}</td><td>left without an allowed value; the record was started again</td><td class="num">${count}</td></tr>`);
    for (const item of generation.outOfRange) rows.push(`<tr><td>${esc(item.path)}</td><td>formula result outside the schema (e.g. ${esc(JSON.stringify(item.example))})</td><td class="num">${item.count}</td></tr>`);
    for (const [path, count] of generation.unmasked) rows.push(`<tr><td>${esc(path)}</td><td>was to be missing, but a rule requires a value</td><td class="num">${count}</td></tr>`);
    out.push(`<h2>Where generation struggled</h2><div class="panel"><table><thead><tr><th>Variable</th><th>What happened</th><th class="num">Times</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`);
  }

  if (report.order.length > 0) {
    out.push(`<h2>Order of simulation</h2><div class="panel"><p class="sub">Each variable is drawn after the ones it depends on (rules of the schema first, then the specification).</p><pre>${esc(report.order.join(' → '))}</pre></div>`);
  }
  if (report.sample.length > 0) {
    out.push(`<h2>Sample records</h2><div class="panel"><pre>${esc(report.sample.map((record) => JSON.stringify(record)).join('\n\n'))}</pre></div>`);
  }
  out.push('<footer>Made with schemasim. The data in this report are simulated; no real person is described.</footer>');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="viz-root"><div class="wrap">
${out.join('\n')}
</div></div>
<div class="viz-root" style="padding:0;min-height:0;background:none"><div id="tip" role="tooltip" hidden></div></div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
