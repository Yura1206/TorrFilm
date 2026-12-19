import type { TorrentResult } from '../shared/types';
import { APP_USER_AGENT, fetchHtmlPage } from './http-client';
import { TVStorage } from './storage';
import {
  extractDynamicRange,
  extractReleaseFilename,
  hasExplicitSdr,
} from '../lib/metadata';
import { setCachedRange } from '../lib/range-cache';
import { extractCountryFromText, formatCountries } from '../lib/countries';

const magnetInFlight = new Map<string, Promise<string | null>>();

/**
 * Resolves a release's magnet link with in-flight deduplication across UI pre-warm and play clicks.
 */
export async function resolveTorrentMagnet(item: TorrentResult): Promise<string | null> {
  if (item.magnetUrl && item.magnetUrl.startsWith('magnet:?')) {
    return item.magnetUrl;
  }

  const existing = magnetInFlight.get(item.id);
  if (existing) {
    return existing;
  }

  const task = (async (): Promise<string | null> => {
    // 1. TorrentKino API source
    if (item.providerId === 'torrentkino' && item.providerItemId) {
      try {
        const res = await fetchHtmlPage(`https://torrentkino.org/api/sources/${item.providerItemId}`, {
          headers: { Accept: 'application/json' },
          timeout: 1800,
        });
        const data = JSON.parse(res);
        if (data?.magnetUrl) {
          const clean = String(data.magnetUrl).replace(/&amp;/g, '&');
          item.magnetUrl = clean;
          return clean;
        }
      } catch {}
    }

    // 2. Topic page extraction (MegaPeer, NNMClub, RuTor, RuTracker, etc.)
    if (item.pageUrl) {
      try {
        const encoding =
          item.providerId === 'nnmclub' || item.providerId === 'megapeer' || item.providerId === 'rutracker'
            ? 'win1251'
            : 'utf8';
        const headers: Record<string, string> = {};
        if (item.providerId === 'rutracker') {
          const settings = TVStorage.getSettings();
          const auth = settings.rutrackerAuth;
          if (auth?.authorized && auth.cookie && auth.authMode !== 'DIRECT') {
            headers['Cookie'] = auth.cookie;
            headers['User-Agent'] = auth.userAgent || APP_USER_AGENT;
          }
        }
        const html = await fetchHtmlPage(item.pageUrl, {
          encoding,
          headers,
          timeout: item.providerId === 'rutracker' ? 4500 : 1800
        });

        if (!item.country) {
          const parsedCountry = extractCountryFromText(html);
          if (parsedCountry) {
            const cleanC = formatCountries(parsedCountry, 2);
            if (cleanC) item.country = cleanC;
          }
        }

        const fn = extractReleaseFilename(html);
        if (fn) {
          item.releaseFilename = fn;
          if (!item.dynamicRange || item.dynamicRange === 'unknown') {
            const range = hasExplicitSdr(fn) ? 'sdr' : extractDynamicRange(fn);
            if (range && range !== 'unknown') {
              item.dynamicRange = range;
              setCachedRange(item.id, range, fn, range !== 'sdr' || hasExplicitSdr(fn));
            }
          }
        }

        const m = html.match(/magnet:\?[^"'\s<>]+/i);
        if (m && m[0]) {
          const clean = m[0].replace(/&amp;/g, '&');
          item.magnetUrl = clean;
          return clean;
        }
      } catch {}
    }

    return item.magnetUrl || null;
  })().finally(() => {
    magnetInFlight.delete(item.id);
  });

  magnetInFlight.set(item.id, task);
  return task;
}
