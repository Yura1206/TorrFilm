import * as cheerio from 'cheerio';
import type { TorrentResult } from '../shared/types';
import {
  detectContentType,
  extractDynamicRange,
  extractPart,
  extractResolution,
  extractSeason,
  extractSeasonEnd,
  formatBytes,
  isVideoRelease,
  normalTitleMatches,
  parseSizeBytes,
  relevanceFor,
  russianLanguageStatus,
  titleFromRelease
} from '../lib/metadata';
import {
  APP_USER_AGENT,
  encodeWin1251,
  extractRelevantHtmlBlock,
  fetchPage,
  ProviderError,
  type ProviderSearchOptions,
  type TorrentProvider
} from './provider';

export class RuTrackerProvider implements TorrentProvider {
  readonly id = 'rutracker';
  readonly name = 'RuTracker';

  async search({
    query,
    page,
    signal,
    exact,
    qualityAliases,
    rutrackerAuth
  }: ProviderSearchOptions): Promise<TorrentResult[]> {
    if (!rutrackerAuth?.authorized || !rutrackerAuth?.cookie) {
      throw new ProviderError('RuTracker auth required', 'Требуется вход в RuTracker');
    }

    const baseUrl = 'https://rutracker.org/forum';
    const encoded = encodeWin1251(query);
    const startOffset = page > 0 ? `&start=${page * 50}` : '';
    // o=10&s=2 sorts by seeders descending so top-seeded releases appear on page 0 (max 50 per page)
    const searchUrl = `${baseUrl}/tracker.php?nm=${encoded}&o=10&s=2${startOffset}`;

    const html = await fetchPage(searchUrl, signal, {
      method: 'GET',
      encoding: 'win1251',
      headers: {
        Cookie: rutrackerAuth.cookie,
        'User-Agent': rutrackerAuth.userAgent || APP_USER_AGENT,
        Referer: `${baseUrl}/tracker.php`
      }
    });

    if (!html) {
      throw new ProviderError('Empty RuTracker response', 'RuTracker временно недоступен');
    }

    if (/name=["']login_username["']/i.test(html) && !/id=["']tor-tbl["']/i.test(html)) {
      throw new ProviderError('RuTracker session expired', 'Сессия RuTracker истекла — войдите заново');
    }

    const htmlToParse = extractRelevantHtmlBlock(html, /viewtopic\.php\?t=\d+/i, {
      containerRegex: /<table[^>]+id=["']tor-tbl["'][^>]*>/i
    });
    const $ = cheerio.load(htmlToParse);
    const results: TorrentResult[] = [];

    $('#tor-tbl tbody tr').each((_, element) => {
      const row = $(element);
      if (row.find('th').length > 0) return;

      const titleLink = row.find('a.tLink').first();
      const rawTitle = titleLink.text().trim();
      const href = titleLink.attr('href');
      if (!rawTitle || !href) return;
      const category = row.find('td.f-name-col a, td.f-name a, a[href*="tracker.php?f="], a.gen.f').first().text().trim();
      if (!isVideoRelease(rawTitle, category)) return;

      const seedsText = row.find('b.seedmed, .seedmed').first().text().trim();
      const leechesText = row.find('td.leechmed').first().text().trim();
      const seeds = positiveNumber(seedsText);
      const leeches = positiveNumber(leechesText);
      if (seeds !== undefined && seeds < 1 && (leeches ?? 0) < 1) return;

      const { title, alternatives, year, yearEnd } = titleFromRelease(rawTitle);
      if (!exact && !normalTitleMatches(query, { title, alternativeTitles: alternatives, rawTitle })) {
        return;
      }

      const itemId = href.match(/[?&]t=(\d+)/u)?.[1];
      const sizeCell = row.find('td.tor-size').first();
      const rawBytesAttr = Number(sizeCell.attr('data-ts_text'));
      const sizeText = sizeCell.text().replace(/↓/g, '').trim();
      const sizeBytes =
        Number.isFinite(rawBytesAttr) && rawBytesAttr > 0 ? rawBytesAttr : parseSizeBytes(sizeText);

      const dateCell = row.find('td[data-ts_text]').last();
      const timestamp = Number(dateCell.attr('data-ts_text'));
      const torrentHref = row.find('a.dl-stub').first().attr('href');

      results.push({
        id: `${this.id}:${itemId ?? href}`,
        providerId: this.id,
        providerName: this.name,
        providerItemId: itemId,
        rawTitle,
        title,
        alternativeTitles: alternatives,
        year,
        yearEnd,
        contentType: detectContentType(rawTitle),
        season: extractSeason(rawTitle),
        seasonEnd: extractSeasonEnd(rawTitle),
        part: extractPart(rawTitle),
        resolution: extractResolution(rawTitle, qualityAliases),
        dynamicRange: extractDynamicRange(rawTitle),
        languageStatus: russianLanguageStatus(rawTitle),
        sizeBytes,
        sizeLabel: sizeBytes ? formatBytes(sizeBytes) : 'Не указано',
        seeds,
        leeches,
        publishedAt:
          Number.isFinite(timestamp) && timestamp > 100_000
            ? new Date(timestamp * 1000).toISOString()
            : undefined,
        pageUrl: new URL(href, `${baseUrl}/`).toString(),
        torrentUrl: torrentHref ? new URL(torrentHref, `${baseUrl}/`).toString() : undefined,
        relevance: relevanceFor(query, title, alternatives, rawTitle)
      });
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(4_000)): Promise<void> {
    await fetchPage('https://rutracker.org/forum/index.php', signal, {
      method: 'GET',
      encoding: 'win1251'
    });
  }
}

function positiveNumber(value: string): number | undefined {
  const result = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(result) && result > 0 ? result : undefined;
}
