import type { AppSettings, DynamicRange, ProviderState, SearchRequest, SearchResponse, TorrentResult } from '../shared/types';
import { TVStorage } from './storage';
import {
  exactTitleMatches,
  isVideoRelease,
  normalTitleMatches,
  alignTitleWithQuery,
  extractReleaseFilename,
  extractDnFromMagnet,
  extractDynamicRange,
  hasExplicitSdr
} from '../lib/metadata';
import { interleaveResultsByProvider } from '../lib/filter-engine';
import { getCachedRange, setCachedRange } from '../lib/range-cache';
import { mapConcurrent, type TorrentProvider } from '../providers/provider';
import { fetchHtmlPage } from './http-client';

async function enrichItemsDynamicRange(items: TorrentResult[], signal?: AbortSignal): Promise<void> {
  // Phase 1: Fast zero-cost synchronous enrichment (0ms, no network calls)
  for (const item of items) {
    // 0. Fast check if rawTitle explicitly specifies SDR
    if (hasExplicitSdr(item.rawTitle) || hasExplicitSdr(item.title) || (item.releaseFilename && hasExplicitSdr(item.releaseFilename))) {
      item.dynamicRange = 'sdr';
      setCachedRange(item.id, 'sdr', undefined, true);
      continue;
    }

    // 1. Check compact memory/disk cache first (never trust unverified fallback SDR)
    const cached = getCachedRange(item.id);
    if (cached) {
      if (cached.fn && !item.releaseFilename) {
        item.releaseFilename = cached.fn;
      }
      if (
        cached.range !== 'unknown' &&
        (cached.range !== 'sdr' ||
          cached.verified ||
          hasExplicitSdr(item.rawTitle) ||
          hasExplicitSdr(item.title) ||
          (cached.fn && hasExplicitSdr(cached.fn)))
      ) {
        item.dynamicRange = cached.range;
        continue;
      }
    }

    // 2. Fast check if magnet dn already specifies authoritative dynamic range (0ms, no network)
    if (item.magnetUrl) {
      const dn = extractDnFromMagnet(item.magnetUrl);
      if (dn) {
        if (!item.releaseFilename) {
          item.releaseFilename = dn;
        }
        if (hasExplicitSdr(dn)) {
          item.dynamicRange = 'sdr';
          setCachedRange(item.id, 'sdr', dn, true);
          continue;
        }
        const mRange = extractDynamicRange(dn);
        if (mRange && mRange !== 'unknown' && mRange !== 'sdr') {
          item.dynamicRange = mRange;
          setCachedRange(item.id, mRange, dn, true);
          continue;
        }
      }
    }

    // 3. Fallback from rawTitle / title / releaseFilename
    const searchString = [item.rawTitle, item.title, item.releaseFilename].filter(Boolean).join(' ');
    const titleRange = extractDynamicRange(searchString);
    if (titleRange && titleRange !== 'unknown') {
      item.dynamicRange = titleRange;
    }
  }

  if (signal?.aborted) return;

  // Phase 2: Lightweight network check for items that lack confirmed HDR/DV
  // Prioritize 4K / UHD items FIRST: almost all 4K releases are HDR/DV,
  // but tracker tables frequently only say "WEB-DL 2160p".
  const uhdNeedsNetwork = items.filter((item) => {
    if (item.dynamicRange && item.dynamicRange !== 'unknown' && item.dynamicRange !== 'sdr') {
      return false; // Already confirmed HDR, HDR10+, or Dolby Vision
    }
    if (hasExplicitSdr(item.rawTitle) || hasExplicitSdr(item.title) || (item.releaseFilename && hasExplicitSdr(item.releaseFilename))) {
      return false;
    }
    if (item.providerId === 'torrentkino' && item.releaseFilename) {
      return false;
    }
    const isUhd = item.resolution === '2160p' || /4k|2160|uhd/i.test(item.rawTitle);
    return Boolean(isUhd && (item.torrentUrl || item.pageUrl));
  });

  const otherNeedsNetwork = items.filter((item) => {
    if (item.dynamicRange && item.dynamicRange !== 'unknown' && item.dynamicRange !== 'sdr') {
      return false;
    }
    if (hasExplicitSdr(item.rawTitle) || hasExplicitSdr(item.title) || (item.releaseFilename && hasExplicitSdr(item.releaseFilename))) {
      return false;
    }
    if (item.providerId === 'torrentkino' && item.releaseFilename) {
      return false;
    }
    const isUhd = item.resolution === '2160p' || /4k|2160|uhd/i.test(item.rawTitle);
    if (isUhd) return false;
    const size = item.sizeBytes ?? 0;
    const isLargeRip = size >= 5_000_000_000;
    const is1080p = item.resolution === '1080p' || item.resolution === '1440p';
    return Boolean((isLargeRip || is1080p) && (item.torrentUrl || item.pageUrl));
  });

  // Check top unconfirmed 4K items (up to 6) + top large 1080p items (up to 2) without flooding slower TV sockets
  const targets = [...uhdNeedsNetwork.slice(0, 6), ...otherNeedsNetwork.slice(0, 2)];
  if (!targets.length) return;

  await mapConcurrent(targets, 8, async (item) => {
    if (signal?.aborted) return;
    try {
      const fetchUrl = item.torrentUrl || item.pageUrl;
      if (!fetchUrl) return;
      const torrentRes = await fetchHtmlPage(fetchUrl, {
        headers: { Range: 'bytes=0-4000' },
        timeout: 1500,
        signal
      });
      if (torrentRes) {
        const fn = extractReleaseFilename(torrentRes);
        if (fn) {
          item.releaseFilename = fn;
          const range = extractDynamicRange(fn);
          if (range && range !== 'unknown') {
            item.dynamicRange = range;
            setCachedRange(item.id, range, fn, range !== 'sdr' || hasExplicitSdr(fn));
          }
        }
      }
    } catch (_) {}
  });
}

/**
 * Infers missing season numbers for single-year series/reality releases
 * using consensus (year -> season) from other results in the same search.
 */
function inferMissingSeasonAndYear(items: TorrentResult[]): void {
  const yearSeasonCounts = new Map<number, Map<number, number>>();
  const seasonYearCounts = new Map<number, Map<number, number>>();

  for (const item of items) {
    if (!item.year || (item.yearEnd && item.yearEnd !== item.year)) continue;
    if (item.season === undefined || (item.seasonEnd && item.seasonEnd !== item.season)) continue;
    if (item.season < 1 || item.season > 60) continue;

    // TorrentKino sets the series premiere year on every season, so skip its season > 1 items from voting
    if (item.providerId === 'torrentkino' && item.season > 1) continue;

    let counts = yearSeasonCounts.get(item.year);
    if (!counts) {
      counts = new Map<number, number>();
      yearSeasonCounts.set(item.year, counts);
    }
    counts.set(item.season, (counts.get(item.season) ?? 0) + 1);

    let yCounts = seasonYearCounts.get(item.season);
    if (!yCounts) {
      yCounts = new Map<number, number>();
      seasonYearCounts.set(item.season, yCounts);
    }
    yCounts.set(item.year, (yCounts.get(item.year) ?? 0) + 1);
  }

  const yearToSeason = new Map<number, number>();
  for (const [year, counts] of yearSeasonCounts.entries()) {
    let bestSeason: number | undefined;
    let bestCount = 0;
    let isTie = false;
    for (const [season, count] of counts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestSeason = season;
        isTie = false;
      } else if (count === bestCount) {
        isTie = true;
      }
    }
    if (bestSeason !== undefined && !isTie) {
      yearToSeason.set(year, bestSeason);
    }
  }

  const seasonToYear = new Map<number, number>();
  for (const [season, counts] of seasonYearCounts.entries()) {
    let bestYear: number | undefined;
    let bestCount = 0;
    let isTie = false;
    for (const [year, count] of counts.entries()) {
      if (count > bestCount) {
        bestCount = count;
        bestYear = year;
        isTie = false;
      } else if (count === bestCount) {
        isTie = true;
      }
    }
    if (bestYear !== undefined && !isTie) {
      seasonToYear.set(season, bestYear);
    }
  }

  // If the earliest known (year -> season) is Season 2 and there is a single earlier year without explicit seasons, infer Season 1
  if (yearToSeason.size > 0) {
    const minKnownYear = Math.min(...yearToSeason.keys());
    if (yearToSeason.get(minKnownYear) === 2) {
      const earlierYears = new Set<number>();
      for (const item of items) {
        if (
          (item.contentType === 'series' || item.contentType === 'reality') &&
          item.season === undefined &&
          item.year !== undefined &&
          (!item.yearEnd || item.yearEnd === item.year) &&
          item.year < minKnownYear
        ) {
          earlierYears.add(item.year);
        }
      }
      if (earlierYears.size === 1) {
        const firstYear = Array.from(earlierYears)[0];
        if (minKnownYear - firstYear <= 2) {
          yearToSeason.set(firstYear, 1);
          if (!seasonToYear.has(1)) {
            seasonToYear.set(1, firstYear);
          }
        }
      }
    }
  }

  if (yearToSeason.size === 0 && seasonToYear.size === 0) return;

  for (const item of items) {
    if (item.contentType !== 'series' && item.contentType !== 'reality') continue;

    if (item.season === undefined && item.year !== undefined && (!item.yearEnd || item.yearEnd === item.year)) {
      const inferred = yearToSeason.get(item.year);
      if (inferred !== undefined) {
        item.season = inferred;
      }
    }

    const shouldOverrideTkSeasonYear =
      item.providerId === 'torrentkino' &&
      item.season !== undefined &&
      item.season > 1 &&
      (!item.seasonEnd || item.seasonEnd === item.season);

    if ((item.year === undefined || shouldOverrideTkSeasonYear) && item.season !== undefined && (!item.seasonEnd || item.seasonEnd === item.season)) {
      const inferredYear = seasonToYear.get(item.season);
      if (inferredYear !== undefined && (!item.year || inferredYear >= item.year)) {
        item.year = inferredYear;
      }
    }

    if (item.providerId === 'torrentkino' && item.season !== undefined && item.seasonEnd && item.seasonEnd > item.season && !item.yearEnd) {
      const inferredEndYear = seasonToYear.get(item.seasonEnd);
      if (inferredEndYear !== undefined && (!item.year || inferredEndYear >= item.year)) {
        item.yearEnd = inferredEndYear;
      }
    }
  }
}

export type SearchProgressCallback = (payload: {
  requestId: string;
  batch: TorrentResult[];
  providerState: ProviderState;
}) => void;

export class TVSearchEngine {
  private active = new Map<string, AbortController>();
  private providersPromise: Promise<TorrentProvider[]> | null = null;

  constructor(private getSettings: () => AppSettings) {}

  preloadProviders(): void {
    this.ensureProviders().catch(() => {});
  }

  private ensureProviders(): Promise<TorrentProvider[]> {
    if (!this.providersPromise) {
      this.providersPromise = Promise.all([
        import('../providers/rutor').then((m) => new m.RutorProvider()),
        import('../providers/nnmclub').then((m) => new m.NnmClubProvider()),
        import('../providers/megapeer').then((m) => new m.MegapeerProvider()),
        import('../providers/torrentkino').then((m) => new m.TorrentKinoProvider()),
        import('../providers/rutracker').then((m) => new m.RuTrackerProvider())
      ]);
    }
    return this.providersPromise;
  }

  cancel(requestId: string): void {
    const existing = this.active.get(requestId);
    if (existing) {
      existing.abort();
      this.active.delete(requestId);
    }
  }

  cancelAll(): void {
    for (const [id, controller] of this.active.entries()) {
      try {
        controller.abort();
      } catch (ignored) {}
    }
    this.active.clear();
  }

  async search(request: SearchRequest, onProgress?: SearchProgressCallback): Promise<SearchResponse> {
    this.cancel(request.requestId);
    const controller = new AbortController();
    this.active.set(request.requestId, controller);
    const settings = this.getSettings();
    const providers = await this.ensureProviders();

    let rutrackerAuth = settings.rutrackerAuth;
    if (rutrackerAuth?.authorized && rutrackerAuth.authMode === 'DIRECT') {
      TVStorage.clearRuTrackerAuth();
      rutrackerAuth = { authorized: false };
    }
    const isRuTrackerReady = Boolean(rutrackerAuth?.authorized && rutrackerAuth?.cookie);

    const configured = providers.map((provider): { provider: TorrentProvider; state: ProviderState } => {
      const savedProvider = settings.providers.find((p) => p.id === provider.id);
      let enabled = savedProvider?.enabled ?? true;
      let status: ProviderState['status'] = enabled ? 'searching' : 'disabled';
      let message = enabled ? undefined : savedProvider?.note;

      if (provider.id === 'rutracker' && enabled && !isRuTrackerReady) {
        enabled = false;
        status = 'disabled';
        message = 'Требуется вход в настройках';
      }

      return {
        provider,
        state: {
          id: provider.id,
          name: provider.name,
          enabled,
          status,
          message,
          requiresAuth: savedProvider?.requiresAuth ?? provider.id === 'rutracker',
          authorized: provider.id === 'rutracker' ? isRuTrackerReady : savedProvider?.authorized
        }
      };
    });

    const activeTasks = configured
      .filter(({ state }) => state.enabled)
      .map(async ({ provider, state }) => {
        let rawResults: TorrentResult[] = [];
        let lastError: any = null;

        // Perform search with 1 automatic retry on transient network errors
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            rawResults = await provider.search({
              query: request.query,
              page: request.page ?? 0,
              signal: controller.signal,
              exact: request.exact,
              qualityAliases: settings.qualityAliases || [],
              rutrackerAuth: provider.id === 'rutracker' ? rutrackerAuth : undefined
            });
            lastError = null;
            break;
          } catch (error: any) {
            lastError = error;
            if (controller.signal.aborted) throw error;
            if (attempt === 1) {
              await new Promise((r) => setTimeout(r, 150));
            }
          }
        }

        if (lastError) {
          state.status = 'error';
          state.message = lastError?.message || 'Ошибка поиска';
          if (!controller.signal.aborted) {
            onProgress?.({
              requestId: request.requestId,
              batch: [],
              providerState: { ...state }
            });
          }
          return [];
        }

        try {
          state.status = 'ok';
          state.received = rawResults.length;

          const matches = rawResults.filter((item) => {
            // Only filter out if tracker explicitly reported 0 seeds AND 0 leeches.
            // If seeds are undefined (unreported by tracker) or >= 1 or leeches >= 1, keep it!
            if (item.seeds !== undefined && (item.seeds ?? 0) < 1 && (item.leeches ?? 0) < 1) return false;
            if (!isVideoRelease(item.rawTitle)) return false;
            const titleMatches = request.exact
              ? exactTitleMatches(request.query, item)
              : normalTitleMatches(request.query, item);
            return titleMatches && (request.contentType === 'all' || item.contentType === request.contentType);
          });

          // Align titles with user's search query (e.g. if release has multiple aliases like "Горилла / Телохранительница",
          // ensure the card displays the searched title "Телохранительница" so poster & title match)
          for (const item of matches) {
            const aligned = alignTitleWithQuery(item.title, item.alternativeTitles || [], request.query);
            item.title = aligned.title;
            item.alternativeTitles = aligned.alternatives;
          }

          // Enrich matches in advance BEFORE emitting to UI so cards never change or flicker later
          await enrichItemsDynamicRange(matches, controller.signal);

          if (!controller.signal.aborted) {
            onProgress?.({
              requestId: request.requestId,
              batch: matches,
              providerState: { ...state }
            });
          }

          return matches;
        } catch (error: any) {
          if (controller.signal.aborted) throw error;
          state.status = 'error';
          state.message = error?.message || 'Ошибка обработки раздач';
          if (!controller.signal.aborted) {
            onProgress?.({
              requestId: request.requestId,
              batch: [],
              providerState: { ...state }
            });
          }
          return [];
        }
      });

    const settled = await Promise.allSettled(activeTasks);
    this.active.delete(request.requestId);

    const allMatches = settled.flatMap((res) => (res.status === 'fulfilled' ? res.value : []));
    inferMissingSeasonAndYear(allMatches);

    const interleaved = interleaveResultsByProvider(allMatches);
    return {
      requestId: request.requestId,
      results: interleaved,
      providerStates: configured.map((c) => c.state),
      cancelled: controller.signal.aborted
    };
  }
}
