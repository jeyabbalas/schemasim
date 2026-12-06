/**
 * Checkers for the JSON Schema `format` values schemasim understands.
 *
 * JSON Schema 2020-12 treats `format` as an annotation, so the validator only consults these
 * when it is created with `assertFormats: true`. The generator does not call them: it builds the
 * strings of a format to fit it (src/engine/strings.ts). Only with `assertFormats: true` are
 * those strings held to these checkers, when each finished record is proven valid; otherwise a
 * string is checked against its `pattern` and lengths, not against its `format`.
 *
 * Each checker implements the grammar the specification points at (RFC 3339 for dates and
 * times, RFC 5321 for e-mail, RFC 1123 for host names, RFC 2673/4291 for IP addresses, RFC 3986
 * for URIs, RFC 4122 for UUIDs, RFC 6901 for JSON Pointers, ECMA-262 for regular expressions)
 * and is deliberately strict: no surrounding whitespace, ASCII digits only, real calendar dates.
 */

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** RFC 3339 `full-date`: `YYYY-MM-DD` naming a day that exists in the proleptic Gregorian calendar. */
function isDate(text: string): boolean {
  const m = DATE.exec(text);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const limit = month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1]!;
  return day <= limit;
}

const TIME = /^([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]+)?(?:[Zz]|([+-])([0-9]{2}):([0-9]{2}))$/;

/**
 * RFC 3339 `full-time`: `hh:mm:ss[.fraction]` followed by `Z` or a numeric offset. A leap
 * second (`:60`) is accepted only where one can occur: at 23:59 UTC.
 */
function isTime(text: string): boolean {
  const m = TIME.exec(text);
  if (!m) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3]);
  if (hour > 23 || minute > 59 || second > 60) return false;
  let offset = 0;
  if (m[4] !== undefined) {
    const offsetHour = Number(m[5]);
    const offsetMinute = Number(m[6]);
    if (offsetHour > 23 || offsetMinute > 59) return false;
    offset = (m[4] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  if (second === 60) {
    const utcMinutes = (((hour * 60 + minute - offset) % 1440) + 1440) % 1440;
    return utcMinutes === 1439;
  }
  return true;
}

/** RFC 3339 `date-time`: a full-date, `T` (either case) and a full-time. */
function isDateTime(text: string): boolean {
  // "YYYY-MM-DD" is exactly ten characters, so the separator sits at index 10.
  const separator = text.charCodeAt(10);
  if (separator !== 0x54 && separator !== 0x74) return false;
  return isDate(text.slice(0, 10)) && isTime(text.slice(11));
}

const DURATION_TIME = '(?:[0-9]+H(?:[0-9]+M(?:[0-9]+S)?)?|[0-9]+M(?:[0-9]+S)?|[0-9]+S)';
const DURATION_DATE = '(?:[0-9]+Y(?:[0-9]+M(?:[0-9]+D)?)?|[0-9]+M(?:[0-9]+D)?|[0-9]+D)';
const DURATION = new RegExp(`^P(?:[0-9]+W|${DURATION_DATE}(?:T${DURATION_TIME})?|T${DURATION_TIME})$`);

/** RFC 3339 appendix A `duration`, e.g. `P1Y2M3DT4H5M6S`, `PT36H`, `P2W`. */
function isDuration(text: string): boolean {
  return DURATION.test(text);
}

const IPV4_OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])';
const IPV4 = new RegExp(`^${IPV4_OCTET}(?:\\.${IPV4_OCTET}){3}$`);

/** Dotted-quad IPv4 address: four decimal octets without leading zeros. */
function isIpv4(text: string): boolean {
  return IPV4.test(text);
}

const HEX_GROUP = /^[0-9A-Fa-f]{1,4}$/;

/** RFC 4291 IPv6 address in text form, including `::` compression and a trailing embedded IPv4 address. */
function isIpv6(text: string): boolean {
  const compression = text.indexOf('::');
  if (compression !== text.lastIndexOf('::')) return false;
  const split = (part: string): string[] => (part === '' ? [] : part.split(':'));
  const groups =
    compression < 0 ? split(text) : [...split(text.slice(0, compression)), ...split(text.slice(compression + 2))];
  if (compression < 0 && groups.length === 0) return false;
  let count = 0;
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i]!;
    if (HEX_GROUP.test(group)) {
      count += 1;
    } else if (i === groups.length - 1 && isIpv4(group)) {
      count += 2;
    } else {
      return false;
    }
  }
  // "::" stands for at least one group of zeros.
  return compression < 0 ? count === 8 : count <= 7;
}

const HOST_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * RFC 1123 host name: dot-separated labels of letters, digits and inner hyphens, at most 63
 * characters per label and 253 overall. Punycode (`xn--`) labels are accepted on syntax alone;
 * their decoded code points are not checked against IDNA 2008.
 */
function isHostname(text: string): boolean {
  if (text.length === 0 || text.length > 253) return false;
  for (const label of text.split('.')) {
    if (!HOST_LABEL.test(label)) return false;
  }
  return true;
}

const ATEXT_RUN = "[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+";
const DOT_ATOM = new RegExp(`^${ATEXT_RUN}(?:\\.${ATEXT_RUN})*$`);
/** RFC 5321 quoted string content: printable ASCII, with `\` escaping any printable ASCII character. */
const QUOTED_CONTENT = /^(?:[\x20\x21\x23-\x5b\x5d-\x7e]|\\[\x20-\x7e])*$/;

/** RFC 5321 `Mailbox`: `local-part@domain`, where the domain is a host name or a bracketed IP address literal. */
function isEmail(text: string): boolean {
  let at: number;
  if (text.charCodeAt(0) === 0x22) {
    // Quoted local part: find the closing quote, skipping escaped characters.
    let i = 1;
    while (i < text.length && text.charCodeAt(i) !== 0x22) i += text.charCodeAt(i) === 0x5c ? 2 : 1;
    if (i >= text.length || !QUOTED_CONTENT.test(text.slice(1, i))) return false;
    at = i + 1;
    if (text.charCodeAt(at) !== 0x40) return false;
  } else {
    at = text.indexOf('@');
    if (at < 1 || !DOT_ATOM.test(text.slice(0, at))) return false;
  }
  const domain = text.slice(at + 1);
  if (domain.startsWith('[')) {
    if (!domain.endsWith(']')) return false;
    const literal = domain.slice(1, -1);
    return /^ipv6:/i.test(literal) ? isIpv6(literal.slice(5)) : isIpv4(literal);
  }
  return isHostname(domain);
}

const PCT = '%[0-9A-Fa-f]{2}';
/** RFC 3986 `unreserved` and `sub-delims`, as the inside of a character class. */
const UNRESERVED_SUB = "A-Za-z0-9._~!$&'()*+,;=\\-";
const USERINFO = new RegExp(`^(?:[${UNRESERVED_SUB}:]|${PCT})*$`);
const REG_NAME = new RegExp(`^(?:[${UNRESERVED_SUB}]|${PCT})*$`);
const PATH = new RegExp(`^(?:[${UNRESERVED_SUB}:@/]|${PCT})*$`);
const QUERY = new RegExp(`^(?:[${UNRESERVED_SUB}:@/?]|${PCT})*$`);
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const IP_FUTURE = new RegExp(`^[vV][0-9A-Fa-f]+\\.[${UNRESERVED_SUB}:]+$`);
const PORT = /^[0-9]*$/;

function isAuthority(authority: string): boolean {
  let hostPort = authority;
  const at = authority.lastIndexOf('@');
  if (at >= 0) {
    if (!USERINFO.test(authority.slice(0, at))) return false;
    hostPort = authority.slice(at + 1);
  }
  if (hostPort.startsWith('[')) {
    const close = hostPort.indexOf(']');
    if (close < 0) return false;
    const literal = hostPort.slice(1, close);
    if (!isIpv6(literal) && !IP_FUTURE.test(literal)) return false;
    const rest = hostPort.slice(close + 1);
    return rest === '' || (rest.startsWith(':') && PORT.test(rest.slice(1)));
  }
  const colon = hostPort.indexOf(':');
  const host = colon < 0 ? hostPort : hostPort.slice(0, colon);
  return REG_NAME.test(host) && (colon < 0 || PORT.test(hostPort.slice(colon + 1)));
}

/** RFC 3986 `URI-reference`; with `absolute` a scheme is required (`URI`). */
function isUriReference(text: string, absolute: boolean): boolean {
  let rest = text;
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    if (!QUERY.test(rest.slice(hash + 1))) return false;
    rest = rest.slice(0, hash);
  }
  const question = rest.indexOf('?');
  if (question >= 0) {
    if (!QUERY.test(rest.slice(question + 1))) return false;
    rest = rest.slice(0, question);
  }
  const scheme = SCHEME.exec(rest);
  if (scheme) rest = rest.slice(scheme[0].length);
  else if (absolute) return false;
  if (rest.startsWith('//')) {
    const slash = rest.indexOf('/', 2);
    const authority = slash < 0 ? rest.slice(2) : rest.slice(2, slash);
    return isAuthority(authority) && PATH.test(slash < 0 ? '' : rest.slice(slash));
  }
  if (!PATH.test(rest)) return false;
  if (!scheme) {
    // A relative path may not look like it starts with a scheme: no colon in its first segment.
    const firstSegment = rest.split('/', 1)[0]!;
    if (firstSegment.includes(':')) return false;
  }
  return true;
}

const UUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;
const JSON_POINTER = /^(?:\/(?:[^~/]|~[01])*)*$/u;

/** A regular expression is valid when the engine accepts it in Unicode mode, as JSON Schema patterns are compiled. */
function isRegex(text: string): boolean {
  try {
    new RegExp(text, 'u');
    return true;
  } catch {
    return false;
  }
}

/**
 * Format name → checker. Formats that are not listed here are never asserted: a value with an
 * unknown `format` is accepted, as the specification requires for unrecognised formats.
 */
export const formatCheckers: Readonly<Record<string, (text: string) => boolean>> = Object.freeze({
  date: isDate,
  time: isTime,
  'date-time': isDateTime,
  duration: isDuration,
  email: isEmail,
  hostname: isHostname,
  ipv4: isIpv4,
  ipv6: isIpv6,
  uri: (text: string) => isUriReference(text, true),
  'uri-reference': (text: string) => isUriReference(text, false),
  uuid: (text: string) => UUID.test(text),
  'json-pointer': (text: string) => JSON_POINTER.test(text),
  regex: isRegex,
});
