import * as cheerio from 'cheerio';
import type { TorrentResult } from '../shared/types';
import {
  detectContentType, extractDynamicRange, extractPart, extractResolution, extractSeason, extractSeasonEnd,
  formatBytes, isVideoRelease, normalTitleMatches, parseSizeBytes, relevanceFor, russianLanguageStatus, titleFromRelease
} from '../lib/metadata';
import { encodeWin1251, extractRelevantHtmlBlock, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

export class NnmClubProvider implements TorrentProvider {
  readonly id = 'nnmclub';
  readonly name = 'NNM';

  async search({ query, page, signal, exact, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    const encoded = encodeWin1251(query);
    const baseUrl = 'https://nnmclub.to';
    const html = await fetchPage(`${baseUrl}/forum/tracker.php`, signal, {
      method: 'POST',
      encoding: 'win1251',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: `f=-1&nm=${encoded}&search_submit=%C8%F1%EA%E0%F2%FC&start=${page * 50}`
    });

    if (!html) throw new ProviderError('No NNM endpoint available', 'NNM временно недоступен');
    const htmlToParse = extractRelevantHtmlBlock(html, /download\.php\?id=\d+/i, {
      containerRegex: /<table[^>]+class=["'][^"']*forumline[^"']*["'][^>]*>/i
    });
    const $ = cheerio.load(htmlToParse);
    const results: TorrentResult[] = [];

    // Find the .forumline table that actually contains torrent releases (download links),
    // ignoring any announcement / pinned notice tables inserted above search results
    const resultTable = $('.forumline').filter((_, table) => $(table).find('a[href*="download.php?id="]').length > 0).first();
    const tableToUse = resultTable.length > 0 ? resultTable : $('.forumline').eq(1);

    tableToUse.find('tbody tr, tr').each((_, element) => {
      const row = $(element);
      if (row.find('th').length > 0) return; // Skip table header row
      const titleLink = row.find('.genmed a').filter((__, link) => Boolean($(link).find('b').text().trim())).first();
      const rawTitle = titleLink.find('b').text().trim();
      const href = titleLink.attr('href');
      if (!rawTitle || !href) return;
      const category = row.find('a[href*="tracker.php?f="], a.gen').first().text().trim();
      if (!isVideoRelease(rawTitle, category)) return;
      const seeds = positiveNumber(row.find('.seedmed').text());
      const leeches = positiveNumber(row.find('.leechmed').text());
      if (seeds !== undefined && seeds < 1 && (leeches ?? 0) < 1) return;

      const { title, alternatives, year, yearEnd } = titleFromRelease(rawTitle);
      if (!exact && !normalTitleMatches(query, { title, alternativeTitles: alternatives, rawTitle })) return;

      const itemId = href.match(/[?&]t=(\d+)/u)?.[1];
      const small = row.find('.gensmall');
      const sizeIndex = small.length === 4 ? 1 : small.length === 5 ? 2 : 1;
      const sizeLabel = small.eq(sizeIndex).text().trim().split(' ', 3).slice(1).join(' ') || 'Не указано';
      const timestamp = Number(small.eq(sizeIndex + 2).text().trim().split(/\s+/u)[0]);
      const torrentHref = row.find('a[href*="download.php?id="]').first().attr('href');
      const sizeBytes = parseSizeBytes(sizeLabel);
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
        publishedAt: Number.isFinite(timestamp) ? new Date(timestamp * 1000).toISOString() : undefined,
        pageUrl: new URL(href, `${baseUrl}/forum/`).toString(),
        torrentUrl: torrentHref ? new URL(torrentHref, `${baseUrl}/forum/`).toString() : undefined,
        relevance: relevanceFor(query, title, alternatives, rawTitle)
      });
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(4_000)): Promise<void> {
    const primary = 'https://nnmclub.to';
    await fetchPage(`${primary}/forum/tracker.php`, signal, {
      method: 'POST',
      encoding: 'win1251',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: `f=-1&nm=test&search_submit=%C8%F1%EA%E0%F2%FC&start=0`
    });
  }
}

function positiveNumber(value: string): number | undefined {
  const result = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(result) && result > 0 ? result : undefined;
}
