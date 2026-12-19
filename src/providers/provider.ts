import iconv from 'iconv-lite';
import type { Resolution, RuTrackerAuth, TorrentResult } from '../shared/types';
import { fetchHtmlPage, type FetchOptions } from '../services/http-client';

export interface ProviderSearchOptions {
  query: string;
  page: number;
  signal: AbortSignal;
  exact?: boolean;
  qualityAliases: Array<{ term: string; resolution: Exclude<Resolution, 'unknown'> }>;
  rutrackerAuth?: RuTrackerAuth;
}

export interface TorrentProvider {
  id: string;
  name: string;
  search(options: ProviderSearchOptions): Promise<TorrentResult[]>;
  check(signal?: AbortSignal): Promise<void>;
}

export class ProviderError extends Error {
  constructor(message: string, public readonly userMessage: string) {
    super(message);
  }
}

export function encodeWin1251(text: string): string {
  const buf = iconv.encode(text, 'win1251');
  let hex = '';
  for (const b of buf) {
    if (
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      b === 0x2d || b === 0x5f || b === 0x2e || b === 0x7e
    ) {
      hex += String.fromCharCode(b);
    } else {
      hex += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return hex;
}

export const APP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface FetchPageOptions {
  method?: string;
  body?: string;
  encoding?: 'utf8' | 'win1251';
  headers?: Record<string, string>;
  customFetch?: Fetcher;
}

export async function fetchPage(
  url: string,
  signal: AbortSignal,
  encodingOrOptions: 'utf8' | 'win1251' | FetchPageOptions = 'utf8',
  customHeaders?: Record<string, string>,
  _customFetch?: any
): Promise<string> {
  const options: FetchPageOptions = typeof encodingOrOptions === 'string'
    ? { encoding: encodingOrOptions, headers: customHeaders }
    : encodingOrOptions;

  try {
    return await fetchHtmlPage(url, {
      method: options.method ?? 'GET',
      body: options.body,
      encoding: options.encoding ?? 'utf8',
      headers: options.headers ?? customHeaders,
      signal
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ProviderError(
      error instanceof Error ? error.message : 'Network request failed',
      'Источник не отвечает или временно недоступен'
    );
  }
}

export async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/**
 * Extracts only the HTML table/container slice enclosing all matching release markers
 * so Cheerio on slower TV CPUs skips heavy navigation, sidebars, comments, and footers.
 * Always falls back to full HTML if boundaries are ambiguous.
 */
export function extractRelevantHtmlBlock(
  html: string,
  markerRegex: RegExp,
  options?: { containerRegex?: RegExp; closeSuffix?: string }
): string {
  if (!html || html.length <= 4096) return html;

  const flags = markerRegex.flags.includes('g') ? markerRegex.flags : `${markerRegex.flags}g`;
  const globalMarker = new RegExp(markerRegex.source, flags);
  let firstIdx = -1;
  let lastIdx = -1;
  let match: RegExpExecArray | null;
  while ((match = globalMarker.exec(html)) !== null) {
    if (firstIdx === -1) firstIdx = match.index;
    lastIdx = match.index + match[0].length;
    if (match[0].length === 0) globalMarker.lastIndex++;
  }

  if (firstIdx === -1 || lastIdx === -1) return html;

  const lowerHtml = html.toLowerCase();
  const prefix = html.slice(0, firstIdx);
  let startIdx = -1;

  if (options?.containerRegex) {
    const cFlags = options.containerRegex.flags.includes('g')
      ? options.containerRegex.flags
      : `${options.containerRegex.flags}g`;
    const cRegex = new RegExp(options.containerRegex.source, cFlags);
    let cm: RegExpExecArray | null;
    while ((cm = cRegex.exec(prefix)) !== null) {
      startIdx = cm.index;
      if (cm[0].length === 0) cRegex.lastIndex++;
    }
  }

  const findOuterTableStartBefore = (pos: number): number => {
    let backBalance = 0;
    let searchPos = pos;
    while (searchPos > 0) {
      const prevOpen = lowerHtml.lastIndexOf('<table', searchPos - 1);
      const prevClose = lowerHtml.lastIndexOf('</table>', searchPos - 1);
      if (prevOpen === -1) break;
      if (prevClose > prevOpen) {
        backBalance++;
        searchPos = prevClose;
      } else {
        const nextChar = lowerHtml[prevOpen + 6] || '';
        if (!nextChar || nextChar === '>' || /\s/.test(nextChar)) {
          if (backBalance === 0) return prevOpen;
          backBalance--;
        }
        searchPos = prevOpen;
      }
    }
    return -1;
  };

  const firstOuterTableStart = findOuterTableStartBefore(firstIdx);
  if (startIdx === -1) {
    startIdx = firstOuterTableStart;
  }
  if (startIdx === -1) return html;

  let depth = 0;
  let scanPos = firstOuterTableStart >= startIdx ? firstOuterTableStart : startIdx;
  let endIdx = -1;

  if (scanPos >= 0 && lowerHtml.startsWith('<table', scanPos)) {
    depth = 1;
    scanPos += 6;
    while (scanPos < html.length) {
      const nextOpen = lowerHtml.indexOf('<table', scanPos);
      const nextClose = lowerHtml.indexOf('</table>', scanPos);
      if (nextClose === -1) break;

      if (nextOpen !== -1 && nextOpen < nextClose) {
        const nextChar = lowerHtml[nextOpen + 6] || '';
        if (!nextChar || nextChar === '>' || /\s/.test(nextChar)) {
          depth++;
        }
        scanPos = nextOpen + 6;
      } else {
        depth--;
        scanPos = nextClose + 8;
        if (scanPos >= lastIdx && depth <= 0) {
          endIdx = scanPos;
          break;
        }
        if (depth <= 0 && scanPos < lastIdx) {
          const nextSiblingTable = lowerHtml.indexOf('<table', scanPos);
          if (nextSiblingTable === -1) break;
          depth = 1;
          scanPos = nextSiblingTable + 6;
        }
      }
    }
  }

  if (endIdx === -1 || endIdx <= lastIdx) {
    const fallbackClose = lowerHtml.indexOf('</table>', lastIdx);
    if (fallbackClose === -1) return html;
    endIdx = fallbackClose + 8;
  }

  const sliced = html.slice(startIdx, endIdx);
  if (sliced.length < 150) return html;
  return options?.closeSuffix ? `${sliced}${options.closeSuffix}` : sliced;
}
