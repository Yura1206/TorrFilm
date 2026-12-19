import type { DynamicRange, Resolution, TorrentResult } from '../shared/types';
import {
  detectContentType,
  extractDnFromMagnet,
  extractDynamicRange,
  extractReleaseFilename,
  extractResolution,
  extractSeason,
  extractSeasonEnd,
  formatBytes,
  hasExplicitSdr,
  isVideoRelease,
  parseSizeBytes,
  relevanceFor,
  safeMatchAll,
  titleFromRelease
} from '../lib/metadata';
import { APP_USER_AGENT, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';
import { fetchHtmlPage } from '../services/http-client';
import { getCachedRange, setCachedRange } from '../lib/range-cache';

const BASE_URL = 'https://torrentkino.org';

interface SearchItem {
  kinopoiskId?: string;
  slug: string;
  title: string;
  originalTitle?: string;
  year?: number;
  contentType?: string;
  releaseYears?: Array<{ start?: number | null; end?: number | null }>;
}

interface SearchResponse {
  results?: SearchItem[];
}

interface RawTorrentItem {
  id: number;
  quality?: string;
  qualityLabel?: string;
  size?: string;
  seeds?: number;
  peers?: number;
  translation?: string;
  seasonStart?: number | null;
  seasonEnd?: number | null;
  episodeStart?: number | null;
  episodeEnd?: number | null;
  episodesTotal?: number | null;
  sortedStudios?: string[];
  torrentPath?: string;
}

function createTimeoutSignal(ms: number, parentSignal?: AbortSignal): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Timeout')), ms);
  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener('abort', () => {
        clearTimeout(timer);
        controller.abort(parentSignal.reason);
      }, { once: true });
    }
  }
  return controller.signal;
}

export class TorrentKinoProvider implements TorrentProvider {
  readonly id = 'torrentkino';
  readonly name = 'TorrentKino';

  async check(signal?: AbortSignal): Promise<void> {
    try {
      await fetchHtmlPage(`${BASE_URL}/api/search?q=test`, {
        signal: signal ?? AbortSignal.timeout(6000),
        headers: {
          'Accept': 'application/json'
        }
      });
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(
        error instanceof Error ? error.message : 'Сетевая ошибка',
        'Источник TorrentKino недоступен'
      );
    }
  }

  async search({ query, page, signal, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    if (page > 0) return [];

    const cleanQ = query
      .replace(/\s*[.,:\-–—([{]?\s*(?:фильм|сериал|мультфильм|мультик|шоу|кино|передачу)\s*[)\]}]?\s*$/iu, '')
      .trim();
    const encoded = encodeURIComponent(cleanQ || query.trim());
    let searchData: SearchResponse;
    try {
      const jsonStr = await fetchHtmlPage(`${BASE_URL}/api/search?q=${encoded}`, {
        signal,
        headers: {
          'Accept': 'application/json'
        }
      });
      searchData = JSON.parse(jsonStr) as SearchResponse;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError(error instanceof Error ? error.message : 'Сетевая ошибка', 'Не удалось выполнить поиск на TorrentKino');
    }

    const films = (searchData.results || []).slice(0, 5);
    if (!films.length) return [];

    const allReleases: TorrentResult[] = [];

    await mapConcurrent(films, 5, async (film) => {
      if (signal.aborted) return;
      try {
        const pageUrl = `${BASE_URL}/films/${film.slug}`;
        const html = await fetchPage(pageUrl, signal, 'utf8');

        const torrents: RawTorrentItem[] = [];
        const rscMatches = safeMatchAll(html, /self\.__next_f\.push\(\[1,\s*"([\s\S]*?)"\]\)/g);

        for (const m of rscMatches) {
          const raw = m[1];
          if (!raw.includes('/api/torrents/')) continue;
          const unescaped = raw.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
          const objects = unescaped.match(/\{"id":\d+,[^{}]+,"torrentPath":"\/api\/torrents\/[^"]+"\}/g);
          if (objects) {
            for (const objStr of objects) {
              try {
                const item = JSON.parse(objStr) as RawTorrentItem;
                if (item.id && item.torrentPath) {
                  torrents.push(item);
                }
              } catch (_) {}
            }
          }
        }

        if (!torrents.length && html.includes('/api/torrents/')) {
          const unescaped = html.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
          const objects = unescaped.match(/\{"id":\d+,[^{}]+,"torrentPath":"\/api\/torrents\/[^"]+"\}/g);
          if (objects) {
            for (const objStr of objects) {
              try {
                const item = JSON.parse(objStr) as RawTorrentItem;
                if (item.id && item.torrentPath) {
                  torrents.push(item);
                }
              } catch (_) {}
            }
          }
        }

        // Pre-resolve dynamic range for 4K / UHD torrents before creating results
        const uhdCandidates = torrents.filter((t) => {
          if (!t.torrentPath) return false;
          const isUhd = t.quality === '4K' || (t.qualityLabel && /2160|uhd|4k/i.test(t.qualityLabel));
          if (!isUhd) return false;
          const labelText = [t.qualityLabel, t.quality].filter(Boolean).join(' ');
          const hasExplicitTagInLabel =
            hasExplicitSdr(labelText) ||
            /\b(?:dv|dovi|dolby\s*vision|hdr10\+|hdr10|hdr|hlg|10\s*bit|10\s*бит)\b/i.test(labelText);
          return !hasExplicitTagInLabel;
        });

        // 1. Check local cache (0ms)
        const unverifiedUhd: RawTorrentItem[] = [];
        for (const t of uhdCandidates) {
          const cacheId = `torrentkino:${film.slug}:${t.id}`;
          const cached = getCachedRange(cacheId);
          if (cached && cached.range !== 'unknown' && (cached.range !== 'sdr' || cached.verified)) {
            (t as any).resolvedRange = cached.range;
            if (cached.fn) (t as any).resolvedFilename = cached.fn;
            continue;
          }
          unverifiedUhd.push(t);
        }

        // 2. Fetch .torrent header + /api/sources/{id} MediaInfo fallback when filename lacks HDR/SDR tags
        if (unverifiedUhd.length > 0 && !signal.aborted) {
          await mapConcurrent(unverifiedUhd.slice(0, 16), 4, async (t) => {
            if (signal.aborted || !t.torrentPath) return;
            const cacheId = `torrentkino:${film.slug}:${t.id}`;
            let fn: string | null = null;
            let torrentHeaderText = '';
            let videoSpec = '';

            try {
              const tRes = await fetchHtmlPage(`${BASE_URL}${t.torrentPath}`, {
                headers: { Range: 'bytes=0-16384' },
                timeout: 3500,
                signal
              });
              if (tRes) {
                const piecesIdx = tRes.indexOf('6:pieces');
                torrentHeaderText = (piecesIdx > 0 ? tRes.slice(0, piecesIdx) : tRes.slice(0, 16384))
                  .replace(/\d+:/g, ' ');
                fn = extractReleaseFilename(tRes);
                if (fn) (t as any).resolvedFilename = fn;
              }
            } catch (_) {}

            const fnRange = fn ? extractDynamicRange(fn) : 'sdr';
            const headerRange = torrentHeaderText ? extractDynamicRange(torrentHeaderText) : 'sdr';
            const fnExplicitSdr = hasExplicitSdr(fn || '') || hasExplicitSdr(torrentHeaderText);

            // If .torrent filename & file list don't explicitly state DV/HDR or SDR/8bit (e.g. "Гангстерленд - 2 сезон_4K_RHS"),
            // inspect /api/sources/{id} MediaInfo video string (which specifies "10 бит" vs "8 бит" / "SDR")
            if (fnRange === 'sdr' && headerRange === 'sdr' && !fnExplicitSdr && !signal.aborted) {
              try {
                const srcRes = await fetchHtmlPage(`${BASE_URL}/api/sources/${t.id}`, {
                  headers: { Accept: 'application/json' },
                  timeout: 2000,
                  signal
                });
                const srcObj = JSON.parse(srcRes);
                if (srcObj?.video) {
                  videoSpec = String(srcObj.video);
                }
              } catch (_) {}
            }

            const combinedTech = [t.qualityLabel, t.quality, fn, torrentHeaderText, videoSpec].filter(Boolean).join(' ');
            if (combinedTech) {
              const resolved = extractDynamicRange(combinedTech);
              (t as any).resolvedRange = resolved;
              const isConfirmed = resolved !== 'sdr' || hasExplicitSdr(combinedTech);
              setCachedRange(cacheId, resolved, fn || undefined, isConfirmed);
            }
          });
        }

        for (let i = 0; i < torrents.length; i++) {
          const t = torrents[i];
          const defaultRawTitle = [
            film.title,
            film.originalTitle ? `/ ${film.originalTitle}` : '',
            film.year ? `(${film.year})` : '',
            t.seasonStart ? `[Сезон ${t.seasonStart}${t.seasonEnd && t.seasonEnd !== t.seasonStart ? '-' + t.seasonEnd : ''}]` : '',
            t.qualityLabel || t.quality,
            t.translation ? `[${t.translation}]` : ''
          ].filter(Boolean).join(' ');
          const rawTitle = defaultRawTitle;

          if (!isVideoRelease(rawTitle) && !isVideoRelease(defaultRawTitle)) continue;

          const parsedTitle = titleFromRelease(defaultRawTitle);
          const title = parsedTitle.title;
          const alternatives = Array.from(new Set([...parsedTitle.alternatives, ...(film.originalTitle ? [film.originalTitle] : [])]));
          const sizeBytes = parseSizeBytes(t.size);
          const sizeLabel = sizeBytes ? formatBytes(sizeBytes) : (t.size || 'Не указан');
          const isSeries = film.contentType === 'tv-series' || film.contentType === 'mini-series' || t.seasonStart != null;
          const detectedType = detectContentType(`${film.title || ''} ${rawTitle}`);
          const contentType = detectedType === 'reality' ? 'reality' : (isSeries ? 'series' : 'movie');
          const season = t.seasonStart ?? extractSeason(rawTitle) ?? extractSeason(defaultRawTitle);

          const techString = [t.qualityLabel, t.quality, t.translation, rawTitle, defaultRawTitle].filter(Boolean).join(' ');
          let resolution: Resolution = 'unknown';
          if (t.quality) {
            resolution = extractResolution(t.quality, qualityAliases);
          }
          if (resolution === 'unknown' && t.qualityLabel) {
            resolution = extractResolution(t.qualityLabel, qualityAliases);
          }
          if (resolution === 'unknown') {
            resolution = extractResolution(rawTitle, qualityAliases);
          }
          const dynamicRange: DynamicRange = (t as any).resolvedRange || extractDynamicRange(techString);
          const releaseFilename: string | undefined = (t as any).resolvedFilename;
          const fnYearMatch = releaseFilename?.match(/\b(19\d{2}|20\d{2})\b/);
          const fnYear = fnYearMatch ? parseInt(fnYearMatch[1], 10) : undefined;
          const resolvedYear =
            isSeries && season && season > 1 && fnYear && (!film.year || fnYear >= film.year)
              ? fnYear
              : (film.year || parsedTitle.year);

          allReleases.push({
            id: `torrentkino:${film.slug}:${t.id}`,
            providerId: 'torrentkino',
            providerName: 'TorrentKino',
            providerItemId: String(t.id),
            rawTitle,
            title,
            alternativeTitles: film.originalTitle ? [film.originalTitle] : [],
            year: resolvedYear,
            yearEnd: film.releaseYears?.[0]?.end || parsedTitle.yearEnd,
            contentType,
            season,
            seasonEnd: t.seasonEnd ?? extractSeasonEnd(rawTitle),
            resolution,
            dynamicRange,
            releaseFilename,
            languageStatus: 'confirmed',
            sizeBytes,
            sizeLabel,
            seeds: t.seeds ?? 0,
            leeches: t.peers ?? 0,
            pageUrl: `${BASE_URL}/films/${film.slug}#torrent-${t.id}`,
            torrentUrl: `${BASE_URL}${t.torrentPath}`,
            magnetUrl: undefined, // Resolved on-demand in App.tsx ensureMagnetResolved
            relevance: relevanceFor(query, title, alternatives, rawTitle),
            posterUrl: `https://torrentkino.org/images/posters/${film.slug}.webp`
          });
        }
      } catch (_) {}
    });

    return allReleases;
  }
}
