import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { Buffer } from 'buffer';
import { fetchHtmlPage, DEFAULT_CLOUDFLARE_WORKER_URL, DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL, DEFAULT_BACKUP_WORKER_URL, DEFAULT_TERTIARY_WORKER_URL, APP_USER_AGENT } from './http-client';
import { TVStorage, setStorageEnricher } from './storage';
import { formatCountries } from '../lib/countries';
import { safeMatchAll } from '../lib/metadata';

export function extractOriginalImageUrl(url: string): string {
  if (!url) return '';
  if (url.includes('url=')) {
    const m = url.match(/[?&]url=([^&]+)/);
    if (m && m[1]) {
      try {
        return decodeURIComponent(m[1]);
      } catch {}
    }
  }
  return url;
}

export function isRussianDirectPosterUrl(url?: string | null): boolean {
  if (!url) return false;
  const l = url.toLowerCase();
  return (
    l.includes('torrentkino.org') ||
    l.includes('film.ru')
  );
}

export function toProxiedImageUrl(originalUrl?: string | null, width?: number): string {
  if (!originalUrl) return '';
  const trimmed = originalUrl.trim();
  if (!trimmed.startsWith('http')) return trimmed;

  const settings = TVStorage.getSettings();
  if (settings.bypassBlocking === false) {
    return trimmed;
  }

  // Domestic unblocked Russian CDNs (TorrentKino, Ivi, Кинопоиск, Film.ru) - never proxy
  if (isRussianDirectPosterUrl(trimmed)) {
    return trimmed;
  }

  // When bypass is active, completely eliminate TMDB image proxying and leaks
  if (trimmed.includes('image.tmdb.org') || trimmed.includes('themoviedb.org')) {
    return '';
  }

  if (
    trimmed.includes('wsrv.nl') ||
    trimmed.includes('weserv.nl') ||
    trimmed.includes('workers.dev') ||
    trimmed.includes('supabase.co') ||
    trimmed.includes('gurufrilansa.ru') ||
    trimmed.includes('localhost') ||
    trimmed.includes('127.0.0.1')
  ) {
    return trimmed;
  }

  return trimmed;
}

export function toWorkerProxiedImageUrl(originalUrl?: string | null): string {
  if (!originalUrl) return '';
  const raw = extractOriginalImageUrl(originalUrl);
  const settings = TVStorage.getSettings();
  if (settings.bypassBlocking !== false) {
    // In bypass mode: Completely disable proxying image.tmdb.org through gateways
    return '';
  }
  return raw;
}

export function toBackupWorkerProxiedImageUrl(originalUrl?: string | null): string {
  if (!originalUrl) return '';
  const raw = extractOriginalImageUrl(originalUrl);
  const settings = TVStorage.getSettings();
  if (settings.bypassBlocking !== false) {
    // In bypass mode: Completely disable proxying image.tmdb.org through gateways
    return '';
  }
  return raw;
}

export function toAlternativeCdnImageUrl(originalUrl?: string | null): string {
  // Gateway fallback: Cloudflare -> Supabase Edge
  const primary = toWorkerProxiedImageUrl(originalUrl);
  if (primary) return primary;
  return toBackupWorkerProxiedImageUrl(originalUrl);
}

export class PosterTaskQueue {
  private running = 0;
  private queue: (() => Promise<void>)[] = [];

  constructor(private concurrency = 6) {}

  add<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const task = async () => {
        try {
          const res = await fn();
          resolve(res);
        } catch (err) {
          reject(err);
        } finally {
          this.running--;
          if (this.queue.length > 0) {
            const next = this.queue.shift();
            this.running++;
            next?.();
          }
        }
      };

      if (this.running < this.concurrency) {
        this.running++;
        task();
      } else {
        this.queue.push(task);
      }
    });
  }
}

const nativeImageCache = new Map<string, string>();
const nativeImageInFlight = new Map<string, Promise<string>>();
const nativeImageQueue = new PosterTaskQueue(5);

export function getCachedNativeImageSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (
    !Capacitor.isNativePlatform() ||
    isRussianDirectPosterUrl(trimmed) ||
    (!trimmed.includes('workers.dev') && !trimmed.includes('supabase.co') && !trimmed.includes('gurufrilansa.ru'))
  ) {
    return trimmed;
  }
  return nativeImageCache.get(trimmed) || null;
}

const preloadedPosterUrls = new Set<string>();
const inFlightPosterPreloads = new Map<string, Promise<void>>();
const inFlightPosterImages = new Map<string, HTMLImageElement>();
const preloadedImageRefs: HTMLImageElement[] = [];

export function isPosterPreloaded(url: string | null | undefined): boolean {
  return Boolean(url && preloadedPosterUrls.has(url));
}

export function preloadPosterImage(
  url: string | null | undefined,
  timeoutMs = 3000,
  priority: 'high' | 'low' | 'auto' = 'auto'
): Promise<void> {
  if (!url || !url.startsWith('http')) return Promise.resolve();
  if (preloadedPosterUrls.has(url)) return Promise.resolve();
  const existing = inFlightPosterPreloads.get(url);
  if (existing) {
    if (priority === 'high') {
      const image = inFlightPosterImages.get(url);
      if (image) image.fetchPriority = 'high';
    }
    return Promise.race([existing, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
  }
  const p = new Promise<void>((resolve) => {
    let settled = false;
    const finish = (loaded: boolean) => {
      if (settled) return;
      settled = true;
      inFlightPosterPreloads.delete(url);
      inFlightPosterImages.delete(url);
      if (loaded) preloadedPosterUrls.add(url);
      resolve();
    };
    const img = new Image();
    img.fetchPriority = priority;
    inFlightPosterImages.set(url, img);
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if ('decode' in img) {
        img.decode().then(() => finish(true)).catch(() => finish(true));
      } else {
        finish(true);
      }
    };
    img.onerror = () => finish(false);
    img.src = url;
    preloadedImageRefs.push(img);
    if (preloadedImageRefs.length > 48) {
      preloadedImageRefs.shift();
    }
    setTimeout(() => finish(img.complete && img.naturalWidth > 0), timeoutMs);
  });
  inFlightPosterPreloads.set(url, p);
  return p;
}

/**
 * Resolves proxied images on Android native via CapacitorHttp over pure TCP,
 * bypassing WebView HTTP/3 (QUIC) and TLS ECH drops in Russia.
 * Automatically cascades through all 3 gateways (Cloudflare → Supabase #1 → Supabase #2)
 * with 3500ms timeout per attempt.
 */
export async function resolveNativeImageSrc(url: string | null | undefined): Promise<string> {
  if (!url) return '';
  const trimmed = url.trim();
  if (!trimmed) return '';

  // Non-native platform or direct domestic unblocked / pure TMDB URL -> return as-is (0ms memory overhead, no Blob)
  if (
    !Capacitor.isNativePlatform() ||
    isRussianDirectPosterUrl(trimmed) ||
    (!trimmed.includes('workers.dev') && !trimmed.includes('supabase.co') && !trimmed.includes('gurufrilansa.ru'))
  ) {
    return trimmed;
  }

  if (nativeImageCache.has(trimmed)) {
    return nativeImageCache.get(trimmed)!;
  }

  if (nativeImageInFlight.has(trimmed)) {
    return nativeImageInFlight.get(trimmed)!;
  }

  const task = nativeImageQueue
    .add(async () => {
      // Extract the original image URL from the proxied URL to allow retrying via different gateways
      const originalImageUrl = extractOriginalImageUrl(trimmed);
      const settings = TVStorage.getSettings();
      const primaryGateway = settings.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL;

      // Build gateway cascade URLs for the same original image
      const gatewayUrls: string[] = [];
      // Always try the originally provided URL first (may already be pointing to any gateway)
      gatewayUrls.push(trimmed);

      // If the original image URL was extracted, generate alternative gateway URLs
      if (originalImageUrl && originalImageUrl !== trimmed) {
        const encodedImg = encodeURIComponent(originalImageUrl);
        const candidateGateways = [
          primaryGateway,
          DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL,
          DEFAULT_BACKUP_WORKER_URL,
          DEFAULT_TERTIARY_WORKER_URL
        ];
        for (const gw of candidateGateways) {
          const gwUrl = `${gw.replace(/\/+$/, '')}/?url=${encodedImg}&encoding=raw`;
          if (!gatewayUrls.includes(gwUrl)) {
            gatewayUrls.push(gwUrl);
          }
        }
      }

      for (let i = 0; i < gatewayUrls.length; i++) {
        const currentUrl = gatewayUrls[i];
        try {
          const res = await CapacitorHttp.request({
            url: currentUrl,
            method: 'GET',
            responseType: 'arraybuffer',
            connectTimeout: 3500,
            readTimeout: 3500,
            headers: {
              'User-Agent': APP_USER_AGENT,
              'Accept': 'image/webp,image/apng,image/*,*/*;q=0.8'
            }
          });

          if (res.status >= 400) {
            if (i < gatewayUrls.length - 1) {
              console.warn(`[poster] Gateway ${i + 1} HTTP ${res.status}, switching to next gateway`);
              continue;
            }
            // Last gateway also failed with HTTP error
            return trimmed;
          }

          if (res.data) {
            let contentType = '';
            if (res.headers && typeof res.headers === 'object') {
              for (const k of Object.keys(res.headers)) {
                if (k.toLowerCase() === 'content-type') {
                  contentType = String(res.headers[k] || '').toLowerCase();
                  break;
                }
              }
            }
            const isImage = !contentType || contentType.includes('image/') || contentType.includes('octet-stream') || !contentType.includes('html');

            let buffer: Uint8Array | null = null;
            if (typeof res.data === 'string') {
              try {
                const cleanBase64 = res.data.replace(/[\r\n\s]+/g, '');
                const b = Buffer.from(cleanBase64, 'base64');
                buffer = new Uint8Array(b.buffer, b.byteOffset, b.length);
              } catch {}
            } else if (res.data instanceof ArrayBuffer) {
              buffer = new Uint8Array(res.data);
            } else if (ArrayBuffer.isView(res.data)) {
              buffer = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
            }

            if (buffer && buffer.byteLength >= 200 && isImage) {
              const mime = contentType.includes('image/') ? contentType.split(';')[0].trim() : 'image/jpeg';
              const blob = new Blob([buffer as any], { type: mime });
              const blobUrl = URL.createObjectURL(blob);
              nativeImageCache.set(trimmed, blobUrl);
              return blobUrl;
            }

            // Invalid content-type or too small — try next gateway
            if (i < gatewayUrls.length - 1) {
              console.warn(`[poster] Gateway ${i + 1} returned invalid content, switching to next gateway`);
              continue;
            }
          }
        } catch {
          // Timeout or network error — try next gateway
          if (i < gatewayUrls.length - 1) {
            console.warn(`[poster] Gateway ${i + 1} timed out or failed, switching to next gateway`);
            continue;
          }
        }
      }

      // All gateways exhausted — return original URL as fallback (do NOT cache failure)
      return trimmed;
    })
    .finally(() => {
      nativeImageInFlight.delete(trimmed);
    });

  nativeImageInFlight.set(trimmed, task);
  return task;
}

const TMDB_API_KEY = '4ef0d7355d9ffb5151e987764708ce96';
const OMDB_API_KEY = 'trilogy';

export interface MediaRatings {
  kpRating?: string;
  imdbRating?: string;
  tmdbRating?: string;
}

const NON_TITLE_POSTER_KEY_RE =
  /^(?:сезон(?:ы)?\b|season\b|\d+(?:\s+\d+)?(?:\s+й)?\s*(?:сезон|season|сери[яи]|выпуск(?:а|ов)?|эпизод(?:а|ов)?|част[ьи]|part)\b|сери[яи]\b|выпуск(?:и|а|ов)?\b|эпизод(?:ы|а|ов)?\b|episodes?\b|част[ьи]\b|part\b|диск\b|disc\b|все\s+(?:серии|выпуски|сезоны)|(?:фильм|сериал|шоу|реалити\s*шоу|телешоу|документальный|спецвыпуск|пм|ло|дб|лм|пд|лд|ап|мво|дво|пво|ст|ориг|sub|rus|eng|тнт|стс|нтв|пятница|россия\s*1|первый\s*канал)$|\d+(?:\s+\d+)*(?:\s+из\s+\d+)?$)/iu;

function isValidPosterTitleKey(cleanedTitle: string): boolean {
  const t = (cleanedTitle || '').trim();
  if (t.length < 2) return false;
  if (!/\p{L}/u.test(t)) return false;
  return !NON_TITLE_POSTER_KEY_RE.test(t);
}

function cleanTitlePreservingYo(title: string): string {
  return title
    .replace(/\b\d{4}\s*[-–—]\s*\d{4}(?:\s*года)?\b/gi, ' ') // Strip multi-year ranges e.g. "2004-2023 года"
    .replace(/[\(\[\{].*?[\)\]\}]/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTitleForSearch(title: string): string {
  return cleanTitlePreservingYo(title).replace(/ё/gi, 'е');
}


const TITLE_SEARCH_ALIASES: Record<string, string[]> = {
  'comedy club': ['камеди клаб'],
  'камеди клаб': ['comedy club'],
  'comedy баттл': ['камеди баттл', 'comedy battle'],
  'comedy battle': ['камеди баттл', 'comedy баттл'],
  'comedy woman': ['камеди вумен'],
  'камеди вумен': ['comedy woman'],
  'stand up': ['стендап'],
  'стендап': ['stand up'],
  'женский stand up': ['женский стендап'],
  'женский стендап': ['женский stand up'],
  'что было дальше': ['чбд'],
  'чбд': ['что было дальше']
};

const KNOWN_TITLE_POSTERS: Record<string, string[]> = {
  'камеди клаб': [
    'https://image.tmdb.org/t/p/w500/tPIbd7JZVxSWNjcJQYEvPu3qo5z.jpg'
  ],
  'comedy club': [
    'https://image.tmdb.org/t/p/w500/tPIbd7JZVxSWNjcJQYEvPu3qo5z.jpg'
  ],
  'comedy woman': [
    'https://image.tmdb.org/t/p/w500/lXm2EGP64F4M2CBoiHvuL3ykLJM.jpg'
  ],
  'камеди вумен': [
    'https://image.tmdb.org/t/p/w500/lXm2EGP64F4M2CBoiHvuL3ykLJM.jpg'
  ],
  'однажды в россии': [
    'https://image.tmdb.org/t/p/w500/A57leDI80aTVDudNMj70WZ7pPGD.jpg'
  ],
  'уральские пельмени': [
    'https://image.tmdb.org/t/p/w500/4kcPDFsBItXJMc44ODV79N1dfZO.jpg'
  ],
  'женский стендап': [
    'https://image.tmdb.org/t/p/w500/xWRuqeS53IkNGztZri3hcUgMQ5S.jpg'
  ],
  'квн': [
    'https://image.tmdb.org/t/p/w500/5DtKLe8ZTSZfuav8DyedJrZDmIF.jpg'
  ],
  'высшая лига квн': [
    'https://image.tmdb.org/t/p/w500/5DtKLe8ZTSZfuav8DyedJrZDmIF.jpg'
  ],
  'шоу воли': [
    'https://image.tmdb.org/t/p/w500/oWcnKSpnYFfCpqItJSUK0oOJFmk.jpg'
  ],
  'импровизация': [
    'https://image.tmdb.org/t/p/w500/pzk3vvV9uO5JkNXAvlKsE0uuXID.jpg'
  ],
  'импровизаторы': [
    'https://image.tmdb.org/t/p/w500/eOPV6kYaEmmUSodummut6bSxBWm.jpg'
  ],
  'звезды в джунглях': [
    'https://images.kinorium.com/movie/poster/11601589/w1500_52901634.jpg',
    'https://uma-static.rtbcdn.ru/cwebp/pic/cardimage/78/6a/786a9a87b35a21b3a1beee03698598db.jpg?size=500',
    'https://images.kinorium.com/movie/poster/11601589/h280_52901634.jpg'
  ],
  'звезды в африке': [
    'https://image.tmdb.org/t/p/w500/1TMCGy8l6C4XdSvcVDaN3hfMmGs.jpg'
  ]
};

function foldCyrillicHomoglyphs(s: string): string {
  if (!/[а-яё]/i.test(s)) return s;
  const map: Record<string, string> = {
    a: 'а', e: 'е', o: 'о', p: 'р', c: 'с', x: 'х',
    y: 'у', k: 'к', m: 'м', h: 'н', b: 'в', t: 'т'
  };
  return s.replace(/[aeopcxykmhbt]/g, (ch) => map[ch] || ch);
}

function normalizeTitle(s: string): string {
  return foldCyrillicHomoglyphs(
    (s || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
  ).replace(/[^\p{L}\p{N}]/gu, '');
}

export function normalizePosterUrl(url?: string): string {
  if (!url) return '';
  let u = url.trim();

  // Filter out permanently dead image hosting domains to avoid blocking/timeouts
  if (
    u.includes('kartinko.org') ||
    u.includes('fastpic.ru/big/') ||
    u.includes('fastpic.org/thumb/') ||
    u.includes('lostpic.net') ||
    u.includes('lostpic.org') ||
    u.includes('no-poster') ||
    u.includes('no_poster')
  ) {
    return '';
  }

  if (u.startsWith('//')) {
    u = `https:${u}`;
  }
  // Upgrade HTTP to HTTPS for known image hosts to prevent Android WebView mixed-content blocking
  if (u.startsWith('http://')) {
    if (
      u.includes('kinopoisk') ||
      u.includes('yandex.net') ||
      u.includes('fastpic') ||
      u.includes('lostpic') ||
      u.includes('imageban') ||
      u.includes('ibb.co') ||
      u.includes('postimg') ||
      u.includes('vfl.ru') ||
      u.includes('picshare') ||
      u.includes('yapx') ||
      u.includes('imgbox') ||
      u.includes('radikal')
    ) {
      u = u.replace(/^http:\/\//i, 'https://');
    }
  }
  return u;
}

const ROMAN_TO_ARABIC: Record<string, string> = {
  i: '1', ii: '2', iii: '3', iv: '4', v: '5',
  vi: '6', vii: '7', viii: '8', ix: '9', x: '10',
  х: '10', і: '1', іі: '2', ііі: '3', vі: '6',
  первая: '1', первый: '1', первое: '1', one: '1',
  вторая: '2', второй: '2', второе: '2', two: '2',
  третья: '3', третий: '3', третье: '3', three: '3',
  четвертая: '4', четвертый: '4', четвертое: '4', four: '4'
};

function extractSequelNumber(str: string): string | null {
  const clean = str.toLowerCase().replace(/ё/g, 'е');
  const m = clean.match(/(?:^|[^\p{L}\p{N}])(\d+|i{1,3}|iv|v|vi{0,3}|ix|x|х|і|іі|ііі|первая|первый|первое|вторая|второй|второе|третья|третий|третье|четвертая|четвертый|четвертое|one|two|three|four)(?=$|[^\p{L}\p{N}])/iu);
  if (!m) return null;
  const val = m[1].toLowerCase();
  return ROMAN_TO_ARABIC[val] || val;
}

export function titlesMatch(target: string, candidate: string, candidateOriginal?: string): boolean {
  const normTarget = normalizeTitle(target);
  const normCand = normalizeTitle(candidate);
  const normOrig = candidateOriginal ? normalizeTitle(candidateOriginal) : '';

  if (!normTarget || (!normCand && !normOrig)) return false;
  if (normTarget === normCand || (normOrig && normTarget === normOrig)) return true;

  // Strict check for sequel numbers (e.g. "Пила 10" vs "Saw X", "Викинг 2" vs "Викинг II")
  const targetSeq = extractSequelNumber(target);
  const candSeq = extractSequelNumber(candidate) || (candidateOriginal ? extractSequelNumber(candidateOriginal) : null);

  // If both have sequel numbers, they must match:
  if (targetSeq && candSeq && targetSeq !== candSeq) {
    return false;
  }
  // If target specified a sequel > 1, candidate without number cannot match (e.g. "Пила 2" vs "Пила")
  if (targetSeq && targetSeq !== '1' && !candSeq) {
    return false;
  }
  // If candidate has a sequel > 1, target without number cannot match (e.g. "Пила" vs "Пила 2")
  if (!targetSeq && candSeq && candSeq !== '1') {
    return false;
  }

  // Words that can be safely ignored as generic release/format descriptors
  const stopWords = new Set([
    'сериал', 'фильм', 'кино', 'movie', 'series', 'show',
    'the', 'a', 'an', 'и', 'в', 'на', 'о', 'об', 'от',
    'part', 'часть', 'сезон', 'season', 'новый', 'новая', 'новое', 'new'
  ]);

  const tokenize = (s: string) =>
    foldCyrillicHomoglyphs(
      s
        .toLowerCase()
        .replace(/ё/g, 'е')
    )
      .split(/[\s:,\.\-_/—–()\[\]]+/)
      .map((w) => extractSequelNumber(w) || w)
      .filter((w) => w.length > 0 && !stopWords.has(w));

  const targetWords = tokenize(target);
  const candWords = tokenize(candidate);
  const origWords = candidateOriginal ? tokenize(candidateOriginal) : [];

  const targetClean = targetWords.join(' ');
  const candClean = candWords.join(' ');
  const origClean = origWords.join(' ');

  if (targetClean === candClean || targetClean === origClean) return true;

  // Check aliases (e.g. "Comedy Club" <-> "Камеди Клаб", "Stand Up" <-> "Стендап")
  for (const [key, aliases] of Object.entries(TITLE_SEARCH_ALIASES)) {
    if (targetClean === key) {
      for (const al of aliases) {
        if (candClean === al || origClean === al || normalizeTitle(al) === normCand || normalizeTitle(al) === normOrig) {
          return true;
        }
      }
    }
  }

  if (targetWords.length === 0 || (candWords.length === 0 && origWords.length === 0)) return false;

  // If candidate has extra substantive words not in target, it's a different movie or spin-off!
  // E.g. Target: "Пила" vs Candidate: "Пила Спираль" -> 'спираль' is an extra substantive word, NOT a match!
  // Exception: Official subtitle addition for first movie like "Пила: Игра на выживание" where original title is "Saw"
  const isOriginalDebutMatch = (origClean === 'saw' && targetClean === 'пила') || (candClean === 'пила игра на выживание' && targetClean === 'пила');

  // When candidate is Part 1 and target omitted the part number ("Гарри Поттер и Дары смерти" vs "Часть 1" / "Part 1"),
  // the token '1' is not an extra spin-off word!
  const allowedExtra = new Set<string>();
  if (!targetSeq && candSeq === '1') {
    allowedExtra.add('1');
  }

  // Reject extra substantive subtitle / spin-off words in candidate that don't exist in target
  const extraInCand = candWords.filter(
    (cw) => !targetWords.some((tw) => tw === cw) && !allowedExtra.has(cw)
  );

  if (extraInCand.length > 0 && !isOriginalDebutMatch) {
    return false;
  }

  // All substantive words in target must exist in candidate or original title (EXACT token match, no loose prefix!)
  const allTargetInCand = targetWords.every(
    (tw) => candWords.includes(tw) || origWords.includes(tw)
  );

  return allTargetInCand;
}

export const STORAGE_KEY_RU_DIRECT = 'torrfilm_ru_direct_posters_v8_ru_catalog';
export const STORAGE_KEY_PERSISTENT_POSTERS = 'tf_persistent_posters_v6';

export class PosterService {
  isRussianDirectPosterUrl(url?: string | null): boolean {
    return isRussianDirectPosterUrl(url);
  }

  private pageCache = new Map<string, string[]>();
  private titleCache = new Map<string, string[]>();
  private failedUrls = new Set<string>();
  private pending = new Map<string, Promise<string[]>>();
  private queue = new PosterTaskQueue(6);
  private torrentKinoPosterCache = new Map<string, string>();
  private russianPosterCache = this.torrentKinoPosterCache;
  private ruDirectPosterCache = new Map<string, string>();
  private persistentPosterCache = new Map<string, string>();
  private posterYearMap = new Map<string, number>();
  private posterContentTypeMap = new Map<string, 'movie' | 'series'>();
  private miniSeriesPosterUrls = new Set<string>();
  private ruDirectQueue = new PosterTaskQueue(9);
  private catalogQueryCache = new Map<string, any[]>();
  private countryCache = new Map<string, string>();
  private ratingsCache = new Map<string, MediaRatings>();
  private ratingsPending = new Map<string, Promise<MediaRatings>>();
  private persistentSaveTimer: any = null;
  private ruDirectSaveTimer: any = null;
  private countrySaveTimer: any = null;
  private pendingCountryWrites = new Map<string, string>();

  constructor() {
    this.initRuDirectCache();
    this.initPersistentPosterCache();
  }

  private schedulePersistentPosterFlush(): void {
    if (this.persistentSaveTimer) return;
    this.persistentSaveTimer = setTimeout(() => {
      this.persistentSaveTimer = null;
      try {
        const entries = Array.from(this.persistentPosterCache.entries());
        const recentEntries = entries.slice(-1000);
        const obj: Record<string, string> = {};
        for (const [k, v] of recentEntries) {
          obj[k] = v;
        }
        localStorage.setItem(STORAGE_KEY_PERSISTENT_POSTERS, JSON.stringify(obj));
      } catch {}
    }, 350);
  }

  private scheduleRuDirectPosterFlush(): void {
    if (this.ruDirectSaveTimer) return;
    this.ruDirectSaveTimer = setTimeout(() => {
      this.ruDirectSaveTimer = null;
      try {
        const entries = Array.from(this.ruDirectPosterCache.entries()).slice(-1000);
        const map: Record<string, string> = {};
        for (const [k, v] of entries) {
          map[k] = v;
        }
        localStorage.setItem(STORAGE_KEY_RU_DIRECT, JSON.stringify(map));
      } catch {}
    }, 350);
  }

  private scheduleCountryFlush(): void {
    if (this.countrySaveTimer) return;
    this.countrySaveTimer = setTimeout(() => {
      this.countrySaveTimer = null;
      const batch = Array.from(this.pendingCountryWrites.entries());
      this.pendingCountryWrites.clear();
      try {
        for (const [k, v] of batch) {
          localStorage.setItem(k, v);
        }
      } catch {}
    }, 350);
  }

  private initRuDirectCache(): void {
    try {
      // Clean legacy caches to drop cross-contaminated posters from earlier versions
      localStorage.removeItem('torrfilm_tk_posters_v1');
      localStorage.removeItem('torrfilm_ru_posters_v1');
      localStorage.removeItem('torrfilm_ru_posters_v2');
      localStorage.removeItem('torrfilm_ru_direct_posters_v1');
      localStorage.removeItem('torrfilm_ru_direct_posters_v2');
      localStorage.removeItem('torrfilm_ru_direct_posters_v3_ru_catalog');
      localStorage.removeItem('torrfilm_ru_direct_posters_v4_ru_catalog');
      localStorage.removeItem('torrfilm_ru_direct_posters_v5_ru_catalog');
      localStorage.removeItem('torrfilm_ru_direct_posters_v6_ru_catalog');
      localStorage.removeItem('torrfilm_ru_direct_posters_v7_ru_catalog');

      const raw = localStorage.getItem(STORAGE_KEY_RU_DIRECT);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && isRussianDirectPosterUrl(v)) {
              this.ruDirectPosterCache.set(k, v);
            }
          }
        }
      }
    } catch {}
  }

  private initPersistentPosterCache(): void {
    try {
      localStorage.removeItem('tf_persistent_posters_v1');
      localStorage.removeItem('tf_persistent_posters_v2');
      localStorage.removeItem('tf_persistent_posters_v3');
      localStorage.removeItem('tf_persistent_posters_v4');
      localStorage.removeItem('tf_persistent_posters_v5');
      let purgedInvalid = false;

      const raw = localStorage.getItem(STORAGE_KEY_PERSISTENT_POSTERS);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === 'string' && v.startsWith('http') && !v.startsWith('blob:')) {
              const lower = k.toLowerCase();
              const titlePart = lower.split(':')[0].trim();
              if (!isValidPosterTitleKey(titlePart)) {
                purgedInvalid = true;
                continue;
              }
              this.persistentPosterCache.set(lower, v);
            }
          }
        }
      }

      // Also migrate entries from ruDirect cache if not already present
      const rawRu = localStorage.getItem(STORAGE_KEY_RU_DIRECT);
      if (rawRu) {
        const parsedRu = JSON.parse(rawRu);
        if (parsedRu && typeof parsedRu === 'object') {
          for (const [k, v] of Object.entries(parsedRu)) {
            if (typeof v === 'string' && v.startsWith('http') && !v.startsWith('blob:')) {
              const lower = k.toLowerCase();
              const titlePart = lower.split(':')[0].trim();
              if (!isValidPosterTitleKey(titlePart)) continue;
              if (!this.persistentPosterCache.has(lower)) {
                this.persistentPosterCache.set(lower, v);
              }
            }
          }
        }
      }

      if (purgedInvalid) {
        this.schedulePersistentPosterFlush();
      }
    } catch {}
  }

  private normalizePosterTypeKey(contentType?: string): 'movie' | 'tv' | '' {
    if (!contentType) return '';
    if (contentType === 'movie') return 'movie';
    if (contentType === 'series' || contentType === 'reality' || contentType === 'tv') return 'tv';
    return '';
  }

  private isPosterTypeCompatible(url: string, targetContentType?: string): boolean {
    if (this.miniSeriesPosterUrls.has(url)) return true;
    const targetType = this.normalizePosterTypeKey(targetContentType);
    if (!targetType) return true;
    const knownUrlType = this.posterContentTypeMap.get(url);
    if (!knownUrlType) return true;
    const mapped = knownUrlType === 'movie' ? 'movie' : 'tv';
    return mapped === targetType;
  }

  private isTrustedGlobalPoster(url: string): boolean {
    return !/(?:fastpic|lostpic|imageban|radikal|ibb\.co|postimg|vfl\.ru|picshare|imagevenue|yapx|imgbox)/i.test(url);
  }

  cachePoster(title: string, url: string, year?: number, altTitles?: string[], contentType?: string): void {
    if (!title || !url || !url.startsWith('http') || url.startsWith('blob:')) return;
    if (this.failedUrls.has(url)) return;

    if (year) {
      this.posterYearMap.set(url, year);
    }
    const typeKey = this.normalizePosterTypeKey(contentType);
    if (typeKey && !this.posterContentTypeMap.has(url)) {
      this.posterContentTypeMap.set(url, typeKey === 'movie' ? 'movie' : 'series');
    }

    // Never cache under arbitrary alternativeTitles (e.g. RuTracker slash tags/dubs/episode notes)
    // to prevent cross-title poster poisoning across unrelated releases.
    const clean = cleanTitleForSearch(title);
    if (!clean || !isValidPosterTitleKey(clean)) return;
    const lower = clean.toLowerCase();

    // STRICT YEAR & TYPE ENFORCEMENT:
    // Store under typed key when contentType is known so a movie and series with the same title never collide.
    const keys: string[] = [];
    if (year) {
      if (typeKey) {
        keys.push(`${lower}:${year}:${typeKey}`);
      } else {
        keys.push(`${lower}:${year}`);
      }
    } else {
      if (typeKey) {
        keys.push(`${lower}::${typeKey}`);
      } else {
        keys.push(`${lower}:`);
        keys.push(lower);
      }
    }

    let changed = false;
    for (const k of keys) {
      if (!this.persistentPosterCache.has(k) || this.persistentPosterCache.get(k) !== url) {
        this.persistentPosterCache.set(k, url);
        changed = true;
      }
    }

    const titleKey = `${lower}:${year ?? ''}::${contentType ?? ''}`;
    if (!this.titleCache.has(titleKey)) {
      this.titleCache.set(titleKey, [url]);
    }

    if (changed) {
      this.schedulePersistentPosterFlush();
    }

    const ruKey = typeKey ? `${lower}:${year ?? ''}:${typeKey}` : `${lower}:${year ?? ''}`;
    this.cacheRussianDirectPoster(ruKey, url);
  }

  clearTorrentKinoPosterCache(): void {
    this.torrentKinoPosterCache.clear();
    this.ruDirectPosterCache.clear();
    this.persistentPosterCache.clear();
    this.catalogQueryCache.clear();
    this.titleCache.clear();
    try {
      localStorage.removeItem(STORAGE_KEY_PERSISTENT_POSTERS);
      localStorage.removeItem(STORAGE_KEY_RU_DIRECT);
      localStorage.removeItem('torrfilm_ru_direct_posters_v1');
      localStorage.removeItem('torrfilm_ru_direct_posters_v2');
      localStorage.removeItem('torrfilm_tk_posters_v1');
    } catch {}
  }

  clearRussianPosterCache(): void {
    this.clearTorrentKinoPosterCache();
  }

  cacheCountry(title: string, country: string, year?: number): void {
    if (!title || !country) return;
    const clean = cleanTitleForSearch(title);
    if (!clean) return;
    const lower = clean.toLowerCase();
    const key = `${lower}:${year ?? ''}`;
    if (this.countryCache.get(key) === country) return;
    this.countryCache.set(key, country);
    this.pendingCountryWrites.set(`tf_country_${key}`, country);
    if (!year) {
      const noYearKey = `${lower}:`;
      this.countryCache.set(noYearKey, country);
      this.pendingCountryWrites.set(`tf_country_${noYearKey}`, country);
    }
    this.scheduleCountryFlush();
  }

  getCachedCountry(
    title?: string | null,
    year?: number,
    alternativeTitles?: string[]
  ): string | null {
    if (!title) return null;
    const candidates: string[] = [];
    const mainRu = title.split(/\s*\/(?![^()]*\))/)[0].trim();
    if (mainRu) candidates.push(mainRu);
    if (!candidates.includes(title)) candidates.push(title);

    const colonPrefix = mainRu.split(/[:–—\-]/)[0].trim();
    if (colonPrefix && colonPrefix.length >= 3 && !candidates.includes(colonPrefix)) {
      candidates.push(colonPrefix);
    }

    if (alternativeTitles && alternativeTitles.length > 0) {
      for (const alt of alternativeTitles) {
        if (alt && !candidates.includes(alt)) candidates.push(alt);
      }
    }

    for (const cand of candidates) {
      const clean = cleanTitleForSearch(cand);
      if (!clean) continue;
      const lower = clean.toLowerCase();

      // If year is specified, strictly check year and year +/- 1 tolerance
      if (year) {
        const keysWithYear = [
          `${lower}:${year}`,
          `${lower}:${year - 1}`,
          `${lower}:${year + 1}`
        ];
        for (const k of keysWithYear) {
          if (this.countryCache.has(k)) {
            const cachedVal = this.countryCache.get(k)!;
            const cleanCached = formatCountries(cachedVal, 2) || '';
            if (cleanCached !== cachedVal) {
              this.countryCache.set(k, cleanCached);
            }
            if (cleanCached) return cleanCached;
          }
          try {
            const stored = localStorage.getItem(`tf_country_${k}`);
            if (stored) {
              const cleanStored = formatCountries(stored, 2) || '';
              this.countryCache.set(k, cleanStored);
              if (cleanStored) return cleanStored;
            }
          } catch {}
        }
        // Strict year match: DO NOT fall back to un-yeared keys!
        continue;
      }

      // No year specified: fallback to un-yeared keys
      const keys = [`${lower}:`, lower];
      for (const k of keys) {
        if (this.countryCache.has(k)) {
          const cachedVal = this.countryCache.get(k)!;
          const cleanCached = formatCountries(cachedVal, 2) || '';
          if (cleanCached !== cachedVal) {
            this.countryCache.set(k, cleanCached);
          }
          if (cleanCached) return cleanCached;
        }
        try {
          const stored = localStorage.getItem(`tf_country_${k}`);
          if (stored) {
            const cleanStored = formatCountries(stored, 2) || '';
            this.countryCache.set(k, cleanStored);
            if (cleanStored) return cleanStored;
          }
        } catch {}
      }
    }
    return null;
  }

  /**
   * Synchronously retrieves a cached poster URL if available (0ms memory/disk lookup).
   */
  getCachedPoster(
    title?: string | null,
    year?: number,
    pageUrl?: string,
    alternativeTitles?: string[],
    contentType?: string
  ): string | null {
    // 1. Instant check for TorrentKino URL slug
    if (pageUrl && pageUrl.includes('torrentkino.org')) {
      const slugMatch = pageUrl.match(/\/films\/([^#?\/]+)/);
      if (slugMatch) {
        const url = `https://torrentkino.org/images/posters/${slugMatch[1]}.webp`;
        if (!this.failedUrls.has(url)) {
          preloadPosterImage(url);
          return url;
        }
      }
    }

    // 2. Check release-specific page cache
    if (pageUrl && this.pageCache.has(pageUrl)) {
      const pageCandidates = this.pageCache.get(pageUrl) || [];
      const valid = pageCandidates.find((u) => !this.failedUrls.has(u));
      if (valid) {
        preloadPosterImage(valid);
        return valid;
      }
    }

    const cleanTitle = title ? cleanTitleForSearch(title) : '';
    if (!cleanTitle && (!alternativeTitles || alternativeTitles.length === 0)) {
      return null;
    }

    const titlesToCheck: string[] = [];
    if (cleanTitle && isValidPosterTitleKey(cleanTitle)) {
      titlesToCheck.push(cleanTitle);
    } else if (alternativeTitles) {
      for (const alt of alternativeTitles) {
        const c = cleanTitleForSearch(alt);
        if (c && isValidPosterTitleKey(c) && !titlesToCheck.includes(c)) titlesToCheck.push(c);
      }
    }

    // 2.5 Check known curated Russian TV / reality shows FIRST (authoritative, never overridden by stale cache)
    for (const t of titlesToCheck) {
      const normKey = normalizeTitle(t);
      for (const [k, pList] of Object.entries(KNOWN_TITLE_POSTERS)) {
        if (normalizeTitle(k) === normKey || normKey.includes(normalizeTitle(k))) {
          const valid = pList.find((p) => !this.failedUrls.has(p));
          if (valid) {
            preloadPosterImage(valid);
            return valid;
          }
        }
      }
    }

    // 3. Check instant persistentPosterCache (disk-backed in-memory map, 0ms)
    const typeKey = this.normalizePosterTypeKey(contentType);
    for (const t of titlesToCheck) {
      if (!isValidPosterTitleKey(t)) continue;
      const lower = t.toLowerCase();
      if (year) {
        const candidateKeys: string[] = [];
        if (typeKey) {
          candidateKeys.push(`${lower}:${year}:${typeKey}`);
          candidateKeys.push(`${lower}:${year - 1}:${typeKey}`);
          candidateKeys.push(`${lower}:${year + 1}:${typeKey}`);
        }
        candidateKeys.push(`${lower}:${year}`);
        candidateKeys.push(`${lower}:${year - 1}`);
        candidateKeys.push(`${lower}:${year + 1}`);

        for (const k of candidateKeys) {
          if (this.persistentPosterCache.has(k)) {
            const u = this.persistentPosterCache.get(k)!;
            if (!this.failedUrls.has(u) && this.isTrustedGlobalPoster(u) && this.isPosterTypeCompatible(u, contentType)) {
              preloadPosterImage(u);
              return u;
            }
          }
        }
        // When year is specified, DO NOT check un-yeared keys!
        continue;
      }

      // No year specified: fallback to typed un-yeared, then un-yeared keys
      const noYearKeys = typeKey
        ? [`${lower}::${typeKey}`, `${lower}:`, lower]
        : [`${lower}:`, lower];
      for (const k of noYearKeys) {
        if (this.persistentPosterCache.has(k)) {
          const u = this.persistentPosterCache.get(k)!;
          if (!this.failedUrls.has(u) && this.isTrustedGlobalPoster(u) && this.isPosterTypeCompatible(u, contentType)) {
            preloadPosterImage(u);
            return u;
          }
        }
      }
    }

    // 4. Check ruDirectPosterCache (loaded into memory from localStorage)
    for (const t of titlesToCheck) {
      if (!isValidPosterTitleKey(t)) continue;
      const lower = t.toLowerCase();
      if (year) {
        const ruKeys: string[] = [];
        if (typeKey) {
          ruKeys.push(`${lower}:${year}:${typeKey}`);
          ruKeys.push(`${lower}:${year - 1}:${typeKey}`);
          ruKeys.push(`${lower}:${year + 1}:${typeKey}`);
        }
        ruKeys.push(`${lower}:${year}`);
        ruKeys.push(`${lower}:${year - 1}`);
        ruKeys.push(`${lower}:${year + 1}`);

        for (const rk of ruKeys) {
          if (this.ruDirectPosterCache.has(rk)) {
            const u = this.ruDirectPosterCache.get(rk)!;
            if (!this.failedUrls.has(u) && this.isPosterTypeCompatible(u, contentType)) {
              preloadPosterImage(u);
              return u;
            }
          }
        }
        continue;
      }

      const ruNoYearKeys = typeKey ? [`${lower}::${typeKey}`, `${lower}:`] : [`${lower}:`];
      for (const rk of ruNoYearKeys) {
        if (this.ruDirectPosterCache.has(rk)) {
          const u = this.ruDirectPosterCache.get(rk)!;
          if (!this.failedUrls.has(u) && this.isPosterTypeCompatible(u, contentType)) {
            preloadPosterImage(u);
            return u;
          }
        }
      }
    }

    // 5. Check in-memory titleCache (strictly enforcing both year AND contentType compatibility!)
    for (const t of titlesToCheck) {
      const lower = t.toLowerCase();
      for (const [k, urls] of this.titleCache.entries()) {
        const parts = k.split(':');
        const kTitle = parts[0];
        const kYear = parts[1] ? parseInt(parts[1], 10) : undefined;
        const kType = parts[3] ? this.normalizePosterTypeKey(parts[3]) : '';
        if (kTitle === lower) {
          if (typeKey && kType && kType !== typeKey) {
            continue;
          }
          if (year) {
            if (kYear && Math.abs(kYear - year) <= 1) {
              const valid = urls.find((u) => !this.failedUrls.has(u) && this.isPosterTypeCompatible(u, contentType));
              if (valid) {
                preloadPosterImage(valid);
                return valid;
              }
            }
          } else {
            const valid = urls.find((u) => !this.failedUrls.has(u) && this.isPosterTypeCompatible(u, contentType));
            if (valid) {
              preloadPosterImage(valid);
              return valid;
            }
          }
        }
      }
    }

    return null;
  }

  /**
   * Synchronously propagates known posters and production country across results with matching title/sequel/year.
   * TorrentKino results already carry high-quality domestic posters; this copies them
   * to RuTor, NNM, MegaPeer releases in 0ms before the list is rendered to screen!
   */
  enrichResultsWithKnownPosters(items: any[], seedCache = true): void {
    if (!items || items.length === 0) return;

    // 1. Seed any items that already have a poster into the caches (disabled when called from storage read to prevent stale history poisoning)
    if (seedCache) {
      for (const it of items) {
        if (it.posterUrl && !this.failedUrls.has(it.posterUrl)) {
          preloadPosterImage(it.posterUrl);
          this.cachePoster(it.title, it.posterUrl, it.year, undefined, it.contentType);
        }
        if (it.country) {
          this.cacheCountry(it.title, it.country, it.year);
        }
      }
    }

    // 2. Propagate cached posters and country to any item missing them
    for (const it of items) {
      if (!it.posterUrl) {
        let cached = this.getCachedPoster(it.title, it.year, it.pageUrl, it.alternativeTitles, it.contentType);
        // Same-batch fallback (e.g. mini-series on TorrentKino marked as 'series' vs 'movie' on trackers)
        if (!cached && it.year) {
          const itClean = cleanTitleForSearch(it.title).toLowerCase();
          const itTypeKey = this.normalizePosterTypeKey(it.contentType);
          const match = items.find((src) => {
            if (!src.posterUrl || this.failedUrls.has(src.posterUrl) || !src.year) return false;
            if (Math.abs(src.year - it.year) > 1) return false;
            const srcTypeKey = this.normalizePosterTypeKey(src.contentType);
            if (itTypeKey && srcTypeKey && itTypeKey !== srcTypeKey) return false;
            return cleanTitleForSearch(src.title).toLowerCase() === itClean;
          });
          if (match) {
            cached = match.posterUrl;
          }
        }
        if (cached) {
          it.posterUrl = cached;
          preloadPosterImage(cached);
        }
      } else {
        preloadPosterImage(it.posterUrl);
      }
      if (!it.country) {
        const c = this.getCachedCountry(it.title, it.year, it.alternativeTitles);
        if (c) {
          it.country = c;
        }
      }
    }
  }

  /**
   * Preload posters and country for the first batch of results with a tight timeout,
   * ensuring top results are presented to the user WITH posters and country immediately (0ms visible placeholder).
   */
  async preloadResultsPosters(items: any[], timeoutMs = 1000): Promise<void> {
    if (!items || items.length === 0) return;

    // Track unique title keys to avoid duplicate parallel requests for identical titles
    const seenKeys = new Set<string>();
    const uniqueItems = items.filter((it) => {
      if (it.posterUrl && it.country) return false;
      const clean = cleanTitleForSearch(it.title);
      const k = `${clean.toLowerCase()}:${it.year ?? ''}:${it.season ?? ''}:${it.contentType ?? ''}`;
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });

    if (uniqueItems.length === 0) return;

    const promises = uniqueItems.map(async (it) => {
      try {
        const [url, country] = await Promise.all([
          it.posterUrl
            ? Promise.resolve(it.posterUrl)
            : this.resolvePoster(
                it.title,
                it.year,
                it.pageUrl,
                it.contentType,
                it.season,
                it.alternativeTitles
              ),
          it.country
            ? Promise.resolve(it.country)
            : this.resolveCountry(
                it.title,
                it.year,
                it.contentType,
                it.alternativeTitles
              )
        ]);

        if (url) {
          it.posterUrl = url;
          preloadPosterImage(url);
          resolveNativeImageSrc(url).catch(() => {});
        }
        if (country) it.country = country;

        const clean = cleanTitleForSearch(it.title);
        if (clean) {
          const k = `${clean.toLowerCase()}:${it.year ?? ''}:${it.season ?? ''}:${it.contentType ?? ''}`;
          for (const other of items) {
            const otherClean = cleanTitleForSearch(other.title);
            const otherKey = `${otherClean.toLowerCase()}:${other.year ?? ''}:${other.season ?? ''}:${other.contentType ?? ''}`;
            const isYearCompatible = !it.year || !other.year || Math.abs(it.year - other.year) <= 1;
            const isTypeCompatible =
              !it.contentType ||
              !other.contentType ||
              (it.contentType === 'movie') === (other.contentType === 'movie');
            if ((otherKey === k || otherClean.toLowerCase() === clean.toLowerCase()) && isYearCompatible && isTypeCompatible) {
              if (!other.posterUrl && url) {
                other.posterUrl = url;
                preloadPosterImage(url);
              }
              if (!other.country && country) other.country = country;
            }
          }
        }
      } catch {}
    });

    const timeoutPromise = new Promise((resolve) => setTimeout(resolve, timeoutMs));
    await Promise.race([Promise.all(promises), timeoutPromise]);

    // Cross-propagate resolved poster & country ONLY across items with matching cleaned titles AND compatible years
    for (const source of items) {
      if (!source.posterUrl && !source.country) continue;
      const cleanSource = cleanTitleForSearch(source.title)?.toLowerCase();
      if (!cleanSource) continue;
      for (const target of items) {
        if (target === source) continue;
        const cleanTarget = cleanTitleForSearch(target.title)?.toLowerCase();
        if (cleanTarget === cleanSource) {
          const isYearCompatible = !source.year || !target.year || Math.abs(source.year - target.year) <= 1;
          const isTypeCompatible =
            !source.contentType ||
            !target.contentType ||
            (source.contentType === 'movie') === (target.contentType === 'movie');
          if (!isYearCompatible || !isTypeCompatible) continue;

          if (!target.posterUrl && source.posterUrl) {
            target.posterUrl = source.posterUrl;
            preloadPosterImage(source.posterUrl);
          }
          if (!target.country && source.country) {
            target.country = source.country;
          }
        }
      }
    }
  }

  async resolvePoster(
    title: string,
    year?: number,
    pageUrl?: string,
    contentType?: string,
    season?: number,
    alternativeTitles?: string[]
  ): Promise<string | null> {
    const cachedPoster = this.getCachedPoster(title, year, pageUrl, alternativeTitles, contentType);
    if (cachedPoster) return cachedPoster;

    const cleanTitle = cleanTitleForSearch(title);
    if (!cleanTitle && !pageUrl) return null;

    const titleKey = `${cleanTitle.toLowerCase()}:${year ?? ''}:${season ?? ''}:${contentType ?? ''}`;

    // Fast memory cache check by title: if any release with same title resolved a poster, return instantly 0ms!
    if (cleanTitle && this.titleCache.has(titleKey)) {
      const cached = this.titleCache.get(titleKey) || [];
      const valid = cached.find((u) => !this.failedUrls.has(u));
      if (valid) return valid;
    }

    // Deduplication key: per-titleKey so releases with the same film share ONE request in parallel!
    const taskKey = cleanTitle ? `title:${titleKey}` : `page:${pageUrl}`;

    if (this.pending.has(taskKey)) {
      const list = await this.pending.get(taskKey)!;
      return list.find((u) => !this.failedUrls.has(u)) ?? null;
    }

    const promise = this.queue
      .add(async () => {
        const candidates: string[] = [];
        let resolvedFromCatalog = false;

        // Helper to add unique valid URLs
        const addCandidate = (url?: string | null, fromCatalog = false) => {
          if (!url) return;
          const norm = normalizePosterUrl(url);
          if (norm && !this.failedUrls.has(norm) && !candidates.includes(norm)) {
            candidates.push(norm);
            if (fromCatalog) resolvedFromCatalog = true;
          }
        };

        // Step 0: Check known curated posters for popular Russian TV / reality shows not on TMDB
        if (cleanTitle) {
          const normKey = normalizeTitle(cleanTitle);
          for (const [k, pList] of Object.entries(KNOWN_TITLE_POSTERS)) {
            if (normalizeTitle(k) === normKey || normKey.includes(normalizeTitle(k))) {
              for (const p of pList) {
                addCandidate(p, true);
              }
              break;
            }
          }
        }

        const isBypass = TVStorage.getSettings().bypassBlocking !== false;

        if (isBypass) {
          // ==========================================
          // BYPASS IS ACTIVE (RUSSIA / BLOCKED NETWORKS)
          // 4-step direct Russian cascade (NO PROXY, NO BLOB, NO TMDB!):
          // 1. TorrentKino (torrentkino.org)
          // 2. Ivi (thumbs.dfs.ivi.ru)
          // 3. Kinopoisk Unofficial (kinopoiskapiunofficial.tech)
          // 4. Film.ru (film.ru/sites/default/files/movies/posters/...)
          // ==========================================

          if (cleanTitle || (alternativeTitles && alternativeTitles.length > 0)) {
            try {
              const ruDirect = await this.resolveRussianDirectPoster(cleanTitle, year, undefined, contentType, alternativeTitles, season);
              if (ruDirect && !this.failedUrls.has(ruDirect)) {
                addCandidate(ruDirect, true);
              }
            } catch {}
          }

          // Fallback to extract directly from tracker release topic (RuTor, NNM, MegaPeer domestic image hosts)
          if (candidates.length === 0 && pageUrl && pageUrl.startsWith('http')) {
            try {
              const pagePosters = await this.extractPostersFromPage(pageUrl, season);
              for (const p of pagePosters) {
                if (!p.includes('tmdb.org')) {
                  addCandidate(p, false);
                }
              }
            } catch {}
          }
        } else {
          // ==========================================
          // BYPASS IS OFF (DIRECT INTERNATIONAL ACCESS)
          // Priority 1: TMDB API direct high-res posters
          // Priority 2: Release page topic posters
          // Priority 3: TorrentKino Catalog
          // ==========================================

          // 1. TMDB API direct
          if (cleanTitle || (alternativeTitles && alternativeTitles.length > 0)) {
            try {
              const tmdbPosters = await this.searchTmdbCandidates(cleanTitle, year, contentType, season, alternativeTitles);
              for (const p of tmdbPosters) {
                addCandidate(p, true);
              }
            } catch {}
          }

          // 2. TorrentKino Catalog (accurate official poster matching with mini-series support)
          if (candidates.length === 0 && (cleanTitle || (alternativeTitles && alternativeTitles.length > 0))) {
            try {
              const catalogPosters = await this.searchCatalogCandidates(cleanTitle, year, contentType, alternativeTitles, season);
              for (const p of catalogPosters) {
                addCandidate(p, true);
              }
            } catch {}
          }

          // 3. Release topic extraction (last-resort fallback if neither TMDB nor catalog found a poster)
          if (candidates.length === 0 && pageUrl && pageUrl.startsWith('http')) {
            try {
              const pagePosters = await this.extractPostersFromPage(pageUrl, season);
              for (const p of pagePosters) {
                addCandidate(p, false);
              }
            } catch {}
          }
        }

        if (pageUrl) {
          this.pageCache.set(pageUrl, candidates);
        }
        // Only cache catalog-verified posters globally by titleKey; page-scraped images stay scoped to pageUrl
        if (cleanTitle && candidates.length > 0 && resolvedFromCatalog) {
          this.titleCache.set(titleKey, candidates);
          const topCandidate = candidates[0];
          const resolvedYear = year || this.posterYearMap.get(topCandidate);
          const resolvedType = contentType || this.posterContentTypeMap.get(topCandidate);
          this.cachePoster(cleanTitle, topCandidate, resolvedYear, alternativeTitles, resolvedType);
        }

        return candidates;
      })
      .finally(() => {
        this.pending.delete(taskKey);
      });

    this.pending.set(taskKey, promise);
    const resultList = await promise;
    return resultList.find((u) => !this.failedUrls.has(u)) ?? null;
  }

  async resolveMovieInfo(
    title: string,
    year?: number,
    pageUrl?: string,
    contentType?: string,
    season?: number,
    alternativeTitles?: string[]
  ): Promise<{ url: string | null; year?: number; country?: string | null; contentType?: 'movie' | 'series' }> {
    const url = await this.resolvePoster(title, year, pageUrl, contentType, season, alternativeTitles);
    if (!url) {
      return { url: null };
    }
    const resolvedYear = year || this.posterYearMap.get(url);
    const resolvedType = this.posterContentTypeMap.get(url);
    const country = this.getCachedCountry(title, resolvedYear, alternativeTitles);
    return { url, year: resolvedYear, country, contentType: resolvedType };
  }

  async resolveAlternativePoster(
    title: string,
    year?: number,
    pageUrl?: string,
    contentType?: string,
    season?: number,
    failedUrl?: string,
    alternativeTitles?: string[]
  ): Promise<string | null> {
    if (failedUrl) {
      this.failedUrls.add(failedUrl);
    }

    // 1. Check page cache for next candidate
    if (pageUrl && this.pageCache.has(pageUrl)) {
      const pagePosters = this.pageCache.get(pageUrl) || [];
      const nextCandidate = pagePosters.find((u) => !this.failedUrls.has(u));
      if (nextCandidate) {
        return nextCandidate;
      }
    }

    const cleanTitle = cleanTitleForSearch(title);
    const titleKey = `${cleanTitle.toLowerCase()}:${year ?? ''}:${season ?? ''}:${contentType ?? ''}`;

    // 2. Check known curated posters
    if (cleanTitle) {
      const normKey = normalizeTitle(cleanTitle);
      for (const [k, pList] of Object.entries(KNOWN_TITLE_POSTERS)) {
        if (normalizeTitle(k) === normKey || normKey.includes(normalizeTitle(k))) {
          const next = pList.find((u) => !this.failedUrls.has(u));
          if (next) return next;
        }
      }
    }

    // 3. Check title cache for next candidate
    if (cleanTitle) {
      const titlePosters = this.titleCache.get(titleKey) || [];
      const nextCandidate = titlePosters.find((u) => !this.failedUrls.has(u));
      if (nextCandidate) {
        return nextCandidate;
      }

      const isBypass = TVStorage.getSettings().bypassBlocking !== false;

      if (isBypass) {
        // Bypass ON (Russia): Only direct Russian sources cascade (TorrentKino -> Ivi -> КП -> Film.ru), NEVER TMDB
        try {
          const directRuPoster = await this.resolveRussianDirectPoster(cleanTitle, year, undefined, contentType, alternativeTitles, season);
          if (directRuPoster && !this.failedUrls.has(directRuPoster)) {
            this.titleCache.set(titleKey, [directRuPoster]);
            return directRuPoster;
          }
        } catch {}
      } else {
        // Bypass OFF: TMDB -> TorrentKino
        try {
          const tmdbPosters = await this.searchTmdbCandidates(cleanTitle, year, contentType, season, alternativeTitles);
          const nextCandidate = tmdbPosters.find((u) => !this.failedUrls.has(u));
          if (nextCandidate) {
            this.titleCache.set(titleKey, tmdbPosters);
            return nextCandidate;
          }
        } catch {}

        try {
          const catalogPosters = await this.searchCatalogCandidates(cleanTitle, year, contentType, alternativeTitles, season);
          const nextCandidate = catalogPosters.find((u) => !this.failedUrls.has(u));
          if (nextCandidate) {
            this.titleCache.set(titleKey, catalogPosters);
            return nextCandidate;
          }
        } catch {}
      }
    }

    return null;
  }

  /**
   * Resolve production country for a media release (checks Kino Mail, TMDB, and internal cache)
   */
  async resolveCountry(
    title: string,
    year?: number,
    contentType?: string,
    alternativeTitles?: string[]
  ): Promise<string | null> {
    if (!title) return null;

    // Collect query candidates: primary title, Russian part before slash, franchise prefix before colon/dash, alternative titles
    const candidates: string[] = [];
    const mainRu = title.split(/\s*\/(?![^()]*\))/)[0].trim();
    if (mainRu) candidates.push(mainRu);
    if (!candidates.includes(title)) candidates.push(title);

    const colonPrefix = mainRu.split(/[:–—\-]/)[0].trim();
    if (colonPrefix && colonPrefix.length >= 3 && !candidates.includes(colonPrefix)) {
      candidates.push(colonPrefix);
    }

    if (alternativeTitles && alternativeTitles.length > 0) {
      for (const alt of alternativeTitles) {
        if (alt && !candidates.includes(alt)) candidates.push(alt);
      }
    }

    // 0. Check cache across all query candidates
    const cachedImmediate = this.getCachedCountry(title, year, alternativeTitles);
    if (cachedImmediate) return cachedImmediate;

    for (const cand of candidates) {
      const clean = cleanTitleForSearch(cand);
      if (!clean) continue;
      const cacheKey = `${clean.toLowerCase()}:${year ?? ''}`;
      if (this.countryCache.has(cacheKey)) {
        return this.countryCache.get(cacheKey) || null;
      }
    }

    const primaryClean = cleanTitleForSearch(candidates[0]);
    const primaryKey = `${primaryClean.toLowerCase()}:${year ?? ''}`;

    const saveAndReturn = (country: string) => {
      this.countryCache.set(primaryKey, country);
      if (!year) {
        this.countryCache.set(`${primaryClean.toLowerCase()}:`, country);
      }
      try {
        localStorage.setItem(`tf_country_${primaryKey}`, country);
        if (!year) {
          localStorage.setItem(`tf_country_${primaryClean.toLowerCase()}:`, country);
        }
      } catch {}
      for (const cand of candidates) {
        const cl = cleanTitleForSearch(cand);
        if (cl) {
          const lk = cl.toLowerCase();
          this.countryCache.set(`${lk}:${year ?? ''}`, country);
          if (!year) {
            this.countryCache.set(`${lk}:`, country);
          }
          try {
            localStorage.setItem(`tf_country_${lk}:${year ?? ''}`, country);
            if (!year) {
              localStorage.setItem(`tf_country_${lk}:`, country);
            }
          } catch {}
        }
      }
      return country;
    };

    // Try TMDB search across candidates (preserving ё/Ё, with fallback without year and search/multi)
    const isTv = contentType === 'series' || contentType === 'reality';
    const endpoint = isTv ? 'search/tv' : 'search/movie';

    for (const cand of candidates) {
      const clean = cleanTitlePreservingYo(cand);
      if (!clean) continue;
      try {
        const yearParam = year ? (isTv ? `&first_air_date_year=${year}` : `&year=${year}`) : '';
        const url = `https://api.themoviedb.org/3/${endpoint}?query=${encodeURIComponent(clean)}${yearParam}&api_key=${TMDB_API_KEY}&language=ru`;
        const resText = await fetchHtmlPage(url);
        const data = JSON.parse(resText);
        let results: any[] = data?.results || [];
        let resolvedType: 'tv' | 'movie' = isTv ? 'tv' : 'movie';

        if (!results.length && yearParam) {
          const broadUrl = `https://api.themoviedb.org/3/${endpoint}?query=${encodeURIComponent(clean)}&api_key=${TMDB_API_KEY}&language=ru`;
          const broadText = await fetchHtmlPage(broadUrl);
          const broadData = JSON.parse(broadText);
          results = broadData?.results || [];
        }

        if (!results.length) {
          const multiUrl = `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(clean)}&api_key=${TMDB_API_KEY}&language=ru`;
          const multiText = await fetchHtmlPage(multiUrl);
          const multiData = JSON.parse(multiText);
          results = (multiData?.results || []).filter(
            (r: any) => r.media_type === 'movie' || r.media_type === 'tv'
          );
          if (results[0]?.media_type === 'tv') resolvedType = 'tv';
          else if (results[0]?.media_type === 'movie') resolvedType = 'movie';
        }

        const match = results[0];
        if (match?.id) {
          let c = formatCountries(match.origin_country || match.production_countries);
          if (!c) {
            // In TMDB, production_countries is only returned on the full detail endpoint (/movie/{id} or /tv/{id})
            try {
              const detailUrl = `https://api.themoviedb.org/3/${resolvedType}/${match.id}?api_key=${TMDB_API_KEY}&language=ru`;
              const detailText = await fetchHtmlPage(detailUrl);
              const detailData = JSON.parse(detailText);
              c = formatCountries(detailData.production_countries) || formatCountries(detailData.origin_country);
            } catch {}
          }
          if (c) {
            return saveAndReturn(c);
          }
        }
      } catch {}
    }

    return null;
  }

  /**
   * Search direct unblocked poster strictly from Russian sources
   * (TorrentKino -> Ivi -> Kinopoisk CDN -> Film.ru)
   */
  async resolveRussianDirectPoster(
    title: string,
    year?: number,
    kpId?: string | number,
    contentType?: string,
    alternativeTitles?: string[],
    season?: number,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (signal?.aborted) return null;
    const clean = cleanTitleForSearch(title);
    if (!clean) return null;
    const typeKey = this.normalizePosterTypeKey(contentType);
    const cacheKey = typeKey ? `${clean.toLowerCase()}:${year ?? ''}:${typeKey}` : `${clean.toLowerCase()}:${year ?? ''}`;

    if (this.ruDirectPosterCache.has(cacheKey)) {
      const cached = this.ruDirectPosterCache.get(cacheKey)!;
      if (!this.failedUrls.has(cached) && this.isPosterTypeCompatible(cached, contentType)) {
        return cached;
      }
    }

    return this.ruDirectQueue.add(async () => {
      if (signal?.aborted) return null;
      // Re-check cache inside serialized task
      if (this.ruDirectPosterCache.has(cacheKey)) {
        const cached = this.ruDirectPosterCache.get(cacheKey)!;
        if (!this.failedUrls.has(cached) && this.isPosterTypeCompatible(cached, contentType)) {
          return cached;
        }
      }

      const source = TVStorage.getRuCatalogSource();

      const tryTorrentKino = async (): Promise<string | null> => {
        try {
          const tkCandidates = await this.searchCatalogCandidates(clean, year, contentType, alternativeTitles, season, signal);
          if (signal?.aborted) return null;
          const tkPoster = tkCandidates.find((u) => u.includes('torrentkino.org') && !this.failedUrls.has(u));
          if (tkPoster) {
            this.cachePoster(clean, tkPoster, year, alternativeTitles, contentType || this.posterContentTypeMap.get(tkPoster));
            return tkPoster;
          }
        } catch {}
        return null;
      };

      const tryFilmRu = async (): Promise<string | null> => {
        try {
          const filmPoster = await this.searchFilmRuPoster(clean, year, alternativeTitles, contentType, signal);
          if (signal?.aborted) return null;
          if (filmPoster && !this.failedUrls.has(filmPoster)) {
            this.cachePoster(clean, filmPoster, year, alternativeTitles, contentType || this.posterContentTypeMap.get(filmPoster));
            return filmPoster;
          }
        } catch {}
        return null;
      };

      if (source === 'filmru') {
        const p = (await tryFilmRu()) || (!signal?.aborted && await tryTorrentKino());
        if (p) return p;
      } else {
        const p = (await tryTorrentKino()) || (!signal?.aborted && await tryFilmRu());
        if (p) return p;
      }

      // None found in selected source -> return null (NEVER fallback to image.tmdb.org!)
      return null;
    });
  }

  cacheRussianDirectPoster(key: string, url: string): void {
    if (!key || !url) return;
    const prev = this.ruDirectPosterCache.get(key);
    this.ruDirectPosterCache.set(key, url);
    const colonIdx = key.indexOf(':');
    const isExplicitlyUnYeared = colonIdx !== -1 && key.slice(colonIdx + 1).trim() === '';
    let changed = prev !== url;
    if (isExplicitlyUnYeared) {
      const keyNoYear = key.slice(0, colonIdx + 1);
      if (!this.ruDirectPosterCache.has(keyNoYear)) {
        this.ruDirectPosterCache.set(keyNoYear, url);
        changed = true;
      }
    }
    if (changed) {
      this.scheduleRuDirectPosterFlush();
    }
  }

  async searchFilmRuPoster(
    cleanTitle: string,
    year?: number,
    alternativeTitles?: string[],
    contentType?: string,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (!cleanTitle && (!alternativeTitles || alternativeTitles.length === 0)) return null;

    const queries: string[] = [];
    if (cleanTitle) queries.push(cleanTitle);
    if (alternativeTitles) {
      for (const alt of alternativeTitles) {
        const c = cleanTitleForSearch(alt);
        if (c && !queries.includes(c)) queries.push(c);
      }
    }

    for (const q of queries) {
      if (signal?.aborted) return null;
      // 1. Try Film.ru autocomplete API
      try {
        const url = `https://www.film.ru/search/autocomplete/${encodeURIComponent(q)}`;
        const resText = await fetchHtmlPage(url, { timeout: 3500, signal });
        if (signal?.aborted) return null;
        const data = JSON.parse(resText);
        const items = [
          ...(Array.isArray(data?.movies?.data) ? data.movies.data : []),
          ...(Array.isArray(data?.maybe?.data) ? data.maybe.data : [])
        ];

        for (const it of items) {
          const itTitle = it?.clean_title || it?.title || '';
          const itOrig = it?.field_text || it?.orig_title || '';

          const matchTarget = (target: string) => {
            if (!target) return false;
            return titlesMatch(target, itTitle, itOrig);
          };

          const isMatch =
            matchTarget(cleanTitle) ||
            matchTarget(q) ||
            (alternativeTitles && alternativeTitles.some(matchTarget));
          if (!isMatch) {
            continue;
          }

          const itYear = parseInt(String(it?.year || '0'), 10);
          if (year && itYear && Math.abs(year - itYear) > 1) {
            continue;
          }

          const isItemSerial = Boolean(
            it?.is_serial ||
            String(it?.movie_type || '').toLowerCase().includes('сериал') ||
            String(it?.href || '').includes('/serials/')
          );
          if ((contentType === 'series' || contentType === 'reality') && !isItemSerial) {
            continue;
          }
          if (contentType === 'movie' && isItemSerial) {
            continue;
          }

          const img = it?.image_url;
          if (img && typeof img === 'string') {
            const full = img.startsWith('http') ? img : `https://www.film.ru${img}`;
            if (itYear) this.posterYearMap.set(full, itYear);
            this.posterContentTypeMap.set(full, isItemSerial ? 'series' : 'movie');
            return full;
          }
        }
      } catch {}

      // 2. Fallback to Film.ru search page HTML regex
      // Only run fallback 2 when year is NOT specified to avoid wrong-year poster mismatches
      if (!year) {
        try {
          const htmlUrl = `https://www.film.ru/search/result?text=${encodeURIComponent(q)}`;
          if (signal?.aborted) return null;
          const html = await fetchHtmlPage(htmlUrl, { skipWorkerFallback: true, timeout: 3500, signal });
          const matches = html.match(/(?:https?:)?\/\/[^\s"'<>]*(?:film\.ru)?\/sites\/default\/files\/[^\s"'<>]*movies\/posters\/[^\s"'<>]+/gi);
          if (matches && matches.length > 0) {
            const found = matches[0];
            return found.startsWith('http') ? found : `https:${found}`;
          }
        } catch {}
      }
    }
    return null;
  }

  /**
   * Search direct unblocked poster strictly on TorrentKino (torrentkino.org)
   */
  async resolveTorrentKinoPoster(
    title: string,
    year?: number,
    mediaType?: 'movie' | 'tv',
    failedUrl?: string
  ): Promise<string | null> {
    const isBypass = TVStorage.getSettings().bypassBlocking !== false;
    if (isBypass) {
      return this.resolveRussianDirectPoster(title, year, undefined, mediaType);
    }

    const cleanTitle = cleanTitleForSearch(title);
    if (!cleanTitle) return null;
    const normKey = normalizeTitle(cleanTitle);

    if (failedUrl) {
      this.failedUrls.add(failedUrl);
      if (normKey && this.torrentKinoPosterCache.get(normKey) === failedUrl) {
        this.torrentKinoPosterCache.delete(normKey);
      }
    }

    if (normKey && this.torrentKinoPosterCache.has(normKey)) {
      const cached = this.torrentKinoPosterCache.get(normKey)!;
      if (!this.failedUrls.has(cached)) {
        return cached;
      }
    }

    try {
      const candidates = await this.searchCatalogCandidates(cleanTitle, year, mediaType);
      const poster = candidates.find((u) => u.includes('torrentkino.org') && !this.failedUrls.has(u));
      if (poster) {
        if (normKey) this.torrentKinoPosterCache.set(normKey, poster);
        return poster;
      }
    } catch {}

    return null;
  }

  async resolveRussianNoveltyPoster(
    title: string,
    year?: number,
    mediaType?: 'movie' | 'tv',
    failedUrl?: string,
    kpId?: string | number
  ): Promise<string | null> {
    return this.resolveRussianDirectPoster(title, year, kpId, mediaType);
  }

  private async searchTmdbCandidates(
    cleanTitle: string,
    year?: number,
    contentType?: string,
    season?: number,
    alternativeTitles?: string[]
  ): Promise<string[]> {
    if (!cleanTitle) return [];
    const posters: string[] = [];
    const isTargetSeries = contentType === 'series' || contentType === 'reality' || (season !== undefined && season > 0);

    const tryAddPoster = (path?: string | null, releaseYear?: number, mediaKind?: 'movie' | 'series') => {
      if (!path) return;
      const full = path.startsWith('http') ? path : `https://image.tmdb.org/t/p/w500${path}`;
      const proxiedPrimary = toWorkerProxiedImageUrl(full);       // Cloudflare Worker (primary)
      const proxiedBackup = toBackupWorkerProxiedImageUrl(full);  // Supabase Edge (backup)
      if (releaseYear) {
        this.posterYearMap.set(full, releaseYear);
        if (proxiedPrimary) this.posterYearMap.set(proxiedPrimary, releaseYear);
        if (proxiedBackup) this.posterYearMap.set(proxiedBackup, releaseYear);
      }
      if (mediaKind) {
        this.posterContentTypeMap.set(full, mediaKind);
        if (proxiedPrimary) this.posterContentTypeMap.set(proxiedPrimary, mediaKind);
        if (proxiedBackup) this.posterContentTypeMap.set(proxiedBackup, mediaKind);
      }
      const isBypass = TVStorage.getSettings().bypassBlocking !== false;

      if (isBypass) {
        // In bypass mode: Cloudflare Worker first, then Supabase Edge, then direct
        if (proxiedPrimary && !this.failedUrls.has(proxiedPrimary) && !posters.includes(proxiedPrimary)) {
          posters.push(proxiedPrimary);
        }
        if (proxiedBackup && proxiedBackup !== proxiedPrimary && !this.failedUrls.has(proxiedBackup) && !posters.includes(proxiedBackup)) {
          posters.push(proxiedBackup);
        }
        if (!this.failedUrls.has(full) && !posters.includes(full)) {
          posters.push(full);
        }
      } else {
        // Direct mode (bypass OFF) - direct image first
        if (!this.failedUrls.has(full) && !posters.includes(full)) {
          posters.push(full);
        }
        if (proxiedPrimary && !this.failedUrls.has(proxiedPrimary) && !posters.includes(proxiedPrimary)) {
          posters.push(proxiedPrimary);
        }
      }
    };

    // Build candidate search queries (stripping prefixes like "Новый ", resolving aliases, splitting colon/dash sub-titles)
    const rawInputs: string[] = [cleanTitle];
    if (alternativeTitles && alternativeTitles.length > 0) {
      for (const alt of alternativeTitles) {
        if (alt && !rawInputs.includes(alt)) rawInputs.push(alt);
      }
    }

    const queries: string[] = [];
    for (const raw of rawInputs) {
      const fullClean = cleanTitleForSearch(raw);
      if (fullClean && !queries.includes(fullClean)) {
        queries.push(fullClean);
      }

      // Split by colon, dash, or dot to extract main title (e.g. "Banded Brothers: The Mongoose Mob" -> "Banded Brothers")
      const subParts = raw.split(/[:\-–—\.]+/).map((p) => cleanTitleForSearch(p)).filter((p) => p.length >= 3);
      for (const sp of subParts) {
        if (!queries.includes(sp)) {
          queries.push(sp);
        }
      }

      const stripped = fullClean.replace(/^(?:новый|новая|новое|new)\s+/iu, '').trim();
      if (stripped && stripped.toLowerCase() !== fullClean.toLowerCase() && !queries.includes(stripped)) {
        queries.push(stripped);
      }
    }
    const addedAliases: string[] = [];
    for (const q of queries) {
      const qLower = q.toLowerCase();
      const aliases = TITLE_SEARCH_ALIASES[qLower];
      if (aliases) {
        for (const al of aliases) {
          if (!queries.includes(al) && !addedAliases.includes(al)) {
            // Prioritize Cyrillic alias for Russian show search
            if (/[а-яё]/i.test(al)) {
              addedAliases.unshift(al);
            } else {
              addedAliases.push(al);
            }
          }
        }
      }
    }
    queries.unshift(...addedAliases);
    const tmdbCacheKey = `${cleanTitle.toLowerCase()}:${year ?? ''}`;

    const searchTv = async (q: string, strictYearMatch = false) => {
      const url = `https://api.themoviedb.org/3/search/tv?query=${encodeURIComponent(q)}&api_key=${TMDB_API_KEY}&language=ru`;
      const resText = await fetchHtmlPage(url);
      const data = JSON.parse(resText) as { results?: any[] };
      const results = data.results || [];

      // Prioritize exact/close premiere year match first, then Russian origin
      results.sort((a, b) => {
        if (year) {
          const aY = parseInt((a.first_air_date || '').slice(0, 4), 10);
          const bY = parseInt((b.first_air_date || '').slice(0, 4), 10);
          const aExact = aY && Math.abs(aY - year) <= 1 ? 1 : 0;
          const bExact = bY && Math.abs(bY - year) <= 1 ? 1 : 0;
          if (aExact !== bExact) return bExact - aExact;
        }
        const aRu = (a.origin_country || []).includes('RU') || a.original_language === 'ru';
        const bRu = (b.origin_country || []).includes('RU') || b.original_language === 'ru';
        return (bRu ? 1 : 0) - (aRu ? 1 : 0);
      });

      for (const show of results) {
        const showTitle = show.name || show.title || '';
        const origTitle = show.original_name || show.original_title || '';
        if (!titlesMatch(cleanTitle, showTitle, origTitle) && !titlesMatch(q, showTitle, origTitle)) continue;

        const sYear = parseInt((show.first_air_date || '').slice(0, 4), 10);
        // For Season 1 or movie-to-miniseries fallback with known year, reject shows from a different year
        if (year && sYear) {
          if ((season === 1 || strictYearMatch) && Math.abs(sYear - year) > 1) {
            continue;
          }
          if (year < sYear - 1) {
            continue;
          }
        } else if (strictYearMatch && year && !sYear) {
          continue;
        }

        const showCountry = formatCountries(show.origin_country);
        if (showCountry && !this.countryCache.has(tmdbCacheKey)) {
          this.countryCache.set(tmdbCacheKey, showCountry);
        }

        if (season && season > 0) {
          try {
            const sUrl = `https://api.themoviedb.org/3/tv/${show.id}/season/${season}?api_key=${TMDB_API_KEY}&language=ru`;
            const sText = await fetchHtmlPage(sUrl);
            const sData = JSON.parse(sText);
            if (sData.poster_path) {
              tryAddPoster(sData.poster_path, sYear || undefined, 'series');
            }
          } catch {}
        }

        tryAddPoster(show.poster_path, sYear || undefined, 'series');
        if (strictYearMatch && posters.length > 0) {
          for (const p of posters) {
            this.miniSeriesPosterUrls.add(p);
          }
        }
        if (posters.length > 0) break;
      }
    };

    const searchMovie = async (q: string) => {
      const yearParam = year ? `&year=${year}` : '';
      const url = `https://api.themoviedb.org/3/search/movie?query=${encodeURIComponent(q)}${yearParam}&api_key=${TMDB_API_KEY}&language=ru`;
      const resText = await fetchHtmlPage(url);
      const data = JSON.parse(resText) as { results?: any[] };
      const results = data.results || [];

      for (const movie of results) {
        const mTitle = movie.title || movie.name || '';
        const origTitle = movie.original_title || movie.original_name || '';
        if (!titlesMatch(cleanTitle, mTitle, origTitle) && !titlesMatch(q, mTitle, origTitle)) continue;

        const mYear = parseInt((movie.release_date || '').slice(0, 4), 10);
        if (year && mYear && Math.abs(mYear - year) > 1) {
          continue;
        }

        const movieCountry = formatCountries(movie.origin_country || movie.production_countries);
        if (movieCountry && !this.countryCache.has(tmdbCacheKey)) {
          this.countryCache.set(tmdbCacheKey, movieCountry);
        }

        tryAddPoster(movie.poster_path, mYear, 'movie');
        if (posters.length > 0) break;
      }

      if (posters.length === 0 && year) {
        const broadUrl = `https://api.themoviedb.org/3/search/movie?query=${encodeURIComponent(q)}&api_key=${TMDB_API_KEY}&language=ru`;
        const bText = await fetchHtmlPage(broadUrl);
        const bData = JSON.parse(bText) as { results?: any[] };
        for (const movie of bData.results || []) {
          const mTitle = movie.title || movie.name || '';
          const origTitle = movie.original_title || movie.original_name || '';
          if (!titlesMatch(cleanTitle, mTitle, origTitle) && !titlesMatch(q, mTitle, origTitle)) continue;

          const mYear = parseInt((movie.release_date || '').slice(0, 4), 10);
          if (year && mYear && Math.abs(mYear - year) > 1) {
            continue;
          }

          tryAddPoster(movie.poster_path, mYear, 'movie');
          if (posters.length > 0) break;
        }
      }
    };

    try {
      for (const q of queries) {
        if (isTargetSeries) {
          await searchTv(q);
        } else {
          await searchMovie(q);
        }
        if (posters.length > 0) break;
      }

      // Fall back to opposite type when type is unknown, OR when a movie with exact year is actually a TV mini-series (e.g. "Одиссей 1997")
      const isTypeExplicit = Boolean(contentType && contentType !== 'all') || Boolean(season && season > 0);
      if (posters.length === 0 && (!isTypeExplicit || (!isTargetSeries && contentType === 'movie' && Boolean(year)))) {
        for (const q of queries) {
          if (isTargetSeries) {
            await searchMovie(q);
          } else {
            await searchTv(q, isTypeExplicit);
          }
          if (posters.length > 0) break;
        }
      }
    } catch {}

    return posters;
  }

  private async extractPostersFromPage(pageUrl: string, season?: number): Promise<string[]> {
    if (pageUrl.includes('torrentkino.org')) {
      const slugMatch = pageUrl.match(/\/films\/([^#?\/]+)/);
      if (slugMatch) {
        return [`https://torrentkino.org/images/posters/${slugMatch[1]}.webp`];
      }
    }

    const encoding =
      pageUrl.includes('nnmclub') || pageUrl.includes('megapeer') || pageUrl.includes('rutracker')
        ? 'win1251'
        : 'utf8';

    const rtAuth = pageUrl.includes('rutracker') ? TVStorage.getRuTrackerAuth() : null;
    const rtHeaders =
      rtAuth?.authorized && rtAuth?.cookie
        ? {
            Cookie: rtAuth.cookie,
            'User-Agent': rtAuth.userAgent || APP_USER_AGENT,
            Referer: 'https://rutracker.org/forum/tracker.php'
          }
        : undefined;

    // RuTor mirror fallback: if pageUrl is rutor.info and fails, try rutor.is, and vice versa
    const candidateUrls: string[] = [pageUrl];
    if (pageUrl.includes('rutor.info')) {
      candidateUrls.push(pageUrl.replace('rutor.info', 'rutor.is'));
    } else if (pageUrl.includes('rutor.is')) {
      candidateUrls.push(pageUrl.replace('rutor.is', 'rutor.info'));
    }

    for (const url of candidateUrls) {
      try {
        const signal = AbortSignal.timeout(6000);
        const html = await fetchHtmlPage(url, { encoding, headers: rtHeaders, signal });
        if (html) {
          const posters = await this.extractPostersFromHtml(html, url, season);
          if (posters.length > 0) {
            return posters;
          }
        }
      } catch {
        // try next candidate mirror
      }
    }

    return [];
  }

  private async extractPostersFromHtml(html: string, pageUrl: string, season?: number): Promise<string[]> {
    if (!html) return [];
    const list: string[] = [];
    const addUrl = (url?: string | null) => {
      if (!url) return;
      if (/(?:radikal\.|vfl\.ru|piccy\.info|pixs\.ru|funkyimg|savepic\.|keep4u)/i.test(url)) return;
      const norm = normalizePosterUrl(url);
      if (norm && norm.startsWith('http')) {
        const isBypass = TVStorage.getSettings().bypassBlocking !== false;
        // In bypass mode, route external images through the gateway cascade: Cloudflare Worker first, then Supabase Edge
        const proxiedPrimary = toWorkerProxiedImageUrl(norm);       // Cloudflare Worker (primary)
        const proxiedBackup = toBackupWorkerProxiedImageUrl(norm);  // Supabase Edge (backup)

        if (isBypass && proxiedPrimary !== norm) {
          if (!this.failedUrls.has(proxiedPrimary) && !list.includes(proxiedPrimary)) {
            list.push(proxiedPrimary);
          }
          if (proxiedBackup && proxiedBackup !== proxiedPrimary && !this.failedUrls.has(proxiedBackup) && !list.includes(proxiedBackup)) {
            list.push(proxiedBackup);
          }
        }
        if (!this.failedUrls.has(norm) && !list.includes(norm)) {
          list.push(norm);
        }
      }
    };

    // 1. IMDb ID lookup via TMDB
    const imdbMatch = html.match(/(?:imdb\.com\/title\/|s\.rutor\.info\/imdb\/pic\/)(tt?\d+)/i);
    if (imdbMatch && imdbMatch[1]) {
      const imdbId = imdbMatch[1].startsWith('tt') ? imdbMatch[1] : `tt${imdbMatch[1]}`;
      try {
        const findUrl = `https://api.themoviedb.org/3/find/${imdbId}?external_source=imdb_id&api_key=${TMDB_API_KEY}&language=ru`;
        const resStr = await fetchHtmlPage(findUrl);
        const data = JSON.parse(resStr);
        const tv = data.tv_results?.[0];
        const mv = data.movie_results?.[0];

        if (tv) {
          if (season && season > 0) {
            try {
              const sUrl = `https://api.themoviedb.org/3/tv/${tv.id}/season/${season}?api_key=${TMDB_API_KEY}&language=ru`;
              const sData = JSON.parse(await fetchHtmlPage(sUrl));
              if (sData.poster_path) addUrl(`https://image.tmdb.org/t/p/w500${sData.poster_path}`);
            } catch {}
          }
          if (tv.poster_path) addUrl(`https://image.tmdb.org/t/p/w500${tv.poster_path}`);
        } else if (mv && mv.poster_path) {
          addUrl(`https://image.tmdb.org/t/p/w500${mv.poster_path}`);
        }
      } catch {}
    }

    // 3. Tracker-specific extractions
    if (pageUrl.includes('megapeer')) {
      const descrMatch = html.match(
        /id\s*=\s*["']descr["']([\s\S]*?)(?:<div class="sp-wrap"|<div class="sp-head"|<hr\/>\s*<u>(?:Файл|Ôàéë)|<\/td>)/i
      );
      const descrContent = descrMatch ? descrMatch[1] : html;

      const imgMatches = safeMatchAll(descrContent, /<img[^>]+src\s*=\s*['"]([^'"]+)['"]/gi);
      for (const m of imgMatches) {
        const src = m[1];
        if (
          !src.includes('logo') &&
          !src.includes('magnet') &&
          !src.includes('seed') &&
          !src.includes('leech') &&
          !src.includes('d_small') &&
          !src.includes('rating') &&
          !src.includes('base64')
        ) {
          addUrl(src);
        }
      }

      const ogMatch = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
      if (ogMatch && ogMatch[1]) addUrl(ogMatch[1]);

      const hostMatches = safeMatchAll(
        descrContent,
        /(https?:\/\/[^"'\s<>]*(?:fastpic|lostpic|imageban|radikal|ibb\.co|postimg|vfl\.ru|picshare|imagevenue|yapx|imgbox)[^"'\s<>]+\.(?:jpg|jpeg|png|webp))/gi
      );
      for (const hm of hostMatches) {
        addUrl(hm[1]);
      }
    } else if (pageUrl.includes('rutracker')) {
      // Extract only from the first post body (never from signatures/banners/page footer)
      const postBodyMatch = html.match(/<div\b[^>]*class=["'][^"']*\bpost_body\b[^"']*["'][^>]*>([\s\S]*?)<div\b[^>]*class=["'][^"']*\bsignature\b/i)
        || html.match(/<div\b[^>]*class=["'][^"']*\bpost_body\b[^"']*["'][^>]*>([\s\S]{0,16000})/i);
      const bodyHtml = postBodyMatch ? postBodyMatch[1] : '';
      if (bodyHtml) {
        const varTags = bodyHtml.match(/<var\b[^>]*class=["'][^"']*postImg[^"']*["'][^>]*>/gi) || [];
        for (const tag of varTags) {
          const titleMatch = tag.match(/title=["']([^"']+)["']/i);
          if (titleMatch && titleMatch[1]) {
            const s = titleMatch[1];
            if (
              !s.includes('rating') &&
              !s.includes('sample') &&
              !s.includes('spacer') &&
              !s.includes('btn_') &&
              !s.includes('icon_') &&
              !s.includes('static.rutracker')
            ) {
              addUrl(s);
            }
          }
        }
        const imgTags = bodyHtml.match(/<img\b[^>]*class=["'][^"']*postImg[^"']*["'][^>]*>/gi) || [];
        for (const tag of imgTags) {
          const srcMatch = tag.match(/src=["']([^"']+)["']/i);
          if (srcMatch && srcMatch[1] && !srcMatch[1].includes('static.rutracker')) {
            addUrl(srcMatch[1]);
          }
        }
      }
    } else if (pageUrl.includes('nnmclub')) {
      const ogMatch = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
      if (ogMatch && ogMatch[1] && !ogMatch[1].includes('spacer')) {
        addUrl(ogMatch[1]);
      }

      const varTags = html.match(/<var\b[^>]*class=["'][^"']*postImg[^"']*["'][^>]*>/gi) || [];
      for (const tag of varTags) {
        const titleMatch = tag.match(/title=["']([^"']+)["']/i);
        if (titleMatch && titleMatch[1]) {
          const s = titleMatch[1];
          if (
            !s.includes('rating') &&
            !s.includes('sample') &&
            !s.includes('spacer') &&
            !s.includes('btn_') &&
            !s.includes('icon_')
          ) {
            addUrl(s);
          }
        }
      }

      const imgTags = html.match(/<img\b[^>]*class=["'][^"']*postImg[^"']*["'][^>]*>/gi) || [];
      for (const tag of imgTags) {
        const srcMatch = tag.match(/src=["']([^"']+)["']/i);
        if (srcMatch && srcMatch[1]) {
          addUrl(srcMatch[1]);
        }
      }
    } else if (pageUrl.includes('rutor')) {
      const ogMatch = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
      if (ogMatch && ogMatch[1] && !ogMatch[1].includes('cdnbunny')) {
        addUrl(ogMatch[1]);
      }

      const detailsMatch = html.match(/<table\s+id=["']details["'][^>]*>([\s\S]*?)<\/table>/i);
      if (detailsMatch) {
        const insideDetails = detailsMatch[1];
        const imgMatches = safeMatchAll(insideDetails, /<img[^>]+src\s*=\s*["']([^"']+)["']/gi);
        for (const m of imgMatches) {
          const s = m[1];
          if (
            !s.includes('cdnbunny') &&
            !s.includes('rating') &&
            !s.includes('logo') &&
            !s.includes('mails.png') &&
            !s.includes('down.png') &&
            !s.includes('imdb/pic') &&
            !s.includes('rutor.info/imdb')
          ) {
            addUrl(s);
          }
        }
      }
    } else if (pageUrl.includes('torrentkino')) {
      const posterMatch = html.match(/<img[^>]+src=['"]([^'"]*\/images\/posters\/[^'"]+)['"]/i);
      if (posterMatch) {
        const src = posterMatch[1];
        addUrl(src.startsWith('http') ? src : `https://torrentkino.org${src}`);
      }
      const slugMatch = pageUrl.match(/\/films\/([^#?\/]+)/);
      if (slugMatch) {
        addUrl(`https://torrentkino.org/images/posters/${slugMatch[1]}.webp`);
      }
    }

    // Universal fallback: any known image host in the html
    if (list.length === 0) {
      const ogMatch = html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i);
      if (ogMatch && ogMatch[1]) addUrl(ogMatch[1]);

      const hostMatch = html.match(
        /(https?:\/\/[^"'\s<>]*(?:fastpic|lostpic|imageban|ibb\.co|postimg|picshare|imagevenue|yapx|imgbox)[^"'\s<>]+\.(?:jpg|jpeg|png|webp))/i
      );
      if (hostMatch) addUrl(hostMatch[1]);
    }

    return list;
  }

  private async searchCatalogCandidates(
    cleanTitle: string,
    year?: number,
    contentType?: string,
    alternativeTitles?: string[],
    season?: number,
    signal?: AbortSignal
  ): Promise<string[]> {
    if (!cleanTitle && (!alternativeTitles || alternativeTitles.length === 0)) return [];

    const isTargetSeries = contentType === 'series' || contentType === 'reality';

    const queries: string[] = [];
    if (cleanTitle) {
      if (year) {
        queries.push(`${cleanTitle} ${year}`);
      }
      queries.push(cleanTitle);
    }
    if (alternativeTitles && alternativeTitles.length > 0) {
      for (const alt of alternativeTitles) {
        const cleanAlt = cleanTitleForSearch(alt);
        if (cleanAlt && !queries.includes(cleanAlt)) {
          queries.push(cleanAlt);
        }
      }
    }

    const rawResults: Array<{
      kinopoiskId?: string | number;
      title?: string;
      originalTitle?: string;
      posterUrl?: string;
      year?: number;
      contentType?: string;
      type?: string;
    }> = [];

    await Promise.all(
      queries.map(async (q) => {
        try {
          if (signal?.aborted) return;
          if (this.catalogQueryCache.has(q)) {
            const cached = this.catalogQueryCache.get(q) || [];
            for (const item of cached) {
              if (item.posterUrl && !rawResults.some((r) => r.posterUrl === item.posterUrl)) {
                rawResults.push(item);
              }
            }
            return;
          }

          const url = `https://torrentkino.org/api/search?q=${encodeURIComponent(q)}`;
          const jsonStr = await fetchHtmlPage(url, { timeout: 4500, signal });
          if (signal?.aborted) return;
          const data = JSON.parse(jsonStr) as { results?: typeof rawResults };
          const items = Array.isArray(data.results) ? data.results : [];
          this.catalogQueryCache.set(q, items);
          for (const item of items) {
            if (item.posterUrl && !rawResults.some((r) => r.posterUrl === item.posterUrl)) {
              rawResults.push(item);
            }
          }
        } catch {
          // Do NOT cache empty result on network error
        }
      })
    );

    if (rawResults.length === 0) return [];

    let matchingTitleItems = rawResults.filter((item) => {
      if (!item.posterUrl || !item.title) return false;
      const candType = (item.contentType || item.type || '').toLowerCase();
      const isCandSeries = candType.includes('series') || candType.includes('show') || candType.includes('сериал');

      // STRICT TYPE ENFORCEMENT: A movie can NEVER match a regular series!
      if (isTargetSeries && !isCandSeries) return false;
      if (!isTargetSeries && isCandSeries && contentType === 'movie') return false;

      // STRICT YEAR MISMATCH PREVENTION: When target has a known year and candidate has a known year,
      // never allow matching across different eras (> 1 year difference)!
      if (year && item.year) {
        if ((!isTargetSeries || season === 1) && Math.abs(item.year - year) > 1) {
          return false;
        }
        if (isTargetSeries && year < item.year - 1) {
          return false;
        }
      }

      return (
        titlesMatch(cleanTitle, item.title, item.originalTitle) ||
        Boolean(alternativeTitles && alternativeTitles.some((alt) => titlesMatch(alt, item.title, item.originalTitle)))
      );
    });

    // Fallback for mini-series (e.g. "Одиссей 1997") that trackers often list as movies without "сериал/сезон"
    let matchedMiniSeriesForMovie = false;
    if (matchingTitleItems.length === 0 && !isTargetSeries && contentType === 'movie' && year) {
      matchingTitleItems = rawResults.filter((item) => {
        if (!item.posterUrl || !item.title || !item.year) return false;
        const candType = (item.contentType || item.type || '').toLowerCase();
        if (!candType.includes('mini')) return false;
        if (Math.abs(item.year - year) > 1) return false;
        return (
          titlesMatch(cleanTitle, item.title, item.originalTitle) ||
          Boolean(alternativeTitles && alternativeTitles.some((alt) => titlesMatch(alt, item.title, item.originalTitle)))
        );
      });
      matchedMiniSeriesForMovie = matchingTitleItems.length > 0;
    }

    if (matchingTitleItems.length === 0) return [];

    const targetHasLatin = /[a-zA-Z]/.test(cleanTitle);

    const scored = matchingTitleItems.map((item) => {
      let score = 50;
      const normTarget = normalizeTitle(cleanTitle);
      const isExactMatch =
        normTarget &&
        (normalizeTitle(item.title || '') === normTarget ||
          (item.originalTitle && normalizeTitle(item.originalTitle) === normTarget));

      if (isExactMatch) {
        score += 80;
      }

      // Domestic vs Foreign title disambiguation:
      if (!targetHasLatin) {
        const candOrigHasLatin = item.originalTitle && /[a-zA-Z]/.test(item.originalTitle);
        if (!candOrigHasLatin || !item.originalTitle || item.originalTitle === item.title) {
          score += 40;
        } else {
          score -= 40;
        }
      }

      if (year) {
        if (item.year === year) {
          score += 100;
        } else if (item.year && Math.abs(item.year - year) <= 1) {
          score += 40;
        } else if (item.year && Math.abs(item.year - year) > 3) {
          score -= 80; // Penalize different era films heavily
        }
      }
      return { item, score };
    });

    scored.sort((a, b) => b.score - a.score);

    const resultPosters: string[] = [];
    for (const s of scored) {
      if (s.score > 0 && s.item.posterUrl) {
        const fullUrl = s.item.posterUrl.startsWith('http')
          ? normalizePosterUrl(s.item.posterUrl)
          : `https://torrentkino.org${s.item.posterUrl}`;
        if (s.item.year) {
          this.posterYearMap.set(fullUrl, s.item.year);
        }
        const candType = (s.item.contentType || s.item.type || '').toLowerCase();
        const isCandSeries = candType.includes('series') || candType.includes('show') || candType.includes('сериал');
        if (candType.includes('mini') || matchedMiniSeriesForMovie) {
          this.miniSeriesPosterUrls.add(fullUrl);
        }
        this.posterContentTypeMap.set(fullUrl, isCandSeries ? 'series' : 'movie');
        if (!resultPosters.includes(fullUrl)) {
          resultPosters.push(fullUrl);
        }
      }
    }

    return resultPosters;
  }

  private buildRatingCandidates(title: string, alternativeTitles?: string[]): string[] {
    const candidates: string[] = [];
    const mainRu = title.split(/\s*\/(?![^()]*\))/)[0].trim();
    if (mainRu) candidates.push(mainRu);
    if (!candidates.includes(title)) candidates.push(title);

    const colonPrefix = mainRu.split(/[:–—\-]/)[0].trim();
    if (colonPrefix && colonPrefix.length >= 3 && !candidates.includes(colonPrefix)) {
      candidates.push(colonPrefix);
    }

    if (alternativeTitles && alternativeTitles.length > 0) {
      for (const alt of alternativeTitles) {
        if (alt && !candidates.includes(alt)) candidates.push(alt);
      }
    }
    return candidates;
  }

  private normalizeRatingTitle(value: string): string {
    return foldCyrillicHomoglyphs(
      (value || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
    )
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private transliterateCyrillicToLatin(value: string): string {
    const map: Record<string, string> = {
      а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
      з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
      п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts',
      ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya'
    };
    return value.replace(/[а-яё]/g, (ch) => map[ch] ?? ch);
  }

  private isCompatibleNormalizedTitle(a: string, b: string): boolean {
    if (!a || !b) return false;
    if (a === b) return true;
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    return shorter.length >= 5 && longer.startsWith(`${shorter} `);
  }

  private isCompatibleRatingTitle(candTitle: string, targetTitle: string): boolean {
    const a = this.normalizeRatingTitle(candTitle);
    const b = this.normalizeRatingTitle(targetTitle);
    if (this.isCompatibleNormalizedTitle(a, b)) return true;
    const hasCyrA = /[а-яё]/i.test(a);
    const hasCyrB = /[а-яё]/i.test(b);
    if (hasCyrA !== hasCyrB) {
      const ta = hasCyrA ? this.transliterateCyrillicToLatin(a) : a;
      const tb = hasCyrB ? this.transliterateCyrillicToLatin(b) : b;
      return this.isCompatibleNormalizedTitle(ta, tb);
    }
    return false;
  }

  private extractTmdbYear(item: any): number | undefined {
    const d = item?.release_date || item?.first_air_date || '';
    const y = parseInt(String(d).slice(0, 4), 10);
    return Number.isFinite(y) && y > 1800 ? y : undefined;
  }

  private async fetchKpXmlRatings(kpId: string, ratings: MediaRatings): Promise<void> {
    if (!kpId) return;
    try {
      const xml = await fetchHtmlPage(`https://rating.kinopoisk.ru/${kpId}.xml`, {
        headers: { Accept: 'application/xml,text/xml,*/*' },
        timeout: 2200
      });
      const kpMatch = xml.match(/<kp_rating[^>]*>([0-9.]+)<\/kp_rating>/);
      const imdbMatch = xml.match(/<imdb_rating[^>]*>([0-9.]+)<\/imdb_rating>/);
      if (kpMatch && parseFloat(kpMatch[1]) > 0 && !ratings.kpRating) {
        ratings.kpRating = parseFloat(kpMatch[1]).toFixed(1);
      }
      if (imdbMatch && parseFloat(imdbMatch[1]) > 0 && !ratings.imdbRating) {
        ratings.imdbRating = parseFloat(imdbMatch[1]).toFixed(1);
      }
    } catch {}
  }

  public async fetchKpSuggestRatings(
    searchTitles: string[],
    year: number | undefined,
    isTv: boolean,
    ratings: MediaRatings
  ): Promise<void> {
    const seen = new Set<string>();
    const cleanQueries: string[] = [];
    for (const t of searchTitles) {
      const clean = cleanTitlePreservingYo(t);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      cleanQueries.push(clean);
    }
    if (!cleanQueries.length) return;

    for (const clean of cleanQueries) {
      try {
        const url = `https://www.kinopoisk.ru/api/suggest/v2/?query=${encodeURIComponent(clean)}&top=10&page=1`;
        const text = await fetchHtmlPage(url, {
          headers: {
            Accept: 'application/json',
            Referer: 'https://www.kinopoisk.ru/',
            'X-Requested-With': 'XMLHttpRequest'
          },
          timeout: 1800
        });
        const data = JSON.parse(text);
        const top = data?.suggest?.top;
        const rawList: any[] = [];
        if (top?.topResult?.global) rawList.push(top.topResult.global);
        if (Array.isArray(top?.movies)) {
          for (const m of top.movies) {
            if (m?.movie) rawList.push(m.movie);
          }
        }
        if (!rawList.length) continue;

        const extractKpYear = (it: any): number | undefined => {
          if (typeof it?.productionYear === 'number' && it.productionYear > 1800) return it.productionYear;
          const start = it?.releaseYears?.[0]?.start;
          return typeof start === 'number' && start > 1800 ? start : undefined;
        };

        const matched = rawList
          .filter((it: any) => {
            if (!it?.id) return false;
            const ru = it?.title?.russian || '';
            const orig = it?.title?.original || '';
            const titleOk =
              this.isCompatibleRatingTitle(ru, clean) ||
              this.isCompatibleRatingTitle(orig, clean);
            if (!titleOk) return false;
            if (year) {
              const kpYear = extractKpYear(it);
              if (kpYear !== undefined) {
                const itemIsTv = isTv || it.__typename === 'TvSeries';
                const yearOk = itemIsTv
                  ? kpYear <= year + 1 && year - kpYear <= 3
                  : Math.abs(kpYear - year) <= 2;
                if (!yearOk) return false;
              }
            }
            return true;
          })
          .sort((a: any, b: any) => {
            const targetNorm = this.normalizeRatingTitle(clean);
            const exactA =
              this.normalizeRatingTitle(a?.title?.russian || '') === targetNorm ||
              this.normalizeRatingTitle(a?.title?.original || '') === targetNorm
                ? 0
                : 1;
            const exactB =
              this.normalizeRatingTitle(b?.title?.russian || '') === targetNorm ||
              this.normalizeRatingTitle(b?.title?.original || '') === targetNorm
                ? 0
                : 1;
            if (exactA !== exactB) return exactA - exactB;

            const typeA = (a.__typename === 'TvSeries') === isTv ? 0 : 1;
            const typeB = (b.__typename === 'TvSeries') === isTv ? 0 : 1;
            if (typeA !== typeB) return typeA - typeB;

            const hasKpA = a?.rating?.kinopoisk?.isActive && typeof a?.rating?.kinopoisk?.value === 'number' && a.rating.kinopoisk.value > 0 ? 0 : 1;
            const hasKpB = b?.rating?.kinopoisk?.isActive && typeof b?.rating?.kinopoisk?.value === 'number' && b.rating.kinopoisk.value > 0 ? 0 : 1;
            if (hasKpA !== hasKpB) return hasKpA - hasKpB;

            if (year) {
              const ya = Math.abs((extractKpYear(a) ?? year) - year);
              const yb = Math.abs((extractKpYear(b) ?? year) - year);
              return ya - yb;
            }
            return 0;
          });

        const best = matched[0];
        if (!best?.id) continue;

        const kpVal = best?.rating?.kinopoisk?.isActive ? best?.rating?.kinopoisk?.value : undefined;
        if (typeof kpVal === 'number' && kpVal > 0 && !ratings.kpRating) {
          ratings.kpRating = kpVal.toFixed(1);
        }
        if (!ratings.kpRating || !ratings.imdbRating) {
          await this.fetchKpXmlRatings(String(best.id), ratings);
        }
        if (ratings.kpRating) break;
      } catch {}
    }
  }

  getCachedRatings(title: string, year?: number, alternativeTitles?: string[]): MediaRatings | null {
    if (!title) return null;
    const candidates = this.buildRatingCandidates(title, alternativeTitles);

    for (const cand of candidates) {
      const clean = cleanTitleForSearch(cand);
      if (!clean) continue;
      const lk = clean.toLowerCase();
      // When year is known, require the year-specific key so remakes/originals never share cached ratings
      const keys = year ? [`${lk}:${year}`] : [`${lk}:`];

      for (const k of keys) {
        if (this.ratingsCache.has(k)) {
          return this.ratingsCache.get(k)!;
        }
        try {
          const raw = localStorage.getItem(`tf_ratings_v8_${k}`);
          if (raw) {
            const parsed: MediaRatings = JSON.parse(raw);
            if (parsed && (parsed.kpRating || parsed.imdbRating || parsed.tmdbRating)) {
              this.ratingsCache.set(k, parsed);
              return parsed;
            }
          }
        } catch {}
      }
    }
    return null;
  }

  async resolveRatings(
    title: string,
    year?: number,
    contentType?: string,
    alternativeTitles?: string[]
  ): Promise<MediaRatings> {
    if (!title) return {};

    const cached = this.getCachedRatings(title, year, alternativeTitles);
    if (cached && (cached.kpRating || cached.imdbRating || cached.tmdbRating)) {
      return cached;
    }

    const candidates = this.buildRatingCandidates(title, alternativeTitles);
    const primaryClean = cleanTitleForSearch(candidates[0] || title);
    const primaryKey = `${primaryClean.toLowerCase()}:${year ?? ''}`;

    if (this.ratingsCache.has(primaryKey)) {
      return this.ratingsCache.get(primaryKey)!;
    }
    if (this.ratingsPending.has(primaryKey)) {
      return this.ratingsPending.get(primaryKey)!;
    }

    const task = (async (): Promise<MediaRatings> => {
      const ratings: MediaRatings = {};
      const isTv = contentType === 'series' || contentType === 'reality';
      const tmdbEndpoint = isTv ? 'search/tv' : 'search/movie';
      let tmdbExtIds: { imdb_id?: string; wikidata_id?: string } | null = null;

      const hasCompatibleTmdbTitle = (r: any, candTitle: string): boolean => {
        const titles = [r.title, r.name, r.original_title, r.original_name]
          .filter((t: any): t is string => typeof t === 'string' && t.trim().length > 0);
        return titles.some((t) => this.isCompatibleRatingTitle(t, candTitle));
      };

      const hasExactTmdbTitle = (r: any, candTitle: string): boolean => {
        const normTarget = this.normalizeRatingTitle(candTitle);
        if (!normTarget) return false;
        const titles = [r.title, r.name, r.original_title, r.original_name]
          .filter((t: any): t is string => typeof t === 'string' && t.trim().length > 0);
        return titles.some((t) => this.normalizeRatingTitle(t) === normTarget);
      };

      const pickBestTmdbMatch = (results: any[], candTitle: string): any => {
        if (!results.length) return null;
        const titleCompatible = results.filter((r: any) => hasCompatibleTmdbTitle(r, candTitle));
        if (!titleCompatible.length) return null;
        if (year) {
          const byYear = titleCompatible
            .filter((r: any) => {
              const ry = this.extractTmdbYear(r);
              if (ry === undefined) return false;
              const itemIsTv = isTv || r.media_type === 'tv' || Boolean(r.first_air_date);
              return itemIsTv ? ry <= year + 1 : Math.abs(ry - year) <= 2;
            })
            .sort((a: any, b: any) => {
              const ea = hasExactTmdbTitle(a, candTitle) ? 0 : 1;
              const eb = hasExactTmdbTitle(b, candTitle) ? 0 : 1;
              if (ea !== eb) return ea - eb;
              const va = typeof a.vote_average === 'number' && a.vote_average > 0 ? 0 : 1;
              const vb = typeof b.vote_average === 'number' && b.vote_average > 0 ? 0 : 1;
              if (va !== vb) return va - vb;
              const ya = Math.abs((this.extractTmdbYear(a) ?? 0) - year);
              const yb = Math.abs((this.extractTmdbYear(b) ?? 0) - year);
              return ya - yb;
            });
          return byYear[0] || null;
        }
        return (
          titleCompatible.find((r: any) => hasExactTmdbTitle(r, candTitle)) ||
          titleCompatible[0] ||
          null
        );
      };

      const tkTask = (async () => {
        try {
          for (const cand of candidates) {
            const clean = cleanTitlePreservingYo(cand);
            if (!clean) continue;
            const q = encodeURIComponent(clean);
            const searchRes = await fetchHtmlPage(`https://torrentkino.org/api/search?q=${q}`, {
              headers: { Accept: 'application/json' },
              timeout: 2200
            });
            const data = JSON.parse(searchRes);
            const results = Array.isArray(data?.results) ? data.results : [];
            if (!results.length) continue;

            let match: any = null;
            if (year) {
              const yearCandidates = results
                .filter((r: any) => {
                  if (!r?.year) return false;
                  const resultIsTv =
                    isTv || r.contentType === 'tv-series' || r.contentType === 'mini-series';
                  const yearOk = resultIsTv ? r.year <= year + 1 : Math.abs(r.year - year) <= 2;
                  if (!yearOk) return false;
                  return (
                    this.isCompatibleRatingTitle(r.title || '', clean) ||
                    this.isCompatibleRatingTitle(r.originalTitle || '', clean)
                  );
                })
                .sort((a: any, b: any) => Math.abs(a.year - year) - Math.abs(b.year - year));
              match = yearCandidates[0] || null;
            } else {
              match =
                results.find(
                  (r: any) =>
                    this.normalizeRatingTitle(r.title || '') === this.normalizeRatingTitle(clean) ||
                    this.normalizeRatingTitle(r.originalTitle || '') === this.normalizeRatingTitle(clean)
                ) ||
                results.find(
                  (r: any) =>
                    this.isCompatibleRatingTitle(r.title || '', clean) ||
                    this.isCompatibleRatingTitle(r.originalTitle || '', clean)
                ) ||
                null;
            }

            if (match?.kinopoiskId) {
              await this.fetchKpXmlRatings(String(match.kinopoiskId), ratings);
              if (ratings.kpRating || ratings.imdbRating) break;
            }
          }
        } catch {}
      })();

      let resolvedTmdbType: 'movie' | 'tv' = isTv ? 'tv' : 'movie';
      const tmdbExtraTitles: string[] = [];

      const tmdbTask = (async () => {
        try {
          for (const cand of candidates) {
            const clean = cleanTitlePreservingYo(cand);
            if (!clean) continue;

            let match: any = null;
            let resolvedType: 'movie' | 'tv' = isTv ? 'tv' : 'movie';

            if (contentType && contentType !== 'all') {
              const yearParam = year ? (isTv ? `&first_air_date_year=${year}` : `&year=${year}`) : '';
              const url = `https://api.themoviedb.org/3/${tmdbEndpoint}?query=${encodeURIComponent(clean)}${yearParam}&api_key=${TMDB_API_KEY}&language=ru`;
              const resText = await fetchHtmlPage(url, { timeout: 2200 });
              const data = JSON.parse(resText);
              let results = Array.isArray(data?.results) ? data.results : [];
              match = pickBestTmdbMatch(results, clean);
              if (!match && yearParam) {
                const broadUrl = `https://api.themoviedb.org/3/${tmdbEndpoint}?query=${encodeURIComponent(clean)}&api_key=${TMDB_API_KEY}&language=ru`;
                const broadText = await fetchHtmlPage(broadUrl, { timeout: 2200 });
                const broadData = JSON.parse(broadText);
                results = Array.isArray(broadData?.results) ? broadData.results : [];
                match = pickBestTmdbMatch(results, clean);
              }
            }

            // Fallback to search/multi if contentType was absent/all OR endpoint returned no match (e.g. TV show tagged as movie)
            if (!match) {
              const multiUrl = `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(clean)}&api_key=${TMDB_API_KEY}&language=ru`;
              const resText = await fetchHtmlPage(multiUrl, { timeout: 2200 });
              const data = JSON.parse(resText);
              const results = (data?.results || []).filter(
                (r: any) => r.media_type === 'movie' || r.media_type === 'tv'
              );
              match = pickBestTmdbMatch(results, clean);
              if (match) {
                resolvedType = match.media_type === 'tv' ? 'tv' : 'movie';
              }
            }

            if (match?.id) {
              resolvedTmdbType = resolvedType;
              for (const t of [match.title, match.name, match.original_title, match.original_name]) {
                if (typeof t === 'string' && t.trim()) {
                  tmdbExtraTitles.push(t.trim());
                }
              }
              if (typeof match.vote_average === 'number' && match.vote_average > 0) {
                ratings.tmdbRating = match.vote_average.toFixed(1);
              }
              try {
                const extUrl = `https://api.themoviedb.org/3/${resolvedType}/${match.id}/external_ids?api_key=${TMDB_API_KEY}`;
                const extText = await fetchHtmlPage(extUrl, { timeout: 1800 });
                tmdbExtIds = JSON.parse(extText);
              } catch {}
              break;
            }
          }
        } catch {}
      })();

      let imdbSuggestId: string | undefined;
      let imdbSuggestType: 'movie' | 'series' = isTv ? 'series' : 'movie';

      const imdbDirectTask = (async () => {
        try {
          for (const cand of candidates) {
            const clean = cleanTitlePreservingYo(cand);
            if (!clean) continue;
            const sugUrl = `https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(clean)}.json`;
            const sugText = await fetchHtmlPage(sugUrl, { timeout: 2400 });
            const sugData = JSON.parse(sugText);
            const list = Array.isArray(sugData?.d) ? sugData.d : [];
            const titleMatches = list.filter((d: any) => {
              if (!d?.id || !String(d.id).startsWith('tt')) return false;
              if (!this.isCompatibleRatingTitle(d.l || '', clean)) return false;
              const isSeriesItem =
                (typeof d.qid === 'string' && /series/i.test(d.qid)) ||
                (typeof d.q === 'string' && /series|mini/i.test(d.q));
              if (contentType && contentType !== 'all') {
                if (!isTv && isSeriesItem) return false;
                if (isTv && !isSeriesItem && (d.q || d.qid)) return false;
              }
              if (year) {
                if (typeof d.y !== 'number') return false;
                const yearOk = isTv || isSeriesItem ? d.y <= year + 1 : Math.abs(d.y - year) <= 2;
                if (!yearOk) return false;
              }
              return true;
            });
            const best =
              titleMatches.find((d: any) => this.normalizeRatingTitle(d.l || '') === this.normalizeRatingTitle(clean)) ||
              titleMatches[0];
            if (best?.id) {
              imdbSuggestId = String(best.id);
              if (typeof best.q === 'string' && /series|tv|mini/i.test(best.q)) {
                imdbSuggestType = 'series';
              }
              break;
            }
          }
        } catch {}
      })();

      const work = (async () => {
        // Phase 1: fast parallel search on TorrentKino (KP + IMDb XML) and TMDB;
        // if TorrentKino lacks KP rating, immediately fire Kinopoisk Suggest v2 without waiting for TMDB/IMDb branches
        const kpSuggestFallbackTask = (async () => {
          await tkTask;
          if (!ratings.kpRating) {
            await this.fetchKpSuggestRatings(candidates, year, isTv, ratings);
          }
        })();
        await Promise.all([tkTask, tmdbTask, kpSuggestFallbackTask]);

        // Phase 2: only hit IMDb suggest / TMDB find when TMDB+TK didn't yield an IMDb ID
        if (!ratings.imdbRating && !tmdbExtIds?.imdb_id) {
          await imdbDirectTask;
        }

        const resolvedImdbId = tmdbExtIds?.imdb_id || imdbSuggestId;
        if (!ratings.tmdbRating && resolvedImdbId) {
          try {
            const findUrl = `https://api.themoviedb.org/3/find/${encodeURIComponent(resolvedImdbId)}?external_source=imdb_id&api_key=${TMDB_API_KEY}&language=ru`;
            const findText = await fetchHtmlPage(findUrl, { timeout: 1800 });
            const findData = JSON.parse(findText);
            const foundList = isTv
              ? [...(findData?.tv_results || []), ...(findData?.movie_results || [])]
              : [...(findData?.movie_results || []), ...(findData?.tv_results || [])];
            const foundMatch = foundList[0];
            if (foundMatch?.id) {
              resolvedTmdbType = foundMatch.first_air_date || foundMatch.name ? 'tv' : 'movie';
              if (typeof foundMatch.vote_average === 'number' && foundMatch.vote_average > 0) {
                ratings.tmdbRating = foundMatch.vote_average.toFixed(1);
              }
              for (const t of [foundMatch.title, foundMatch.name, foundMatch.original_title, foundMatch.original_name]) {
                if (typeof t === 'string' && t.trim()) {
                  tmdbExtraTitles.push(t.trim());
                }
              }
              if (!tmdbExtIds) {
                try {
                  const extUrl = `https://api.themoviedb.org/3/${resolvedTmdbType}/${foundMatch.id}/external_ids?api_key=${TMDB_API_KEY}`;
                  const extText = await fetchHtmlPage(extUrl, { timeout: 1600 });
                  tmdbExtIds = JSON.parse(extText);
                } catch {}
              }
            }
          } catch {}
        }
        const effectiveIsTv = isTv || resolvedTmdbType === 'tv';
        const resolvedImdbType: 'movie' | 'series' = tmdbExtIds
          ? resolvedTmdbType === 'tv'
            ? 'series'
            : 'movie'
          : isTv
            ? 'series'
            : imdbSuggestType;

        // Fallback when TorrentKino lacked the exact year/title: try TMDB canonical titles on KP Suggest + TorrentKino,
        // plus Wikidata P2603 (direct or via IMDb P345) + OMDb (and Cinemeta fallback) for IMDb
        const fallbacks: Promise<void>[] = [];
        if (!ratings.kpRating && tmdbExtraTitles.length > 0) {
          fallbacks.push(
            this.fetchKpSuggestRatings(
              tmdbExtraTitles,
              year,
              effectiveIsTv,
              ratings
            )
          );
        }
        if (!ratings.kpRating && tmdbExtraTitles.length > 0) {
          const seenClean = new Set(candidates.map((c) => cleanTitlePreservingYo(c).toLowerCase()));
          const extraClean = tmdbExtraTitles
            .map((t) => cleanTitlePreservingYo(t))
            .filter((t) => t && !seenClean.has(t.toLowerCase()));
          if (extraClean.length > 0) {
            fallbacks.push(
              (async () => {
                try {
                  for (const clean of extraClean) {
                    const searchRes = await fetchHtmlPage(`https://torrentkino.org/api/search?q=${encodeURIComponent(clean)}`, {
                      headers: { Accept: 'application/json' },
                      timeout: 1800
                    });
                    const data = JSON.parse(searchRes);
                    const results = Array.isArray(data?.results) ? data.results : [];
                    if (!results.length) continue;
                    const match = year
                      ? results
                          .filter((r: any) => {
                            if (!r?.year) return false;
                            const resultIsTv =
                              effectiveIsTv || r.contentType === 'tv-series' || r.contentType === 'mini-series';
                            return resultIsTv ? r.year <= year + 1 : Math.abs(r.year - year) <= 2;
                          })
                          .find(
                            (r: any) =>
                              this.isCompatibleRatingTitle(r.title || '', clean) ||
                              this.isCompatibleRatingTitle(r.originalTitle || '', clean)
                          )
                      : results.find(
                          (r: any) =>
                            this.isCompatibleRatingTitle(r.title || '', clean) ||
                            this.isCompatibleRatingTitle(r.originalTitle || '', clean)
                        );
                    if (match?.kinopoiskId) {
                      await this.fetchKpXmlRatings(String(match.kinopoiskId), ratings);
                      if (ratings.kpRating) break;
                    }
                  }
                } catch {}
              })()
            );
          }
        }
        if (!ratings.kpRating && (tmdbExtIds?.wikidata_id || resolvedImdbId)) {
          fallbacks.push(
            (async () => {
              try {
                let wikidataId = tmdbExtIds?.wikidata_id;
                if (!wikidataId && resolvedImdbId) {
                  const findWdUrl = `https://www.wikidata.org/w/api.php?action=query&list=search&srsearch=haswbstatement:P345=${encodeURIComponent(resolvedImdbId)}&format=json`;
                  const findWdText = await fetchHtmlPage(findWdUrl, {
                    headers: {
                      Accept: 'application/json',
                      'User-Agent': 'TorrFilm/1.0 (AndroidTV)'
                    },
                    timeout: 1800
                  });
                  const findWdData = JSON.parse(findWdText);
                  wikidataId = findWdData?.query?.search?.[0]?.title;
                }
                if (!wikidataId) return;
                const wdUrl = `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(wikidataId)}&property=P2603&format=json`;
                const wdText = await fetchHtmlPage(wdUrl, {
                  headers: {
                    Accept: 'application/json',
                    'User-Agent': 'TorrFilm/1.0 (AndroidTV)'
                  },
                  timeout: 1800
                });
                const wdData = JSON.parse(wdText);
                const kpId = wdData?.claims?.P2603?.[0]?.mainsnak?.datavalue?.value;
                if (kpId) {
                  await this.fetchKpXmlRatings(String(kpId), ratings);
                }
              } catch {}
            })()
          );
        }
        if (!ratings.imdbRating && resolvedImdbId) {
          fallbacks.push(
            (async () => {
              try {
                const omdbText = await fetchHtmlPage(
                  `https://www.omdbapi.com/?i=${encodeURIComponent(resolvedImdbId!)}&apikey=${OMDB_API_KEY}`,
                  { headers: { Accept: 'application/json' }, timeout: 1800 }
                );
                const omdb = JSON.parse(omdbText);
                if (omdb?.imdbRating && omdb.imdbRating !== 'N/A' && !ratings.imdbRating) {
                  ratings.imdbRating = omdb.imdbRating;
                  return;
                }
              } catch {}
              if (!ratings.imdbRating) {
                try {
                  const cmText = await fetchHtmlPage(
                    `https://v3-cinemeta.strem.io/meta/${resolvedImdbType}/${encodeURIComponent(resolvedImdbId!)}.json`,
                    { headers: { Accept: 'application/json' }, timeout: 1800 }
                  );
                  const cmData = JSON.parse(cmText);
                  const cmRating = cmData?.meta?.imdbRating;
                  if (cmRating && cmRating !== 'N/A' && parseFloat(String(cmRating)) > 0 && !ratings.imdbRating) {
                    ratings.imdbRating = parseFloat(String(cmRating)).toFixed(1);
                  }
                } catch {}
              }
            })()
          );
        }
        if (fallbacks.length > 0) {
          await Promise.all(fallbacks);
        }
      })();

      const timeout = new Promise<void>((resolve) => setTimeout(resolve, 4000));
      await Promise.race([work, timeout]);

      this.ratingsCache.set(primaryKey, ratings);
      if (ratings.kpRating || ratings.imdbRating || ratings.tmdbRating) {
        const serialized = JSON.stringify(ratings);
        for (const cand of candidates) {
          const cl = cleanTitleForSearch(cand);
          if (!cl) continue;
          const lk = cl.toLowerCase();
          this.ratingsCache.set(`${lk}:${year ?? ''}`, ratings);
          if (!year) this.ratingsCache.set(`${lk}:`, ratings);
          try {
            localStorage.setItem(`tf_ratings_v8_${lk}:${year ?? ''}`, serialized);
            if (!year) localStorage.setItem(`tf_ratings_v8_${lk}:`, serialized);
          } catch {}
        }
      }
      return ratings;
    })();

    this.ratingsPending.set(primaryKey, task);
    try {
      return await task;
    } finally {
      this.ratingsPending.delete(primaryKey);
    }
  }
}

export const posterService = new PosterService();
setStorageEnricher((items) => posterService.enrichResultsWithKnownPosters(items, false));
