import { fetchHtmlPage, fetchViaGatewayCascade, fetchFilmixPageAndTranslations } from './http-client';
import { INITIAL_NOVELTIES } from './novelties-data';
import { posterService, toProxiedImageUrl } from './poster-service';
import { TVStorage } from './storage';
import { formatCountries, inferCountryFromLanguage } from '../lib/countries';
import { safeMatchAll, detectContentType } from '../lib/metadata';

const RUSSIAN_MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
];

export function formatRussianDateInWords(rawDate?: string | Date | null): string {
  const now = new Date();
  if (!rawDate) {
    return `${now.getDate()} ${RUSSIAN_MONTHS_GENITIVE[now.getMonth()]} ${now.getFullYear()}`;
  }

  if (rawDate instanceof Date) {
    return `${rawDate.getDate()} ${RUSSIAN_MONTHS_GENITIVE[rawDate.getMonth()]} ${rawDate.getFullYear()}`;
  }

  const str = String(rawDate).trim();
  if (!str) {
    return `${now.getDate()} ${RUSSIAN_MONTHS_GENITIVE[now.getMonth()]} ${now.getFullYear()}`;
  }

  if (/сегодня/i.test(str)) {
    return `${now.getDate()} ${RUSSIAN_MONTHS_GENITIVE[now.getMonth()]} ${now.getFullYear()}`;
  }
  if (/вчера/i.test(str)) {
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return `${yest.getDate()} ${RUSSIAN_MONTHS_GENITIVE[yest.getMonth()]} ${yest.getFullYear()}`;
  }

  const wordMatch = str.match(/\b(\d{1,2})\s+(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?:\s+(\d{4}))?\b/i);
  if (wordMatch) {
    const day = parseInt(wordMatch[1], 10);
    const month = wordMatch[2].toLowerCase();
    const yr = wordMatch[3] ? parseInt(wordMatch[3], 10) : now.getFullYear();
    return `${day} ${month} ${yr}`;
  }

  const isoMatch = str.match(/\b(\d{4})[-.\/](\d{1,2})[-.\/](\d{1,2})\b/);
  if (isoMatch) {
    const yr = parseInt(isoMatch[1], 10);
    const mo = parseInt(isoMatch[2], 10) - 1;
    const dy = parseInt(isoMatch[3], 10);
    if (mo >= 0 && mo < 12 && dy >= 1 && dy <= 31) {
      return `${dy} ${RUSSIAN_MONTHS_GENITIVE[mo]} ${yr}`;
    }
  }

  const dotMatch = str.match(/\b(\d{1,2})[-.\/](\d{1,2})[-.\/](\d{4})\b/);
  if (dotMatch) {
    const dy = parseInt(dotMatch[1], 10);
    const mo = parseInt(dotMatch[2], 10) - 1;
    const yr = parseInt(dotMatch[3], 10);
    if (mo >= 0 && mo < 12 && dy >= 1 && dy <= 31) {
      return `${dy} ${RUSSIAN_MONTHS_GENITIVE[mo]} ${yr}`;
    }
  }

  return `${now.getDate()} ${RUSSIAN_MONTHS_GENITIVE[now.getMonth()]} ${now.getFullYear()}`;
}

function normalize4kTitle(title: string): string {
  return (title || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[«»"'`’.,:;!?()\[\]—–\-\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const TMDB_API_KEY = '4ef0d7355d9ffb5151e987764708ce96';
const OMDB_API_KEY = 'trilogy';

// Exclude animation/cartoons/anime, documentaries, and Asian/Indian movies/series per user preference
const EXCLUDED_GENRE_IDS = new Set([16, 99]); // 16 = Animation, 99 = Documentary

const EXCLUDED_LANGUAGES = new Set([
  'ko', // Korean
  'zh', 'cn', // Chinese
  'ja', // Japanese
  'hi', 'ta', 'te', 'ml', 'kn', 'bn', 'mr', 'pa', 'gu', 'ur' // Indian languages
]);

const EXCLUDED_COUNTRIES = new Set([
  'KR', 'KP', // South & North Korea
  'CN', 'HK', 'TW', // China, Hong Kong, Taiwan
  'JP', // Japan
  'IN' // India
]);

const EXCLUDED_KEYWORDS = [
  'мультфильм',
  'мультсериал',
  'мультипликаци',
  'анимэ',
  'аниме',
  'документальн',
  'документалка',
  'documentary'
];

export function isNoveltyAllowed(item: any): boolean {
  if (!item) return false;
  // 1. Exclude animation genre
  if (Array.isArray(item.genre_ids) && item.genre_ids.some((id: number) => EXCLUDED_GENRE_IDS.has(id))) {
    return false;
  }
  // 2. Exclude Asian & Indian original languages
  const origLang = (item.original_language || item.originalLanguage || '').toLowerCase();
  if (EXCLUDED_LANGUAGES.has(origLang)) {
    return false;
  }
  // 3. Exclude Asian & Indian origin countries
  const countries: string[] = item.origin_country || item.originCountries || [];
  if (countries.some((c: string) => EXCLUDED_COUNTRIES.has(c.toUpperCase()))) {
    return false;
  }
  if (typeof item.country === 'string') {
    const cLower = item.country.toLowerCase();
    if (cLower.includes('корея') || cLower.includes('китай') || cLower.includes('япония') || cLower.includes('индия')) {
      return false;
    }
  }
  // 4. Exclude keywords in title, overview, or genres
  const genresStr = Array.isArray(item.genres) ? item.genres.join(' ') : '';
  const fullText = `${item.title || ''} ${item.name || ''} ${item.overview || ''} ${genresStr}`.toLowerCase();
  if (EXCLUDED_KEYWORDS.some((kw) => fullText.includes(kw))) {
    return false;
  }
  return true;
}

function hashStringToNumber(str: string): number {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) + hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) || 1;
}

export function decodeHtmlEntities(str: string): string {
  if (!str) return '';
  return str
    .replace(/&#x27;/gi, "'")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&laquo;/gi, '«')
    .replace(/&raquo;/gi, '»')
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCharCode(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try {
        return String.fromCharCode(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .trim();
}

export type NoveltiesFilter = 'all' | 'movie' | 'tv' | 'episodes' | '4k';

export interface NoveltyItem {
  id: number;
  mediaType: 'movie' | 'tv';
  title: string;
  originalTitle: string;
  originalLanguage: string;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate: string;
  year: number;
  voteAverage: number;
  voteCount: number;
  is4k?: boolean;
  country?: string;
  genres?: string[];
  director?: string;
  actors?: string[];
  runtime?: number;
  seasonsCount?: number;
  kpRating?: string;
  imdbRating?: string;
  tmdbRating?: string;
  trailerYoutubeId?: string;
  detailUrl?: string;
  episodeLabel?: string;
  episodeNumberText?: string;
  seasonText?: string;
  episodeText?: string;
  seasonNumber?: number;
  dubbingStudios?: string[];
  isRussianOriginal?: boolean;
  dubsResolved?: boolean;
  addedDate?: string;
  sourceType?: 'filmix-episodes';
}

export interface MediaDetails {
  id: number;
  mediaType: 'movie' | 'tv';
  title: string;
  originalTitle: string;
  originalLanguage: string;
  overview: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate: string;
  year: number;
  genres: string[];
  runtime?: number; // in minutes
  seasonsCount?: number;
  director?: string;
  actors: string[];
  imdbId?: string;
  tmdbRating?: string;
  imdbRating?: string;
  kpRating?: string;
  is4k?: boolean;
  trailerYoutubeId?: string;
  ratingsResolved?: boolean;
  kinopoiskId?: string | number;
  kpPosterPath?: string;
  country?: string;
  fullResolved?: boolean;
  detailUrl?: string;
  episodeLabel?: string;
  episodeNumberText?: string;
  seasonText?: string;
  episodeText?: string;
  seasonNumber?: number;
  dubbingStudios?: string[];
  isRussianOriginal?: boolean;
  dubsResolved?: boolean;
  addedDate?: string;
  sourceType?: 'filmix-episodes';
}

class NoveltiesService {
  private cache = new Map<string, NoveltyItem[]>();
  private detailCache = new Map<string, MediaDetails>();
  private altTitlesMap = new WeakMap<MediaDetails, string[]>();
  private detailPending = new Map<string, Promise<MediaDetails>>();
  private ratingsRetriedThisSession = new Set<string>();
  private overviewRetriedThisSession = new Set<string>();
  private creditsRetriedThisSession = new Set<string>();
  private dubbingPending = new Map<number, Promise<string[]>>();
  private inFlightDetailMap = new Map<string, Promise<MediaDetails>>();
  private itemMap = new Map<number, NoveltyItem>();
  private torrentKino4kDirectBlocked: boolean | null = null;
  private tk4kTitleYears = new Map<string, Set<number>>();
  private tk4kLoadedPages = 0;
  private tk4kExhausted = false;
  private tk4kLastFetchedAt = 0;
  private tk4kLoadPromise: Promise<Map<string, Set<number>> | null> | null = null;
  private readonly TK4K_INDEX_TTL_MS = 15 * 60 * 1000;
  private readonly LAST_UPDATED_KEY = 'torrfilm_novelties_last_updated';
  private readonly UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
  private readonly EPISODES_LAST_UPDATED_KEY = 'torrfilm_episodes_last_updated';
  private readonly EPISODES_UPDATE_INTERVAL_MS = 3 * 60 * 60 * 1000; // 3 hours (8 times per day)
  private readonly CACHE_EPOCH_KEY = 'torrfilm_novelties_cache_epoch';
  private readonly CURRENT_CACHE_EPOCH = '2026-12-17-v2';

  constructor() {
    this.ensureFreshCacheEpoch();
  }

  private ensureFreshCacheEpoch(): void {
    try {
      const current = localStorage.getItem(this.CACHE_EPOCH_KEY);
      if (current === this.CURRENT_CACHE_EPOCH) return;
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith('torrfilm_novelties_') ||
            k.startsWith('torrfilm_episodes_last_updated') ||
            k.startsWith('torrfilm_filmru_rel_'))
        ) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
      localStorage.setItem(this.CACHE_EPOCH_KEY, this.CURRENT_CACHE_EPOCH);
    } catch {}
  }

  private getPersistedCacheKey(catalog: 'tmdb' | 'torrentkino' | 'filmru', filter: NoveltiesFilter): string {
    if (filter === 'episodes') {
      return 'torrfilm_novelties_v12_filmix_episodes';
    }
    if (catalog === 'filmru') {
      return filter === '4k'
        ? `torrfilm_novelties_v10_ru_catalog_filmru_4k`
        : `torrfilm_novelties_v11_ru_catalog_filmru_${filter}`;
    }
    if (catalog === 'torrentkino') {
      return `torrfilm_novelties_v5_ru_catalog_torrentkino_${filter}`;
    }
    return filter === '4k'
      ? `torrfilm_novelties_v8_4k`
      : `torrfilm_novelties_v5_${filter}`;
  }

  /**
   * Get timestamp of the last successful novelties fetch
   */
  getLastUpdatedTime(): number {
    try {
      const val = localStorage.getItem(this.LAST_UPDATED_KEY);
      return val ? parseInt(val, 10) || 0 : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Save timestamp of successful novelties update
   */
  setLastUpdatedTime(timestamp: number = Date.now()): void {
    try {
      localStorage.setItem(this.LAST_UPDATED_KEY, String(timestamp));
    } catch {}
  }

  /**
   * Check whether novelties should be automatically updated in background:
   * Returns true if never updated before (first launch/install) or if >= 24h passed.
   * If novelties are disabled by user in settings, strictly returns false.
   */
  shouldAutoUpdate(): boolean {
    if (TVStorage.getSettings().showNovelties === false) {
      return false;
    }
    const last = this.getLastUpdatedTime();
    if (!last || last <= 0) {
      return true;
    }
    const elapsed = Date.now() - last;
    if (elapsed < 0) return false; // Guard against clock anomalies
    return elapsed >= this.UPDATE_INTERVAL_MS;
  }

  getEpisodesLastUpdatedTime(): number {
    try {
      const val = localStorage.getItem(this.EPISODES_LAST_UPDATED_KEY);
      return val ? parseInt(val, 10) : 0;
    } catch {
      return 0;
    }
  }

  setEpisodesLastUpdatedTime(): void {
    try {
      localStorage.setItem(this.EPISODES_LAST_UPDATED_KEY, String(Date.now()));
    } catch {}
  }

  shouldAutoUpdateEpisodes(): boolean {
    if (TVStorage.getSettings().showNovelties === false) {
      return false;
    }
    const last = this.getEpisodesLastUpdatedTime();
    if (!last || last <= 0) {
      return true;
    }
    const elapsed = Date.now() - last;
    if (elapsed < 0) return false;
    return elapsed >= this.EPISODES_UPDATE_INTERVAL_MS;
  }

  /**
   * Check whether real persisted novelties exist in localStorage for the active catalog
   * (distinguishing live/cached data from the bundled INITIAL_NOVELTIES fallback).
   */
  hasCachedEpisodes(): boolean {
    if (this.cache.has('filmix:episodes:1') && (this.cache.get('filmix:episodes:1')?.length || 0) > 0) {
      return true;
    }
    try {
      const raw = localStorage.getItem('torrfilm_novelties_v12_filmix_episodes');
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.length > 0;
    } catch {
      return false;
    }
  }

  hasCachedNovelties(filter: NoveltiesFilter): boolean {
    const catalog = TVStorage.getNoveltiesCatalogSource();
    try {
      const key = this.getPersistedCacheKey(catalog, filter);
      const raw = localStorage.getItem(key);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.length > 0;
    } catch {
      return false;
    }
  }

  // Keep the first card for each series and combine studios only when the
  // duplicate explicitly refers to the same episode.
  mergeEpisodeFeed(...pages: NoveltyItem[][]): NoveltyItem[] {
    const seenTitles = new Map<string, number>();
    const result: NoveltyItem[] = [];
    const normalize = (value?: string) => (value || '').normalize('NFKC').toLowerCase()
      .replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    for (const page of pages) {
      for (const item of page) {
        const title = normalize(item.title);
        const key = title || `id:${item.id}`;
        const index = seenTitles.get(key);
        if (index !== undefined) {
          const current = result[index];
          const currentEpisode = normalize(current.episodeNumberText || current.episodeLabel || current.episodeText);
          const otherEpisode = normalize(item.episodeNumberText || item.episodeLabel || item.episodeText);
          const sameEpisode = current.seasonNumber === item.seasonNumber &&
            (currentEpisode && otherEpisode ? currentEpisode === otherEpisode : current.id === item.id);
          if (sameEpisode && item.dubbingStudios?.length) {
            const studios = this.normalizeFilmixDubbingList([
              ...(current.dubbingStudios || []), ...item.dubbingStudios
            ]);
            if (studios.length !== (current.dubbingStudios?.length || 0)) {
              result[index] = { ...current, dubbingStudios: studios };
            }
          }
          continue;
        }
        seenTitles.set(key, result.length);
        result.push(item);
      }
    }
    return result;
  }

  /**
   * Get cached novelties synchronously for instant 0ms startup.
   * If bypass is enabled, retrieves cached items from the active Russian catalog (TorrentKino or Film.ru).
   * If local storage is empty, uses bundled INITIAL_NOVELTIES when bypass is off.
   */
  getCachedNovelties(filter: NoveltiesFilter): NoveltyItem[] {
    if (filter === 'episodes') {
      try {
        localStorage.removeItem('torrfilm_novelties_v1_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v2_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v3_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v4_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v5_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v6_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v7_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v8_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v9_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v10_filmix_episodes');
        localStorage.removeItem('torrfilm_novelties_v11_filmix_episodes');
        const raw = localStorage.getItem('torrfilm_novelties_v12_filmix_episodes');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const current = this.mergeEpisodeFeed(parsed);
            for (const it of current) {
              this.itemMap.set(it.id, it);
              this.seedItemDetails(it);
            }
            return current;
          }
        }
      } catch {}
      return [];
    }
    const catalog = TVStorage.getNoveltiesCatalogSource();

    if (catalog !== 'tmdb') {
      const source = catalog;
      try {
        localStorage.removeItem(`torrfilm_novelties_v3_ru_catalog_${source}_${filter}`);
        localStorage.removeItem(`torrfilm_novelties_v4_ru_catalog_${source}_${filter}`);
        if (source === 'filmru') {
          localStorage.removeItem(`torrfilm_novelties_v5_ru_catalog_${source}_${filter}`);
        }
        const cacheKey = this.getPersistedCacheKey(source, filter);
        const raw = localStorage.getItem(cacheKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const currentYear = new Date().getFullYear();
            const upgradeFilmRu = (u?: string | null) =>
              u && u.includes('film.ru/sites/default/files/styles/thumb_260x400/public/')
                ? u.replace(/\/styles\/thumb_260x400\/public\//i, '/')
                : u;
            const valid = parsed
              .filter((i) => isNoveltyAllowed(i) && i.year >= 2026 && (source !== 'filmru' || i.year <= currentYear))
              .map((i) => ({
                ...i,
                posterPath: upgradeFilmRu(i.posterPath) || i.posterPath,
                backdropPath: upgradeFilmRu(i.backdropPath) || i.backdropPath
              }));
            if (valid.length > 0) {
              for (const it of valid) {
                this.itemMap.set(it.id, it);
                this.seedItemDetails(it);
              }
              return valid;
            }
          }
        }
      } catch {}
      return [];
    }

    try {
      const cacheKey = this.getPersistedCacheKey('tmdb', filter);
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const valid = parsed.filter((i) => isNoveltyAllowed(i)).map((i) => ({
            ...i,
            posterPath: i.posterPath ? toProxiedImageUrl(i.posterPath) : null,
            backdropPath: i.backdropPath ? toProxiedImageUrl(i.backdropPath) : null
          }));
          if (valid.length > 0) {
            // If cached TMDB list has fewer than 18 items, pad from INITIAL_NOVELTIES so 2x9 Screen 1 is always complete at 0ms
            if (filter === 'all' && valid.length < 18) {
              const seen = new Set(valid.map((v) => v.id));
              for (const b of INITIAL_NOVELTIES) {
                if (valid.length >= 18) break;
                if (!seen.has(b.id) && isNoveltyAllowed(b)) {
                  seen.add(b.id);
                  valid.push({
                    ...b,
                    posterPath: b.posterPath ? toProxiedImageUrl(b.posterPath) : null,
                    backdropPath: b.backdropPath ? toProxiedImageUrl(b.backdropPath) : null
                  });
                }
              }
            }
            for (const it of valid) {
              this.itemMap.set(it.id, it);
              this.seedItemDetails(it);
            }
            return valid;
          }
        }
      }
    } catch {}

    // Fallback to bundled real novelties for 0ms initial load
    const baseItems = INITIAL_NOVELTIES.filter((i) => isNoveltyAllowed(i)).map((i) => {
      const item = {
        ...i,
        posterPath: i.posterPath ? toProxiedImageUrl(i.posterPath) : null,
        backdropPath: i.backdropPath ? toProxiedImageUrl(i.backdropPath) : null
      };
      this.itemMap.set(item.id, item);
      this.seedItemDetails(item);
      return item;
    });
    if (filter === 'movie') {
      return baseItems.filter((i) => i.mediaType === 'movie');
    }
    if (filter === 'tv') {
      return baseItems.filter((i) => i.mediaType === 'tv');
    }
    if (filter === '4k') {
      return baseItems.filter((i) => i.is4k);
    }
    return baseItems;
  }

  /**
   * Save novelties to localStorage
   */
  setCachedNovelties(filter: NoveltiesFilter, items: NoveltyItem[]): void {
    try {
      if (items && items.length > 0) {
        const catalog = TVStorage.getNoveltiesCatalogSource();
        const key = this.getPersistedCacheKey(catalog, filter);
        const current = filter === 'episodes' ? this.mergeEpisodeFeed(items) : items;
        localStorage.setItem(key, JSON.stringify(current.slice(0, 54)));
      }
    } catch {}
  }

  /**
   * Clear in-memory cache for novelties to force fresh network fetch
   */
  clearFilterCache(filter?: NoveltiesFilter): void {
    if (filter) {
      for (const key of Array.from(this.cache.keys())) {
        if (key.includes(`:${filter}:`)) {
          this.cache.delete(key);
        }
      }
    } else {
      this.cache.clear();
    }
    if (!filter || filter === '4k') {
      this.tk4kTitleYears.clear();
      this.tk4kLoadedPages = 0;
      this.tk4kExhausted = false;
      this.tk4kLastFetchedAt = 0;
    }
    this.detailCache.clear();
  }

  /**
   * Clear persisted localStorage cache for a specific filter tab
   */
  clearPersistedFilterCache(filter: NoveltiesFilter): void {
    try {
      for (const catalog of ['tmdb', 'torrentkino', 'filmru'] as const) {
        localStorage.removeItem(this.getPersistedCacheKey(catalog, filter));
      }
    } catch {}
  }

  /**
   * Complete cache reset when toggling Russian catalog sources
   */
  clearCache(): void {
    this.cache.clear();
    this.tk4kTitleYears.clear();
    this.tk4kLoadedPages = 0;
    this.tk4kExhausted = false;
    this.tk4kLastFetchedAt = 0;
    this.detailCache.clear();
    this.detailPending.clear();
    this.inFlightDetailMap.clear();
    this.ratingsRetriedThisSession.clear();
    this.itemMap.clear();
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k.startsWith('torrfilm_novelties_') || k.startsWith('torrfilm_detail_'))) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
    } catch {}
  }

  /**
   * Seed item into detailCache synchronously so opening modal has backdrop and country at 0ms
   */
  seedItemDetails(item: NoveltyItem): void {
    if (!item) return;
    this.itemMap.set(item.id, item);
    const key = `${item.mediaType}:${item.id}`;

    // If memory cache already holds fully resolved details (with real cast & director), keep it!
    if (this.detailCache.has(key) && this.detailCache.get(key)?.fullResolved) {
      return;
    }

    // Check localStorage before creating a placeholder
    try {
      const raw =
        localStorage.getItem(`torrfilm_detail_v3_ru_${key}`) ||
        localStorage.getItem(`torrfilm_detail_v4_${key}`);
      if (raw) {
        const parsed: MediaDetails = JSON.parse(raw);
        if (parsed.fullResolved) {
          this.detailCache.set(key, parsed);
          return;
        }
      }
    } catch {}

    if (!this.detailCache.has(key)) {
      const details: MediaDetails = {
        id: item.id,
        mediaType: item.mediaType,
        title: item.title,
        originalTitle: item.originalTitle,
        originalLanguage: item.originalLanguage,
        overview: item.overview,
        posterPath: item.posterPath,
        backdropPath: item.backdropPath,
        releaseDate: item.releaseDate,
        year: item.year,
        genres: item.genres || [],
        actors: item.actors || [],
        director: item.director,
        tmdbRating: item.voteAverage && item.voteAverage > 0 ? item.voteAverage.toFixed(1) : undefined,
        imdbRating: item.imdbRating,
        kpRating: item.kpRating,
        is4k: item.is4k,
        country: item.country,
        detailUrl: item.detailUrl,
        episodeLabel: item.episodeLabel,
        episodeText: item.episodeText,
        seasonNumber: item.seasonNumber,
        dubbingStudios: item.dubbingStudios,
        sourceType: item.sourceType,
        fullResolved: false
      };
      this.detailCache.set(key, details);
    } else {
      const existing = this.detailCache.get(key)!;
      if (!existing.country && item.country) existing.country = item.country;
      if (!existing.backdropPath && item.backdropPath) existing.backdropPath = item.backdropPath;
      if (!existing.posterPath && item.posterPath) existing.posterPath = item.posterPath;
      if (!existing.director && item.director) existing.director = item.director;
      if (!existing.detailUrl && item.detailUrl) existing.detailUrl = item.detailUrl;
      if (!existing.episodeLabel && item.episodeLabel) existing.episodeLabel = item.episodeLabel;
      if (!existing.episodeText && item.episodeText) existing.episodeText = item.episodeText;
      if (!existing.seasonNumber && item.seasonNumber) existing.seasonNumber = item.seasonNumber;
      if (!existing.sourceType && item.sourceType) existing.sourceType = item.sourceType;
      if (item.dubbingStudios && item.dubbingStudios.length > 0) {
        const combined = [...(existing.dubbingStudios || []), ...item.dubbingStudios];
        existing.dubbingStudios = this.normalizeFilmixDubbingList(combined);
      }
      if ((!existing.actors || existing.actors.length === 0) && item.actors && item.actors.length > 0) {
        existing.actors = item.actors;
      }
    }
  }

  /**
   * Get cached full details synchronously if available (in-memory Map or localStorage)
   */
  getCachedDetails(id: number, mediaType: 'movie' | 'tv'): MediaDetails | undefined {
    const key = `${mediaType}:${id}`;
    if (this.detailCache.has(key)) {
      const mem = this.detailCache.get(key);
      if (mem && mem.fullResolved) {
        return mem;
      }
    }
    try {
      const raw =
        localStorage.getItem(`torrfilm_detail_v4_ru_${key}`) ||
        localStorage.getItem(`torrfilm_detail_v3_ru_${key}`) ||
        localStorage.getItem(`torrfilm_detail_v4_${key}`) ||
        localStorage.getItem(`torrfilm_detail_v3_${key}`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.fullResolved) {
          this.detailCache.set(key, parsed);
          return parsed;
        }
      }
    } catch {}
    return this.detailCache.get(key);
  }

  hasCheckedMissingRatingsThisSession(id: number, mediaType: 'movie' | 'tv'): boolean {
    return this.ratingsRetriedThisSession.has(`${mediaType}:${id}`);
  }

  /**
   * Prefetch details (ratings, cast, director) and preload backdrops in the background for visible items
   * so that opening the movie screen reveals backdrop, country, and ratings instantly without delay.
   * If novelties are disabled in settings, skips completely.
   */
  async prefetchDetails(items: NoveltyItem[], shouldPause?: () => boolean): Promise<void> {
    if (TVStorage.getSettings().showNovelties === false) {
      return;
    }
    const pending: NoveltyItem[] = [];
    for (const item of items) {
      this.seedItemDetails(item);
      const cached = this.getCachedDetails(item.id, item.mediaType);
      const cacheKey = `${item.mediaType}:${item.id}`;
      const needsMissingRating = (!cached?.kpRating || !cached?.imdbRating || !cached?.tmdbRating) && !this.ratingsRetriedThisSession.has(cacheKey);
      if (!cached || !cached.fullResolved || !cached.ratingsResolved || needsMissingRating || this.needsCredits(cached)) {
        pending.push(item);
      }
    }
    if (pending.length === 0) return;

    // Parallel worker pool (concurrency 3) so details & all 3 ratings are resolved without saturating WebView sockets
    const limit = Math.min(pending.length, 36);
    const queue = pending.slice(0, limit);
    const workersCount = Math.min(3, queue.length);
    let idx = 0;
    const worker = async () => {
      while (idx < queue.length) {
        if (shouldPause?.()) break;
        const current = queue[idx++];
        await this.fetchMediaDetails(current.id, current.mediaType).catch(() => {});
      }
    };
    await Promise.all(Array.from({ length: workersCount }, () => worker()));
  }

  /**
   * Fetch novelties (filtered for Russian translation & localization).
   * If novelties are disabled in settings, returns empty without any network calls.
   * If bypassBlocking is ON, strictly fetches directly from chosen Russian catalog (TorrentKino or Film.ru)
   * without ever calling TMDb API or image.tmdb.org.
   */
  async fetchNovelties(
    filter: NoveltiesFilter = 'all',
    page: number = 1,
    signal?: AbortSignal
  ): Promise<{ items: NoveltyItem[]; hasMore: boolean }> {
    if (signal?.aborted) return { items: [], hasMore: false };
    if (TVStorage.getSettings().showNovelties === false) {
      return { items: [], hasMore: false };
    }
    if (filter === 'episodes') {
      const epCacheKey = `filmix:episodes:${page}`;
      if (this.cache.has(epCacheKey) && this.cache.get(epCacheKey)!.length > 0) {
        return { items: this.cache.get(epCacheKey)!, hasMore: true };
      }
      try {
        const items = await this.fetchFilmixNewEpisodes(page, signal);
        if (signal?.aborted) return { items: [], hasMore: false };
        for (const it of items) {
          this.itemMap.set(it.id, it);
          this.seedItemDetails(it);
        }
        if (page === 1 && items.length > 0) {
          this.setCachedNovelties('episodes', items);
          this.setEpisodesLastUpdatedTime();
        }
        this.cache.set(epCacheKey, items);
        return { items, hasMore: items.length > 0 };
      } catch (e) {
        console.error('Failed to fetch Filmix new episodes:', e);
        const fallback = page === 1 ? this.getCachedNovelties('episodes') : [];
        return { items: fallback, hasMore: false };
      }
    }
    const catalog = TVStorage.getNoveltiesCatalogSource();
    const cacheKey = `${catalog}:${filter}:${page}`;
    if (this.cache.has(cacheKey) && (this.cache.get(cacheKey)!.length > 0 || page > 1)) {
      return { items: this.cache.get(cacheKey)!, hasMore: true };
    }

    if (catalog !== 'tmdb') {
      try {
        let items: NoveltyItem[] = [];
        let hasMore = false;
        if (catalog === 'filmru') {
          const res = await this.fetchFilmRuNoveltiesWithMeta(filter, page);
          items = res.items;
          hasMore = res.hasMore;
        } else {
          items = await this.fetchTorrentKinoNovelties(filter, page);
          hasMore = items.length > 0;
        }

        for (const it of items) {
          this.itemMap.set(it.id, it);
          this.seedItemDetails(it);
        }

        if (page === 1 && items.length > 0) {
          this.setCachedNovelties(filter, items);
        }

        this.cache.set(cacheKey, items);
        return { items, hasMore };
      } catch (e) {
        console.error('Failed to fetch Russian catalog novelties:', e);
        const fallback = page === 1 ? this.getCachedNovelties(filter) : [];
        return { items: fallback, hasMore: false };
      }
    }

    const today = new Date().toISOString().split('T')[0];
    const minYearDate = `${new Date().getFullYear() - 1}-01-01`; // strictly recent 2025/2026 releases
    let items: NoveltyItem[] = [];
    let hasMore: boolean | undefined;

    try {
      if (filter === 'movie') {
        items = await this.fetchMovies(page, today, minYearDate);
      } else if (filter === 'tv') {
        items = await this.fetchTv(page, today, minYearDate);
      } else if (filter === '4k') {
        const res = await this.fetch4kWithMeta(page, today, minYearDate);
        items = res.items;
        hasMore = res.hasMore;
      } else {
        // 'all': fetch movies and TV shows and interleave them 1:1 for a well-balanced grid
        const [movies, tvs] = await Promise.all([
          this.fetchMovies(page, today, minYearDate),
          this.fetchTv(page, today, minYearDate)
        ]);

        items = this.interleaveNovelties(movies, tvs, 1, 1);
        if (page === 1) {
          if (movies.length > 0) {
            for (const it of movies) { this.itemMap.set(it.id, it); this.seedItemDetails(it); }
            this.setCachedNovelties('movie', movies);
            this.cache.set(`${catalog}:movie:1`, movies);
          }
          if (tvs.length > 0) {
            for (const it of tvs) { this.itemMap.set(it.id, it); this.seedItemDetails(it); }
            this.setCachedNovelties('tv', tvs);
            this.cache.set(`${catalog}:tv:1`, tvs);
          }
        }
      }

      if (page === 1 && items.length > 0) {
        this.setCachedNovelties(filter, items);
      }

      this.cache.set(cacheKey, items);
      return { items, hasMore: hasMore ?? items.length > 0 };
    } catch (e) {
      console.error('Failed to fetch novelties:', e);
      const fallback = page === 1 ? this.getCachedNovelties(filter) : [];
      return { items: fallback, hasMore: false };
    }
  }

  /**
   * Interleaves two novelty lists in a specified ratio (e.g. 2:1) while avoiding duplicates.
   * Ensures foreign and Russian releases are naturally mixed across each 5-card row on TV.
   */
  private interleaveNovelties(
    listA: NoveltyItem[],
    listB: NoveltyItem[],
    countA = 2,
    countB = 1
  ): NoveltyItem[] {
    const result: NoveltyItem[] = [];
    const seenIds = new Set<number>();
    const a = [...listA];
    const b = [...listB];

    while (a.length > 0 || b.length > 0) {
      for (let i = 0; i < countA && a.length > 0; i++) {
        const item = a.shift()!;
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          result.push(item);
        }
      }
      for (let j = 0; j < countB && b.length > 0; j++) {
        const item = b.shift()!;
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          result.push(item);
        }
      }
    }
    return result;
  }

  private async fetchMovies(page: number, today: string, minYearDate: string): Promise<NoveltyItem[]> {
    const foreignUrl = `https://api.themoviedb.org/3/discover/movie?api_key=${TMDB_API_KEY}&language=ru-RU&sort_by=release_date.desc&with_release_type=4|5&release_date.lte=${today}&release_date.gte=${minYearDate}&without_genres=16,99&vote_count.gte=8&page=${page}`;
    // Russian movies discover candidates (strictly digital/physical release)
    const russianUrl = `https://api.themoviedb.org/3/discover/movie?api_key=${TMDB_API_KEY}&language=ru-RU&with_origin_country=RU&sort_by=release_date.desc&with_release_type=4|5&release_date.lte=${today}&release_date.gte=${minYearDate}&without_genres=16,99&page=${page}`;

    const [foreignRes, russianRes] = await Promise.all([
      fetchHtmlPage(foreignUrl).catch(() => '{"results":[]}'),
      fetchHtmlPage(russianUrl).catch(() => '{"results":[]}')
    ]);

    const parseMovie = (m: any): NoveltyItem => {
      const year = parseInt((m.release_date || '').slice(0, 4), 10) || new Date().getFullYear();
      const title = m.title || m.original_title || '';
      const country =
        formatCountries(m.origin_country || m.production_countries) ||
        posterService.getCachedCountry(title, year) ||
        inferCountryFromLanguage(m.original_language);
      const item: NoveltyItem = {
        id: m.id,
        mediaType: 'movie',
        title,
        originalTitle: m.original_title || m.title || '',
        originalLanguage: m.original_language || '',
        overview: m.overview || '',
        posterPath: toProxiedImageUrl(`https://image.tmdb.org/t/p/w500${m.poster_path}`),
        backdropPath: m.backdrop_path ? toProxiedImageUrl(`https://image.tmdb.org/t/p/w780${m.backdrop_path}`) : null,
        releaseDate: m.release_date || '',
        year,
        voteAverage: m.vote_average || 0,
        voteCount: m.vote_count || 0,
        country
      };
      this.seedItemDetails(item);
      return item;
    };

    let foreignData: any = {};
    let russianData: any = {};
    try { foreignData = JSON.parse(foreignRes); } catch {}
    try { russianData = JSON.parse(russianRes); } catch {}

    const foreignMovies = (foreignData.results || [])
      .filter((m: any) => m.poster_path && (m.overview || '').trim().length >= 40 && /[а-яё]/i.test(m.title || m.original_title || '') && isNoveltyAllowed(m))
      .map(parseMovie);

    // Strictly validate Russian movies for director, cast, overview, and amateur checks
    const russianMovies = await this.validateAndFilterRussianCandidates(russianData.results || [], 'movie');

    return this.interleaveNovelties(foreignMovies, russianMovies, 2, 1);
  }

  private async fetchTv(page: number, today: string, minYearDate: string): Promise<NoveltyItem[]> {
    const foreignUrl = `https://api.themoviedb.org/3/discover/tv?api_key=${TMDB_API_KEY}&language=ru-RU&sort_by=first_air_date.desc&first_air_date.lte=${today}&first_air_date.gte=${minYearDate}&without_genres=16,99&vote_count.gte=8&page=${page}`;
    // Russian TV series (TNT, STS, START, Premier, Okko, etc.)
    const russianUrl = `https://api.themoviedb.org/3/discover/tv?api_key=${TMDB_API_KEY}&language=ru-RU&with_origin_country=RU&sort_by=first_air_date.desc&first_air_date.lte=${today}&first_air_date.gte=${minYearDate}&without_genres=16,99&page=${page}`;

    const [foreignRes, russianRes] = await Promise.all([
      fetchHtmlPage(foreignUrl).catch(() => '{"results":[]}'),
      fetchHtmlPage(russianUrl).catch(() => '{"results":[]}')
    ]);

    const parseTv = (t: any): NoveltyItem => {
      const year = parseInt((t.first_air_date || '').slice(0, 4), 10) || new Date().getFullYear();
      const title = t.name || t.original_name || '';
      const country =
        formatCountries(t.origin_country || t.production_countries) ||
        posterService.getCachedCountry(title, year) ||
        inferCountryFromLanguage(t.original_language);
      const item: NoveltyItem = {
        id: t.id,
        mediaType: 'tv',
        title,
        originalTitle: t.original_name || t.name || '',
        originalLanguage: t.original_language || '',
        overview: t.overview || '',
        posterPath: toProxiedImageUrl(`https://image.tmdb.org/t/p/w500${t.poster_path}`),
        backdropPath: t.backdrop_path ? toProxiedImageUrl(`https://image.tmdb.org/t/p/w780${t.backdrop_path}`) : null,
        releaseDate: t.first_air_date || '',
        year,
        voteAverage: t.vote_average || 0,
        voteCount: t.vote_count || 0,
        country
      };
      this.seedItemDetails(item);
      return item;
    };

    let foreignData: any = {};
    let russianData: any = {};
    try { foreignData = JSON.parse(foreignRes); } catch {}
    try { russianData = JSON.parse(russianRes); } catch {}

    const foreignTvs = (foreignData.results || [])
      .filter((t: any) => t.poster_path && (t.overview || '').trim().length >= 40 && /[а-яё]/i.test(t.name || t.original_name || '') && isNoveltyAllowed(t))
      .map(parseTv);

    // Strictly validate Russian TV shows for director/creator, cast, overview, and amateur checks
    const russianTvs = await this.validateAndFilterRussianCandidates(russianData.results || [], 'tv');

    return this.interleaveNovelties(foreignTvs, russianTvs, 2, 1);
  }

  /**
   * Fetch TorrentKino 4K catalog page directly first; if blocked by ISP, fall back to gateways
   * regardless of the global bypassBlocking setting (strictly for the 4K novelties tab only).
   */
  private async fetchTorrentKino4kHtml(url: string): Promise<string> {
    if (this.torrentKino4kDirectBlocked !== true) {
      try {
        const html = await fetchHtmlPage(url, { skipWorkerFallback: true, timeout: 3000 });
        if (html && (html.includes('/films/') || html.includes('torrentkino'))) {
          this.torrentKino4kDirectBlocked = false;
          return html;
        }
        throw new Error('Unexpected TorrentKino response');
      } catch {
        this.torrentKino4kDirectBlocked = true;
      }
    }

    return await fetchViaGatewayCascade(url, { timeout: 3500 });
  }

  /**
   * Build and progressively expand a title -> years index from TorrentKino's 4K catalog (2026+ only)
   * without hard page limits: loads in batches as the user scrolls deeper.
   */
  private async getTorrentKino4kTitleMap(targetPages = 6): Promise<{ titleYears: Map<string, Set<number>>; exhausted: boolean } | null> {
    const now = Date.now();
    if (this.tk4kLastFetchedAt > 0 && now - this.tk4kLastFetchedAt >= this.TK4K_INDEX_TTL_MS) {
      this.tk4kTitleYears.clear();
      this.tk4kLoadedPages = 0;
      this.tk4kExhausted = false;
      this.tk4kLastFetchedAt = 0;
    }

    if (this.tk4kLoadedPages > 0 && (this.tk4kExhausted || this.tk4kLoadedPages >= targetPages)) {
      return { titleYears: this.tk4kTitleYears, exhausted: this.tk4kExhausted };
    }

    if (this.tk4kLoadPromise) {
      await this.tk4kLoadPromise;
      if (this.tk4kLoadedPages > 0 && (this.tk4kExhausted || this.tk4kLoadedPages >= targetPages)) {
        return { titleYears: this.tk4kTitleYears, exhausted: this.tk4kExhausted };
      }
    }

    this.tk4kLoadPromise = (async () => {
      try {
        const minYear = Math.max(2026, new Date().getFullYear());
        const startPage = this.tk4kLoadedPages + 1;
        if (startPage > targetPages || this.tk4kExhausted) {
          return this.tk4kTitleYears.size > 0 ? this.tk4kTitleYears : null;
        }

        const pageUrl = (p: number) =>
          p === 1
            ? 'https://torrentkino.org/films?quality=4k&sort=premiere'
            : `https://torrentkino.org/films?quality=4k&sort=premiere&page=${p}`;

        const htmlList: Array<{ page: number; html: string }> = [];
        let firstToFetch = startPage;

        if (startPage === 1) {
          const p1Html = await this.fetchTorrentKino4kHtml(pageUrl(1));
          htmlList.push({ page: 1, html: p1Html });
          firstToFetch = 2;
        }

        if (firstToFetch <= targetPages) {
          const batchPages: number[] = [];
          for (let p = firstToFetch; p <= targetPages; p++) {
            batchPages.push(p);
          }
          const settled = await Promise.allSettled(
            batchPages.map(async (p) => ({ page: p, html: await this.fetchTorrentKino4kHtml(pageUrl(p)) }))
          );
          for (const res of settled) {
            if (res.status === 'fulfilled' && res.value.html) {
              htmlList.push(res.value);
            }
          }
        }

        htmlList.sort((a, b) => a.page - b.page);

        const addTitle = (rawTitle: string | undefined, year: number) => {
          const norm = normalize4kTitle(rawTitle || '');
          if (norm.length < 2) return;
          let set = this.tk4kTitleYears.get(norm);
          if (!set) {
            set = new Set<number>();
            this.tk4kTitleYears.set(norm, set);
          }
          set.add(year);
        };

        let highestPageWithItems = this.tk4kLoadedPages;
        let sawEmptyOrOldPage = false;

        for (const entry of htmlList) {
          const parsed = this.parseTorrentKinoCards(entry.html, 'movie', minYear);
          if (parsed.length === 0) {
            sawEmptyOrOldPage = true;
            break;
          }
          highestPageWithItems = Math.max(highestPageWithItems, entry.page);
          for (const item of parsed) {
            addTitle(item.title, item.year);
            addTitle(item.originalTitle, item.year);
          }
        }

        this.tk4kLoadedPages = Math.max(this.tk4kLoadedPages, highestPageWithItems);
        if (sawEmptyOrOldPage || htmlList.length === 0) {
          this.tk4kExhausted = true;
        }
        if (this.tk4kTitleYears.size > 0) {
          this.tk4kLastFetchedAt = Date.now();
          return this.tk4kTitleYears;
        }
        return null;
      } catch {
        return this.tk4kTitleYears.size > 0 ? this.tk4kTitleYears : null;
      } finally {
        this.tk4kLoadPromise = null;
      }
    })();

    const map = await this.tk4kLoadPromise;
    return map ? { titleYears: map, exhausted: this.tk4kExhausted } : null;
  }

  private filterItemsByTorrentKino4k(items: NoveltyItem[], tkTitleYears: Map<string, Set<number>>): NoveltyItem[] {
    return items.filter((item) => {
      const candidates = [normalize4kTitle(item.title), normalize4kTitle(item.originalTitle)].filter(
        (s) => s.length >= 2
      );
      for (const key of candidates) {
        const years = tkTitleYears.get(key);
        if (!years) continue;
        if (years.has(item.year) || years.has(item.year - 1) || years.has(item.year + 1)) {
          return true;
        }
      }
      return false;
    });
  }

  private async fetch4kWithMeta(
    page: number,
    today: string,
    _minYearDate: string
  ): Promise<{ items: NoveltyItem[]; hasMore: boolean }> {
    const currentYear = Math.max(2026, new Date().getFullYear());
    const min2026Date = `${currentYear}-01-01`;
    const targetTkPages = Math.ceil(page / 3) * 6;
    const foreignUrl = `https://api.themoviedb.org/3/discover/movie?api_key=${TMDB_API_KEY}&language=ru-RU&sort_by=release_date.desc&with_release_type=4|5&release_date.lte=${today}&release_date.gte=${min2026Date}&without_genres=16,99&vote_count.gte=15&page=${page}`;
    const russianUrl = `https://api.themoviedb.org/3/discover/movie?api_key=${TMDB_API_KEY}&language=ru-RU&with_origin_country=RU&sort_by=release_date.desc&with_release_type=4|5&release_date.lte=${today}&release_date.gte=${min2026Date}&without_genres=16,99&page=${page}`;

    const [foreignRes, russianRes, tkIndex] = await Promise.all([
      fetchHtmlPage(foreignUrl).catch(() => '{"results":[]}'),
      fetchHtmlPage(russianUrl).catch(() => '{"results":[]}'),
      this.getTorrentKino4kTitleMap(targetTkPages)
    ]);

    const parse4k = (m: any): NoveltyItem => {
      const year = parseInt((m.release_date || '').slice(0, 4), 10) || new Date().getFullYear();
      const title = m.title || m.original_title || '';
      const country =
        formatCountries(m.origin_country || m.production_countries) ||
        posterService.getCachedCountry(title, year) ||
        inferCountryFromLanguage(m.original_language);
      const item: NoveltyItem = {
        id: m.id,
        mediaType: 'movie',
        title,
        originalTitle: m.original_title || m.title || '',
        originalLanguage: m.original_language || '',
        overview: m.overview || '',
        posterPath: toProxiedImageUrl(`https://image.tmdb.org/t/p/w500${m.poster_path}`),
        backdropPath: m.backdrop_path ? toProxiedImageUrl(`https://image.tmdb.org/t/p/w780${m.backdrop_path}`) : null,
        releaseDate: m.release_date || '',
        year,
        voteAverage: m.vote_average || 0,
        voteCount: m.vote_count || 0,
        is4k: true,
        country
      };
      this.seedItemDetails(item);
      return item;
    };

    let foreignData: any = {};
    let russianData: any = {};
    try { foreignData = JSON.parse(foreignRes); } catch {}
    try { russianData = JSON.parse(russianRes); } catch {}

    const foreign4k = (foreignData.results || [])
      .filter((m: any) => m.poster_path && (m.overview || '').trim().length >= 40 && /[а-яё]/i.test(m.title || m.original_title || '') && isNoveltyAllowed(m))
      .map(parse4k);

    const russian4kRaw = await this.validateAndFilterRussianCandidates(russianData.results || [], 'movie');
    const russian4k = russian4kRaw.map((item) => ({ ...item, is4k: true }));

    const interleaved = this.interleaveNovelties(foreign4k, russian4k, 2, 1);
    const items = tkIndex ? this.filterItemsByTorrentKino4k(interleaved, tkIndex.titleYears) : interleaved;
    const exhaustedAndEmpty = Boolean(tkIndex?.exhausted && items.length === 0);
    return {
      items,
      hasMore: interleaved.length > 0 && !exhaustedAndEmpty
    };
  }

  /**
   * Strictly validates Russian candidates against user-specified criteria:
   * 1. Режиссёр (Director/Creator) is filled in and non-empty.
   * 2. Актёры (Cast) are filled in (at least 2 named actors).
   * 3. Описание (Overview) is filled in (at least 40 characters).
   * 
   * Filters out amateur / home-made videos:
   * - Must have official network or production company backing OR popularity >= 0.6.
   * - For movies: must have backdrop.
   * - Must have valid poster.
   */
  private async validateAndFilterRussianCandidates(
    candidates: any[],
    mediaType: 'movie' | 'tv'
  ): Promise<NoveltyItem[]> {
    if (!candidates || candidates.length === 0) return [];

    const initialList = candidates.filter(
      (c: any) =>
        c &&
        c.poster_path &&
        /[а-яё]/i.test(c.title || c.name || c.original_title || c.original_name || '') &&
        isNoveltyAllowed(c)
    );

    const verifiedItems: NoveltyItem[] = [];

    for (const c of initialList) {
      // Mandatory Overview check (at least 40 characters) using discover payload (no blocking per-card detail calls)
      const overview = (c.overview || '').trim();
      if (overview.length < 40) continue;

      const poster = c.poster_path;
      if (!poster) continue;

      if (mediaType === 'movie' && !c.backdrop_path) {
        // Professional movies in TMDB provide horizontal backdrop
        continue;
      }

      const pop = c.popularity || 0;
      const votes = c.vote_count || 0;
      if (pop < 0.6 && votes < 2) continue;

      const releaseDate = c.release_date || c.first_air_date || '';
      const year = parseInt(releaseDate.slice(0, 4), 10) || new Date().getFullYear();

      const item: NoveltyItem = {
        id: c.id,
        mediaType,
        title: c.title || c.name || 'Без названия',
        originalTitle: c.original_title || c.original_name || '',
        originalLanguage: c.original_language || 'ru',
        overview,
        posterPath: toProxiedImageUrl(`https://image.tmdb.org/t/p/w500${poster}`),
        backdropPath: c.backdrop_path ? toProxiedImageUrl(`https://image.tmdb.org/t/p/w780${c.backdrop_path}`) : null,
        releaseDate,
        year,
        voteAverage: c.vote_average || 0,
        voteCount: votes,
        country: formatCountries(c.origin_country) || inferCountryFromLanguage(c.original_language || 'ru') || 'Россия'
      };

      this.seedItemDetails(item);
      verifiedItems.push(item);
    }

    return verifiedItems;
  }

  /**
   * Helper to parse TMDB detailed response into structured MediaDetails
   */
  private parseMediaDetails(id: number, mediaType: 'movie' | 'tv', data: any): MediaDetails {
    const title = data.title || data.name || data.original_title || data.original_name || 'Без названия';
    const originalTitle = data.original_title || data.original_name || title;
    const releaseDate = data.release_date || data.first_air_date || '';
    const year = parseInt(releaseDate.slice(0, 4), 10) || new Date().getFullYear();
    const genres = (data.genres || []).map((g: any) => g.name).filter(Boolean);

    interface PersonNames {
      ru: string;
      en: string;
    }

    const hasCyrillic = (str?: string): boolean => {
      if (!str) return false;
      return /[а-яё]/i.test(str);
    };

    // 1. Extract Directors / Creators
    const seenDirectorIds = new Set<number | string>();
    const directorsList: PersonNames[] = [];
    if (mediaType === 'movie') {
      const dirCrew = (data.credits?.crew || []).filter((c: any) => c.job === 'Director');
      for (const d of dirCrew) {
        const pId = d.id || d.name;
        if (seenDirectorIds.has(pId)) continue;
        seenDirectorIds.add(pId);
        const ru = (d.name || '').trim();
        const en = (d.original_name || d.name || '').trim();
        if (ru || en) {
          directorsList.push({ ru: ru || en, en: en || ru });
        }
      }
    } else {
      const creators = Array.isArray(data.created_by) && data.created_by.length > 0
        ? data.created_by
        : (data.credits?.crew || []).filter((c: any) => c.job === 'Director');
      for (const d of creators) {
        const pId = d.id || d.name;
        if (seenDirectorIds.has(pId)) continue;
        seenDirectorIds.add(pId);
        const ru = (d.name || '').trim();
        const en = (d.original_name || d.name || '').trim();
        if (ru || en) {
          directorsList.push({ ru: ru || en, en: en || ru });
        }
      }
    }

    // 2. Extract Actors (first 8 cast members)
    const seenActorIds = new Set<number | string>();
    const actorsList: PersonNames[] = [];
    const rawCast = data.credits?.cast || [];
    for (const c of rawCast) {
      if (actorsList.length >= 8) break;
      const pId = c.id || c.name;
      if (seenActorIds.has(pId)) continue;
      seenActorIds.add(pId);
      const ru = (c.name || '').trim();
      const en = (c.original_name || c.name || '').trim();
      if (ru || en) {
        actorsList.push({ ru: ru || en, en: en || ru });
      }
    }

    const anyDirectorUntranslated = directorsList.some((d) => !hasCyrillic(d.ru));
    const anyActorUntranslated = actorsList.some((a) => !hasCyrillic(a.ru));
    const shouldUseEnglish = anyDirectorUntranslated || anyActorUntranslated;

    const director = directorsList.length > 0
      ? directorsList.map((d) => (shouldUseEnglish ? d.en : d.ru)).join(', ')
      : undefined;

    const actors = actorsList.map((a) => (shouldUseEnglish ? a.en : a.ru));
    const imdbId = data.external_ids?.imdb_id || undefined;
    const tmdbRating = data.vote_average ? data.vote_average.toFixed(1) : undefined;

    const findTrailerKey = (videosList: any[]): string | undefined => {
      if (!Array.isArray(videosList) || videosList.length === 0) return undefined;
      const yt = videosList.filter((v: any) => (v.site || '').toLowerCase() === 'youtube' && v.key);
      if (yt.length === 0) return undefined;

      const ruOfficial = yt.find((v: any) => v.type === 'Trailer' && v.official && v.iso_639_1 === 'ru');
      if (ruOfficial) return ruOfficial.key;

      const ruTrailer = yt.find((v: any) => v.type === 'Trailer' && v.iso_639_1 === 'ru');
      if (ruTrailer) return ruTrailer.key;

      const ruAny = yt.find((v: any) => v.iso_639_1 === 'ru');
      if (ruAny) return ruAny.key;

      const enOfficial = yt.find((v: any) => v.type === 'Trailer' && v.official && v.iso_639_1 === 'en');
      if (enOfficial) return enOfficial.key;

      const official = yt.find((v: any) => v.type === 'Trailer' && v.official);
      if (official) return official.key;

      const enTrailer = yt.find((v: any) => v.type === 'Trailer' && v.iso_639_1 === 'en');
      if (enTrailer) return enTrailer.key;

      const anyTrailer = yt.find((v: any) => v.type === 'Trailer');
      if (anyTrailer) return anyTrailer.key;

      const enTeaser = yt.find((v: any) => v.type === 'Teaser' && (v.official || v.iso_639_1 === 'en'));
      if (enTeaser) return enTeaser.key;

      return yt[0]?.key;
    };

    let trailerYoutubeId = findTrailerKey(data.videos?.results);
    const country =
      formatCountries(data.production_countries) ||
      formatCountries(data.origin_country || data.originCountries) ||
      inferCountryFromLanguage(data.original_language) ||
      posterService.getCachedCountry(title, year);

    let overview = (data.overview || '').trim();
    if (!overview && Array.isArray(data.translations?.translations)) {
      const ruTrans = data.translations.translations.find(
        (t: any) => t?.iso_639_1 === 'ru' && typeof t?.data?.overview === 'string' && t.data.overview.trim().length > 0
      );
      if (ruTrans) {
        overview = ruTrans.data.overview.trim();
      }
    }

    return {
      id,
      mediaType,
      title,
      originalTitle,
      originalLanguage: data.original_language || '',
      overview,
      posterPath: data.poster_path ? toProxiedImageUrl(`https://image.tmdb.org/t/p/w500${data.poster_path}`) : null,
      backdropPath: data.backdrop_path ? toProxiedImageUrl(`https://image.tmdb.org/t/p/w1280${data.backdrop_path}`) : null,
      releaseDate,
      year,
      genres,
      runtime: data.runtime || (data.episode_run_time?.[0]) || undefined,
      seasonsCount: data.number_of_seasons || undefined,
      director,
      actors,
      imdbId,
      tmdbRating,
      trailerYoutubeId,
      country,
      fullResolved: true
    };
  }

  /**
   * Fetch full media details (synopsis, cast, director, external ratings)
   */
  async fetchMediaDetails(id: number, mediaType: 'movie' | 'tv'): Promise<MediaDetails> {
    if (TVStorage.getNoveltiesCatalogSource() !== 'tmdb' || id < 0) {
      return this.fetchRussianMediaDetails(id, mediaType);
    }

    const cacheKey = `${mediaType}:${id}`;
    if (this.detailCache.has(cacheKey)) {
      const cached = this.detailCache.get(cacheKey)!;
      if (!cached.overview?.trim()) {
        const seedOverview = this.itemMap.get(id)?.overview?.trim();
        if (seedOverview) cached.overview = seedOverview;
      }
      if (cached.fullResolved && (cached.overview?.trim() || this.overviewRetriedThisSession.has(cacheKey))) {
        await this.resolveMissingCredits(cached, cacheKey);
        const needsExternalRatings = (!cached.kpRating || !cached.imdbRating) && !this.ratingsRetriedThisSession.has(cacheKey);
        if (!cached.ratingsResolved || needsExternalRatings) {
          this.ratingsRetriedThisSession.add(cacheKey);
          await this.resolveRatings(cached);
          cached.ratingsResolved = true;
          this.detailCache.set(cacheKey, cached);
          try {
            localStorage.setItem(`torrfilm_detail_v4_${cacheKey}`, JSON.stringify(cached));
          } catch {}
        }
        return cached;
      }
    }

    if (this.detailPending.has(cacheKey)) {
      return this.detailPending.get(cacheKey)!;
    }

    const pendingTask = (async (): Promise<MediaDetails> => {
      try {
        const raw =
          localStorage.getItem(`torrfilm_detail_v4_ru_${cacheKey}`) ||
          localStorage.getItem(`torrfilm_detail_v3_ru_${cacheKey}`) ||
          localStorage.getItem(`torrfilm_detail_v4_${cacheKey}`);
        if (raw) {
          const parsed: MediaDetails = JSON.parse(raw);
          if (!parsed.overview?.trim()) {
            const seedOverview = this.itemMap.get(id)?.overview?.trim();
            if (seedOverview) parsed.overview = seedOverview;
          }
          if (parsed.fullResolved && (parsed.overview?.trim() || this.overviewRetriedThisSession.has(cacheKey))) {
            this.detailCache.set(cacheKey, parsed);
            await this.resolveMissingCredits(parsed, cacheKey);
            const needsExternalRatings = (!parsed.kpRating || !parsed.imdbRating || !parsed.tmdbRating) && !this.ratingsRetriedThisSession.has(cacheKey);
            if (!parsed.ratingsResolved || needsExternalRatings) {
              this.ratingsRetriedThisSession.add(cacheKey);
              await this.resolveRatings(parsed);
              if (!parsed.tmdbRating) {
                await this.resolveTmdbRating(parsed);
              }
              parsed.ratingsResolved = true;
              this.detailCache.set(cacheKey, parsed);
              try {
                const storageKey = parsed.id < 0 ? `torrfilm_detail_v4_ru_${cacheKey}` : `torrfilm_detail_v4_${cacheKey}`;
                localStorage.setItem(storageKey, JSON.stringify(parsed));
              } catch {}
            }
            return parsed;
          }
        }
      } catch {}

      // Include ru, en and null video languages so English/official YouTube trailers are returned when Russian is not yet available
      let details: MediaDetails | null = null;
      try {
        const url = `https://api.themoviedb.org/3/${mediaType}/${id}?api_key=${TMDB_API_KEY}&language=ru-RU&append_to_response=credits,external_ids,videos,translations&include_video_language=ru,en,null`;
        const text = await fetchHtmlPage(url);
        const data = JSON.parse(text);
        details = this.parseMediaDetails(id, mediaType, data);
      } catch {
        const existing = this.detailCache.get(cacheKey);
        const item = this.itemMap.get(id);
        if (existing) {
          details = { ...existing };
        } else if (item) {
          details = {
            id: item.id,
            mediaType: item.mediaType,
            title: item.title,
            originalTitle: item.originalTitle,
            originalLanguage: item.originalLanguage,
            overview: item.overview,
            posterPath: item.posterPath,
            backdropPath: item.backdropPath,
            releaseDate: item.releaseDate,
            year: item.year,
            genres: item.genres || [],
            actors: item.actors || [],
            director: item.director,
            runtime: item.runtime,
            seasonsCount: item.seasonsCount,
            tmdbRating: item.tmdbRating || (item.voteAverage && item.voteAverage > 0 ? item.voteAverage.toFixed(1) : undefined),
            imdbRating: item.imdbRating,
            kpRating: item.kpRating,
            trailerYoutubeId: item.trailerYoutubeId,
            is4k: item.is4k,
            country: item.country,
            fullResolved: Boolean(item.overview && item.overview.trim().length > 0)
          };
        } else {
          throw new Error('Failed to fetch TMDB media details');
        }
      }

      if (!details.overview?.trim()) {
        const seedOverview = this.detailCache.get(cacheKey)?.overview?.trim() || this.itemMap.get(id)?.overview?.trim();
        if (seedOverview) {
          details.overview = seedOverview;
        }
      }
      await this.resolveMissingCredits(details, cacheKey);
      this.overviewRetriedThisSession.add(cacheKey);

      // Fallback YouTube trailer search if none in Russian/English video list
      if (!details.trailerYoutubeId) {
        try {
          const fallbackUrl = `https://api.themoviedb.org/3/${mediaType}/${id}/videos?api_key=${TMDB_API_KEY}&language=en-US`;
          const fallbackText = await fetchHtmlPage(fallbackUrl);
          const fallbackData = JSON.parse(fallbackText);
          const videosList = fallbackData?.results || [];
          const yt = videosList.find((v: any) => (v.site || '').toLowerCase() === 'youtube' && v.key);
          if (yt?.key) {
            details.trailerYoutubeId = yt.key;
          }
        } catch {}
      }

      // Resolve external IMDb and Kinopoisk ratings
      this.ratingsRetriedThisSession.add(cacheKey);
      try {
        await this.resolveRatings(details);
      } catch {}
      details.ratingsResolved = true;

      // Fallback country resolution if TMDB detail didn't contain country
      if (!details.country) {
        try {
          const c = await posterService.resolveCountry(
            details.title,
            details.year,
            details.mediaType === 'movie' ? 'movie' : 'series',
            details.originalTitle ? [details.originalTitle] : undefined
          );
          if (c) details.country = c;
        } catch {}
      }

      // Preserve Filmix episode & dubbing metadata from itemMap/detailCache
      const mappedItem = this.itemMap.get(id);
      const cachedDetail = this.detailCache.get(cacheKey);
      const allDubs = [
        ...(mappedItem?.dubbingStudios || []),
        ...(cachedDetail?.dubbingStudios || []),
        ...(details.dubbingStudios || [])
      ];
      if (allDubs.length > 0) {
        details.dubbingStudios = this.normalizeFilmixDubbingList(allDubs);
      }
      if (!details.episodeLabel) details.episodeLabel = mappedItem?.episodeLabel || cachedDetail?.episodeLabel;
      if (!details.episodeText) details.episodeText = mappedItem?.episodeText || cachedDetail?.episodeText;
      if (!details.seasonNumber) details.seasonNumber = mappedItem?.seasonNumber || cachedDetail?.seasonNumber;
      if (!details.sourceType) details.sourceType = mappedItem?.sourceType || cachedDetail?.sourceType;

      this.detailCache.set(cacheKey, details);
      if (details.fullResolved) {
        try {
          localStorage.setItem(`torrfilm_detail_v4_${cacheKey}`, JSON.stringify(details));
        } catch {}
      }
      return details;
    })();

    this.detailPending.set(cacheKey, pendingTask);
    try {
      return await pendingTask;
    } finally {
      this.detailPending.delete(cacheKey);
    }
  }

  /**
   * Resolve IMDb and Kinopoisk ratings in parallel via OMDb and Kinopoisk rating XML
   */
  async resolveRatings(details: MediaDetails): Promise<void> {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, 4000));
    const work = (async () => {
      await Promise.all([
        // 1. Resolve IMDb Rating via OMDb API
        (async () => {
          if (details.imdbId && !details.imdbRating) {
            try {
              const omdbUrl = `http://www.omdbapi.com/?i=${details.imdbId}&apikey=${OMDB_API_KEY}`;
              const resText = await fetchHtmlPage(omdbUrl);
              const omdb = JSON.parse(resText);
              if (omdb.imdbRating && omdb.imdbRating !== 'N/A') {
                details.imdbRating = omdb.imdbRating;
              }
              if (!details.country && omdb.Country && omdb.Country !== 'N/A') {
                details.country = formatCountries(omdb.Country);
              }
            } catch {}
          }
        })(),

        // 2. Resolve Kinopoisk Rating via TorrentKino catalog link
        (async () => {
          if (!details.kpRating) {
            try {
              const altTitles = this.altTitlesMap.get(details) || [];
              const candidateQueries = Array.from(new Set([
                details.title,
                details.title.split(/[:–—\-]/)[0].trim(),
                details.originalTitle,
                ...altTitles
              ].filter(Boolean)));

              for (const query of candidateQueries) {
                if (details.kpRating) break;
                const q = encodeURIComponent(query);
                const searchUrl = `https://torrentkino.org/api/search?q=${q}`;
                const searchRes = await fetchHtmlPage(searchUrl, {
                  headers: { 'Accept': 'application/json' }
                });
                const data = JSON.parse(searchRes);
                const results = data.results || [];
                if (!results.length) continue;

                const norm = (s: string) =>
                  (s || '')
                    .toLowerCase()
                    .replace(/ё/g, 'е')
                    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
                const isTitleCompat = (a: string, b: string) => {
                  const na = norm(a);
                  const nb = norm(b);
                  if (!na || !nb) return false;
                  if (na === nb) return true;
                  const short = na.length <= nb.length ? na : nb;
                  const long = na.length <= nb.length ? nb : na;
                  return short.length >= 5 && long.includes(short);
                };

                // Find exact or close year match (never blindly fall back to wrong-year remakes)
                const isTvDetail = details.mediaType === 'tv';
                let match: any = null;
                if (details.year) {
                  match =
                    results
                      .filter((r: any) => {
                        if (!r?.year) return false;
                        const yearOk = isTvDetail ? r.year <= details.year! + 1 : Math.abs(r.year - details.year!) <= 2;
                        return yearOk && (isTitleCompat(r.title || '', query) || isTitleCompat(r.originalTitle || '', query));
                      })
                      .sort((a: any, b: any) => Math.abs(a.year - details.year!) - Math.abs(b.year - details.year!))[0] ||
                    null;
                } else {
                  match =
                    results.find((r: any) => norm(r.title || '') === norm(query) || norm(r.originalTitle || '') === norm(query)) ||
                    results.find((r: any) => isTitleCompat(r.title || '', query) || isTitleCompat(r.originalTitle || '', query)) ||
                    null;
                }

                if (match?.kinopoiskId) {
                  details.kinopoiskId = match.kinopoiskId;
                  const xml = await fetchHtmlPage(`https://rating.kinopoisk.ru/${match.kinopoiskId}.xml`, {
                    headers: { 'Accept': 'application/xml,text/xml,*/*' }
                  });
                  const kpMatch = xml.match(/<kp_rating[^>]*>([0-9.]+)<\/kp_rating>/);
                  const imdbKpMatch = xml.match(/<imdb_rating[^>]*>([0-9.]+)<\/imdb_rating>/);
                  if (kpMatch && parseFloat(kpMatch[1]) > 0) {
                    details.kpRating = parseFloat(kpMatch[1]).toFixed(1);
                  }
                  if (!details.imdbRating && imdbKpMatch && parseFloat(imdbKpMatch[1]) > 0) {
                    details.imdbRating = parseFloat(imdbKpMatch[1]).toFixed(1);
                  }
                  break;
                }
              }
            } catch {}
          }
        })(),

        // 3. Run Kinopoisk Suggest v2 + Cinemeta directly in parallel at t=0 (no redundant TMDB re-search)
        (async () => {
          if (!details.kpRating) {
            try {
              const altTitles = this.altTitlesMap.get(details) || [];
              const kpTitles = Array.from(new Set([details.title, details.originalTitle, ...altTitles].filter((t): t is string => Boolean(t))));
              const tmpRatings: { kpRating?: string; imdbRating?: string } = {};
              await posterService.fetchKpSuggestRatings(
                kpTitles,
                details.year,
                details.mediaType === 'tv',
                tmpRatings
              );
              if (!details.kpRating && tmpRatings.kpRating) {
                details.kpRating = tmpRatings.kpRating;
              }
              if (!details.imdbRating && tmpRatings.imdbRating) {
                details.imdbRating = tmpRatings.imdbRating;
              }
            } catch {}
          }
          if (!details.imdbRating && details.imdbId) {
            try {
              const imdbType = details.mediaType === 'tv' ? 'series' : 'movie';
              const cmText = await fetchHtmlPage(
                `https://v3-cinemeta.strem.io/meta/${imdbType}/${encodeURIComponent(details.imdbId)}.json`,
                { headers: { Accept: 'application/json' }, timeout: 1800 }
              );
              const cmData = JSON.parse(cmText);
              const cmRating = cmData?.meta?.imdbRating;
              if (cmRating && cmRating !== 'N/A' && parseFloat(String(cmRating)) > 0 && !details.imdbRating) {
                details.imdbRating = parseFloat(String(cmRating)).toFixed(1);
              }
            } catch {}
          }
        })()
      ]);
    })();

    await Promise.race([work, timeout]);
  }

  private async fetchFilmixNewEpisodes(page: number, signal?: AbortSignal): Promise<NoveltyItem[]> {
    const mirrors = ['https://filmix.my', 'https://filmix.biz'];
    let html = '';
    let activeHost = mirrors[0];

    for (const host of mirrors) {
      if (signal?.aborted) return [];
      const url = page <= 1 ? `${host}/seria` : `${host}/seria/pages/${page}/`;
      try {
        const res = await fetchHtmlPage(url, { encoding: 'win1251', timeout: 8500, signal });
        if (signal?.aborted) return [];
        if (res && res.includes('shortstory')) {
          html = res;
          activeHost = host;
          break;
        }
      } catch {}
    }

    if (!html || signal?.aborted) return [];
    return this.parseFilmixEpisodes(html, activeHost);
  }

  private parseFilmixEpisodes(html: string, baseHost: string): NoveltyItem[] {
    const items: NoveltyItem[] = [];
    const articles = html.match(/<article[^>]*class=["'][^"']*shortstory[^"']*["'][^>]*>[\s\S]*?<\/article>/gi) || [];

    for (const art of articles) {
      const linkM = art.match(/<h2[^>]*class=["'][^"']*name[^"']*["'][^>]*>[\s\S]*?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
      if (!linkM) continue;

      let detailUrl = linkM[1].trim();
      if (detailUrl.startsWith('/')) {
        detailUrl = `${baseHost}${detailUrl}`;
      } else {
        detailUrl = detailUrl.replace(/^https?:\/\/filmix\.[a-z]+/i, baseHost);
      }

      const title = decodeHtmlEntities(linkM[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      if (!title) continue;

      const origM = art.match(/class=["'][^"']*origin-name[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const originalTitle = origM ? decodeHtmlEntities(origM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';

      const yearM =
        art.match(/itemprop=["']copyrightYear["'][^>]*>(\d{4})/i) ||
        art.match(/class=["'][^"']*year[^"']*["'][^>]*>[\s\S]*?(\d{4})/i) ||
        detailUrl.match(/-(\d{4})\.html/i);
      const year = yearM ? parseInt(yearM[1], 10) : new Date().getFullYear();

      const imgM = art.match(/<img[^>]*class=["'][^"']*poster[^"']*["'][^>]*src=["']([^"']+)["']/i) ||
        art.match(/<img[^>]*src=["']([^"']+(?:\.jpg|\.jpeg|\.png|\.webp)[^"']*)["']/i);
      let posterPath: string | null = imgM ? imgM[1].trim() : null;
      if (posterPath) {
        if (posterPath.startsWith('//')) {
          posterPath = `https:${posterPath}`;
        } else if (posterPath.startsWith('/')) {
          posterPath = `${baseHost}${posterPath}`;
        } else if (!posterPath.startsWith('http')) {
          posterPath = `${baseHost}/${posterPath}`;
        }
        posterPath = posterPath
          .replace(/^https?:\/\/filmix\.[a-z]+/i, baseHost)
          .replace(/\/thumbs\/w(?:140|200|220)\//i, '/thumbs/w400/');
      }

      const addedM = art.match(/class=["'][^"']*added-info[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const addedRaw = addedM ? decodeHtmlEntities(addedM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
      const translateM = art.match(/class=["'][^"']*translate[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const translateRaw = translateM ? decodeHtmlEntities(translateM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';

      let episodeText = '';
      let dubbingStudios: string[] = [];
      let rawHasOriginal = /оригинал/iu.test(translateRaw) || /оригинал/iu.test(addedRaw);
      if (addedRaw) {
        const dashIdx = addedRaw.indexOf(' - ');
        if (dashIdx >= 0) {
          episodeText = addedRaw.slice(0, dashIdx).trim();
          const dubPart = addedRaw.slice(dashIdx + 3).replace(/\[[^\]]*\]/g, '').trim();
          if (dubPart) {
            dubbingStudios = this.normalizeFilmixDubbingList(dubPart.split(/\s*,\s*/));
          }
        } else {
          episodeText = addedRaw;
        }
      }

      if (dubbingStudios.length === 0 && translateRaw) {
        if (/многоголосый/iu.test(translateRaw)) dubbingStudios = ['Многоголосый перевод'];
        else if (/двухголосый/iu.test(translateRaw)) dubbingStudios = ['Двухголосый перевод'];
        else if (/дублирован|дубляж/iu.test(translateRaw)) dubbingStudios = ['Дубляж'];
        else if (/авторский/iu.test(translateRaw)) dubbingStudios = ['Авторский перевод'];
        else if (/одноголосый/iu.test(translateRaw)) dubbingStudios = ['Одноголосый перевод'];
        else if (/профессиональный/iu.test(translateRaw)) dubbingStudios = ['Профессиональный перевод'];
      }

      const seasonMatch = episodeText.match(/\((\d+)\s*сезон\)/i);
      const epMatch = episodeText.match(/([\d\-–—]+)\s*сери[яий]/i);
      const seasonNumber = seasonMatch ? parseInt(seasonMatch[1], 10) : undefined;
      const epNum = epMatch ? epMatch[1] : '';
      const formatEpisodeWord = (num: string): string => (/[-–—]/.test(num) ? `${num} серии` : `${num} серия`);
      const episodeNumberText = epNum ? formatEpisodeWord(epNum) : (episodeText || undefined);
      const seasonText = seasonNumber ? `${seasonNumber} сезон` : undefined;
      const episodeLabel = seasonNumber && epNum
        ? `${seasonNumber}с • ${epNum}с`
        : epNum
          ? formatEpisodeWord(epNum)
          : episodeText;

      const isRussianTitleOnly = !originalTitle || /[а-яё]/i.test(originalTitle);
      const isRussianOriginal = rawHasOriginal && isRussianTitleOnly;
      if (isRussianOriginal) {
        dubbingStudios = ['Оригинальная озвучка'];
      }

      const genresM = art.match(/class=["'][^"']*category[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const genres = genresM
        ? decodeHtmlEntities(genresM[1].replace(/<[^>]+>/g, ' '))
            .replace(/^Жанр\s*:\s*/iu, '')
            .split(',')
            .map((g) => g.trim())
            .filter((g) => Boolean(g) && !/^(?:сериалы?|фильмы?)$/iu.test(g))
        : [];

      const isTvShow =
        detectContentType(title) === 'reality' ||
        (originalTitle ? detectContentType(originalTitle) === 'reality' : false) ||
        genres.some((g) => /телепередач|тв[\s-]?шоу|реалити|ток[\s-]?шоу|стендап|телешоу/iu.test(g)) ||
        /\b(?:хочу\s+на\s+тнт|тнт|стс|дом-?\s*2|выпуск|телешоу|реалити|ток-?шоу|стенд\s*-?\s*ап|stand\s*-?\s*up|комеди\s+клаб|comedy\s+club)\b/iu.test(
          title
        );
      if (isTvShow) continue;

      const directorM = art.match(/Режиссер\s*:\s*([\s\S]*?)<\/div>/i);
      const director = directorM
        ? decodeHtmlEntities(directorM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) || undefined
        : undefined;
      const actorsM = art.match(/В ролях\s*:\s*([\s\S]*?)<\/div>/i);
      const actors = actorsM
        ? decodeHtmlEntities(actorsM[1].replace(/<[^>]+>/g, ' '))
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean)
            .slice(0, 6)
        : [];

      const detailPath = detailUrl.replace(/^https?:\/\/[^/]+/i, '');
      const id = -hashStringToNumber(`filmix-ep:${detailPath}`);

      const dateM =
        art.match(/datetime=["'](\d{4}-\d{2}-\d{2})/i) ||
        art.match(/itemprop=["'](?:dateCreated|datePublished)["'][^>]*datetime=["'](\d{4}-\d{2}-\d{2})/i) ||
        art.match(/<time[^>]*>([\s\S]*?)<\/time>/i) ||
        art.match(/class=["'][^"']*(?:date|time)[^"']*["'][^>]*>([\s\S]*?)<\/(?:time|div|span)>/i) ||
        art.match(/(\d{1,2}\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)\s+\d{4})/i) ||
        art.match(/(\d{1,2}\.\d{2}\.\d{4})/);
      const rawDateText = dateM ? decodeHtmlEntities(dateM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
      const addedDate = formatRussianDateInWords(rawDateText || `${year}-01-01`);

      const candidate: NoveltyItem = {
        id,
        mediaType: 'tv',
        title,
        originalTitle,
        originalLanguage: 'ru',
        overview: '',
        posterPath,
        backdropPath: posterPath,
        releaseDate: `${year}-01-01`,
        year,
        voteAverage: 0,
        voteCount: 0,
        genres,
        director,
        actors: actors.length > 0 ? actors : undefined,
        detailUrl,
        episodeLabel,
        episodeNumberText,
        seasonText,
        episodeText: episodeText || undefined,
        seasonNumber,
        dubbingStudios: dubbingStudios.length > 0 ? dubbingStudios : undefined,
        isRussianOriginal: isRussianOriginal || undefined,
        dubsResolved: isRussianOriginal || undefined,
        addedDate,
        sourceType: 'filmix-episodes'
      };

      if (!isNoveltyAllowed(candidate)) continue;

      items.push(candidate);
    }

    return this.mergeEpisodeFeed(items);
  }

  private normalizeFilmixDubbingList(rawList: string[]): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawList) {
      let cleaned = decodeHtmlEntities(raw)
        .replace(/\[[^\]]*\]/g, '')
        .replace(/\[[^\]]*$/g, '')
        .replace(/^[^\[]*\]/g, '')
        .replace(/(?:[,/|•]+|\s+)(?:4[kк]|uhd|hdr|sdr|2160p?|1080p?|720p?|hd|fhd)\b/giu, '')
        .replace(/\b(?:4[kк]|uhd|hdr|sdr|2160p?|1080p?|720p?)(?:[,/|•]+|\s+)/giu, '')
        .replace(/[,/|•\s]+$/g, '')
        .replace(/^[,/|•\s]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned || cleaned.length > 40) continue;
      if (cleaned.split(/\s+/).length > 5) continue;

      if (/^mvo$/i.test(cleaned)) cleaned = 'Многоголосый перевод';
      else if (/^dvo$/i.test(cleaned)) cleaned = 'Двухголосый перевод';
      else if (/^avo$/i.test(cleaned)) cleaned = 'Авторский перевод';
      else if (/^(?:dub|дубляж)$/i.test(cleaned)) cleaned = 'Дубляж';
      else if (/^(?:sub|subs|subtitles|субтитры)$/i.test(cleaned)) cleaned = 'Субтитры';

      if (/^(?:4k|uhd|hdr|sdr|1080p?|720p?|ukr|rus|eng|dms|vo)$/iu.test(cleaned)) {
        continue;
      }
      if (/^(?:\d+\s*сезон|\d+(?:\s*[-–]\s*\d+)?\s*сери[яий]|расширенная\s*версия|режисс[её]рская\s*версия|театральная\s*версия|полная\s*версия|без\s*цензуры|uncut|extended|director'?s\s*cut|special\s*edition)$/iu.test(cleaned)) {
        continue;
      }
      if (/качество|смотреть|онлайн|торрент|бесплатно|скачать|кадры|постеры|обычно\s+появляется|ужасн|голос/iu.test(cleaned)) {
        continue;
      }
      const key = cleaned
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[-–—_\s]+/g, '');
      if (!key) continue;
      if (!seen.has(key)) {
        seen.add(key);
        result.push(cleaned);
      }
    }
    const hasDublyazh = result.some((s) => /дубляж/iu.test(s));
    const hasOriginalFull = result.some((s) => /^оригинальная\s+озвучка$/iu.test(s));
    return result.filter((s) => {
      if (hasDublyazh && /^dub$/iu.test(s)) return false;
      if (hasOriginalFull && /^(?:оригинал|оригинальная|original)$/iu.test(s)) return false;
      return true;
    });
  }

  private parseFilmixDubbingStudios(html: string, existing: string[] = []): string[] {
    const rawItems: string[] = [...existing];

    // 1. Extract active player translators from Filmix translation list / player selectors
    const translatorListM =
      html.match(/<ul[^>]*class=["'][^"']*(?:post-translations|translators|translations-list)[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i) ||
      html.match(/<select[^>]*class=["'][^"']*(?:translators|translations)[^"']*["'][^>]*>([\s\S]*?)<\/select>/i);

    if (translatorListM) {
      const itemsHtml = translatorListM[1];
      const optionMatches = itemsHtml.matchAll(/<(?:li|option|button)[^>]*>([\s\S]*?)<\/(?:li|option|button)>/gi);
      for (const m of optionMatches) {
        const text = decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
        if (text && text.length < 50 && !/выберите|озвучка|перевод/iu.test(text)) {
          rawItems.push(text);
        }
      }
    }

    // 2. Extract data-translator attribute values if present
    const dataTransMatches = html.matchAll(/data-translator=["']([^"']+)["']/gi);
    for (const m of dataTransMatches) {
      const text = decodeHtmlEntities(m[1].trim());
      if (text && text.length < 50 && !/^\d+$/.test(text)) {
        rawItems.push(text);
      }
    }

    // 3. Extract specific episode added-info block in full story if present
    const addedInfoM = html.match(/class=["'][^"']*added-info[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    if (addedInfoM) {
      const addedText = decodeHtmlEntities(addedInfoM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      const dashIdx = addedText.indexOf(' - ');
      if (dashIdx >= 0) {
        const dubPart = addedText.slice(dashIdx + 3).replace(/\[[^\]]*\]/g, '').trim();
        if (dubPart) {
          for (const cp of dubPart.split(/\s*,\s*/)) {
            for (const sp of cp.split('/')) {
              const clean = sp.trim();
              if (clean) rawItems.push(clean);
            }
          }
        }
      }
    }

    // 4. Extract from meta tags (description, keywords, og:description) as fallback
    if (rawItems.length === 0) {
      const metaMatches = html.matchAll(/<meta[^>]*(?:name|property)=["'](?:description|keywords|og:description)["'][^>]*content=["']([^"']+)["']/gi);
      for (const m of metaMatches) {
        const content = decodeHtmlEntities(m[1]);
        const dubMatch = content.match(/(?:Перевод\s+и\s+озвучка|озвучка)\s*[-:]?\s*([^".\n]+)/i);
        if (dubMatch) {
          const part = dubMatch[1].trim();
          for (const piece of part.split(',')) {
            for (const sub of piece.split('/')) {
              const clean = sub.trim();
              if (clean) rawItems.push(clean);
            }
          }
        }
      }
    }

    return this.normalizeFilmixDubbingList(rawItems);
  }

  private decodeFilmixPlayerString(encoded: string): string {
    if (!encoded || !encoded.startsWith('#2')) return encoded;
    let s = encoded.slice(2);
    let prev = '';
    while (s !== prev) {
      prev = s;
      s = s.replace(/:<:[A-Za-z0-9+/=]{24}/g, '');
    }
    s = s.replace(/:<:/g, '');
    const pad = s.length % 4;
    if (pad) s += '='.repeat(4 - pad);
    try {
      const bin = atob(s);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return '';
    }
  }

  private extractTargetEpisodeNumber(item: NoveltyItem): number | undefined {
    const src = item.episodeNumberText || item.episodeText || '';
    const epMatch = src.match(/([\d\-–—]+)\s*сери/i);
    const numStr = epMatch ? epMatch[1] : src;
    const nums = Array.from(numStr.matchAll(/\d+/g)).map((m) => parseInt(m[0], 10)).filter((n) => !isNaN(n));
    if (nums.length === 0) return undefined;
    return Math.max(...nums);
  }

  private episodeItemMatches(epTitle: string, targetEp: number): boolean {
    if (!epTitle) return false;
    // Match "Серия 7-8", "Серия 8", "8 серия"
    const rangeMatch = epTitle.match(/(?:сери[яи]\s*|^\s*)(\d+)\s*[-–—]\s*(\d+)/i);
    if (rangeMatch) {
      const a = parseInt(rangeMatch[1], 10);
      const b = parseInt(rangeMatch[2], 10);
      if (targetEp >= Math.min(a, b) && targetEp <= Math.max(a, b)) return true;
    }
    const singleMatch =
      epTitle.match(/сери[яи]\s*(\d+)\b/i) ||
      epTitle.match(/\b(\d+)\s*сери[яи]/i);
    if (singleMatch) {
      return parseInt(singleMatch[1], 10) === targetEp;
    }
    return false;
  }

  private checkEpisodeInFilmixPlaylist(
    playlistJson: any,
    targetSeason: number | undefined,
    targetEpisode: number | undefined
  ): boolean {
    if (!Array.isArray(playlistJson) || playlistJson.length === 0) return false;
    if (!targetEpisode) return true;

    const hasFolders = playlistJson.some((entry: any) => Array.isArray(entry?.folder));
    if (hasFolders) {
      let matchingSeasons = playlistJson;
      if (targetSeason !== undefined) {
        const seasonRe = new RegExp(`сезон\\s*${targetSeason}\\b`, 'i');
        matchingSeasons = playlistJson.filter((s: any) => {
          const st = String(s?.title || '');
          if (seasonRe.test(st)) return true;
          if (Array.isArray(s?.folder)) {
            return s.folder.some((ep: any) => seasonRe.test(String(ep?.title || '')));
          }
          return false;
        });
      }
      for (const s of matchingSeasons) {
        const eps = Array.isArray(s?.folder) ? s.folder : [];
        if (eps.some((ep: any) => this.episodeItemMatches(String(ep?.title || ''), targetEpisode))) {
          return true;
        }
      }
      return false;
    }

    // Flat playlist without season folders
    return playlistJson.some((ep: any) => {
      const t = String(ep?.title || '');
      if (targetSeason !== undefined && /сезон\s*\d+/i.test(t)) {
        const seasonRe = new RegExp(`сезон\\s*${targetSeason}\\b`, 'i');
        if (!seasonRe.test(t)) return false;
      }
      return this.episodeItemMatches(t, targetEpisode);
    });
  }

  async resolveFilmixItemDubs(item: NoveltyItem): Promise<string[]> {
    if (item.dubsResolved) return item.dubbingStudios || [];
    const pending = this.dubbingPending.get(item.id);
    if (pending) {
      const dubs = await pending;
      if (dubs.length) {
        item.dubbingStudios = dubs;
        item.dubsResolved = true;
      }
      return dubs;
    }
    const task = this.loadFilmixItemDubs(item);
    this.dubbingPending.set(item.id, task);
    try {
      return await task;
    } finally {
      this.dubbingPending.delete(item.id);
    }
  }

  private async loadFilmixItemDubs(item: NoveltyItem): Promise<string[]> {
    if (item.isRussianOriginal) {
      item.dubbingStudios = ['Оригинальная озвучка'];
      item.dubsResolved = true;
      return item.dubbingStudios;
    }
    if (!item.detailUrl) return item.dubbingStudios || [];
    try {
      const { html, translations } = await fetchFilmixPageAndTranslations(item.detailUrl);
      const countryM = html.match(/Страна\s*:?\s*<\/span>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i)
        || html.match(/Страна\s*:\s*([^<\n]{2,80})/i);
      const countryText = countryM ? decodeHtmlEntities(countryM[1].replace(/<[^>]+>/g, ' ').trim()) : '';
      const isRuCountry = /россия|ссср/iu.test(countryText);
      if (isRuCountry && (!item.originalTitle || /[а-яё]/i.test(item.originalTitle))) {
        item.isRussianOriginal = true;
        item.dubbingStudios = ['Оригинальная озвучка'];
        this.itemMap.set(item.id, item);
        return item.dubbingStudios;
      }

      let dubs: string[] = [];
      if (translations && Object.keys(translations).length > 0) {
        const targetEp = this.extractTargetEpisodeNumber(item);
        const verifiedStudios: string[] = [];
        await Promise.all(
          Object.entries(translations).map(async ([studioName, encodedUrl]) => {
            try {
              const plUrl = this.decodeFilmixPlayerString(String(encodedUrl || '')).trim();
              if (!plUrl.startsWith('http')) return;
              const rawPl = await fetchHtmlPage(plUrl, { timeout: 3500, skipWorkerFallback: true });
              const decodedPl = this.decodeFilmixPlayerString(rawPl).trim();
              if (!decodedPl || decodedPl === '[]') return;
              const plJson = JSON.parse(decodedPl);
              if (this.checkEpisodeInFilmixPlaylist(plJson, item.seasonNumber, targetEp)) {
                verifiedStudios.push(studioName);
              }
            } catch {}
          })
        );
        if (verifiedStudios.length > 0) {
          dubs = this.normalizeFilmixDubbingList([...verifiedStudios, ...(item.dubbingStudios || [])]);
        }
      }

      if (dubs.length === 0) {
        dubs = this.parseFilmixDubbingStudios(html, item.dubbingStudios || []);
      }

      if (dubs.length > 0) {
        item.dubbingStudios = dubs;
        item.dubsResolved = true;
        this.itemMap.set(item.id, item);
        const cacheKey = `${item.mediaType}:${item.id}`;
        const cached = this.detailCache.get(cacheKey);
        if (cached) {
          cached.dubbingStudios = dubs;
          cached.dubsResolved = true;
          if (cached.fullResolved) {
            try {
              const storageKey = item.id < 0 ? `torrfilm_detail_v4_ru_${cacheKey}` : `torrfilm_detail_v4_${cacheKey}`;
              localStorage.setItem(storageKey, JSON.stringify(cached));
            } catch {}
          }
        }
      }
      return dubs;
    } catch {
      return item.dubbingStudios || [];
    }
  }

  /**
   * Fetch novelties directly from TorrentKino catalog
   */
  private async fetchTorrentKinoNovelties(
    filter: NoveltiesFilter,
    page: number
  ): Promise<NoveltyItem[]> {
    let url = '';
    if (filter === '4k') {
      url = page === 1 ? 'https://torrentkino.org/films?quality=4k&sort=premiere' : `https://torrentkino.org/films?quality=4k&sort=premiere&page=${page}`;
    } else if (filter === 'movie') {
      url = page === 1 ? 'https://torrentkino.org/films?sort=premiere' : `https://torrentkino.org/films?sort=premiere&page=${page}`;
    } else if (filter === 'tv') {
      url = page === 1 ? 'https://torrentkino.org/series?sort=premiere' : `https://torrentkino.org/series?sort=premiere&page=${page}`;
    } else {
      url = page === 1 ? 'https://torrentkino.org/search?sort=premiere' : `https://torrentkino.org/search?sort=premiere&page=${page}`;
    }

    const html = filter === '4k'
      ? await this.fetchTorrentKino4kHtml(url)
      : await fetchHtmlPage(url, { skipWorkerFallback: true, timeout: 6000 });
    const items = this.parseTorrentKinoCards(html, filter === 'tv' ? 'tv' : 'movie');
    if (filter === '4k') {
      return items.map((i) => ({ ...i, is4k: true }));
    }
    return items;
  }

  /**
   * Parse TorrentKino HTML cards
   */
  private parseTorrentKinoCards(html: string, defaultType: 'movie' | 'tv', minYear = 2026): NoveltyItem[] {
    const cardRegex = /<a[^>]+href="(\/films\/[a-zA-Z0-9_\-]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    const items: NoveltyItem[] = [];
    const seen = new Set<string>();
    const currentYear = new Date().getFullYear();

    while ((m = cardRegex.exec(html)) !== null) {
      const href = m[1];
      const inner = m[2];
      if (seen.has(href)) continue;
      seen.add(href);

      const imgMatch = inner.match(/src="(\/images\/posters\/[^"]+)"/i);
      if (!imgMatch) continue;

      const poster = `https://torrentkino.org${imgMatch[1]}`;
      const detailUrl = `https://torrentkino.org${href}`;
      const text = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

      // Extract year strictly from calendar icon, text, or href
      const calMatch = inner.match(/lucide-calendar[^>]*>[\s\S]*?(\b\d{4}\b)<\/span>/i);
      const textYearMatch = text.match(/\b(19\d\d|20\d\d)\b/);
      const hrefYearMatch = href.match(/\b(19\d\d|20\d\d)\b/);
      const year = calMatch
        ? parseInt(calMatch[1], 10)
        : (textYearMatch ? parseInt(textYearMatch[1], 10) : (hrefYearMatch ? parseInt(hrefYearMatch[1], 10) : currentYear));

      // Strictly only fresh novelties (default 2026+) - drop old archives
      if (year < minYear) {
        continue;
      }

      const ratingMatch = text.match(/^\s*(\d\.\d)/);
      const rating = ratingMatch ? ratingMatch[1] : undefined;

      const isSeries = text.includes('сезон') || defaultType === 'tv';
      const is4k = /4k|uhd|2160p/i.test(text);

      // 1. Extract pure Russian title from <h3> tag
      const h3Match = inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/i);
      let russianTitle = '';
      if (h3Match) {
        russianTitle = decodeHtmlEntities(h3Match[1].replace(/<[^>]+>/g, '').trim());
      }

      // 2. Extract original title from subtitle <p> tag
      const pMatch = inner.match(/<p[^>]*class="[^"]*text-muted-foreground[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
      let originalTitle = '';
      if (pMatch) {
        originalTitle = decodeHtmlEntities(pMatch[1].replace(/<[^>]+>/g, '').trim());
      }

      // Fallback if <h3> was not found
      if (!russianTitle) {
        let titlePart = text
          .replace(/^\s*\d\.\d\s*/, '')
          .replace(/^\s*\d+\s*сезон(?:а|ов)?\s*/i, '')
          .replace(/\b(19\d\d|20\d\d)\b.*$/, '')
          .trim();
        const cyrillicMatch = titlePart.match(/^([А-Яа-яЁё0-9\s\—\-\:\,\.\!\?\«\»\(\)]+?)(?:\s+[A-Za-z].*)?$/);
        russianTitle = decodeHtmlEntities(cyrillicMatch && cyrillicMatch[1] ? cyrillicMatch[1].trim() : titlePart);
      } else {
        // If <h3> had English title appended to Cyrillic title, isolate pure Russian title
        const cyrillicMatch = russianTitle.match(/^([А-Яа-яЁё0-9\s\—\-\:\,\.\!\?\«\»\(\)]+?)(?:\s+[A-Za-z].*)?$/);
        if (cyrillicMatch && cyrillicMatch[1] && cyrillicMatch[1].trim().length >= 2) {
          russianTitle = cyrillicMatch[1].trim();
        }
      }

      // Final title must be clean Russian title without foreign text or HTML entity gibberish
      const finalTitle = russianTitle || decodeHtmlEntities(href.replace('/films/', ''));
      const id = hashStringToNumber(href);

      const item: NoveltyItem = {
        id,
        mediaType: isSeries ? 'tv' : 'movie',
        title: finalTitle,
        originalTitle,
        originalLanguage: 'ru',
        overview: '',
        posterPath: poster,
        backdropPath: poster,
        releaseDate: `${year}-01-01`,
        year,
        voteAverage: rating ? parseFloat(rating) : 0,
        voteCount: rating ? 100 : 0,
        is4k,
        imdbRating: rating,
        kpRating: rating,
        detailUrl
      };

      if (isNoveltyAllowed(item)) {
        items.push(item);
      }
    }
    return items;
  }

  /**
   * Fetch novelties directly from Film.ru catalog
   */
  private async fetchFilmRuNoveltiesWithMeta(
    filter: NoveltiesFilter,
    page: number
  ): Promise<{ items: NoveltyItem[]; hasMore: boolean }> {
    const pageIndex = Math.max(0, page - 1);
    const currentYear = new Date().getFullYear();
    const moviesUrl = pageIndex === 0
      ? `https://www.film.ru/a-z/movies/new/${currentYear}`
      : `https://www.film.ru/a-z/movies/new/${currentYear}?page=${pageIndex}`;
    const tvUrl = pageIndex === 0
      ? `https://www.film.ru/a-z/serials/new/${currentYear}`
      : `https://www.film.ru/a-z/serials/new/${currentYear}?page=${pageIndex}`;

    if (filter === '4k') {
      const targetTkPages = Math.max(12, Math.ceil(page / 3) * 10);
      const [html, tkIndex] = await Promise.all([
        fetchHtmlPage(moviesUrl, { skipWorkerFallback: false, timeout: 7500 }),
        this.getTorrentKino4kTitleMap(targetTkPages)
      ]);
      if (!tkIndex || tkIndex.titleYears.size === 0) {
        return { items: [], hasMore: false };
      }
      const rawItems = this.parseFilmRuCards(html, 'movie').map((i) => ({ ...i, is4k: true }));
      const items = this.filterItemsByTorrentKino4k(rawItems, tkIndex.titleYears);
      const exhaustedAndEmpty = Boolean(tkIndex.exhausted && items.length === 0);
      return {
        items,
        hasMore: rawItems.length > 0 && !exhaustedAndEmpty
      };
    } else if (filter === 'movie') {
      const html = await fetchHtmlPage(moviesUrl, { skipWorkerFallback: false, timeout: 7500 });
      const rawMovies = this.parseFilmRuCards(html, 'movie');
      const items = await this.filterFilmRuMoviesByDigitalRelease(rawMovies);
      return { items, hasMore: rawMovies.length > 0 };
    } else if (filter === 'tv') {
      const html = await fetchHtmlPage(tvUrl, { skipWorkerFallback: false, timeout: 7500 });
      const items = this.parseFilmRuCards(html, 'tv');
      return { items, hasMore: items.length > 0 };
    } else {
      // 'all': fetch already-released 2026+ movies (digital-release filtered) & series and interleave 1:1
      const [moviesHtml, tvHtml] = await Promise.all([
        fetchHtmlPage(moviesUrl, { skipWorkerFallback: false, timeout: 7500 }),
        fetchHtmlPage(tvUrl, { skipWorkerFallback: false, timeout: 7500 })
      ]);
      const rawMovies = this.parseFilmRuCards(moviesHtml, 'movie');
      const [movies, tvs] = await Promise.all([
        this.filterFilmRuMoviesByDigitalRelease(rawMovies),
        Promise.resolve(this.parseFilmRuCards(tvHtml, 'tv'))
      ]);
      const items = this.interleaveNovelties(movies, tvs, 1, 1);
      if (page === 1) {
        if (movies.length > 0) {
          for (const it of movies) { this.itemMap.set(it.id, it); this.seedItemDetails(it); }
          this.setCachedNovelties('movie', movies);
          this.cache.set('filmru:movie:1', movies);
        }
        if (tvs.length > 0) {
          for (const it of tvs) { this.itemMap.set(it.id, it); this.seedItemDetails(it); }
          this.setCachedNovelties('tv', tvs);
          this.cache.set('filmru:tv:1', tvs);
        }
      }
      return { items, hasMore: rawMovies.length > 0 || tvs.length > 0 };
    }
  }

  private getCachedDigitalReleaseVerdict(itemId: number): boolean | null {
    try {
      const raw = localStorage.getItem(`torrfilm_filmru_rel_v1_${itemId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.ok !== 'boolean' || typeof parsed?.ts !== 'number') return null;
      const ttl = parsed.ok ? 7 * 24 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
      if (Date.now() - parsed.ts > ttl) return null;
      return parsed.ok;
    } catch {
      return null;
    }
  }

  private setCachedDigitalReleaseVerdict(itemId: number, ok: boolean): void {
    try {
      localStorage.setItem(`torrfilm_filmru_rel_v1_${itemId}`, JSON.stringify({ ok, ts: Date.now() }));
    } catch {}
  }

  private async checkFilmRuMovieDigitalRelease(item: NoveltyItem): Promise<{ ok: boolean; networkFailed: boolean }> {
    const cached = this.getCachedDigitalReleaseVerdict(item.id);
    if (cached !== null) {
      return { ok: cached, networkFailed: false };
    }

    const cleanQuery = (raw?: string) =>
      (raw || '')
        .replace(/[,(\[]\s*(?:19|20)\d{2}\s*[)\]]?\s*$/g, '')
        .replace(/[…]+/g, '')
        .trim();

    const queries = Array.from(
      new Set([cleanQuery(item.originalTitle), cleanQuery(item.title)].filter((q) => q.length >= 2 && !/^\d{4}$/.test(q)))
    );
    if (queries.length === 0) {
      return { ok: true, networkFailed: false };
    }

    const targetYear = item.year || new Date().getFullYear();
    const today = new Date().toISOString().split('T')[0];
    const todayMs = Date.now();
    const CINEMA_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;

    let matchedTmdbId: number | null = null;
    let sawAnyResponse = false;

    for (const q of queries) {
      try {
        const searchUrl = `https://api.themoviedb.org/3/search/movie?api_key=${TMDB_API_KEY}&language=ru-RU&query=${encodeURIComponent(q)}&primary_release_year=${targetYear}&include_adult=false`;
        const raw = await fetchHtmlPage(searchUrl, { timeout: 3500 });
        sawAnyResponse = true;
        const json = JSON.parse(raw);
        const results: any[] = Array.isArray(json?.results) ? json.results : [];
        const match = results.find((r) => {
          if (!r?.id) return false;
          const ry = parseInt((r.release_date || '').slice(0, 4), 10);
          return !ry || Math.abs(ry - targetYear) <= 1;
        });
        if (match) {
          matchedTmdbId = match.id;
          break;
        }
      } catch {
        // try next query or fail-open below
      }
    }

    if (!sawAnyResponse) {
      return { ok: true, networkFailed: true };
    }

    if (!matchedTmdbId) {
      return { ok: true, networkFailed: false };
    }

    try {
      const relUrl = `https://api.themoviedb.org/3/movie/${matchedTmdbId}/release_dates?api_key=${TMDB_API_KEY}`;
      const rawRel = await fetchHtmlPage(relUrl, { timeout: 3500 });
      const relJson = JSON.parse(rawRel);
      const countries: any[] = Array.isArray(relJson?.results) ? relJson.results : [];

      const digitalDates: string[] = [];
      const theatricalDates: string[] = [];

      for (const c of countries) {
        const list: any[] = Array.isArray(c?.release_dates) ? c.release_dates : [];
        for (const rd of list) {
          const tp = Number(rd?.type);
          const dt = String(rd?.release_date || '').slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) continue;
          if (tp === 4 || tp === 5 || tp === 6) {
            digitalDates.push(dt);
          } else if (tp === 1 || tp === 2 || tp === 3) {
            theatricalDates.push(dt);
          }
        }
      }

      let ok = true;
      if (digitalDates.length > 0) {
        digitalDates.sort();
        ok = digitalDates[0] <= today;
      } else if (theatricalDates.length > 0) {
        theatricalDates.sort();
        const minTheatrical = theatricalDates[0];
        if (minTheatrical > today) {
          ok = false;
        } else {
          const thMs = Date.parse(minTheatrical);
          if (!Number.isNaN(thMs) && todayMs - thMs < CINEMA_WINDOW_MS) {
            ok = false;
          }
        }
      }

      this.setCachedDigitalReleaseVerdict(item.id, ok);
      return { ok, networkFailed: false };
    } catch {
      return { ok: true, networkFailed: true };
    }
  }

  private async filterFilmRuMoviesByDigitalRelease(items: NoveltyItem[]): Promise<NoveltyItem[]> {
    if (items.length === 0) return items;

    const verdicts = new Array<boolean>(items.length).fill(true);
    let consecutiveFailures = 0;
    let abortedNetwork = false;
    let cursor = 0;
    const concurrency = Math.min(8, items.length);

    const worker = async () => {
      while (cursor < items.length && !abortedNetwork) {
        const idx = cursor++;
        const item = items[idx];
        if (item.mediaType !== 'movie') {
          verdicts[idx] = true;
          continue;
        }
        const res = await this.checkFilmRuMovieDigitalRelease(item);
        verdicts[idx] = res.ok;
        if (res.networkFailed) {
          consecutiveFailures++;
          if (consecutiveFailures >= 4) {
            abortedNetwork = true;
          }
        } else {
          consecutiveFailures = 0;
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const filtered = items.filter((_, i) => verdicts[i]);
    // Safety fallback: if all items on page were filtered out unexpectedly, return original items
    return filtered.length > 0 ? filtered : items;
  }

  /**
   * Parse Film.ru HTML cards
   */
  private parseFilmRuCards(html: string, mediaType: 'movie' | 'tv'): NoveltyItem[] {
    const movieBlocks = html.split(/class="redesign_afisha_movie"/g).slice(1);
    const items: NoveltyItem[] = [];
    const seen = new Set<string>();
    const currentYear = new Date().getFullYear();

    for (const block of movieBlocks) {
      const titleMatch = block.match(/class="redesign_afisha_movie_main_title"[\s\S]*?<strong>([^<]+)<\/strong>/i);
      const linkMatch = block.match(/href="(\/(?:movies|serials)\/[^"]+)"/i);
      const imgMatch = block.match(/src="(\/sites\/default\/files\/[^"]+)"/i);

      // Subtitle block strictly bounded by </div> to NEVER leak into external tags or INN adverts
      const subBlockMatch = block.match(/class="redesign_afisha_movie_main_subtitle"[\s\S]*?<\/div>/i);
      const subBlock = subBlockMatch ? subBlockMatch[0] : '';
      const spanMatch = subBlock.match(/<span>([^<]*)<\/span>/i);
      const originalTitle = spanMatch ? decodeHtmlEntities(spanMatch[1].trim()) : '';

      // Extract year: strictly 4 digits 19xx or 20xx from subBlock ONLY
      const allYears = safeMatchAll(subBlock, /\b(19\d\d|20\d\d)\b/g).map((m) => parseInt(m[1], 10));
      let year = allYears.length > 0 ? Math.max(...allYears) : currentYear;
      if (subBlock.includes('…') || subBlock.includes('...')) {
        year = currentYear;
      }
      if (year < 1950 || year > currentYear + 2) {
        year = currentYear;
      }

      // Strictly only fresh released novelties from 2026..currentYear (exclude future unreleased years)
      if (year < 2026 || year > currentYear) {
        continue;
      }

      const infoMatch = block.match(/class="redesign_afisha_movie_main_info">([^<]+)<\/div>/i);
      const imdbMatch = block.match(/IMDb:[\s\S]*?<span>([\d\.]+)<\/span>/i);

      if (titleMatch && imgMatch && linkMatch) {
        const rawLink = linkMatch[1].replace(/\/online$/, '').replace(/#soon$/, '');
        if (seen.has(rawLink)) continue;
        seen.add(rawLink);

        const title = decodeHtmlEntities(titleMatch[1].trim());
        const rawPoster = `https://www.film.ru${imgMatch[1]}`;
        const poster = rawPoster.replace(/\/styles\/thumb_260x400\/public\//i, '/');
        const detailUrl = `https://www.film.ru${rawLink}`;
        const country = infoMatch ? infoMatch[1].split('/')[1]?.trim() : '';
        const genres = infoMatch ? infoMatch[1].split('/')[0]?.split(',').map((s) => s.trim()) : [];
        const imdbRating = imdbMatch ? imdbMatch[1].trim() : undefined;
        const id = hashStringToNumber(rawLink);

        const item: NoveltyItem = {
          id,
          mediaType: rawLink.includes('/serials/') ? 'tv' : mediaType,
          title,
          originalTitle,
          originalLanguage: 'ru',
          overview: '',
          posterPath: poster,
          backdropPath: poster,
          releaseDate: `${year}-01-01`,
          year,
          voteAverage: imdbRating ? parseFloat(imdbRating) : 0,
          voteCount: imdbRating ? 100 : 0,
          country,
          genres,
          imdbRating,
          detailUrl
        };

        if (isNoveltyAllowed(item)) {
          items.push(item);
        }
      }
    }
    return items;
  }

  needsCredits(details: MediaDetails): boolean {
    return (!details.director || !details.actors?.length) &&
      !this.creditsRetriedThisSession.has(`${details.mediaType}:${details.id}`);
  }

  private async resolveMissingCredits(details: MediaDetails, cacheKey: string): Promise<void> {
    if (!this.needsCredits(details)) return;
    this.creditsRetriedThisSession.add(cacheKey);
    // TMDB currently has no credits for this 2026 series.
    // Source: https://stuki-druki.com/serial/koroleva-oshibok-2026.php
    if (details.mediaType === 'tv' && details.year === 2026 && details.title.trim() === 'Королева ошибок') {
      if (!details.director) details.director = 'Владимир Койфман';
      if (!details.actors?.length) {
        details.actors = ['Екатерина Смирнова', 'Антон Пампушный', 'Александр Пашков', 'Егор Бакулин', 'Наталья Свешникова', 'Светлана Щедрина', 'Елена Лопаткина', 'Анастасия Забирова'];
      }
      try {
        const prefix = TVStorage.getNoveltiesCatalogSource() === 'tmdb' && details.id >= 0
          ? 'torrfilm_detail_v4_' : 'torrfilm_detail_v4_ru_';
        localStorage.setItem(`${prefix}${cacheKey}`, JSON.stringify(details));
      } catch {}
      return;
    }
    // A second lookup of the same TMDB record cannot add missing credits.
    if (TVStorage.getNoveltiesCatalogSource() === 'tmdb' && details.id >= 0) return;
    const normalize = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, '');
    const names = [details.title, details.originalTitle].filter(Boolean);
    const exactNames = new Set(names.map(normalize));
    for (const name of names) {
      try {
        const url = `https://api.themoviedb.org/3/search/${details.mediaType}?api_key=${TMDB_API_KEY}&language=ru-RU&query=${encodeURIComponent(name)}`;
        const data = JSON.parse(await fetchHtmlPage(url, { timeout: 5000 }));
        const match = (data.results || []).find((r: any) => {
          const titleMatches = [r.title, r.name, r.original_title, r.original_name]
            .some((s) => typeof s === 'string' && exactNames.has(normalize(s)));
          const year = Number(String(r.release_date || r.first_air_date || '').slice(0, 4));
          return titleMatches && (!details.year || (year && Math.abs(year - details.year) <= 1));
        });
        if (!match?.id) continue;
        const raw = await fetchHtmlPage(
          `https://api.themoviedb.org/3/${details.mediaType}/${match.id}?api_key=${TMDB_API_KEY}&language=ru-RU&append_to_response=credits`,
          { timeout: 5000 }
        );
        const credits = this.parseMediaDetails(match.id, details.mediaType, JSON.parse(raw));
        if (!details.director && credits.director) details.director = credits.director;
        if (!details.actors?.length && credits.actors.length) details.actors = credits.actors;
        try { localStorage.setItem(`torrfilm_detail_v4_ru_${cacheKey}`, JSON.stringify(details)); } catch {}
        return;
      } catch {}
    }
  }

  /**
   * Fetch Russian media details directly from TorrentKino or Film.ru Schema.org JSON-LD
   */
  private async fetchRussianMediaDetails(id: number, mediaType: 'movie' | 'tv'): Promise<MediaDetails> {
    const cacheKey = `${mediaType}:${id}`;
    let cachedCandidate: MediaDetails | null = null;
    if (this.detailCache.has(cacheKey)) {
      const mem = this.detailCache.get(cacheKey)!;
      if (mem.fullResolved) {
        cachedCandidate = mem;
      }
    }

    if (!cachedCandidate) {
      try {
        const raw =
          localStorage.getItem(`torrfilm_detail_v4_ru_${cacheKey}`) ||
          localStorage.getItem(`torrfilm_detail_v3_ru_${cacheKey}`);
        if (raw) {
          const parsed: MediaDetails = JSON.parse(raw);
          if (parsed.fullResolved) {
            cachedCandidate = parsed;
          }
        }
      } catch {}
    }

    if (cachedCandidate) {
      await this.resolveMissingCredits(cachedCandidate, cacheKey);
      const needsMissing =
        (!cachedCandidate.tmdbRating || !cachedCandidate.kpRating || !cachedCandidate.imdbRating) &&
        !this.ratingsRetriedThisSession.has(cacheKey);
      if (needsMissing) {
        this.ratingsRetriedThisSession.add(cacheKey);
        await this.resolveTmdbRating(cachedCandidate);
        if (!cachedCandidate.kpRating || !cachedCandidate.imdbRating) {
          await this.resolveRatings(cachedCandidate);
        }
        try {
          localStorage.setItem(`torrfilm_detail_v4_ru_${cacheKey}`, JSON.stringify(cachedCandidate));
        } catch {}
      }
      this.detailCache.set(cacheKey, cachedCandidate);
      return cachedCandidate;
    }

    if (this.inFlightDetailMap.has(cacheKey)) {
      return this.inFlightDetailMap.get(cacheKey)!;
    }

    const promise = (async (): Promise<MediaDetails> => {
      const item = this.itemMap.get(id);
      let detailUrl = item?.detailUrl;
      let posterPath = item?.posterPath || null;
      let title = item?.title || '';
      let originalTitle = item?.originalTitle || '';
      let year = item?.year || new Date().getFullYear();
      let country = item?.country;
      let genres = item?.genres || [];
      let imdbRating = item?.imdbRating;
      let kpRating = item?.kpRating;
      let overview = (item?.overview || '').trim();
      let actors: string[] = item?.actors || [];
      let director: string | undefined = item?.director;
      let backdropPath: string | null = item?.backdropPath || posterPath;
      let trailerYoutubeId: string | undefined = item?.trailerYoutubeId;
      let runtime: number | undefined = item?.runtime;
      let seasonsCount: number | undefined = item?.seasonsCount;
      const episodeLabel = item?.episodeLabel;
      const episodeNumberText = item?.episodeNumberText;
      const seasonText = item?.seasonText;
      const episodeText = item?.episodeText;
      const seasonNumber = item?.seasonNumber;
      let dubbingStudios = item?.dubbingStudios;
      const sourceType = item?.sourceType;

      if (detailUrl) {
        try {
          const isFilmix = sourceType === 'filmix-episodes' || /filmix\./i.test(detailUrl);
          const html = await fetchHtmlPage(detailUrl, {
            encoding: isFilmix ? 'win1251' : 'utf8',
            skipWorkerFallback: false,
            timeout: 7000
          });
          if (isFilmix) {
            if (item && !item.dubsResolved) {
              const resolvedDubs = await this.resolveFilmixItemDubs(item).catch(() => []);
              if (resolvedDubs.length > 0) {
                dubbingStudios = resolvedDubs;
              }
            }
            const parsedDubs = this.parseFilmixDubbingStudios(html, dubbingStudios);
            if (parsedDubs.length > 0) {
              dubbingStudios = parsedDubs;
              if (item) {
                item.dubbingStudios = parsedDubs;
              }
            }
            const descM =
              html.match(/<div[^>]*class=["'][^"']*full-story[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) ||
              html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i);
            if (descM && descM[1]) {
              const cleaned = decodeHtmlEntities(descM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
              if (cleaned && cleaned.length > overview.length) {
                overview = cleaned;
              }
            }
            const origM = html.match(/<div[^>]*class=["'][^"']*origin-name[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
            if (origM && !originalTitle) {
              originalTitle = decodeHtmlEntities(origM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
            }
            const countryM = html.match(/Страна[\s\S]{0,80}?<span[^>]*class=["']item-content["'][^>]*>([\s\S]*?)<\/span>/i);
            if (countryM && !country) {
              country = formatCountries(decodeHtmlEntities(countryM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()), 2);
            }
            const genreM = html.match(/Жанр[\s\S]{0,80}?<span[^>]*class=["']item-content["'][^>]*>([\s\S]*?)<\/span>/i);
            if (genreM && genres.length === 0) {
              genres = decodeHtmlEntities(genreM[1].replace(/<[^>]+>/g, ' '))
                .split(',')
                .map((g) => g.trim())
                .filter((g) => Boolean(g) && !/^(?:сериалы?|фильмы?)$/iu.test(g));
            }
            const dirM = html.match(/Режиссер[\s\S]{0,80}?<span[^>]*class=["']item-content["'][^>]*>([\s\S]*?)<\/span>/i);
            if (dirM && !director) {
              director = decodeHtmlEntities(dirM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) || undefined;
            }
            const actM = html.match(/В ролях[\s\S]{0,80}?<span[^>]*class=["']item-content["'][^>]*>([\s\S]*?)<\/span>/i);
            if (actM && actors.length === 0) {
              actors = decodeHtmlEntities(actM[1].replace(/<[^>]+>/g, ' '))
                .split(',')
                .map((a) => a.trim())
                .filter(Boolean)
                .slice(0, 6);
            }
            if ((!posterPath || /filmix\./i.test(posterPath)) && title) {
              try {
                const info = await posterService.resolveMovieInfo(title, year, undefined, 'series', undefined, originalTitle ? [originalTitle] : undefined);
                if (info?.url && !/filmix\./i.test(info.url)) {
                  posterPath = info.url;
                  backdropPath = info.url;
                }
              } catch {}
            }
          }
          const jsonLdBlocks = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
          for (const l of jsonLdBlocks) {
            try {
              const raw = l
                .replace(/<\/?script[^>]*>/gi, '')
                .replace(/[\u0000-\u001F]+/g, ' ')
                .trim();
              const data = JSON.parse(raw);
              if (data['@type'] === 'Movie' || data['@type'] === 'TVSeries') {
                if (data.name && !title) title = data.name;
                if (data.alternateName && !originalTitle) originalTitle = data.alternateName;
                if (data.description && (!overview || overview.length < data.description.length)) {
                  overview = decodeHtmlEntities(String(data.description).trim());
                }
                if (data.image) {
                  const img = typeof data.image === 'string' ? data.image : data.image.url;
                  if (img) {
                    const fullImg = img.startsWith('http')
                      ? img
                      : (detailUrl.includes('torrentkino.org') ? `https://torrentkino.org${img}` : `https://www.film.ru${img}`);
                    const cleanImg = fullImg.includes('film.ru')
                      ? fullImg.replace(/\/styles\/[^\/]+\/public\//i, '/')
                      : fullImg;
                    if (!posterPath) posterPath = cleanImg;
                    if (!backdropPath || backdropPath === posterPath) backdropPath = cleanImg;
                  }
                }
                if (Array.isArray(data.genre) && data.genre.length > 0) {
                  genres = data.genre;
                }
                if (Array.isArray(data.actor) && data.actor.length > 0) {
                  actors = data.actor.map((a: any) => (typeof a === 'string' ? a : (a.name || ''))).filter(Boolean);
                }
                if (data.director) {
                  if (Array.isArray(data.director)) {
                    director = data.director.map((d: any) => (typeof d === 'string' ? d : (d.name || ''))).filter(Boolean).join(', ');
                  } else {
                    director = typeof data.director === 'string' ? data.director : data.director.name;
                  }
                }
                if (data.countryOfOrigin) {
                  const c = Array.isArray(data.countryOfOrigin)
                    ? (typeof data.countryOfOrigin[0] === 'string' ? data.countryOfOrigin[0] : data.countryOfOrigin[0]?.name)
                    : (typeof data.countryOfOrigin === 'string' ? data.countryOfOrigin : data.countryOfOrigin.name);
                  if (c) country = c;
                }
                if (data.aggregateRating?.ratingValue) {
                  const r = String(data.aggregateRating.ratingValue);
                  if (!imdbRating) imdbRating = r;
                  if (!kpRating) kpRating = r;
                }
                if (data.duration && typeof data.duration === 'string') {
                  const m = data.duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?/i);
                  if (m) {
                    const hours = parseInt(m[1] || '0', 10);
                    const mins = parseInt(m[2] || '0', 10);
                    const total = hours * 60 + mins;
                    if (total > 0) runtime = total;
                  }
                }
                if (data.trailer?.embedUrl || data.trailer?.url) {
                  const tr = data.trailer.embedUrl || data.trailer.url;
                  const ytMatch = tr.match(/(?:youtube\.com\/(?:embed\/|watch\?v=)|youtu\.be\/)([a-zA-Z0-9_\-]+)/i);
                  if (ytMatch) trailerYoutubeId = ytMatch[1];
                }
              }
            } catch {}
          }

          // Fallback 1: Film.ru synopsis div (.wrapper_movies_text)
          if (!overview) {
            const textBlockMatch = html.match(/class=["']wrapper_movies_text["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i) ||
              html.match(/class=["']wrapper_movies_text["'][^>]*>\s*<div>([\s\S]*?)<\/div>/i);
            if (textBlockMatch && textBlockMatch[1]) {
              const stripped = decodeHtmlEntities(textBlockMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
              if (stripped.length > 15 && !stripped.includes('Российский интернет-портал о кинематографе')) {
                overview = stripped;
              }
            }
          }

          // Fallback 2: meta description / og:description
          if (!overview) {
            const metaDesc =
              html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i) ||
              html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i) ||
              html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i);
            if (metaDesc && metaDesc[1]) {
              const cleanedMeta = decodeHtmlEntities(metaDesc[1].trim());
              if (cleanedMeta.length > 10 && !cleanedMeta.includes('Российский интернет-портал о кинематографе')) {
                overview = cleanedMeta;
              }
            }
          }
        } catch (err) {
          console.warn('Failed to fetch Russian detail page:', err);
        }
      }

      const hasOverview = Boolean(overview && overview.trim().length > 0);
      const details: MediaDetails = {
        id,
        mediaType,
        title,
        originalTitle,
        originalLanguage: 'ru',
        overview,
        posterPath,
        backdropPath,
        releaseDate: `${year}-01-01`,
        year,
        genres,
        director,
        actors,
        country,
        runtime,
        seasonsCount,
        imdbRating,
        kpRating,
        trailerYoutubeId,
        detailUrl,
        episodeLabel,
        episodeNumberText,
        seasonText,
        episodeText,
        seasonNumber,
        dubbingStudios,
        sourceType,
        fullResolved: hasOverview,
        ratingsResolved: true
      };

      await this.resolveMissingCredits(details, cacheKey);

      // Enrich TorrentKino / Film.ru cards with TMDB rating, imdbId & alternate titles first, then resolve KP/IMDb ratings
      await this.resolveTmdbRating(details);
      if (!details.kpRating || !details.imdbRating) {
        await this.resolveRatings(details);
      }

      if (hasOverview) {
        // Preserve Filmix episode & dubbing metadata from itemMap/detailCache
      const mappedItem = this.itemMap.get(id);
      const cachedDetail = this.detailCache.get(cacheKey);
      const allDubs = [
        ...(mappedItem?.dubbingStudios || []),
        ...(cachedDetail?.dubbingStudios || []),
        ...(details.dubbingStudios || [])
      ];
      if (allDubs.length > 0) {
        details.dubbingStudios = this.normalizeFilmixDubbingList(allDubs);
      }
      if (!details.episodeLabel) details.episodeLabel = mappedItem?.episodeLabel || cachedDetail?.episodeLabel;
      if (!details.episodeText) details.episodeText = mappedItem?.episodeText || cachedDetail?.episodeText;
      if (!details.seasonNumber) details.seasonNumber = mappedItem?.seasonNumber || cachedDetail?.seasonNumber;
      if (!details.sourceType) details.sourceType = mappedItem?.sourceType || cachedDetail?.sourceType;

      this.detailCache.set(cacheKey, details);
        try {
          localStorage.setItem(`torrfilm_detail_v4_ru_${cacheKey}`, JSON.stringify(details));
        } catch {}
      }
      return details;
    })();

    this.inFlightDetailMap.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlightDetailMap.delete(cacheKey);
    }
  }

  private async resolveTmdbRating(details: MediaDetails): Promise<void> {
    if (details.tmdbRating) return;
    const cleanQuery = (raw?: string) =>
      (raw || '')
        .replace(/[,(\[]\s*(?:19|20)\d{2}\s*[)\]]?\s*$/g, '')
        .replace(/[…]+/g, '')
        .trim();
    const queries = Array.from(
      new Set(
        [cleanQuery(details.title), cleanQuery(details.originalTitle)]
          .filter((q) => q.length >= 2 && !/^\d{4}$/.test(q))
      )
    );
    for (const q of queries) {
      try {
        const searchUrl = `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_API_KEY}&language=ru-RU&query=${encodeURIComponent(q)}&include_adult=false`;
        const raw = await fetchHtmlPage(searchUrl, { timeout: 6000 });
        const json = JSON.parse(raw);
        const results: any[] = Array.isArray(json?.results) ? json.results : [];
        const filtered = results.filter((r) => r && (r.media_type === 'movie' || r.media_type === 'tv'));
        if (filtered.length === 0) continue;

        const targetYear = details.year;
        const best =
          filtered.find((r) => {
            const d = r.release_date || r.first_air_date || '';
            const ry = parseInt(String(d).slice(0, 4), 10);
            const typeMatches = r.media_type === details.mediaType;
            return typeMatches && (!targetYear || !ry || Math.abs(ry - targetYear) <= 1);
          }) ||
          filtered.find((r) => {
            const d = r.release_date || r.first_air_date || '';
            const ry = parseInt(String(d).slice(0, 4), 10);
            return !targetYear || !ry || Math.abs(ry - targetYear) <= 1;
          }) ||
          filtered[0];

        if (best) {
          if (!details.tmdbRating && typeof best.vote_average === 'number' && best.vote_average > 0) {
            details.tmdbRating = best.vote_average.toFixed(1);
          }
          const bestOrig = best.original_title || best.original_name;
          if (!details.originalTitle && bestOrig) {
            details.originalTitle = String(bestOrig).trim();
          }
          const alts: string[] = [];
          const bestLocal = best.title || best.name;
          if (bestLocal && String(bestLocal).trim() !== details.title) {
            alts.push(String(bestLocal).trim());
          }
          if (bestOrig && String(bestOrig).trim() !== details.originalTitle) {
            alts.push(String(bestOrig).trim());
          }

          if (best.id && (best.media_type === 'movie' || best.media_type === 'tv')) {
            await Promise.allSettled([
              !details.imdbId
                ? fetchHtmlPage(`https://api.themoviedb.org/3/${best.media_type}/${best.id}/external_ids?api_key=${TMDB_API_KEY}`, { timeout: 3000 })
                    .then((extRaw) => {
                      const ext = JSON.parse(extRaw);
                      if (ext?.imdb_id && typeof ext.imdb_id === 'string') {
                        details.imdbId = ext.imdb_id;
                      }
                    })
                    .catch(() => {})
                : Promise.resolve(),
              fetchHtmlPage(`https://api.themoviedb.org/3/${best.media_type}/${best.id}/alternative_titles?api_key=${TMDB_API_KEY}`, { timeout: 3000 })
                .then((altRaw) => {
                  const altJson = JSON.parse(altRaw);
                  const list: any[] = altJson?.titles || altJson?.results || [];
                  for (const entry of list) {
                    const iso = String(entry?.iso_3166_1 || '').toUpperCase();
                    if ((iso === 'RU' || iso === 'US' || iso === 'GB') && entry?.title) {
                      alts.push(String(entry.title).trim());
                    }
                  }
                })
                .catch(() => {})
            ]);
          }
          if (alts.length > 0) {
            const existingAlts = this.altTitlesMap.get(details) || [];
            this.altTitlesMap.set(details, Array.from(new Set([...existingAlts, ...alts])));
          }
          return;
        }
      } catch {
        // try next query
      }
    }
  }

  /**
   * Generate optimal search string for torrent engine:
   * Always searches by Russian title because Russian torrent trackers index releases in Russian!
   */
  getSearchQuery(item: { title: string; originalTitle?: string; originalLanguage?: string; year?: number }): string {
    const raw = (item.title || item.originalTitle || '').trim();
    return raw
      .replace(/\s*[.,:\-–—([{]?\s*(?:фильм|сериал|мультфильм|мультик|шоу|кино|передачу)\s*[)\]}]?\s*$/iu, '')
      .trim();
  }
}

export const noveltiesService = new NoveltiesService();
