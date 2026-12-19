import * as cheerio from 'cheerio';
import type { TorrentResult } from '../shared/types';
import {
  detectContentType, extractDynamicRange, extractPart, extractResolution, extractSeason, extractSeasonEnd,
  formatBytes, isVideoRelease, normalTitleMatches, parseRussianDate, parseSizeBytes, relevanceFor, russianLanguageStatus, titleFromRelease
} from '../lib/metadata';
import { encodeWin1251, extractRelevantHtmlBlock, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

export class MegapeerProvider implements TorrentProvider {
  readonly id = 'megapeer';
  readonly name = 'MegaPeer';

  async search({ query, page, signal, exact, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    const encoded = encodeWin1251(query);
    const baseUrl = 'https://megapeer.vip';
    const url = `${baseUrl}/browse.php?search=${encoded}&page=${page}`;
    const html = await fetchPage(url, signal, 'win1251');

    if (!html) throw new ProviderError('No MegaPeer endpoint available', 'MegaPeer временно недоступен');
    const htmlToParse = extractRelevantHtmlBlock(html, /href=["'][^"']*\/torrent\/\d+/i);
    const $ = cheerio.load(htmlToParse);
    const results: TorrentResult[] = [];

    $('tr').has('a[href*="/torrent/"]').each((_, element) => {
      const row = $(element);
      const titleLink = row.find('a.url, a[href*="/torrent/"]').first();
      const rawTitle = titleLink.text().trim();
      const href = titleLink.attr('href');
      if (!rawTitle || !href) return;
      if (!isVideoRelease(rawTitle)) return;

      // Seeders / leechers — filter dead releases before heavy regex metadata parsing
      const seedText = row.find('img[src*="seed"]').parent().find('font').first().text().trim();
      const leechText = row.find('img[src*="leech"]').parent().find('font').last().text().trim();
      const seeds = positiveNumber(seedText);
      const leeches = positiveNumber(leechText);
      if (seeds !== undefined && seeds < 1 && (leeches ?? 0) < 1) return;

      const { title, alternatives, year, yearEnd } = titleFromRelease(rawTitle);
      if (!exact && !normalTitleMatches(query, { title, alternativeTitles: alternatives, rawTitle })) return;

      const itemId = href.match(/\/torrent\/(\d+)/u)?.[1];
      const downloadHref = row.find('a[href*="/download/"]').first().attr('href');
      const torrentUrl = downloadHref ? new URL(downloadHref, baseUrl).toString() : undefined;
      const pageUrl = new URL(href, baseUrl).toString();

      const cells = row.find('td');
      const dateText = cells.eq(0).text().replace(/\s+/g, ' ').trim();
      const publishedAt = parseRussianDate(dateText);

      // Find the actual size cell (when a release has comments, MegaPeer adds a comment-count td[align="right"] before the size cell)
      let sizeText = '';
      let sizeBytes: number | undefined;
      cells.each((_, td) => {
        if (sizeBytes) return;
        const txt = $(td).text().replace(/\s+/g, ' ').trim();
        const parsed = parseSizeBytes(txt);
        if (parsed && parsed > 0) {
          sizeText = txt;
          sizeBytes = parsed;
        }
      });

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
        sizeLabel: sizeBytes ? formatBytes(sizeBytes) : sizeText || 'Не указано',
        seeds,
        leeches,
        publishedAt,
        pageUrl,
        torrentUrl,
        relevance: relevanceFor(query, title, alternatives, rawTitle)
      });
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(4_000)): Promise<void> {
    const primary = 'https://megapeer.vip';
    await fetchPage(`${primary}/browse.php?search=test`, signal, 'win1251');
  }
}

function positiveNumber(value: string): number | undefined {
  const result = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(result) && result >= 0 ? result : undefined;
}
