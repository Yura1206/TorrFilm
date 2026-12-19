import { Capacitor, CapacitorHttp } from '@capacitor/core';
import iconv from 'iconv-lite';
import { Buffer } from 'buffer';
import { TVStorage } from './storage';
import {
  DEFAULT_CLOUDFLARE_WORKER_URL,
  DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL,
  DEFAULT_BACKUP_WORKER_URL,
  DEFAULT_TERTIARY_WORKER_URL,
} from '../shared/network-constants';
export {
  DEFAULT_CLOUDFLARE_WORKER_URL,
  DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL,
  DEFAULT_BACKUP_WORKER_URL,
  DEFAULT_TERTIARY_WORKER_URL,
};

export interface FetchOptions {
  method?: string;
  body?: string;
  encoding?: 'utf8' | 'win1251';
  headers?: Record<string, string>;
  signal?: AbortSignal;
  skipWorkerFallback?: boolean;
  timeout?: number;
}

export const APP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

export function isRuTrackerUrl(targetUrl: string): boolean {
  try {
    return new URL(targetUrl).hostname.toLowerCase().includes('rutracker');
  } catch {
    return false;
  }
}

export function isKnownBlockedTracker(targetUrl: string): boolean {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    return (
      host.includes('rutor') ||
      host.includes('nnmclub') ||
      host.includes('megapeer') ||
      host.includes('rutracker')
    );
  } catch {
    return false;
  }
}

export function isDomesticUnblocked(targetUrl: string): boolean {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      host.startsWith('172.') ||
      host.includes('torrentkino.org') ||
      host.includes('kinopoisk.ru') ||
      host.includes('film.ru')
    );
  } catch {
    return false;
  }
}

export function isForeignBlockedInRussia(targetUrl: string): boolean {
  try {
    const host = new URL(targetUrl).hostname.toLowerCase();
    return (
      host.includes('themoviedb.org') ||
      host.includes('tmdb.org') ||
      host.includes('omdbapi.com')
    );
  } catch {
    return false;
  }
}

const GATEWAY_COOLDOWN_MS = 60_000;
const unhealthyGateways = new Map<string, number>();

function isGatewayHealthy(gateway: string): boolean {
  const failedAt = unhealthyGateways.get(gateway);
  if (!failedAt) return true;
  if (Date.now() - failedAt > GATEWAY_COOLDOWN_MS) {
    unhealthyGateways.delete(gateway);
    return true;
  }
  return false;
}

/**
 * Validates that fetched payload is not an empty response, ISP stub,
 * Cloudflare anti-bot challenge, or truncated HTML mid-transfer.
 */
function validateFetchedPayload(url: string, text: string, options: FetchOptions): string {
  if (!text || !text.trim()) {
    throw new Error('Empty response received');
  }

  const isRangeRequest = Boolean(options.headers && (options.headers.Range || options.headers.range));
  if (isRangeRequest) {
    return text;
  }

  const head = text.slice(0, 2500).trimStart();
  const lowerHead = head.toLowerCase();

  // If caller explicitly expects JSON, reject HTML ISP stubs or error pages
  const expectsJson = options.headers?.Accept?.includes('application/json');
  if (expectsJson && (lowerHead.startsWith('<!doctype') || lowerHead.startsWith('<html'))) {
    throw new Error('Expected JSON but received HTML page (possible block/error stub)');
  }

  // Detect Cloudflare / DDoS-Guard / RKN block stubs returned with HTTP 200
  if (lowerHead.includes('<html') || lowerHead.includes('<!doctype')) {
    if (
      /<title>\s*(?:just a moment|attention required!\s*\|\s*cloudflare|ddos-guard)/i.test(head) ||
      /cf-browser-verification|cf-chl-|challenge-form/i.test(head) ||
      /warning\.rt\.ru|eais\.rkn\.gov\.ru|доступ к информационному ресурсу ограничен|ресурс заблокирован по решению/i.test(head)
    ) {
      throw new Error('Blocked or anti-bot challenge page received');
    }

    // Detect truncated HTML mid-transfer (missing closing </html> and </body>)
    if (text.length > 600) {
      const lowerTail = text.slice(-2500).toLowerCase();
      if (!lowerTail.includes('</html>') && !lowerTail.includes('</body>')) {
        throw new Error('Truncated HTML response received');
      }
    }
  }

  return text;
}

export async function fetchViaGatewayCascade(url: string, options: FetchOptions = {}): Promise<string> {
  if (options.signal?.aborted) {
    throw new Error('Search cancelled');
  }

  const settings = TVStorage.getSettings();
  const workerUrl = settings.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL;
  const secondaryCfUrl = DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL;
  const backupUrl = (settings as any).backupWorkerUrl?.trim() || DEFAULT_BACKUP_WORKER_URL;
  const tertiaryUrl = DEFAULT_TERTIARY_WORKER_URL;

  const uniqueGateways = [workerUrl, secondaryCfUrl, backupUrl, tertiaryUrl].filter(
    (g, i, arr) => !!g && arr.indexOf(g) === i
  );
  const cfGateways = [workerUrl, secondaryCfUrl].filter(
    (g, i, arr) => !!g && arr.indexOf(g) === i
  );

  const isRuTracker = isRuTrackerUrl(url);
  // Keep CF Workers first when healthy, then Supabase Edge relays (which forward RuTracker
  // requests to CF Workers when direct CF access is blocked by ISP).
  const healthy = uniqueGateways.filter((g) => isGatewayHealthy(g));
  const degraded = uniqueGateways.filter((g) => !isGatewayHealthy(g));
  const gateways = [...healthy, ...degraded];
  const cfSet = new Set(cfGateways);

  for (const gateway of gateways) {
    if (options.signal?.aborted) {
      throw new Error('Search cancelled');
    }
    const gatewayTimeoutMs = isRuTracker
      ? cfSet.has(gateway)
        ? (options.timeout ?? 3000)
        : Math.max(options.timeout ?? 0, 6500)
      : (options.timeout ?? 2500);
    try {
      const result = await fetchViaCloudflareWorker(url, options, gateway, gatewayTimeoutMs);
      unhealthyGateways.delete(gateway);
      return result;
    } catch (err: any) {
      if (options.signal?.aborted || err?.message === 'Search cancelled') {
        throw new Error('Search cancelled');
      }
      unhealthyGateways.set(gateway, Date.now());
    }
  }

  throw new Error('Все шлюзы недоступны');
}

export async function fetchHtmlPage(url: string, options: FetchOptions = {}): Promise<string> {
  const method = options.method ?? 'GET';
  const encoding = options.encoding ?? 'utf8';
  const headers: Record<string, string> = {
    'User-Agent': APP_USER_AGENT,
    'Accept': 'text/html,application/xhtml+xml,application/json,*/*',
    ...(options.headers ?? {})
  };

  const isBypassActive = TVStorage.getSettings().bypassBlocking !== false;
  const isLocalHost = url.includes('localhost') || url.includes('127.0.0.1') || url.includes('192.168.');
  const isRuTracker = isRuTrackerUrl(url);

  // RuTracker enforces Cloudflare anti-bot challenge on direct HTTP/WebView clients,
  // so route RuTracker via Edge gateway regardless of ISP bypass toggle.
  if (isRuTracker && !options.skipWorkerFallback && !isLocalHost) {
    return await fetchViaGatewayCascade(url, options);
  }

  // 1. If bypass is DISABLED or target is local address: always direct, NEVER use gateways
  if (!isBypassActive || isLocalHost) {
    options = { ...options, skipWorkerFallback: true };
  } else {
    // 2. If bypass is ENABLED:
    // A) Blocked trackers and foreign resources: go straight to gateways
    if (!options.skipWorkerFallback && (isKnownBlockedTracker(url) || isForeignBlockedInRussia(url))) {
      return await fetchViaGatewayCascade(url, options);
    }
    // B) Domestic unblocked resources: try direct first, but allow gateway fallback if direct fails!
  }

  if (Capacitor.isNativePlatform()) {
    // Running natively on Android
    if (options.signal?.aborted) {
      throw new Error('Search cancelled');
    }

    const abortPromise = new Promise<never>((_, reject) => {
      if (options.signal) {
        if (options.signal.aborted) {
          reject(new Error('Search cancelled'));
        } else {
          options.signal.addEventListener('abort', () => reject(new Error('Search cancelled')), { once: true });
        }
      }
    });

    const isBypassActive = TVStorage.getSettings().bypassBlocking !== false;
    const directTimeout = options.timeout ?? (isBypassActive ? 2000 : 3000);

    try {
      const res = await Promise.race([
        CapacitorHttp.request({
          url,
          method,
          headers,
          data: options.body,
          responseType: encoding === 'win1251' ? 'arraybuffer' : 'text',
          connectTimeout: directTimeout,
          readTimeout: directTimeout
        }),
        abortPromise
      ]);

      if (res.status >= 400) {
        throw new Error(`HTTP ${res.status}`);
      }

      let decodedText: string;
      if (encoding === 'win1251') {
        const rawData = res.data;
        if (typeof rawData === 'string') {
          // If returned as base64 string
          const buf = Buffer.from(rawData, 'base64');
          decodedText = iconv.decode(buf, 'win1251');
        } else if (rawData instanceof ArrayBuffer || ArrayBuffer.isView(rawData)) {
          const buf = Buffer.from(rawData as any);
          decodedText = iconv.decode(buf, 'win1251');
        } else {
          decodedText = typeof rawData === 'string' ? rawData : JSON.stringify(rawData);
        }
      } else {
        decodedText = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      }
      return validateFetchedPayload(url, decodedText, options);
    } catch (e: any) {
      if (options.signal?.aborted) {
        throw new Error('Search cancelled');
      }

      // Multi-gateway fallback: Primary (Cloudflare) -> Secondary (Vercel) -> Tertiary (Supabase)
      if (!options.skipWorkerFallback) {
        const settings = TVStorage.getSettings();
        if (settings.bypassBlocking !== false) {
          try {
            return await fetchViaGatewayCascade(url, options);
          } catch {}
        }
      }

      throw new Error(`Нативный сетевой запрос завершился ошибкой: ${e.message || e}`);
    }
  } else {
    // Running on PC / Web browser dev server
    const webController = new AbortController();
    const webTimeoutMs = options.timeout ?? 3000;
    const webTimeoutId = setTimeout(() => webController.abort(), webTimeoutMs);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(webTimeoutId);
        throw new Error('Search cancelled');
      }
      options.signal.addEventListener('abort', () => {
        clearTimeout(webTimeoutId);
        webController.abort();
      }, { once: true });
    }

    try {
      const proxyUrl = `/api/proxy?url=${encodeURIComponent(url)}&encoding=${encoding}`;
      const res = await fetch(proxyUrl, {
        method,
        headers: options.headers,
        body: options.body,
        signal: webController.signal
      });

      if (!res.ok) {
        throw new Error(`Ошибка прокси ${res.status}: ${res.statusText}`);
      }

      const text = await res.text();
      clearTimeout(webTimeoutId);
      return validateFetchedPayload(url, text, options);
    } catch (e: any) {
      clearTimeout(webTimeoutId);
      if (options.signal?.aborted) {
        throw new Error('Search cancelled');
      }

      // Multi-gateway fallback on web: Primary Worker -> Backup Worker -> Supabase
      if (!options.skipWorkerFallback) {
        const settings = TVStorage.getSettings();
        if (settings.bypassBlocking !== false) {
          try {
            return await fetchViaGatewayCascade(url, options);
          } catch {}
        }
      }

      throw e;
    }
  }
}

/**
 * Routes request through Cloudflare Worker proxy.
 * Cloudflare edge decodes win1251 directly to UTF-8.
 */
export async function fetchViaCloudflareWorker(
  targetUrl: string,
  options: FetchOptions,
  workerUrl: string,
  timeoutMs: number = 12000
): Promise<string> {
  if (options.signal?.aborted) {
    throw new Error('Search cancelled');
  }

  const cleanWorker = workerUrl.trim().replace(/\/+$/, '');
  const encoding = options.encoding ?? 'utf8';
  const proxyUrl = `${cleanWorker}/?url=${encodeURIComponent(targetUrl)}&encoding=${encoding}`;
  const method = options.method ?? 'GET';
  const customHeaders = options.headers ?? {};
  const headers: Record<string, string> = {
    'User-Agent': APP_USER_AGENT,
    'Accept': 'text/html,application/xhtml+xml,application/json,*/*',
    ...customHeaders
  };
  if (customHeaders['Cookie'] || customHeaders['cookie']) {
    headers['X-Cookie'] = customHeaders['Cookie'] || customHeaders['cookie'];
  }
  if (customHeaders['User-Agent'] || customHeaders['user-agent']) {
    headers['X-User-Agent'] = customHeaders['User-Agent'] || customHeaders['user-agent'];
  }
  if (customHeaders['Referer'] || customHeaders['referer']) {
    headers['X-Referer'] = customHeaders['Referer'] || customHeaders['referer'];
  }

  if (Capacitor.isNativePlatform()) {
    const abortPromise = new Promise<never>((_, reject) => {
      if (options.signal) {
        if (options.signal.aborted) {
          reject(new Error('Search cancelled'));
        } else {
          options.signal.addEventListener('abort', () => reject(new Error('Search cancelled')), { once: true });
        }
      }
    });

    let nativeTimeoutId: any;
    const timeoutPromise = new Promise<never>((_, reject) => {
      nativeTimeoutId = setTimeout(() => reject(new Error(`Worker request timeout ${timeoutMs}ms`)), timeoutMs);
    });

    try {
      const res = await Promise.race([
        CapacitorHttp.request({
          url: proxyUrl,
          method,
          headers,
          data: options.body,
          responseType: 'text',
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs
        }),
        abortPromise,
        timeoutPromise
      ]);

      if (res.status >= 400) {
        throw new Error(`Worker HTTP ${res.status}`);
      }
      const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      return validateFetchedPayload(targetUrl, text, options);
    } finally {
      clearTimeout(nativeTimeoutId);
    }
  } else {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timeoutId);
        throw new Error('Search cancelled');
      }
      options.signal.addEventListener('abort', () => {
        clearTimeout(timeoutId);
        controller.abort();
      }, { once: true });
    }

    try {
      const res = await fetch(proxyUrl, {
        method,
        headers,
        body: options.body,
        signal: controller.signal
      });
      if (!res.ok) {
        throw new Error(`Worker HTTP ${res.status}`);
      }
      const text = await res.text();
      return validateFetchedPayload(targetUrl, text, options);
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

/**
 * Health check test for custom Cloudflare Worker in settings.
 */
export async function testCloudflareWorker(workerUrl: string): Promise<boolean> {
  if (!workerUrl || !workerUrl.trim().startsWith('http')) return false;
  try {
    const cleanWorker = workerUrl.trim().replace(/\/+$/, '');
    const pingUrl = `${cleanWorker}/health`;
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.request({
        url: pingUrl,
        method: 'GET',
        connectTimeout: 3000,
        readTimeout: 3000
      });
      return res.status === 200;
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(pingUrl, { signal: controller.signal });
      clearTimeout(timeout);
      return res.ok;
    }
  } catch {
    return false;
  }
}

/**
 * Health check for backup gateway.
 */
export async function testBackupGateway(backupUrl?: string): Promise<boolean> {
  const target = backupUrl?.trim() || DEFAULT_BACKUP_WORKER_URL;
  const clean = target.replace(/\/+$/, '');
  const pingUrl = clean.includes('?') ? `${clean}&ping=1` : `${clean}?ping=1`;
  try {
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.request({
        url: pingUrl,
        method: 'GET',
        connectTimeout: 3000,
        readTimeout: 3000
      });
      return res.status === 200;
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(pingUrl, { signal: controller.signal });
      clearTimeout(timeout);
      return res.ok;
    }
  } catch {
    return false;
  }
}

/**
 * Health check for tertiary gateway (Supabase Edge #2).
 */
export async function testTertiaryGateway(): Promise<boolean> {
  const clean = DEFAULT_TERTIARY_WORKER_URL.replace(/\/+$/, '');
  const pingUrl = clean.includes('?') ? `${clean}&ping=1` : `${clean}?ping=1`;
  try {
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.request({
        url: pingUrl,
        method: 'GET',
        connectTimeout: 3000,
        readTimeout: 3000
      });
      return res.status === 200;
    } else {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(pingUrl, { signal: controller.signal });
      clearTimeout(timeout);
      return res.ok;
    }
  } catch {
    return false;
  }
}

export interface RuTrackerGatewayAuthRequest {
  step: 'init' | 'login';
  username?: string;
  password?: string;
  capSid?: string;
  capCode?: string;
  capFieldName?: string;
  cookies?: string;
  userAgent?: string;
}

export interface RuTrackerGatewayAuthResponse {
  status: 'ready' | 'ok' | 'captcha_required' | 'error';
  cookies?: string;
  userAgent?: string;
  username?: string;
  capSid?: string;
  capFieldName?: string;
  captchaImageBase64?: string;
  errorMessage?: string;
  message?: string;
}

/**
 * Performs server-side RuTracker authentication (with optional captcha) through the Cloudflare Worker gateways.
 * First tries the primary Cloudflare Worker (1 initial attempt + 2 automatic retries on gateway/network/timeout errors);
 * if all attempts fail, falls back to the secondary Cloudflare Worker (workers.dev).
 */
export async function callGatewayRuTrackerAuth(
  payload: RuTrackerGatewayAuthRequest
): Promise<RuTrackerGatewayAuthResponse> {
  const settings = TVStorage.getSettings();
  const primaryCf = (settings.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL).replace(/\/+$/, '');
  const secondaryCf = DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL.replace(/\/+$/, '');
  const backupSupabase = DEFAULT_BACKUP_WORKER_URL.replace(/\/+$/, '');
  const tertiarySupabase = DEFAULT_TERTIARY_WORKER_URL.replace(/\/+$/, '');
  const gateways = [primaryCf, secondaryCf, backupSupabase, tertiarySupabase].filter((g, i, arr) => !!g && arr.indexOf(g) === i);

  const bodyStr = JSON.stringify(payload);
  let lastError = 'Не удалось связаться со шлюзом авторизации';

  for (let wIdx = 0; wIdx < gateways.length; wIdx++) {
    const authUrl = `${gateways[wIdx]}/rutracker/auth`;
    // Primary CF gets 3 attempts, secondary CF gets 2, Supabase relays get 1 attempt each.
    const maxAttempts = wIdx === 0 ? 3 : wIdx === 1 ? 2 : 1;
    const reqTimeout = wIdx >= 2 ? 8000 : 6000;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        let httpStatus = 200;
        let data: any = null;

        if (Capacitor.isNativePlatform()) {
          let timeoutId: any;
          const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error(`Таймаут запроса к шлюзу (${reqTimeout}мс)`)), reqTimeout);
          });
          try {
            const res = await Promise.race([
              CapacitorHttp.request({
                url: authUrl,
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Accept': 'application/json'
                },
                data: bodyStr,
                responseType: 'text',
                connectTimeout: reqTimeout,
                readTimeout: reqTimeout
              }),
              timeoutPromise
            ]);
            httpStatus = res.status;
            data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
          } finally {
            clearTimeout(timeoutId);
          }
        } else {
          const controller = new AbortController();
          const tid = setTimeout(() => controller.abort(), reqTimeout);
          try {
            const res = await fetch(authUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json'
              },
              body: bodyStr,
              signal: controller.signal
            });
            httpStatus = res.status;
            data = await res.json();
          } finally {
            clearTimeout(tid);
          }
        }

        if (httpStatus >= 500) {
          lastError = data?.message || `Ошибка шлюза HTTP ${httpStatus}`;
        } else if (data && data.status) {
          return data as RuTrackerGatewayAuthResponse;
        } else {
          lastError = 'Некорректный ответ шлюза авторизации';
        }
      } catch (err: any) {
        lastError = err?.name === 'AbortError'
          ? 'Истекло время ожидания ответа от шлюза'
          : (err?.message || lastError);
      }

      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  }

  return { status: 'error', message: lastError };
}

let lastWarmupAt = 0;

/**
 * Silently warms up TCP/TLS keep-alive connections to search gateways and direct endpoints
 * while the user focuses search input or opens voice search.
 */
export function warmupSearchConnections(): void {
  const now = Date.now();
  if (now - lastWarmupAt < 45_000) return;
  lastWarmupAt = now;

  try {
    const settings = TVStorage.getSettings();
    const isBypassActive = settings.bypassBlocking !== false;

    const pingUrl = (url: string) => {
      if (Capacitor.isNativePlatform()) {
        CapacitorHttp.request({
          url,
          method: 'HEAD',
          connectTimeout: 1800,
          readTimeout: 1800
        }).catch(() => {});
      } else {
        fetch(url, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
      }
    };

    if (isBypassActive) {
      const workerUrl = (settings.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL).replace(/\/+$/, '');
      if (workerUrl.startsWith('http') && isGatewayHealthy(workerUrl)) {
        pingUrl(`${workerUrl}/health`);
      }
      pingUrl('https://torrentkino.org/api/search?q=a');
    } else {
      pingUrl('https://torrentkino.org/api/search?q=a');
      pingUrl('https://rutor.info/');
      pingUrl('https://nnmclub.to/');
      pingUrl('https://megapeer.vip/');
    }
  } catch {}
}

function extractCookieHeaderFromSetCookie(rawSetCookie: string | string[] | undefined): string {
  if (!rawSetCookie) return '';
  const items: string[] = [];
  const rawList = Array.isArray(rawSetCookie)
    ? rawSetCookie
    : String(rawSetCookie).split(/,\s*(?=[A-Za-z0-9_.-]+=)/);
  const seen = new Map<string, string>();
  for (const entry of rawList) {
    const firstPart = entry.split(';')[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const val = firstPart.slice(eqIdx + 1).trim();
    if (name && val) {
      seen.set(name, val);
    }
  }
  for (const [k, v] of seen.entries()) {
    items.push(`${k}=${v}`);
  }
  return items.join('; ');
}

export async function fetchFilmixPageAndTranslations(detailUrl: string): Promise<{
  html: string;
  translations: Record<string, string> | null;
  finalOrigin: string;
}> {
  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.request({
        url: detailUrl,
        method: 'GET',
        headers: {
          'User-Agent': APP_USER_AGENT,
          'Accept': 'text/html,application/xhtml+xml,*/*',
          'Accept-Language': 'ru-RU,ru;q=0.9'
        },
        responseType: 'arraybuffer',
        connectTimeout: 4000,
        readTimeout: 4000
      });

      if (res.status >= 400) {
        throw new Error(`HTTP ${res.status}`);
      }

      let html = '';
      if (typeof res.data === 'string') {
        html = iconv.decode(Buffer.from(res.data, 'base64'), 'win1251');
      } else if (res.data instanceof ArrayBuffer || ArrayBuffer.isView(res.data)) {
        html = iconv.decode(Buffer.from(res.data as any), 'win1251');
      } else {
        html = String(res.data || '');
      }

      const finalUrl = res.url || detailUrl;
      const finalOrigin = new URL(finalUrl).origin;
      const filmIdMatch = html.match(/film_id\s*=\s*(\d+)/i);
      const setCookieRaw = res.headers?.['Set-Cookie'] ?? res.headers?.['set-cookie'];
      const cookieHeader = extractCookieHeaderFromSetCookie(setCookieRaw);

      let translations: Record<string, string> | null = null;
      if (filmIdMatch) {
        try {
          const apiUrl = `${finalOrigin}/api/movies/player-data?t=${Date.now()}`;
          const postRes = await CapacitorHttp.request({
            url: apiUrl,
            method: 'POST',
            headers: {
              'User-Agent': APP_USER_AGENT,
              'X-Requested-With': 'XMLHttpRequest',
              'Referer': finalUrl,
              'Origin': finalOrigin,
              'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
              'Accept': 'application/json, text/javascript, */*; q=0.01',
              ...(cookieHeader ? { Cookie: cookieHeader } : {})
            },
            data: `post_id=${filmIdMatch[1]}&showfull=true`,
            connectTimeout: 4000,
            readTimeout: 4000
          });
          if (postRes.status >= 200 && postRes.status < 300) {
            const parsed = typeof postRes.data === 'string' ? JSON.parse(postRes.data) : postRes.data;
            const videoMap = parsed?.message?.translations?.video;
            if (videoMap && typeof videoMap === 'object' && !Array.isArray(videoMap) && Object.keys(videoMap).length > 0) {
              translations = videoMap;
            }
          }
        } catch {}
      }

      return { html, translations, finalOrigin };
    } catch {
      const html = await fetchHtmlPage(detailUrl, { encoding: 'win1251', timeout: 3500 });
      return { html, translations: null, finalOrigin: new URL(detailUrl).origin };
    }
  } else {
    try {
      const resp = await fetch(`/api/filmix-player?url=${encodeURIComponent(detailUrl)}`);
      if (resp.ok) {
        const data = await resp.json();
        return {
          html: data.html || '',
          translations: data.translations || null,
          finalOrigin: data.finalOrigin || new URL(detailUrl).origin
        };
      }
    } catch {}
    const html = await fetchHtmlPage(detailUrl, { encoding: 'win1251', timeout: 3500 });
    return { html, translations: null, finalOrigin: new URL(detailUrl).origin };
  }
}



