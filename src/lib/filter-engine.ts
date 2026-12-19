import type { FilterState, SortState, TorrentResult } from '../shared/types';

const compareOptional = (left?: number | string, right?: number | string): number => {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return 1;
  if (right === undefined) return -1;
  const a = typeof left === 'number' ? left : Date.parse(left);
  const b = typeof right === 'number' ? right : Date.parse(right);
  return a - b;
};

export const emptyFilters = (): FilterState => ({
  resolutions: [],
  dynamicRanges: [],
  seasons: [],
  parts: [],
  language: 'all',
  providers: [],
  years: []
});

export function filterResults(results: TorrentResult[], filters: FilterState): TorrentResult[] {
  return results.filter((item) => {
    const combinedTitles = [item.rawTitle, item.releaseFilename].filter(Boolean).join(' ');
    const isDV = item.dynamicRange === 'dolby-vision' || /dolby[\s\._-]*vision|\bdv\b|\bdovi\b|dvhe/iu.test(combinedTitles);
    const isHDR = ['hdr', 'hdr10', 'hdr10plus', 'dolby-vision'].includes(item.dynamicRange) || /\bhdr\b|hlg/iu.test(combinedTitles) || isDV;
    const isSDR = item.dynamicRange === 'sdr' && !isHDR && !isDV;

    const rangeMatches = !filters.dynamicRanges.length || filters.dynamicRanges.some((range) => {
      if (range === 'dolby-vision') return isDV;
      if (range === 'hdr') return isHDR;
      if (range === 'sdr') return isSDR;
      return item.dynamicRange === range;
    });

    return (!filters.resolutions.length || filters.resolutions.includes(item.resolution))
      && rangeMatches
      && (!filters.providers?.length || filters.providers.includes(item.providerId))
      && (!filters.years?.length || (item.year !== undefined && (
        filters.years.includes(item.year) ||
        (item.yearEnd !== undefined && filters.years.some((y) => y >= item.year! && y <= item.yearEnd!))
      )))
      && (!filters.seasons.length || (item.season !== undefined && filters.seasons.includes(item.season)))
      && (!filters.parts.length || (item.part !== undefined && filters.parts.includes(item.part)))
      && (!filters.language || filters.language === 'all' || item.languageStatus === 'confirmed');
  });
}

export function sortResults(results: TorrentResult[], sort: SortState): TorrentResult[] {
  const direction = sort.direction === 'asc' ? 1 : -1;
  return [...results].sort((left, right) => {
    let comparison = 0;
    switch (sort.field) {
      case 'title':
        comparison = left.title.localeCompare(right.title, 'ru');
        break;
      case 'seeds':
        comparison = compareOptional(left.seeds, right.seeds);
        break;
      case 'size':
        comparison = compareOptional(left.sizeBytes, right.sizeBytes);
        break;
      case 'published':
        comparison = compareOptional(left.publishedAt, right.publishedAt);
        break;
      case 'updated':
        comparison = compareOptional(left.updatedAt, right.updatedAt);
        break;
      case 'relevance':
      default: {
        comparison = left.relevance - right.relevance;
        if (comparison === 0) {
          comparison = (left.seeds ?? 0) - (right.seeds ?? 0);
        }
        if (comparison === 0 && left.publishedAt && right.publishedAt) {
          comparison = Date.parse(left.publishedAt) - Date.parse(right.publishedAt);
        }
        break;
      }
    }
    if (comparison === 0) return left.title.localeCompare(right.title, 'ru');

    // Неизвестные значения compareOptional всегда ставит в конец; направление их не переворачивает.
    const leftUnknown =
      sort.field === 'seeds' ? left.seeds === undefined :
      sort.field === 'size' ? left.sizeBytes === undefined :
      sort.field === 'published' ? left.publishedAt === undefined :
      sort.field === 'updated' ? left.updatedAt === undefined : false;

    const rightUnknown =
      sort.field === 'seeds' ? right.seeds === undefined :
      sort.field === 'size' ? right.sizeBytes === undefined :
      sort.field === 'published' ? right.publishedAt === undefined :
      sort.field === 'updated' ? right.updatedAt === undefined : false;

    if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
    return comparison * direction;
  });
}

/**
 * Interleaves torrent search results across different providers/trackers
 * while strictly honoring the relevance tiers (highest relevance first).
 * Within each tier, providers take turns in a round-robin rotation,
 * with each provider's releases ordered by seed count descending.
 */
export function interleaveResultsByProvider(
  items: TorrentResult[],
  sortDirection: 'asc' | 'desc' = 'desc'
): TorrentResult[] {
  if (items.length <= 1) return items;

  // 1. Group items by relevance score
  const relevanceMap = new Map<number, TorrentResult[]>();
  for (const item of items) {
    const rel = item.relevance ?? 0;
    const group = relevanceMap.get(rel);
    if (group) {
      group.push(item);
    } else {
      relevanceMap.set(rel, [item]);
    }
  }

  // 2. Sort relevance tiers (descending for highest match first, or ascending if inverted)
  const sortedRelevanceKeys = Array.from(relevanceMap.keys()).sort((a, b) =>
    sortDirection === 'asc' ? a - b : b - a
  );

  const finalResults: TorrentResult[] = [];

  // 3. For each relevance tier, round-robin interleave by provider
  for (const rel of sortedRelevanceKeys) {
    const tierItems = relevanceMap.get(rel)!;

    // Group items in this tier by provider
    const providerQueues = new Map<string, TorrentResult[]>();
    for (const item of tierItems) {
      const pid = item.providerId || item.providerName || 'unknown';
      const q = providerQueues.get(pid);
      if (q) {
        q.push(item);
      } else {
        providerQueues.set(pid, [item]);
      }
    }

    // Sort items within each provider queue by seed count descending so top releases lead
    for (const q of providerQueues.values()) {
      q.sort(
        (a, b) =>
          ((b.seeds ?? 0) - (a.seeds ?? 0)) ||
          ((b.sizeBytes ?? 0) - (a.sizeBytes ?? 0)) ||
          a.title.localeCompare(b.title)
      );
    }

    // Interleave round-robin across all providers in this tier,
    // ordering providers dynamically by their top release seed count so no provider is hardcoded first/last.
    const queues = Array.from(providerQueues.values()).sort(
      (a, b) =>
        ((b[0]?.seeds ?? 0) - (a[0]?.seeds ?? 0)) ||
        ((b[0]?.sizeBytes ?? 0) - (a[0]?.sizeBytes ?? 0))
    );
    let addedInRound = true;
    while (addedInRound) {
      addedInRound = false;
      for (const q of queues) {
        if (q.length > 0) {
          finalResults.push(q.shift()!);
          addedInRound = true;
        }
      }
    }
  }

  return finalResults;
}
