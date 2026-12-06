/** Problems and remarks found while reading a specification against a schema. */

export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  severity: Severity;
  /** A stable identifier of the kind of issue, e.g. `unknown-variable`. */
  code: string;
  /** Where in the specification, e.g. `variables.age.sd`; empty when it concerns the schema. */
  path: string;
  message: string;
  /** What to do about it. */
  hint?: string;
}

export class Issues {
  readonly list: Issue[] = [];

  private add(severity: Severity, path: string, code: string, message: string, hint?: string): void {
    const issue: Issue = { severity, code, path, message };
    if (hint !== undefined) issue.hint = hint;
    this.list.push(issue);
  }

  error(path: string, code: string, message: string, hint?: string): void {
    this.add('error', path, code, message, hint);
  }

  warning(path: string, code: string, message: string, hint?: string): void {
    this.add('warning', path, code, message, hint);
  }

  info(path: string, code: string, message: string, hint?: string): void {
    this.add('info', path, code, message, hint);
  }

  get hasErrors(): boolean {
    return this.list.some((issue) => issue.severity === 'error');
  }

  get errors(): Issue[] {
    return this.list.filter((issue) => issue.severity === 'error');
  }
}

/** One line per issue, for messages and the command line. */
export function formatIssue(issue: Issue): string {
  const where = issue.path ? `${issue.path}: ` : '';
  const hint = issue.hint ? ` ${issue.hint}` : '';
  return `${issue.severity}: ${where}${issue.message}${hint}`;
}

/** The closest candidates to a misspelt name. */
export function suggest(name: string, candidates: Iterable<string>, limit = 3): string[] {
  const target = name.toLowerCase();
  const scored: Array<[number, string]> = [];
  for (const candidate of candidates) {
    const other = candidate.toLowerCase();
    let score = editDistance(target, other);
    if (other.includes(target) || target.includes(other)) score = Math.min(score, 1);
    if (other.endsWith(`.${target}`) || other.endsWith(`].${target}`)) score = 0;
    if (score <= Math.max(2, Math.floor(target.length / 3))) scored.push([score, candidate]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
  return scored.slice(0, limit).map(([, candidate]) => candidate);
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 6) return 99;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** "Did you mean …?" for a hint, or an empty string. */
export function didYouMean(name: string, candidates: Iterable<string>): string {
  const close = suggest(name, candidates);
  if (close.length === 0) return '';
  return `Did you mean ${close.map((c) => `"${c}"`).join(' or ')}?`;
}
