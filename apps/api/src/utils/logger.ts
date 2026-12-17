/**
 * Minimal structured logger with sensitive-data redaction.
 * JSON lines in production (Heroku log drains parse them), readable lines in development.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY = /pass(word)?|secret|token|authorization|cookie|api[_-]?key|signature|card|cvc|address|phone|email|first_?name|last_?name|full_?name|customer_?name|line1|line2|postal|zip/i;

export function redact(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[depth]';
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    // Mask anything that looks like an email address or a secret key inside free text.
    return value
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\b(sk|rk|pk|whsec|re)_[A-Za-z0-9_]{6,}/g, '[key]')
      // JWT-shaped bearer tokens (the Printify personal access token format).
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, '[token]');
  }
  return value;
}

const minLevel: Level =
  (process.env['LOG_LEVEL'] as Level | undefined) ??
  (process.env['NODE_ENV'] === 'test' ? 'warn' : 'info');
const json = process.env['NODE_ENV'] === 'production';

function write(level: Level, msg: string, context?: Record<string, unknown>) {
  if (LEVELS[level] < LEVELS[minLevel]) return;
  const safe = context ? (redact(context) as Record<string, unknown>) : undefined;
  if (json) {
    const line = JSON.stringify({ level, time: new Date().toISOString(), msg, ...safe });
    (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
  } else {
    const ctx = safe && Object.keys(safe).length ? ' ' + JSON.stringify(safe) : '';
    const out = `${new Date().toISOString().slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${msg}${ctx}`;
    (level === 'error' || level === 'warn' ? console.error : console.log)(out);
  }
}

export const logger = {
  debug: (msg: string, ctx?: Record<string, unknown>) => write('debug', msg, ctx),
  info: (msg: string, ctx?: Record<string, unknown>) => write('info', msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => write('warn', msg, ctx),
  error: (msg: string, ctx?: Record<string, unknown>) => write('error', msg, ctx),
};
