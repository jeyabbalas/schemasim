/** The check report as plain text, for the terminal. */
import { formatIssue } from '../spec/issues.js';
import type { CheckReport, VariableReport } from './report.js';

export interface TextOptions {
  /** Show every variable, not only those the specification mentions or that raised a remark. */
  all?: boolean;
  /** Width of the bars. Default 24. */
  barWidth?: number;
}

const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export function percentText(p: number): string {
  if (!Number.isFinite(p)) return '–';
  const value = p * 100;
  return `${value >= 10 || value === 0 ? value.toFixed(1) : value.toPrecision(2)}%`;
}

export function numberText(x: number, isDate = false): string {
  if (!Number.isFinite(x)) return '–';
  if (isDate) return new Date(Math.round(x) * 86_400_000).toISOString().slice(0, 10);
  if (Number.isInteger(x) && Math.abs(x) < 1e15) return String(x);
  return String(Number(x.toPrecision(4)));
}

function bar(share: number, width: number): string {
  const cells = Math.max(0, Math.min(width, Math.round(share * width)));
  return '█'.repeat(cells) + (cells === 0 && share > 0 ? '▏' : '');
}

function sparkline(counts: readonly number[]): string {
  const peak = Math.max(...counts, 1);
  return counts.map((count) => (count === 0 ? ' ' : BLOCKS[Math.min(BLOCKS.length - 1, Math.floor((count / peak) * (BLOCKS.length - 1) + 0.5))])).join('');
}

function variableLines(variable: VariableReport, width: number): string[] {
  const lines: string[] = [];
  const tags = [variable.type, variable.unit ? `(${variable.unit})` : '', variable.role ? `[${variable.role}]` : ''].filter(Boolean).join(' ');
  lines.push(`${variable.path}  —  ${tags}${variable.title ? `  —  ${variable.title}` : ''}`);
  if (variable.how !== 'schema' || variable.specified.length > 0) {
    // An identifier or an entry number that nobody specified is what it is by its role in the schema.
    lines.push(`  ${variable.mentioned ? 'specified' : 'by its role'} (${variable.how}): ${variable.specified.join('; ') || '—'}`);
  } else if (!variable.countSpecified && !variable.missingSpecified) {
    lines.push('  specified: nothing — any value the schema allows');
  }
  if (variable.countSpecified) lines.push(`  entries: ${variable.countSpecified}`);
  if (variable.missingSpecified) lines.push(`  missing: ${variable.missingSpecified}`);
  if (variable.correlated) lines.push(`  ${variable.correlated.join('; ')}`);
  if (variable.n === 0) {
    lines.push('  simulated: not observed in the pilot');
    return lines;
  }
  const n = variable.n;
  const parts = [`n ${n}`];
  if (variable.kinds.structural > 0) parts.push(`not applicable ${percentText(variable.kinds.structural / n)}`);
  if (variable.kinds.missing > 0) parts.push(`missing ${percentText(variable.kinds.missing / n)}`);
  if (variable.absent > 0) parts.push(`absent ${percentText(variable.absent / n)}`);
  lines.push(`  simulated: ${parts.join(' · ')}`);
  if (variable.missing?.specified !== undefined) {
    lines.push(`    missing among applicable: ${percentText(variable.missing.simulated)} (asked ${percentText(variable.missing.specified)})`);
  }
  if (variable.calibrated) {
    const { calibrated } = variable;
    const shown = calibrated.target > 0 && calibrated.target < 1 && variable.type !== 'number' ? percentText(calibrated.simulated) : numberText(calibrated.simulated);
    lines.push(`    fitted to ${calibrated.describe}: simulated ${shown}`);
  }
  const numeric = variable.numeric;
  if (numeric) {
    const f = (x: number): string => numberText(x, numeric.isDate);
    lines.push(
      `    values: n ${numeric.n} · mean ${f(numeric.mean)}${numeric.specified ? ` (asked ${f(numeric.specified.mean)})` : ''} · sd ${numberText(numeric.sd)}${numeric.specified ? ` (asked ${numberText(numeric.specified.sd)})` : ''} · min ${f(numeric.min)} · p25 ${f(numeric.p25)} · median ${f(numeric.median)} · p75 ${f(numeric.p75)} · max ${f(numeric.max)}`,
    );
    lines.push(`    ${f(numeric.histogram.edges[0]!)} ${sparkline(numeric.histogram.counts)} ${f(numeric.histogram.edges[numeric.histogram.edges.length - 1]!)}`);
  }
  const levels = variable.levels.filter((level) => level.count > 0 || (level.specified ?? 0) > 0);
  const shown = levels.slice(0, 16);
  const labelWidth = Math.min(38, Math.max(0, ...shown.map((level) => `${JSON.stringify(level.value)} ${level.label ?? ''}`.trim().length)));
  for (const level of shown) {
    const label = `${JSON.stringify(level.value)} ${level.label ?? ''}`.trim();
    const cut = label.length > labelWidth ? `${label.slice(0, labelWidth - 1)}…` : label.padEnd(labelWidth);
    const kind = level.kind === 'value' ? '' : level.kind === 'structural' ? ' (n/a)' : ' (missing)';
    const asked = level.specified !== undefined ? `  asked ${percentText(level.specified)}, got ${percentText(level.simulated ?? 0)} where it applies` : '';
    lines.push(`    ${cut} ${percentText(level.share).padStart(6)} ${bar(level.share, width).padEnd(width)}${kind}${asked}`);
  }
  if (levels.length > shown.length) lines.push(`    … ${levels.length - shown.length} more levels`);
  if (variable.text && variable.levels.every((level) => typeof level.value !== 'string' || level.kind !== 'value')) {
    lines.push(`    text: ${variable.text.capped ? 'more than ' : ''}${variable.text.distinct} distinct, e.g. ${variable.text.examples.slice(0, 4).map((text) => JSON.stringify(text)).join(', ')}`);
  }
  if (variable.length) {
    const { length } = variable;
    lines.push(`    entries: mean ${numberText(length.mean)} (${length.min} to ${length.max})  ${length.counts.slice(0, 12).map(([size, count]) => `${size}: ${percentText(count / n)}`).join('  ')}`);
  }
  for (const flag of variable.flags) lines.push(`  ${flag.severity === 'warning' ? '!' : 'i'} ${flag.message}`);
  return lines;
}

/** Render a check report for the terminal. */
export function renderReportText(report: CheckReport, options: TextOptions = {}): string {
  const width = options.barWidth ?? 24;
  const lines: string[] = [];
  lines.push(`schemasim check${report.title ? ` — ${report.title}` : ''}`);
  if (report.specDescription) lines.push(report.specDescription);
  const generation = report.generation;
  if (generation) {
    lines.push(
      `Pilot: ${generation.records} records · seed ${generation.seed} · ${Math.round(generation.recordsPerSecond).toLocaleString('en-US')} records/s · ${generation.retried === 0 ? 'no record' : generation.retried === 1 ? '1 record' : `${generation.retried.toLocaleString('en-US')} records`} needed a second attempt` +
        (generation.plannedSeconds !== undefined ? ` · about ${numberText(generation.plannedSeconds)} s for ${generation.planned!.toLocaleString('en-US')} records` : ''),
    );
  }
  lines.push(`${report.counts.errors} error${report.counts.errors === 1 ? '' : 's'}, ${report.counts.warnings} warning${report.counts.warnings === 1 ? '' : 's'}; ${report.counts.specified} of ${report.counts.variables} variables specified`);
  if (report.issues.length > 0) {
    lines.push('');
    for (const issue of report.issues) lines.push(`  ${formatIssue(issue)}`);
  }
  const chosen = report.variables.filter((variable) => options.all || variable.mentioned || variable.flags.length > 0);
  if (chosen.length > 0) {
    lines.push('', options.all ? 'Variables' : 'Variables the specification mentions');
    for (const variable of chosen) lines.push('', ...variableLines(variable, width));
  }
  if (report.correlations.length > 0) {
    lines.push('', 'Correlations (asked → simulated Spearman)');
    for (const item of report.correlations) lines.push(`  ${item.a} ~ ${item.b}: ${item.specified} (${item.method}) → ${item.simulated.toFixed(3)}  (n ${item.n})`);
  }
  const never = report.rules.filter((rule) => rule.n > 0 && rule.applies === 0);
  if (report.rules.length > 0) {
    lines.push('', `Rules: ${report.rules.length}; ${never.length} never applied in the pilot`);
    for (const rule of never.slice(0, 12)) lines.push(`  never applied: ${(rule.comment ?? `${rule.type} rule on ${rule.targets.join(', ')}`).slice(0, 150)}`);
  }
  lines.push('', report.ok ? 'OK — the specification can be simulated.' : 'NOT OK — fix the errors above before simulating.');
  return lines.join('\n');
}
