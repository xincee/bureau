import fs from 'node:fs';
import path from 'node:path';

/**
 * v0.4 AI 模型 (optional, OFF by default). Talks to any OpenAI-compatible chat-completions endpoint the owner
 * configures: a local server (Ollama, LM Studio …) or a cloud provider, with the owner's own API key.
 *
 * Privacy: without `enabled` + endpoint + model no network call is ever made — `chat()` is the only place in the
 * app that opens a connection, and every caller goes through `aiReady()` first. The key is stored encrypted
 * (Electron safeStorage / Windows DPAPI) in its own file next to the database — never in the database, backups,
 * exports or logs. (Adapted from the v0.3 AI client.)
 */

export interface AiConfig {
  enabled: boolean;
  /** Base URL of the OpenAI-compatible API, e.g. http://127.0.0.1:11434/v1 */
  baseUrl: string;
  model: string;
  /** Characters of document text sent per request. */
  budgetChars: number;
}

export const DEFAULT_AI: AiConfig = { enabled: false, baseUrl: '', model: '', budgetChars: 12000 };

export function normalizeAiConfig(c: Partial<AiConfig> | undefined): AiConfig {
  const x = { ...DEFAULT_AI, ...(c ?? {}) };
  x.enabled = !!x.enabled;
  x.baseUrl = String(x.baseUrl ?? '').trim().replace(/\/+$/, '');
  x.model = String(x.model ?? '').trim();
  x.budgetChars = Math.max(1000, Math.min(200000, Math.round(Number(x.budgetChars) || DEFAULT_AI.budgetChars)));
  return x;
}

/** This computer or the local network (model servers such as Ollama / LM Studio usually speak plain http). */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.lan')) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Only this computer: content sent there never leaves the machine. */
export function isLoopback(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

export function validateAiConfig(c: AiConfig): string | null {
  if (!c.baseUrl) return '请填写接口地址';
  let u: URL;
  try {
    u = new URL(c.baseUrl);
  } catch {
    return '接口地址格式不对，应类似 http://127.0.0.1:11434/v1 或 https://api.example.com/v1';
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalHost(u.hostname))) return '接口地址必须是 https://（本机或局域网里的模型服务可以用 http://）';
  if (!c.model) return '请填写模型名称';
  return null;
}

/** Configured and switched on: the only state in which the app may talk to a model. */
export function aiReady(c: AiConfig): boolean {
  return c.enabled && validateAiConfig(c) === null;
}

// ------------------------------------------------------------------------------------------------ key storage

export interface Crypt {
  available(): boolean;
  encrypt(s: string): Buffer;
  decrypt(b: Buffer): string;
}

/** The API key, encrypted with the OS (DPAPI on Windows), in its own file — not in suku.db, so never in backups. */
export class KeyStore {
  constructor(private file: string, private crypt: Crypt) {}
  has(): boolean {
    return fs.existsSync(this.file);
  }
  canEncrypt(): boolean {
    try {
      return this.crypt.available();
    } catch {
      return false;
    }
  }
  set(key: string) {
    const k = key.trim();
    if (!k) throw new Error('API Key 不能为空');
    if (/\s/.test(k) || k.length > 400) throw new Error('API Key 格式不对');
    if (!this.canEncrypt()) throw new Error('这台电脑上没法加密保存 API Key（系统加密服务不可用），为了安全不保存');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, this.crypt.encrypt(k));
    fs.renameSync(tmp, this.file);
  }
  get(): string | null {
    if (!this.has()) return null;
    try {
      return this.crypt.decrypt(fs.readFileSync(this.file));
    } catch {
      return null;
    }
  }
  clear() {
    fs.rmSync(this.file, { force: true });
  }
}

// ------------------------------------------------------------------------------------------------ HTTP client

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

export class AiError extends Error {
  constructor(message: string, public code: 'off' | 'auth' | 'rate' | 'network' | 'timeout' | 'notfound' | 'server' | 'cancel' | 'bad') {
    super(message);
  }
}

/** Chinese message for an HTTP status (never includes the key or request body). */
export function statusMessage(status: number, detail = ''): AiError {
  const d = detail ? `：${detail.slice(0, 160)}` : '';
  if (status === 401 || status === 403) return new AiError(`API Key 不对或没有权限（${status}），请在 设置 → AI 模型 里检查`, 'auth');
  if (status === 402) return new AiError('AI 账户余额不足（402），请到服务商那里充值', 'rate');
  if (status === 429) return new AiError(`请求太频繁或额度用完了（429），请稍后再试${d}`, 'rate');
  if (status === 404) return new AiError(`接口地址或模型名称不对（404）${d}`, 'notfound');
  if (status === 400) return new AiError(`AI 服务拒绝了请求（400）${d}`, 'bad');
  if (status >= 500) return new AiError(`AI 服务暂时出错（${status}），请稍后再试`, 'server');
  return new AiError(`AI 服务返回错误（${status}）${d}`, 'server');
}

function networkError(e: any): AiError {
  if (e instanceof AiError) return e;
  if (e?.name === 'AbortError') return new AiError('已取消', 'cancel');
  if (e?.name === 'TimeoutError') return new AiError('AI 服务太久没有回应（超时），请稍后再试', 'timeout');
  return new AiError('连不上 AI 服务，请检查接口地址，以及模型服务有没有启动', 'network');
}

function redact(s: string, key: string): string {
  return key ? s.split(key).join('***') : s;
}

async function errorDetail(res: Response, key: string): Promise<string> {
  try {
    const j = JSON.parse(await res.text());
    const msg = typeof j?.error === 'string' ? j.error : j?.error?.message ?? j?.message ?? '';
    return redact(String(msg), key);
  } catch {
    return '';
  }
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Response>;

export interface ChatOptions {
  baseUrl: string;
  model: string;
  /** Optional: local servers usually need none. */
  key?: string | null;
  messages: ChatMessage[];
  signal?: AbortSignal;
  timeoutMs?: number;
  temperature?: number;
  maxTokens?: number;
  /** Injected for tests. */
  fetchImpl?: FetchLike;
}

/** One chat completion (non-streaming). Resolves with the reply text. */
export async function chat(o: ChatOptions): Promise<string> {
  const f: FetchLike = o.fetchImpl ?? ((url, init) => fetch(url, init));
  const key = (o.key ?? '').trim();
  const timeout = AbortSignal.timeout(o.timeoutMs ?? 120000);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await f(`${o.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: o.model, messages: o.messages, stream: false, temperature: o.temperature ?? 0.2, ...(o.maxTokens ? { max_tokens: o.maxTokens } : {}) }),
      signal,
    });
  } catch (e) {
    throw networkError(o.signal?.aborted ? Object.assign(new Error('abort'), { name: 'AbortError' }) : e);
  }
  if (!res.ok) throw statusMessage(res.status, await errorDetail(res, key));
  let j: any;
  try {
    j = await res.json();
  } catch (e: any) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw networkError(e);
    throw new AiError('AI 服务返回的不是预期的格式，请检查接口地址是不是 OpenAI 兼容接口（通常以 /v1 结尾）', 'bad');
  }
  if (j?.error) throw new AiError(`AI 服务返回错误：${redact(String(j.error?.message ?? j.error), key).slice(0, 160)}`, 'server');
  const text = j?.choices?.[0]?.message?.content;
  if (typeof text !== 'string') throw new AiError('AI 服务返回的不是预期的格式，请检查接口地址是不是 OpenAI 兼容接口（通常以 /v1 结尾）', 'bad');
  return text;
}

/** Query available model IDs from an OpenAI-compatible `/models` endpoint (with Ollama `/api/tags` fallback). */
export async function listModels(
  baseUrl: string,
  key?: string | null,
  fetchImpl?: FetchLike,
): Promise<string[]> {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) throw new AiError('请填写接口地址', 'bad');
  const f: FetchLike = fetchImpl ?? ((url, init) => fetch(url, init));
  const k = (key ?? '').trim();
  const headers: Record<string, string> = { Accept: 'application/json', ...(k ? { Authorization: `Bearer ${k}` } : {}) };
  const timeout = AbortSignal.timeout(15000);

  const parseNames = (j: any): string[] => {
    const pick = (arr: any[]): string[] => {
      const out: string[] = [];
      for (const x of arr) {
        const s = String(x?.id ?? x?.name ?? x?.model ?? '').trim();
        if (s && !out.includes(s)) out.push(s);
      }
      return out;
    };
    if (Array.isArray(j?.data)) return pick(j.data);
    if (Array.isArray(j?.models)) return pick(j.models);
    return [];
  };

  let res: Response;
  try {
    res = await f(`${clean}/models`, { method: 'GET', headers, body: undefined as any, signal: timeout });
  } catch (e) {
    throw networkError(e);
  }
  if (res.ok) {
    try {
      const names = parseNames(await res.json());
      if (names.length) return names;
    } catch {
      /* try fallback below */
    }
  }
  // Fallback for Ollama native /api/tags when baseUrl is http://127.0.0.1:11434 or .../v1.
  const rootUrl = clean.replace(/\/v1$/i, '');
  try {
    const r2 = await f(`${rootUrl}/api/tags`, { method: 'GET', headers, body: undefined as any, signal: AbortSignal.timeout(10000) });
    if (r2.ok) {
      const names = parseNames(await r2.json());
      if (names.length) return names;
    }
  } catch {
    /* ignore fallback network error if /models already answered */
  }
  if (!res.ok) throw statusMessage(res.status, await errorDetail(res, k));
  return [];
}

/** First JSON object in a model reply (handles ```json fences and chatter around it). */
export function parseJsonReply(s: string): any {
  const t = s.replace(/```(?:json)?/gi, '');
  const start = t.indexOf('{');
  if (start < 0) throw new AiError('AI 的回答格式不对（没有 JSON），可以再试一次', 'bad');
  let depth = 0;
  let inStr = false;
  for (let i = start; i < t.length; i++) {
    const ch = t[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        return JSON.parse(t.slice(start, i + 1));
      } catch {
        break;
      }
    }
  }
  throw new AiError('AI 的回答格式不对（JSON 不完整），可以再试一次', 'bad');
}
