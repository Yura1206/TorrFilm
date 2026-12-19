import * as cheerio from 'cheerio';
import type { TorrentResult } from '../shared/types';
import {
  detectContentType, extractDnFromMagnet, extractDynamicRange, extractPart, extractResolution, extractSeason, extractSeasonEnd,
  formatBytes, isVideoRelease, normalTitleMatches, parseRussianDate, parseSizeBytes, relevanceFor, russianLanguageStatus, titleFromRelease
} from '../lib/metadata';
import { extractRelevantHtmlBlock, fetchPage, mapConcurrent, ProviderError, type ProviderSearchOptions, type TorrentProvider } from './provider';

export class RutorProvider implements TorrentProvider {
  readonly id = 'rutor';
  readonly name = 'RuTor';

  async search({ query, page, signal, exact, qualityAliases }: ProviderSearchOptions): Promise<TorrentResult[]> {
    const baseUrl = 'https://rutor.info';
    let html: string | undefined;

    try {
      html = await fetchPage(`${baseUrl}/search/${page}/0/300/0/${encodeURIComponent(query)}`, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      throw error instanceof ProviderError ? error : new ProviderError('RuTor search failed', 'RuTor временно недоступен');
    }

    if (!html) throw new ProviderError('No RuTor endpoint available', 'RuTor временно недоступен');
    const htmlToParse = extractRelevantHtmlBlock(html, /href=["']\/torrent\/\d+/i, {
      containerRegex: /<div[^>]+id=["']index["'][^>]*>/i,
      closeSuffix: '</div>'
    });
    const $ = cheerio.load(htmlToParse);
    const results: TorrentResult[] = [];
    
    // Target the actual search results table inside #index, falling back to any table containing /torrent/ links
    const targetRows = $('#index table tr, div#index tr').length > 0
      ? $('#index table tr, div#index tr')
      : $('table').has('a[href^="/torrent/"]').find('tr');

    targetRows.each((_, element) => {
      const row = $(element);
      if (row.find('th').length > 0) return; // Skip table header row
      const releaseLink = row.find('a[href^="/torrent/"]').first();
      const href = releaseLink.attr('href');
      const rawTitle = releaseLink.text().trim();
      if (!href || !rawTitle) return;
      if (row.find('a[href^="/audio"], a[href^="/games"], a[href^="/soft"], a[href^="/books"]').length > 0) return;
      if (!isVideoRelease(rawTitle)) return;
      const seeds = numberOrUndefined(row.find('.green').first().text());
      const leeches = numberOrUndefined(row.find('.red').first().text());
      if (seeds !== undefined && seeds < 1 && (leeches ?? 0) < 1) return;

      const { title, alternatives, year, yearEnd } = titleFromRelease(rawTitle);
      if (!exact && !normalTitleMatches(query, { title, alternativeTitles: alternatives, rawTitle })) return;

      const cells = row.find('td');
      const sizeIndex = cells.length === 5 ? 3 : cells.length === 4 ? 2 : -1;
      const sizeLabel = sizeIndex >= 0 ? cells.eq(sizeIndex).text().replace(/\s+/g, ' ').trim() : 'Не указано';
      const pageUrl = new URL(href, baseUrl).toString();
      const itemId = href.match(/\/torrent\/(\d+)/u)?.[1];
      const magnet = row.find('a[href^="magnet:"]').first().attr('href');
      const downloadHref = row.find('a.downgif, a[href*="/download/"]').first().attr('href');
      const torrentUrl = downloadHref ? new URL(downloadHref, baseUrl).toString() : undefined;
      const magnetDn = extractDnFromMagnet(magnet);
      const combinedTech = [rawTitle, magnetDn].filter(Boolean).join(' ');
      const publishedAt = parseRussianDate(cells.eq(0).text().replace(/\s+/g, ' ').trim());
      results.push({
        id: `${this.id}:${itemId ?? pageUrl}`,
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
        resolution: extractResolution(combinedTech, qualityAliases),
        dynamicRange: extractDynamicRange(combinedTech),
        languageStatus: russianLanguageStatus(rawTitle),
        sizeBytes: parseSizeBytes(sizeLabel),
        sizeLabel: parseSizeBytes(sizeLabel) ? formatBytes(parseSizeBytes(sizeLabel)) : 'Не указано',
        seeds,
        leeches,
        publishedAt,
        pageUrl,
        torrentUrl,
        magnetUrl: validMagnet(magnet) ? magnet : undefined,
        relevance: relevanceFor(query, title, alternatives, rawTitle)
      });
    });

    return results;
  }

  async check(signal: AbortSignal = AbortSignal.timeout(4_000)): Promise<void> {
    const primary = 'https://rutor.info';
    await fetchPage(`${primary}/search/`, signal);
  }
}

function numberOrUndefined(value: string): number | undefined {
  const number = Number(value.replace(/[^\d]/gu, ''));
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function validMagnet(value?: string): value is string {
  return Boolean(value && /^magnet:\?xt=urn:btih:[a-z0-9]{32,64}/iu.test(value));
}
