import type { ContentType, DynamicRange, LanguageStatus, Resolution } from '../shared/types';

const TECHNICAL_START = /\s(?:\[|\(|(?:UHD\s*)?WEB(?:[- .]|$)|WEB[- .]|BluRay|BDRemux|BDRip|HDRip|HDTV|DVDRip|DVDScr|CAMRip|TS\b|(?:2160|1440|1080|720)p\b|4K\b)/iu;

const bound = (pattern: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${pattern}(?:$|[^\\p{L}\\p{N}])`, 'iu');

export function safeMatchAll(str: string, regex: RegExp): RegExpExecArray[] {
  if (!str) return [];
  const flags = regex.flags.includes('g') ? regex.flags : regex.flags + 'g';
  const re = new RegExp(regex.source, flags);
  const results: RegExpExecArray[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(str)) !== null) {
    results.push(m);
    if (m[0] === '') re.lastIndex++;
  }
  return results;
}

export const normaliseText = (value: string): string =>
  value.toLocaleLowerCase('ru-RU').replace(/[ё]/g, 'е').replace(/[«»'"`]/g, '').replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim();

export function extractYearFromTitle(rawTitle: string): { year?: number; yearEnd?: number } {
  // 1. Range in parentheses: (2020-2024), (2020 - 2024), (2024-)
  const rangeMatch = rawTitle.match(/\((19\d{2}|20\d{2})\s*[-–—]\s*(19\d{2}|20\d{2})?\)/u);
  if (rangeMatch) {
    const y1 = Number(rangeMatch[1]);
    const y2 = rangeMatch[2] ? Number(rangeMatch[2]) : new Date().getFullYear();
    return { year: y1, yearEnd: y2 };
  }

  // 2. Strict year in parentheses or square brackets: (2024), [2024], (2024 г.), (2024г)
  const parenMatch = rawTitle.match(/[\(\[]\s*(19\d{2}|20\d{2})(?:\s*г\.?|\s*год)?\s*[\)\]]/iu);
  if (parenMatch) {
    const y = Number(parenMatch[1]);
    return { year: y };
  }

  // 3. Year at the start of category/bracket list: [2024, Боевик...] or (2024, США...) or (2024/WEB-DL)
  const bracketListMatch = rawTitle.match(/[\(\[]\s*(19\d{2}|20\d{2})[,\s/]/u);
  if (bracketListMatch) {
    const y = Number(bracketListMatch[1]);
    return { year: y };
  }

  // 4. Year between slashes: / 2024 / or / 2024 [ or / 2024 (
  const slashMatch = rawTitle.match(/\/\s*(19\d{2}|20\d{2})\s*(?:\/|\[|\()/u);
  if (slashMatch) {
    const y = Number(slashMatch[1]);
    return { year: y };
  }

  // 5. Dotted or underscore scene release: .2024. or _2024_
  const dotMatch = rawTitle.match(/[\._](19\d{2}|20\d{2})[\._]/u);
  if (dotMatch) {
    const y = Number(dotMatch[1]);
    return { year: y };
  }

  // 6. Fallback: match 4-digit year bounded by whitespace, punctuation or delimiters
  // If multiple 4-digit years exist, take the last one before quality specs (to avoid title numbers like '1917' or '2049')
  const allMatches = safeMatchAll(rawTitle, /(?:^|[\s\(\[\._\/-])(19\d{2}|20\d{2})(?:$|[\s\)\]\._\/-])/gu);
  if (allMatches.length > 0) {
    const lastMatch = allMatches[allMatches.length - 1];
    const y = Number(lastMatch[1]);
    return { year: y };
  }

  return {};
}

const NON_TITLE_SEGMENT_RE =
  /^(?:сезон(?:ы)?\b|season\b|\d+(?:\s*[-–—]\s*\d+)?(?:\s*-?(?:й|я|е))?\s*(?:сезон|season|сери[яи]|выпуск(?:а|ов)?|эпизод(?:а|ов)?|част[ьи]|part)\b|сери[яи]\b|выпуск(?:и|а|ов)?\b|эпизод(?:ы|а|ов)?\b|episodes?\b|част[ьи]\b|part\b|диск\b|disc\b|все\s+(?:серии|выпуски|сезоны)|(?:фильм|сериал|шоу|реалити[- ]?шоу|телешоу|документальный|спецвыпуск|пм|ло|дб|лм|пд|лд|ап|мво|дво|пво|ст|ориг|sub|rus|eng|тнт|стс|нтв|пятница|россия\s*1|первый\s*канал)$|\d+(?:\s*[-–—]\s*\d+)?(?:\s*из\s*\d+)?$)/iu;

export function titleFromRelease(rawTitle: string): { title: string; alternatives: string[]; year?: number; yearEnd?: number } {
  const withoutSize = rawTitle.replace(/\[[^\]]*(?:GB|MB|TB)[^\]]*\]\s*$/iu, '').trim();
  const cut = withoutSize.search(TECHNICAL_START);
  const candidate = (cut > 0 ? withoutSize.slice(0, cut) : withoutSize)
    .replace(/\s*\[[^\]]*\]\s*$/u, '')
    .replace(/\s*\((?:19|20)\d{2}(?:\s*[-–—]\s*(?:19|20)\d{2})?\)\s*$/u, '')
    .trim();
  const { year, yearEnd } = extractYearFromTitle(rawTitle);
  const rawParts = candidate
    .split(/\s*\/(?![^()]*\))/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const alternatives = rawParts.filter((part, idx) => idx === 0 || !NON_TITLE_SEGMENT_RE.test(part));
  return { title: alternatives[0] || candidate || rawTitle, alternatives: alternatives.slice(1), year, yearEnd };
}

/**
 * If query matches one of the alternative titles rather than the primary title
 * (e.g. release rawTitle is "Горилла / Телохранительница / ...", query is "Телохранительница"),
 * swaps the matched alternative title into item.title so that the card displays the queried title
 * and resolves the matching poster/metadata.
 */
export function alignTitleWithQuery(title: string, alternatives: string[], query?: string): { title: string; alternatives: string[] } {
  if (!query) return { title, alternatives };
  const qWords = normaliseText(query).split(/\s+/).filter(Boolean);
  if (!qWords.length) return { title, alternatives };

  const all = [title, ...alternatives];
  const exactIdx = all.findIndex((cand) => normaliseText(cand) === normaliseText(query));
  const bestIdx = exactIdx >= 0 ? exactIdx : all.findIndex((cand) => {
    const cTokens = normaliseText(cand).split(/\s+/).filter(Boolean);
    return qWords.every((qw) => cTokens.some((ct) => ct.includes(qw) || qw.includes(ct)));
  });

  if (bestIdx > 0) {
    const matched = all[bestIdx];
    const remaining = all.filter((_, idx) => idx !== bestIdx);
    return { title: matched, alternatives: remaining };
  }
  return { title, alternatives };
}

export function exactTitleMatches(query: string, item: { title: string; alternativeTitles: string[] }): boolean {
  const wanted = normaliseText(query);
  if (!wanted) return false;
  return [item.title, ...item.alternativeTitles].some((title) => normaliseText(title) === wanted);
}

const ROMAN_NUMERALS: Record<string, string> = {
  '1': 'i', '2': 'ii', '3': 'iii', '4': 'iv', '5': 'v',
  '6': 'vi', '7': 'vii', '8': 'viii', '9': 'ix', '10': 'x',
  'i': '1', 'ii': '2', 'iii': '3', 'iv': '4', 'v': '5',
  'vi': '6', 'vii': '7', 'viii': '8', 'ix': '9', 'x': '10'
};

const SEARCH_STOP_WORDS = new Set([
  'фильм', 'фильмы', 'сериал', 'сериалы', 'мультфильм', 'мультфильмы', 'мультик', 'мультики',
  'кино', 'сезон', 'серии', 'серия', 'смотреть', 'онлайн', 'в', 'на', 'с', 'по', 'о', 'об',
  'за', 'к', 'до', 'из', 'у', 'для', 'от', 'под', 'и', 'или', 'а', 'но', 'да', 'же', 'то',
  'хорошем', 'качестве', 'hd', '4k', '1080p', '720p', 'uhd', 'все', 'всего', 'части', 'часть'
]);

function getCommonPrefixLength(a: string, b: string): number {
  let i = 0;
  const max = Math.min(a.length, b.length);
  while (i < max && a[i] === b[i]) i++;
  return i;
}

function wordTokensMatch(qWord: string, token: string): boolean {
  if (qWord === token) return true;
  // Roman numeral equivalence (e.g. 2 <-> ii)
  if (ROMAN_NUMERALS[qWord] === token || ROMAN_NUMERALS[token] === qWord) return true;
  // Integer number equivalence (e.g. 02 and 2)
  if (/^\d+$/.test(qWord) && /^\d+$/.test(token)) {
    return parseInt(qWord, 10) === parseInt(token, 10);
  }
  // Short words (1-2 chars) must match exactly
  if (qWord.length <= 2 || token.length <= 2) return false;
  // One starts with the other with a minor suffix (e.g. "мангуст" and "мангусты", "паддингтон" and "паддингтона")
  if (qWord.startsWith(token) || token.startsWith(qWord)) {
    const diff = Math.abs(qWord.length - token.length);
    if (diff <= 2) return true;
  }
  // Common stem match (e.g. "мстители" vs "мститель", "тайны" vs "тайна")
  const minLen = Math.min(qWord.length, token.length);
  const prefixLen = getCommonPrefixLength(qWord, token);
  if (minLen >= 4 && prefixLen >= minLen - (minLen > 6 ? 2 : 1)) {
    return true;
  }
  return false;
}

function hasOrderedWordMatch(wordTokens: string[], candidateText: string, maxGap = 4): boolean {
  if (wordTokens.length < 2 || !candidateText) return true;
  const tokens = normaliseText(candidateText).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (tokens.length < wordTokens.length) return false;

  // Try starting from each occurrence of wordTokens[0]
  for (let start = 0; start < tokens.length; start++) {
    if (!wordTokensMatch(wordTokens[0], tokens[start])) continue;
    let prevIdx = start;
    let qIdx = 1;
    while (qIdx < wordTokens.length) {
      let found = -1;
      const limit = Math.min(tokens.length, prevIdx + 1 + maxGap);
      for (let i = prevIdx + 1; i < limit; i++) {
        if (wordTokensMatch(wordTokens[qIdx], tokens[i])) {
          found = i;
          break;
        }
      }
      if (found === -1) break;
      prevIdx = found;
      qIdx++;
    }
    if (qIdx === wordTokens.length) return true;
  }
  return false;
}

export function normalTitleMatches(query: string, item: { title: string; alternativeTitles: string[]; rawTitle: string }): boolean {
  let queryWords = normaliseText(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!queryWords.length) return false;

  // Filter stop words from query unless all query words are stop words
  const nonStop = queryWords.filter((w) => !SEARCH_STOP_WORDS.has(w));
  if (nonStop.length > 0) {
    queryWords = nonStop;
  }

  // Check across item.title, item.alternativeTitles, and item.rawTitle
  const allCandidateTokens = normaliseText([item.title, ...item.alternativeTitles, item.rawTitle].join(' '))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

  const allTokensPresent = queryWords.every((qWord) => {
    return allCandidateTokens.some((tok) => wordTokensMatch(qWord, tok));
  });
  if (!allTokensPresent) return false;

  // For multi-word titles, require non-numeric words to appear in the queried order
  // inside at least one title segment (prevents e.g. "Мир Юрского периода 2" from matching "Парк Юрского периода 2: Затерянный мир").
  const wordTokens = queryWords.filter((w) => !/^\d+$/.test(w));
  if (wordTokens.length >= 2) {
    const rawSegments = item.rawTitle ? item.rawTitle.split(/\s*\/\s*/u) : [];
    const candidates = [item.title, ...item.alternativeTitles, ...rawSegments].filter(Boolean);
    if (!candidates.some((cand) => hasOrderedWordMatch(wordTokens, cand))) {
      return false;
    }
  }

  return true;
}

export function relevanceFor(query: string, title: string, alternatives: string[], rawTitle: string): number {
  const wanted = normaliseText(query);
  const candidates = [title, ...alternatives].map(normaliseText);
  if (candidates.includes(wanted)) return 1_000;
  if (candidates.some((candidate) => candidate.startsWith(wanted))) return 800;
  if (normaliseText(rawTitle).includes(wanted)) return 500;
  return wanted.split(' ').filter((word) => normaliseText(rawTitle).includes(word)).length * 100;
}

function cleanDonorSource(str: string): string {
  if (!str) return str;
  // 1. Remove explicit donor annotations like:
  // [исходник: 4K UHD] or (исх: 2160p) or [source: 2160p WEB-DL]
  let cleaned = str.replace(/[\[\(](?:исходник|исх\.?|source|donor|master|от)\s*[:=-]?[^\]\)]+[\]\)]/giu, ' ');

  // 2. Remove bracketed release donor tags if preceded by a rip quality tag
  // e.g. "WEB-DLRip [1080p] [Harry.Potter.and.the.Prisoner.of.Azkaban.2004.2160p.MA.WEB-DL.DTS-X.7.1.H.265-XEBEC]"
  cleaned = cleaned.replace(/(\b(?:bdrip|web-dlrip|webrip|hdrip|dlrip|dvdrip|hdtvrip)\b[^\[\(\n]*?(?:\[\s*\d{3,4}[pi]\s*\]|\d{3,4}[pi])?)[^\[\(\n]*\[[^\]]*(?:2160p|4k|1440p|1080p|720p)[^\]]*(?:web-dl|remux|bluray|blu-ray|h\.?26[45]|hevc|xebec|sofcj|-|\.)[^\]]*\]/giu, '$1');

  // 3. Downscale notation: "4k -> 1080p" or "2160p to 1080p" or "4k/1080p" -> keep 1080p
  cleaned = cleaned.replace(/(?:4k|2160p|1440p)\s*(?:->|-->|to|в|\/)\s*(\d{3,4}[pi])/giu, '$1');

  // 4. Transfer / master / remaster / rip source mentions (e.g. "Transfer.UHD.BDRip-HEVC.1080p", "4K Transfer 1080p")
  // Strip UHD/4K/2160p source marker when an explicit lower rip resolution (1440p/1080p/720p/576p/480p) is present
  if (/(?:1440|1080|720|576|480)[pi]\b|full\s*hd|\bfhd\b/iu.test(cleaned)) {
    cleaned = cleaned.replace(/(?:transfer|трансфер|remaster(?:ed)?|ремастер|master|исходник|от|из)[\s._-]*(?:in[\s._-]*)?(?:4k|uhd|2160[pi]?)\b/giu, ' ');
    cleaned = cleaned.replace(/\b(?:4k|uhd|2160[pi]?)[\s._-]*(?:transfer|трансфер|remaster(?:ed)?|ремастер|master|bdrip|web-?dlrip|webrip|hdrip|hd-?rip)\b/giu, (m) =>
      m.replace(/\b(?:4k|uhd|2160[pi]?)\b/giu, ' ')
    );
  }

  return cleaned;
}

export function extractResolution(
  value: string,
  aliases: Array<{ term: string; resolution: Exclude<Resolution, 'unknown'> }> = []
): Resolution {
  if (!value) return 'unknown';

  for (const alias of aliases) {
    const term = alias.term.trim();
    if (term && new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').test(value)) {
      return alias.resolution;
    }
  }

  const cleanVal = cleanDonorSource(value);

  // 0. Explicit pixel dimensions Width x Height (most accurate when present, e.g. "1072x580", "1920x800", "1280x536")
  const dimMatches = safeMatchAll(cleanVal, /(?:^|[^\d])(\d{3,4})\s*[xх×*]\s*(\d{3,4})(?:[^\d]|$)/giu);
  for (const match of dimMatches) {
    const dim1 = Number(match[1]);
    const dim2 = Number(match[2]);
    const w = Math.max(dim1, dim2);
    const h = Math.min(dim1, dim2);
    if (w < 300 || w > 8000 || h < 180 || h > 5000) continue;

    if (w >= 3840 || h >= 1600) return '2160p';
    if (w >= 2560 || h >= 1300) return '1440p';
    if (w >= 1800 || h >= 800) return '1080p';
    if (w >= 1200 || h >= 680) return '720p';
    if (w >= 900 || h >= 530) return '576p';
    if (w >= 640 || h >= 260) return '480p';
    if (w >= 400 || h >= 180) return '360p';
  }

  // 1. Explicit 4K / UHD / 2160p
  if (/(?:2160[pi]?|\b4k\b|\buhd\b|3840\s*x\s*\d{3,4}|4096\s*x\s*\d{3,4})/iu.test(cleanVal)) {
    return '2160p';
  }

  // 2. Explicit 2K / 1440p
  if (/(?:1440[pi]?|\b2k\b|2560\s*x\s*\d{3,4})/iu.test(cleanVal)) {
    return '1440p';
  }

  // 3. Explicit 1080p / 1080i / Full HD
  if (/(?:1080[pi]?|1920\s*x\s*\d{3,4}|full\s*hd|fhd)/iu.test(cleanVal)) {
    return '1080p';
  }

  // 4. Explicit 720p / 720i / HD Ready / 1280x720
  if (/(?:720p\b|720i\b|1280\s*x\s*(?:720|536|544|688|696|704|712|716|720)\b|hd\s*ready)/iu.test(cleanVal)) {
    return '720p';
  }

  // 5. Explicit 576p / 576i / 1024x576 / 720x576 (PAL SD)
  if (/(?:576[pi]?|1024\s*x\s*(?:576|540|550|560|570|572|576)\b|720\s*x\s*576\b|768\s*x\s*576\b)/iu.test(cleanVal)) {
    return '576p';
  }

  // 6. Explicit 480p / 480i / 848x480 / 854x480 / 720x480 / 704x384 / 720x400
  if (/(?:480[pi]?|720\s*x\s*(?:480|400|384|416)\b|704\s*x\s*(?:384|400|480)\b|848\s*x\s*480\b|854\s*x\s*480\b|852\s*x\s*480\b|640\s*x\s*480\b|688\s*x\s*384\b|624\s*x\s*352\b)/iu.test(cleanVal)) {
    return '480p';
  }

  // 7. Explicit 360p / 360i / 640x360
  if (/(?:360[pi]?|640\s*x\s*360\b|480\s*x\s*(?:360|272)\b|320\s*x\s*240\b)/iu.test(cleanVal)) {
    return '360p';
  }

  // 9. Format-based resolution inferences when explicit numbers are absent:
  const isRipFormat = /(?:bdr(?:ip)?-avc|bdrip\b|bd-rip\b|web-?dlrip|hdrip|dvdrip)/iu.test(cleanVal);
  if (!isRipFormat && /(?:bdremux\b|bd-remux\b|\bremux\b|bluray\b|blu-ray\b)/iu.test(cleanVal)) {
    return '1080p';
  }
  if (/(?:bdr(?:ip)?-avc|bdrip\b|bd-rip\b)/iu.test(cleanVal)) {
    return '576p';
  }
  if (/(?:dvdrip|dvd-rip|dvdscr|dvd5|dvd9|\bdvd\b)/iu.test(cleanVal)) {
    return '480p';
  }
  if (/(?:tsrip|ts-rip|camrip|cam-rip|\bcam\b|telesync|tele-sync|\btc\b|telecine|tele-cine|dvdscr|screener|\bscr\b|workprint|\bwp\b)/iu.test(cleanVal)) {
    return '480p';
  }
  if (/(?:satrip|sat-rip|tvrip|tv-rip|vhsrip|vhs-rip|iptvrip)/iu.test(value)) {
    return '480p';
  }
  if (/(?:hdrip|hd-rip|web-dlrip|webrip|web-rip)/iu.test(value)) {
    return '720p';
  }

  return 'unknown';
}

export function extractDnFromMagnet(magnetUrl?: string): string {
  if (!magnetUrl) return '';
  const match = magnetUrl.match(/[?&]dn=([^&]+)/i);
  if (!match || !match[1]) return '';
  const isTrackerDomain = (str: string) =>
    /^(?:rutor|nnm[-.]?club|megapeer|kinozal|rutracker|torrentkino)[\s._-]*(?:info|to|me|org|vip|net|ru|com)?$/iu.test(str.trim());
  try {
    const dn = decodeURIComponent(match[1].replace(/\+/g, ' ')).trim();
    return isTrackerDomain(dn) ? '' : dn;
  } catch {
    const raw = match[1].trim();
    return isTrackerDomain(raw) ? '' : raw;
  }
}

export function cleanTopicHtml(html: string): string {
  if (!html) return html;
  return html
    .replace(/(?:Другие раздачи|Похожие (?:раздачи|темы)|Связанные раздачи|Смотрите также)[\s\S]*$/iu, '')
    .replace(/<div[^>]*id=["'](?:similar|related)[^"']*["'][\s\S]*$/iu, '');
}

function sliceUtf8Bytes(str: string, byteLen: number): string {
  if (byteLen <= 0 || !str) return '';
  if (typeof TextEncoder !== 'undefined' && typeof TextDecoder !== 'undefined') {
    const bytes = new TextEncoder().encode(str);
    const sliced = bytes.length <= byteLen ? bytes : bytes.subarray(0, byteLen);
    return new TextDecoder('utf-8', { fatal: false }).decode(sliced);
  }
  return str.substring(0, byteLen);
}

function trimBencodeTail(val: string): string {
  return val
    .replace(/\d+:(?:piece length|pieces|files|length|path(?:\.utf-8)?|name(?:\.utf-8)?|private|source|publisher|ed2k|filehash|md5sum)[\s\S]*$/i, '')
    .trim();
}

export function extractReleaseFilename(text: string): string | null {
  if (!text) return null;
  const cleanText = cleanTopicHtml(text);

  // 1. Authoritative Bencoded .torrent: name.utf-8<len>:<filename> or 4:name<len>:<filename>
  const mBencodeUtf8 = cleanText.match(/name\.utf-8(\d+):([^\r\n]+)/i);
  if (mBencodeUtf8 && mBencodeUtf8[1] && mBencodeUtf8[2]) {
    const len = parseInt(mBencodeUtf8[1], 10);
    const val = trimBencodeTail(sliceUtf8Bytes(mBencodeUtf8[2], len));
    if (val.length > 5) return val;
  }

  const mBencode = cleanText.match(/4:name(\d+):([^\r\n]+)/);
  if (mBencode && mBencode[1] && mBencode[2]) {
    const len = parseInt(mBencode[1], 10);
    const val = trimBencodeTail(sliceUtf8Bytes(mBencode[2], len));
    if (val.length > 5) return val;
  }

  const mBencode2 = cleanText.match(/name\d+:([a-zA-Z0-9._\s-]+?\.(?:mkv|avi|mp4|ts|m2ts))\b/i);
  if (mBencode2 && mBencode2[1]) {
    const val = mBencode2[1].trim();
    if (val.length > 5) return val;
  }

  // 2. Download link with video filename attribute or text
  const mLink = cleanText.match(/href="[^"]*(?:download|\.torrent)[^"]*"[^>]*>.*?([a-zA-Z0-9._\s-]+\.(?:mkv|avi|mp4|ts|m2ts))\b/i);
  if (mLink && mLink[1]) {
    return mLink[1].trim();
  }

  // 3. Magnet dn parameter: dn=...
  const mDn = cleanText.match(/[?&]dn=([^&]+)/);
  if (mDn && mDn[1]) {
    try {
      const decoded = decodeURIComponent(mDn[1].replace(/\+/g, ' ')).trim();
      if (decoded.length > 5 && !/^(?:rutor|nnm|megapeer|kinozal|rutracker|torrentkino)/i.test(decoded)) return decoded;
    } catch {}
  }

  // 4. Generic release-style video filename in text
  const mVideo = cleanText.match(/\b([a-zA-Z0-9._-]+\.(?:1080p|720p|2160p|4k|bdrip|web-dl|bluray|hdr|dovi|remux)[a-zA-Z0-9._-]*\.(?:mkv|avi|mp4|ts|m2ts))\b/i);
  if (mVideo && mVideo[1]) {
    return mVideo[1].trim();
  }

  // 5. RuTor and Russian trackers: Скачать [filename].torrent (fallback only, never overriding full video filenames)
  const mDown = cleanText.match(/Скачать\s+([^<]+?)\.torrent/i);
  if (mDown && mDown[1]) {
    const clean = mDown[1].trim();
    if (clean.length > 5) return clean;
  }

  return null;
}

export function hasExplicitSdr(value?: string): boolean {
  if (!value) return false;
  return (
    /[\._-]sdr[\._-]/iu.test(value) ||
    /\|\s*sdr\s*\|/iu.test(value) ||
    /\[sdr\]/iu.test(value) ||
    /\bsdr\b/iu.test(value) ||
    /(?:^|[^a-zA-Zа-яА-ЯёЁ0-9])8[\s._-]*(?:bit|бит)(?=$|[^a-zA-Zа-яА-ЯёЁ0-9])/iu.test(value)
  );
}

export function isDualDvHdr(
  itemOrText?: string | { dynamicRange?: DynamicRange; rawTitle?: string; title?: string; magnetUrl?: string; releaseFilename?: string }
): boolean {
  if (!itemOrText) return false;
  let text = '';
  if (typeof itemOrText === 'string') {
    text = itemOrText;
  } else {
    if (itemOrText.dynamicRange && itemOrText.dynamicRange !== 'dolby-vision') {
      return false;
    }
    const dn = extractDnFromMagnet(itemOrText.magnetUrl);
    text = [itemOrText.rawTitle, itemOrText.title, itemOrText.releaseFilename, dn].filter(Boolean).join(' ');
  }
  if (!text) return false;

  const isDv = /dolby[\s._-]*vision|\bdovi\b|\b(?:dvhe|dvh1|dva1)\b|\b(?:profile[\s._-]*[578]|dv[\s._-]*p[578]|p[78][\s._-]*dv)\b|\bdv\b/iu.test(text);
  if (!isDv) return false;

  // Composite tags: HDR-DV, DV-HDR, HDR10-DV, DV-HDR10, HDR10+DV, DV+HDR
  if (/hdr(?:10(?:\+|plus)?)?[\s._+x/-]*dovi|dovi[\s._+x/-]*hdr(?:10(?:\+|plus)?)?/iu.test(text)) {
    return true;
  }
  if (/hdr(?:10(?:\+|plus)?)?[\s._+x/-]*dv\b|\bdv[\s._+x/-]*hdr(?:10(?:\+|plus)?)?/iu.test(text)) {
    return true;
  }

  const isP5Only = /\b(?:p5|profile[\s._-]*5)\b|dvhe\.05/iu.test(text);
  if (isP5Only && !/\bhdr(?:10(?:\+|plus)?)?\b/iu.test(text)) {
    return false;
  }

  return (
    /\bhdr(?:10(?:\+|plus)?)?\b/iu.test(text) ||
    /\b(?:p[78]|profile[\s._-]*[78]|mel|fel)\b/iu.test(text)
  );
}

export function formatDynamicRange(
  range?: string,
  contextOrItem?: string | { dynamicRange?: DynamicRange; rawTitle?: string; title?: string; magnetUrl?: string; releaseFilename?: string }
): string {
  if (!range || range === 'unknown') return '';
  const r = range.toLowerCase().replace(/[\s_-]+/g, '');
  if (r.includes('dolby') || r === 'dv') {
    return isDualDvHdr(contextOrItem) ? 'DV • HDR' : 'DV';
  }
  if (r === 'hdr10plus' || r === 'hdr10+') return 'HDR10+';
  if (r === 'hdr10') return 'HDR10';
  if (r === 'hdr') return 'HDR';
  if (r === 'sdr') return 'SDR';
  return range.toUpperCase();
}

export function extractDynamicRange(value: string): DynamicRange {
  if (!value) return 'sdr';
  const cleanVal = cleanDonorSource(value);

  // 1. Explicit SDR check (absolute top priority):
  // If the release title, filename, or technical specs explicitly state SDR:
  if (hasExplicitSdr(cleanVal)) {
    return 'sdr';
  }

  // 2. Dolby Vision:
  // Strict check: must NOT match audio tags (e.g. '| D, DV |' or audio voice tags) or plain HDR without DV
  const isAudioDvTag = /\|\s*(?:[dplarдплар]\s*,\s*)*dv\b|\bdv\s*,\s*[dplarдплар]\b/iu.test(cleanVal);
  const hasExplicitDv = !isAudioDvTag && (
    /dolby[\s._-]*vision|\bdovi\b|\b(?:dvhe|dvh1|dva1)\b|\b(?:profile[\s._-]*[578]|dv[\s._-]*p[578]|p[78][\s._-]*dv)\b/iu.test(cleanVal) ||
    /\bdv[\s._-]*(?:hdr|p[578]|profile|hevc|remux|web-?dl|bluray|blu-ray|1080|2160|4k)\b/iu.test(cleanVal) ||
    /(?:hdr[\s._-]*(?:10(?:\+|plus)?)?[\s._-]*)?\b(?:dv|dovi)\b/iu.test(cleanVal)
  );
  if (hasExplicitDv) {
    return 'dolby-vision';
  }

  // 3. HDR10+ (Dynamic metadata HDR)
  const hasExplicitHdr10Plus = /hdr10[\s._-]*(?:\+|plus)|hdr[\s._-]*(?:\+|plus)/iu.test(cleanVal);
  if (hasExplicitHdr10Plus) {
    return 'hdr10plus';
  }

  // 4. HDR10 (Static metadata HDR)
  const hasExplicitHdr10 = /\bhdr10\b|hdr-10(?![+\s._-]*plus)/iu.test(cleanVal);
  if (hasExplicitHdr10) {
    return 'hdr10';
  }

  // 5. Explicit HDR markers (General HDR, HLG, BT.2020 color gamut, SMPTE ST 2084 PQ curve, MaxCLL/MaxFALL)
  // Ignore HDRip (standard def / 720p SDR rip)
  const withoutHdRip = cleanVal.replace(/\bhdrip\b/giu, '');

  const hasGeneralHdr =
    /\bhlg\b|hybrid[\s._-]*log[\s._-]*gamma/iu.test(withoutHdRip) ||
    /(?:bt|rec)[\s._-]*2020/iu.test(withoutHdRip) ||
    /(?:smpte|st)[\s._-]*2084|\bpq\b/iu.test(withoutHdRip) ||
    /maxcll|maxfall/iu.test(withoutHdRip) ||
    /\bhdr\b/iu.test(withoutHdRip) ||
    /[\[\(|]\s*hdr\s*[\]\)|]/iu.test(withoutHdRip);

  if (hasGeneralHdr) {
    return 'hdr';
  }

  // 6. 4K / UHD 10-bit HEVC content (industry standard 10-bit color for 4K video is HDR10, unless explicitly SDR)
  const is4K = /(?:2160p?|4k|uhd|3840\s*[xх]|3832\s*[xх]|4096\s*[xх])/iu.test(cleanVal);
  const is10Bit4K =
    is4K &&
    /(?:^|[^a-zA-Zа-яА-ЯёЁ0-9])(?:10[\s._-]*(?:bit|бит)|main[\s._-]*10|hi10p)(?=$|[^a-zA-Zа-яА-ЯёЁ0-9])/iu.test(cleanVal);
  if (is10Bit4K && !hasExplicitSdr(cleanVal)) {
    return 'hdr';
  }

  // 7. Physical Ultra HD Blu-ray / 4K Remux disc standard:
  // Physical BDA Ultra HD Blu-ray discs are natively authored in HDR10.
  // Applies strictly to 4K Blu-ray / Remux discs (e.g. "BDRemux 2160p", "Blu-ray 2160p", "2160p Remux"),
  // NOT to WEB-DL, WEBRip, HDTV, or BDRip!
  const isUhdBluRayDisc =
    is4K &&
    /\b(?:bdremux|bd-remux|remux|bluray|blu-ray)\b/iu.test(cleanVal) &&
    !/\bbd-?rip\b/iu.test(cleanVal);
  const isWebOrBroadcast = /web-?dl|web-?rip|hdtv/iu.test(cleanVal);

  if (isUhdBluRayDisc && !isWebOrBroadcast) {
    return 'hdr';
  }

  // 8. Default fallback: SDR for all standard releases (including 4K WEB-DLs without HDR tagging)
  return 'sdr';
}

const SEASON_RANGE_RE =
  /(?:\bS0?(\d{1,2})\s*[-–—]\s*(?:S?0?)(\d{1,2})\b(?!\s*(?:сери[яий]|выпуск|эпизод|из\s*\d+|ep\b))|сезон[ыа]?(?:\s*[:№#]\s*|\s+)0?(\d{1,2})\s*[-–—]\s*0?(\d{1,2})\b(?!\s*(?:сери[яий]|выпуск|эпизод|из\s*\d+|ep\b))|0?(\d{1,2})\s*[-–—]\s*0?(\d{1,2})\s*сезон[ыа]?\b)/iu;

export function extractSeason(value: string): number | undefined {
  // Check for multi-season range first, e.g. "Сезоны 1-8", "[S01-S05]", "1-4 сезоны"
  const matchRange = value.match(SEASON_RANGE_RE);
  if (matchRange) {
    const s1 = Number(matchRange[1] || matchRange[3] || matchRange[5]);
    const s2 = Number(matchRange[2] || matchRange[4] || matchRange[6]);
    if (s1 > 0 && s2 >= s1 && s2 <= 60) {
      return s1;
    }
  }

  // Single season check - strictly series keywords, will NOT match episode numbers/ranges like "Сезон 1 - 14 серии"
  const match = value.match(
    /(?:\bS|с\.|season\s*)0?(\d{1,2})\b(?!\s*(?:[-–—]\s*\d+\s*)?(?:сери[яий]|выпуск|эпизод|из\s*\d+|ep\b))|сезон(?:\s*[:№#]\s*|\s+)0?(\d{1,2})\b(?!\s*(?:[-–—]\s*\d+\s*)?(?:сери[яий]|выпуск|эпизод|из\s*\d+|ep\b))|0?(\d{1,2})\s*сезон[а-я]*|(?:\b|\[)0?(\d{1,2})[xх]\d{1,3}/iu
  );
  if (match) {
    const s = Number(match[1] ?? match[2] ?? match[3] ?? match[4]);
    if (s > 0 && s <= 60) return s;
  }
  return undefined;
}

export function extractSeasonEnd(value: string): number | undefined {
  const matchRange = value.match(SEASON_RANGE_RE);
  if (matchRange) {
    const s1 = Number(matchRange[1] || matchRange[3] || matchRange[5]);
    const s2 = Number(matchRange[2] || matchRange[4] || matchRange[6]);
    if (s1 > 0 && s2 >= s1 && s2 <= 60) {
      return s2;
    }
  }
  return undefined;
}

export function extractPart(value: string): number | undefined {
  const match = value.match(/(?:часть|part|глава|chapter)\s*(?:№|#)?\s*(\d{1,2})\b/iu);
  return match ? Number(match[1]) : undefined;
}

export function russianLanguageStatus(value: string): LanguageStatus {
  return /(?:\b(?:rus|ru)\b|рус(?:ский|ская|ская озвучка|\.)|дублирован|дубляж|\bдуб\b|многоголос|\bмво\b|двухголос|\bдво\b|одноголос|\bаво\b|закадров|профессиональн(?:ый|ая) перевод|\b(?:mvo|dvo|avo|d\.?l\.)\b|\bлицензия\b|\|\s*(?:[DPLAR]|Р|L\d?)\b|\|\s*[^|]*(?:[DPLAR]|Р|L\d?)(?:\s*,\s*(?:[DPLAR]|Р|L\d?))*\s*(?:\||$)|itunes|кинопоиск|okko|ivi|start|kion|premier)/iu.test(value)
    ? 'confirmed'
    : 'unknown';
}

export function isVideoRelease(rawTitle: string, category?: string): boolean {
  const normCat = (category || '').toLowerCase();

  // 1. Check tracker category / forum name if available
  if (normCat) {
    const nonVideoCat = /(?:музык|саундтрек|soundtrack|\bost\b|дискографи|песни|клип[ы]|audio|аудио|игр[ыа]|games?|nintendo|playstation|\bps[1-5p]\b|ps\s*vita|xbox|wii|3ds|gamecube|dreamcast|sega|dendy|famicom|консол|эмулятор|soft|софт|программ|утилит|системн|драйвер|антивирус|офис|браузер|android|андроид|\bios\b|iphone|ipad|macos|windows|linux|книг[иа]|журнал|литератур|комикс|манга|аудиокниг|радиоспектакл|подкаст|словар|справочник|энциклопед|учебник|пресса|курс|видеокурс|обучен|урок|тренинг|вебинар|лекци|образован|учебн|иностранн\S*\s+язык|английский|немецкий|французский|испанский|китайский|японский|программирован|обои|шрифт|картинк|фото|график|клипарт|разное|распечатай|настольн|дизайн|моделир|мобильн|навигац|прошивк|караоке)/iu;
    if (nonVideoCat.test(normCat)) {
      return false;
    }
  }

  // Strong video indicators (video quality, rip type, resolution, video codecs)
  const hasVideoIndicator = /(?:bdr(?:ip)?|web-?dl(?:rip)?|web-?rip|dvd(?:rip)?|dvd-?[59]|sat-?rip|iptv|hdtv(?:rip)?|blu-?ray|remux|telecine|telesync|camrip|\b2160[pi]?\b|\b1440[pi]?\b|\b1080[pi]?\b|\b720[pi]?\b|\b576[pi]?\b|\b480[pi]?\b|\b360[pi]?\b|\b4k\b|\buhd\b|\bhevc\b|\bavc\b|\bx264\b|\bx265\b|\bh\.?264\b|\bh\.?265\b|\d{3,4}\s*[xх×]\s*\d{3,4})/iu.test(rawTitle);

  // 2. Music / Soundtrack indicators in title:
  // If explicitly marked as soundtrack/score and lacks video indicators
  if (/(?:\((?:ost|score)\)|\[(?:ost|score)\]|\bost\b|\bscore\b|soundtrack|саундтрек|музыка из фильма|музыка к фильму)/iu.test(rawTitle)) {
    if (!hasVideoIndicator) {
      return false;
    }
  }

  // Pure music album markers
  if (/(?:дискография|discography|audio\s*cd|vinyl\s*rip|\bvinyl\b)/iu.test(rawTitle)) {
    if (!hasVideoIndicator) {
      return false;
    }
  }

  // Audio formats and bitrates (MP3, FLAC, APE, ALAC, WAV, M4A, AAC, OGG, WMA, CUE, 320 kbps, Lossless, etc.) -
  // ONLY filtered out if there are NO video indicators in the release title, so movie releases
  // with audio specifications (e.g. "BDRip 1080p | AC3 384 kbps, MP3 320 kbps, FLAC") are never rejected.
  if (!hasVideoIndicator) {
    if (/(?:\bmp3\b|\bflac\b|\bape\b|\balac\b|\bwav\b|\bm4a\b|\baac\b|\bogg\b|\bwma\b|\bdsd\b|\bsacd\b|\bcue\b|lossless|\b(?:320|256|192|128)\s*kbps\b|\bkbps\b)/iu.test(rawTitle)) {
      return false;
    }
    if (/(?:дискография|discography|audio\s*cd|vinyl\s*rip|\bvinyl\b|\bсингл\b|\bsingle\b|\balbum\b|\bальбом\b|\bсборник\b|\bтреки\b|\bпесни\b)/iu.test(rawTitle)) {
      return false;
    }
    // Graphics, pictures, wallpapers, printables, DIY
    if (/(?:\[[^\]]*\b(?:png|jpg|jpeg|psd|raw|tiff|bmp|svg|ai|eps)\b[^\]]*\]|\bpng\b|\bpsd\b|\btiff\b|\bвектор\b|\bклипарт\b|\bобои\b|\bwallpapers?\b)/iu.test(rawTitle)) {
      return false;
    }
    if (/(?:распечатай\s*и\s*играй|декор\s*своими\s*руками|своими\s*руками|настольн(?:ая|ые)\s*игр(?:а|ы)|бумажн(?:ая|ое|ый)\s*модел)/iu.test(rawTitle)) {
      return false;
    }
    // Books, comics, manga, documents
    if (/(?:\bfb2\b|\bepub\b|\bdjvu\b|\bкомикс[ы]?\b|\bcomics\b|\bmanga\b|\bманга\b|\bpdf\b|аудиокнига|аудиокниги|читает\s*:)/iu.test(rawTitle)) {
      return false;
    }
    // Software, OS, drivers, APKs, courses, flashcards, console/game image formats
    if (/(?:repack\s*&\s*portable|\bportable\b|portable\s*by|драйвер|windows\s*(?:10|11|7|xp)\s*(?:pro|home|x64)|\.apk\b|\bapk\b|\bandroid\b|macos|linux|\biso\b|образ\s*диска|патч|русификатор|crack|keygen|ankidroid|\banki\b|фл[эе]ш-?карт|flash\s*cards?|восстановление\s+фл[эе]ш|видеокурс|вебинар|самоучител|учебник|интерактивн(?:ый|ая|ое)\s+курс|\b(?:nsp|xci|nsz|xcz|pkg|vpk|cia|wbfs|xex)\b|версия\s+игры|таблетка|лекарство\s*:)/iu.test(rawTitle)) {
      return false;
    }
  }

  // 3. Games & console indicators in title:
  if (/(?:repack\s+от|repack\s+by|dodi\s*repack|fitgirl|хатаб|xatab|механики|elamigos|chovka|decepticon|insaneramzes|r\.?\s*g\.?\s*(?:механики|mechanics|catalyst|freedom|games|origins|steamgames)|\[pc\]|\[nintendo(?:\s+switch|\s+3ds|\s+ds|\s+wii(?:\s*u)?)?\]|nintendo\s+switch|\[(?:ps[1-5p]|ps\s*vita|psp|psx|xbox(?:\s*(?:360|one|series\s*[xs]))?|wii\s*u?|3ds|nds|gba|nes|snes|sega|switch|ns|nsw|nsp|xci|nsz|xcz|pkg|vpk|cia|wbfs|xex)\]|playstation\s*[1-5]|xbox\s*(?:360|one|series\s*[xs])|gog\s*rip|steam\s*rip|\+\s*\d*\s*dlc\b|\[dlc\])/iu.test(rawTitle)) {
    return false;
  }

  return true;
}

const UNAMBIGUOUS_REALITY_SHOWS = [
  'звезды в африке', 'новые звезды в африке', 'звезды в джунглях',
  'выжить в дубае', 'выжить в самарканде', 'выжить в стамбуле',
  'сокровища императора', 'последний герой', 'выживалити',
  'суперниндзя', 'суперниндзя дети', 'остров сокровищ знаки судьбы',
  'большой куш', 'мастер игры', 'тайный миллионер', 'три острова',
  'фактор страха', 'форт боярд', 'пацанки', 'большие девочки',
  'четыре свадьбы', 'четыре дачи', 'четыре жены', 'дом 2',
  'беременна в 16', 'мама в 16', 'чадо из ада', 'ждули',
  'моя свекровь монстр', 'селянка горожанка', 'невеста экстра любовь',
  'влюбись если сможешь', 'сердце ивлеевой', 'сердце клавы',
  'ставка на любовь', 'свадьба вслепую', 'богиня свиданий',
  'богиня шопинга', 'большое переселение', 'ревизорро',
  'новый ревизорро', 'решала', 'найди по id', 'адская кухня',
  'адский шеф', 'битва шефов', 'молодые ножи', 'кондитер',
  'король десертов', 'на ножах', 'черный список на кухне',
  'домохозяйки против шефов', 'русский шеф', 'сладкий мир',
  'битва пикников', 'просто кухня', 'шоу аватар', 'голос дети',
  'голос уже не дети', 'ну ка все вместе', 'суперстар возвращение',
  'виа суперстар', 'ты супер', 'музыкальная интуиция', 'ярче звезд',
  'три аккорда', 'точь в точь', 'две звезды отцы и дети',
  'ледниковый период', 'новые танцы', 'битва поколений',
  'поймай меня если сможешь', 'синяя птица', 'удивительные люди',
  'comedy club', 'однажды в россии', 'stand up', 'женский стендап',
  'открытый микрофон', 'импровизация', 'импровизаторы', 'шоу воли',
  'лига городов', 'уральские пельмени', 'квн',
  'битва экстрасенсов', 'новая битва экстрасенсов',
  'экстрасенсы битва сильнейших', 'экстрасенсы реванш',
  'место силы', 'экстра такси', 'человек невидимка',
  'что где когда', 'своя игра', 'кто хочет стать миллионером',
  'поле чудес', 'сто к одному', 'пятеро на одного', 'слабое звено',
  'полный блэкаут', 'обратный отсчет', 'близкие люди',
  'привет андрей', 'песни от всей души', 'прямой эфир',
  'пусть говорят', 'мужское женское', 'давай поженимся',
  'модный приговор', 'секрет на миллион', 'звезды сошлись',
  'за гранью', 'ты не поверишь', 'жди меня',
  'квартирный вопрос', 'дачный ответ', 'большая переделка',
  'орел и решка', 'мир наизнанку', 'гастротур', 'поедем поедим',
  'живая еда', 'чудо техники'
];

const AMBIGUOUS_REALITY_SHOWS = new Set([
  'титаны', 'вызов', 'прятки', 'погоня', 'холостяк', 'охотники',
  'маска', 'голос', 'конфетка', 'фантастика', 'игра', 'концерты',
  'звезды', 'гадалка', 'слепая', 'вернувшиеся', 'назад в будущее',
  'малахов', 'днк'
]);

const normalizeShowKey = (str: string): string =>
  normaliseText(str).replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();

const UNAMBIGUOUS_REALITY_REGEX = new RegExp(
  `(?:^|\\s)(?:${UNAMBIGUOUS_REALITY_SHOWS.join('|')})(?:$|\\s)`,
  'u'
);

export function detectContentType(value: string): Exclude<ContentType, 'all'> {
  if (
    /реалити|reality\s*show|(?:теле|ток-?)?шоу\b|квн\b|comedy\b|стендап\b|stand\s*up\b|эфир\s+от|выпуск(?:и|а|ов)?\b|зв[её]зды\s+в\s+(?:джунглях|африке)|выжить\s+в\b|последний\s+герой|шоу\s+воли|импровизац|импровизатор|уральские\s+пельмени|однажды\s+в\s+россии|что\s+было\s+дальше/iu.test(
      value
    )
  ) {
    return 'reality';
  }

  const normalizedFull = normalizeShowKey(value);
  if (UNAMBIGUOUS_REALITY_REGEX.test(normalizedFull)) {
    return 'reality';
  }

  const parsedTitle = normalizeShowKey(titleFromRelease(value).title);
  if (AMBIGUOUS_REALITY_SHOWS.has(parsedTitle)) {
    const hasShowBroadcastHint =
      /(?:выпуск|эфир|тнт|стс|нтв|пятница|первый\s+канал|россия\s*1|тв-?3|домашний|телеканал\s*ю|канал\s*ю|рен\s*тв)/iu.test(value);
    const hasForeignTitle = /\/[^/]*[a-z]{3,}/i.test(value);
    if (hasShowBroadcastHint && !hasForeignTitle) {
      return 'reality';
    }
  }

  if (
    /(?:\bS\d{1,2}\b|сезон|с\.\d{1,2}\b|сери[яий]|эпизод|season|\b\d{1,2}[xх]\d{1,3}\b|\[\s*\d+\s*(?:[-–—]\s*\d+)?\s*(?:из|\/)\s*\d+\s*\]|\b\d+\s*(?:[-–—]\s*\d+)?\s*(?:из|\/)\s*\d+\b|\[\s*\d{1,3}\s*[-–—]\s*\d{1,3}\s*\]|\b(?:мини|теле)?сериал\b)/iu.test(
      value
    )
  )
    return 'series';
  return 'movie';
}

export function parseSizeBytes(value?: string): number | undefined {
  if (!value) return undefined;
  const match = value.replace(',', '.').match(/([\d.]+)\s*(?:гб|gb|ги?б|мб|mb|ми?б|тб|tb|ти?б|kb|кб)/iu);
  if (!match) return undefined;
  const number = Number(match[1]);
  if (!Number.isFinite(number)) return undefined;
  const unit = match[0].toLocaleLowerCase('ru-RU');
  if (/тб|tb|тиб/u.test(unit)) return Math.round(number * 1024 ** 4);
  if (/гб|gb|гиб/u.test(unit)) return Math.round(number * 1024 ** 3);
  if (/мб|mb|миб/u.test(unit)) return Math.round(number * 1024 ** 2);
  return Math.round(number * 1024);
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined) return 'Не указано';
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export function parseRussianDate(value?: string): string | undefined {
  if (!value) return undefined;
  const iso = Date.parse(value);
  if (!Number.isNaN(iso)) return new Date(iso).toISOString();
  const months: Record<string, number> = { янв: 0, фев: 1, мар: 2, апр: 3, май: 4, июн: 5, июл: 6, авг: 7, сен: 8, окт: 9, ноя: 10, дек: 11 };
  const match = value.match(/(\d{1,2})\s+([А-Яа-я]{3})\s+(\d{2,4})/u);
  if (!match || months[match[2].slice(0, 3).toLocaleLowerCase('ru-RU')] === undefined) return undefined;
  const year = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
  return new Date(Date.UTC(year, months[match[2].slice(0, 3).toLocaleLowerCase('ru-RU')], Number(match[1]))).toISOString();
}
