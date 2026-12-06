import { createHash, randomBytes } from 'node:crypto';

export const DAY = 24 * 60 * 60 * 1000;
export const HOUR = DAY / 24;
export const iso = value => new Date(value).toISOString();
export const randomKey = () => randomBytes(32).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');

export class ApiError extends Error {
  constructor(status, text, code) {
    super(text);
    this.status = status;
    this.code = code;
  }
}

export function string(value, label, max, { optional = false, min = 1 } = {}) {
  if (value == null && optional) return '';
  if (typeof value !== 'string') throw new ApiError(400, 'Заполни поле «'+label+'».', 'INVALID_INPUT');
  const cleaned = value.trim();
  if (cleaned.length > max || (!optional && cleaned.length < min) || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(cleaned)) {
    throw new ApiError(400, 'Проверь поле «'+label+'».', 'INVALID_INPUT');
  }
  return cleaned;
}

export function emailAddress(value) {
  const cleaned = string(value, 'Почта', 254).toLowerCase();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(cleaned)) {
    throw new ApiError(400, 'Проверь адрес почты.', 'INVALID_EMAIL');
  }
  return cleaned;
}

export function parseDate(value, label) {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    throw new ApiError(400, 'Укажи '+label+'.', 'INVALID_DATE');
  }
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new ApiError(400, 'Проверь '+label+'.', 'INVALID_DATE');
  return time;
}

export function parsePublicUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    throw new ApiError(400, 'Для ссылки используй полный адрес http:// или https://.', 'INVALID_WISH_URL');
  }
}

export function json(res, value, status = 200) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(value));
}

export async function body(req) {
  if (req.headers['content-length'] === '0') return {};
  const max = 420_000;
  if (Number(req.headers['content-length']) > max) throw new ApiError(413, 'Слишком большой запрос.');
  let count = 0;
  const chunks = [];
  for await (const chunk of req) {
    count += chunk.byteLength;
    if (count > max) throw new ApiError(413, 'Слишком большой запрос.');
    chunks.push(chunk);
  }
  if (!count) return {};
  if (!/^application\/json(?:$|;)/i.test(req.headers['content-type'] ?? '')) {
    throw new ApiError(415, 'Ожидается JSON.');
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch {
    throw new ApiError(400, 'Проверь данные запроса.');
  }
}

export const publicUser = row => ({ id: row.id, name: row.name, avatar: row.avatar });
export const privateUser = row => ({
  ...publicUser(row),
  email: row.email,
  phone: row.phone || '',
  address: row.address || '',
});
