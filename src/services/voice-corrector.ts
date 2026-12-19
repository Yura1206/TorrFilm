import { fetchHtmlPage } from './http-client';
import { noveltiesService } from './novelties-service';

/**
 * Calculates Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}

/**
 * Strips conversational speech prefixes and edges.
 */
export function cleanSpokenInput(spokenText: string): string {
  let cleaned = (spokenText || '').trim();
  cleaned = cleaned.replace(/^[.,\/#!$%\^&\*;:{}=\-_`~()?'«»\s]+|[.,\/#!$%\^&\*;:{}=\-_`~()?'«»\s]+$/g, '');
  cleaned = cleaned
    .replace(/^(?:найди|найдите|поищи|покажи|включи|смотреть|вруби|хочу посмотреть)\s+/iu, '')
    .replace(/^(?:фильм|сериал|мультфильм|мультик|шоу|кино|передачу)\s+/iu, '')
    .replace(/\s*[.,:\-–—([{]?\s*(?:фильм|сериал|мультфильм|мультик|шоу|кино|передачу)\s*[)\]}]?\s*$/iu, '')
    .trim();
  return cleaned;
}

type GrammaticalGender = 'm' | 'f' | 'n';

const STOP_WORDS_NO_GENDER = new Set([
  'и', 'а', 'но', 'или', 'да', 'не', 'ни', 'бы', 'же', 'ли', 'то', 'что', 'кто', 'как', 'где', 'когда', 'куда', 'откуда',
  'почему', 'зачем', 'чем', 'в', 'во', 'на', 'под', 'над', 'про', 'без', 'из', 'от', 'до', 'для', 'при', 'по', 'к', 'ко',
  'с', 'со', 'у', 'о', 'об', 'обо', 'за', 'через', 'перед', 'между', 'около', 'вокруг', 'после', 'сквозь', 'вдоль',
  'внутри', 'внутрь', 'против', 'вместо', 'кроме', 'среди', 'ради', 'благодаря', 'вопреки', 'согласно',
  'он', 'она', 'оно', 'они', 'мы', 'вы', 'ты', 'я', 'его', 'её', 'ее', 'их', 'мне', 'тебе', 'нам', 'вам',
  'очень', 'почти', 'совсем', 'всегда', 'никогда', 'иногда', 'часто', 'редко', 'скоро', 'давно', 'недавно',
  'вчера', 'сегодня', 'завтра', 'утром', 'днем', 'днём', 'вечером', 'ночью', 'летом', 'зимой', 'весной', 'осенью',
  'дома', 'рядом', 'вместе', 'снова', 'опять', 'тут', 'там', 'здесь', 'туда', 'сюда', 'назад', 'вперед', 'вперёд',
  'вверх', 'вниз', 'наверх', 'влево', 'вправо', 'уже', 'еще', 'ещё', 'ведь', 'лишь', 'только', 'даже', 'просто',
  'потом', 'затем', 'пока', 'если', 'хотя', 'чтобы', 'потому', 'поэтому', 'так', 'вот', 'вон',
  'один', 'одна', 'одно', 'два', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять',
  'сто', 'тысяча', 'много', 'мало', 'несколько', 'сколько', 'столько',
  'мой', 'моя', 'моё', 'мое', 'твой', 'твоя', 'твоё', 'твое', 'свой', 'своя', 'своё', 'свое',
  'наш', 'наша', 'наше', 'ваш', 'ваша', 'ваше', 'этот', 'эта', 'это', 'тот', 'та', 'того', 'сам', 'сама', 'само',
  'весь', 'вся', 'всё', 'все', 'какой', 'какая', 'какое', 'такой', 'такая', 'такое', 'другой', 'другая', 'другое'
]);

const SUBSTANTIVIZED_ADJECTIVES = new Set([
  'прошлое', 'будущее', 'настоящее', 'неизвестное', 'невозможное', 'неведомое', 'главное', 'личное',
  'прекрасное', 'животное', 'насекомое', 'мороженое', 'пирожное', 'вселенная', 'столовая', 'ванная',
  'гостиная', 'прихожая', 'набережная', 'сборная', 'прямая', 'кривая', 'рабочий', 'военный', 'учёный', 'ученый'
]);

const MASCULINE_A_NOUNS = new Set([
  'папа', 'дядя', 'дедушка', 'мужчина', 'юноша', 'судья', 'старшина', 'слуга', 'воевода', 'мальчишка',
  'братишка', 'сирота', 'коллега', 'убийца', 'пьяница', 'бродяга', 'работяга', 'симпатяга', 'бедняга'
]);

const NEUTER_MYA_NOUNS = new Set([
  'время', 'имя', 'пламя', 'знамя', 'семя', 'бремя', 'племя', 'стремя', 'темя', 'вымя'
]);

const FEMININE_SOFT_SIGN_NOUNS = new Set([
  'ночь', 'любовь', 'кровь', 'жизнь', 'смерть', 'тень', 'дверь', 'осень', 'вещь', 'боль', 'соль', 'роль',
  'цель', 'часть', 'власть', 'месть', 'мысль', 'связь', 'ложь', 'дочь', 'мать', 'лошадь', 'площадь',
  'тетрадь', 'кровать', 'молодежь', 'молодёжь', 'глушь', 'тишь', 'пыль', 'грязь', 'страсть', 'честь',
  'грусть', 'радость', 'слабость', 'молодость', 'старость', 'скорость', 'новость', 'память', 'совесть',
  'скатерть', 'постель', 'метель', 'карусель', 'модель', 'цель', 'песня', 'земля', 'неделя', 'история'
]);

const MASCULINE_OI_STEMS = new Set([
  'больш', 'чуж', 'плох', 'сух', 'глух', 'дорог', 'друг', 'золот', 'молод', 'свят', 'прост', 'жив',
  'зл', 'больн', 'пуст', 'смешн', 'родн', 'крут', 'лесн', 'ночн', 'морск', 'земн', 'городск', 'мужск',
  'двойн', 'тройн', 'цветн', 'стальн', 'стеклянн', 'делозн', 'водян', 'ледян', 'огненн', 'смел', 'слеп',
  'хром', 'нем', 'туп', 'остр', 'сыр', 'крив', 'прям', 'бос', 'гол', 'жирн', 'густ', 'част'
]);

function getAdjectiveGenderAndStem(word: string): { gender: GrammaticalGender; stem: string; ending: string } | null {
  const lower = word.toLowerCase();
  if (lower.length < 4) return null;
  if (STOP_WORDS_NO_GENDER.has(lower) || SUBSTANTIVIZED_ADJECTIVES.has(lower)) return null;

  if (lower.endsWith('ая') || lower.endsWith('яя')) {
    return { gender: 'f', stem: lower.slice(0, -2), ending: lower.slice(-2) };
  }
  if (lower.endsWith('ое') || lower.endsWith('ее')) {
    return { gender: 'n', stem: lower.slice(0, -2), ending: lower.slice(-2) };
  }
  if (lower.endsWith('ый') || lower.endsWith('ий') || lower.endsWith('ой')) {
    // Avoid possessive "-ий" like "собачий" / "третий" if we aren't inflecting it
    if (lower.endsWith('чий') || lower.endsWith('тий') || lower.endsWith('сий') || lower.endsWith('жий')) {
      // Check if it's a normal adjective like "хороший", "свежий", "горячий", "могучий", "тихий"
      if (!/(?:хорош|свеж|горяч|могуч|колюч|летуч|дремуч|кипуч|шипуч|гремуч|пахуч|тягуч|богач|рыж|чуж|похож|пригож|неуклюж)ий$/.test(lower)) {
        return null;
      }
    }
    return { gender: 'm', stem: lower.slice(0, -2), ending: lower.slice(-2) };
  }
  return null;
}

function inflectAdjective(stem: string, targetGender: GrammaticalGender, originalEnding: string): string {
  const lastChar = stem.slice(-1);
  const isGKH = /[гкх]/u.test(lastChar);
  const isSibilant = /[жшчщц]/u.test(lastChar);
  const isSoftBase = originalEnding === 'яя' || originalEnding === 'ее' && !isSibilant || (originalEnding === 'ий' && !isGKH && !isSibilant);

  if (targetGender === 'f') {
    if (isSoftBase) return stem + 'яя';
    return stem + 'ая';
  }
  if (targetGender === 'n') {
    if (isSoftBase) return stem + 'ее';
    if (isSibilant && !MASCULINE_OI_STEMS.has(stem)) return stem + 'ее';
    return stem + 'ое';
  }
  // targetGender === 'm'
  if (MASCULINE_OI_STEMS.has(stem)) return stem + 'ой';
  if (isSoftBase || isGKH || isSibilant) return stem + 'ий';
  return stem + 'ый';
}

function detectWordGender(word: string): GrammaticalGender | null {
  const lower = word.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  if (!lower || lower.length < 2) return null;
  if (STOP_WORDS_NO_GENDER.has(lower)) return null;

  // Possessive adjectives like "собачье", "лисье", "волчье"
  if (lower.endsWith('ье') && lower.length >= 4) return 'n';
  if (lower.endsWith('ья') && !/(?:семья|статья|судья|свинья|скамья|ладья|келья)$/.test(lower) && lower.length >= 4) return 'f';

  // Standard adjectives
  const adj = getAdjectiveGenderAndStem(lower);
  if (adj) return adj.gender;

  // Nouns
  if (NEUTER_MYA_NOUNS.has(lower)) return 'n';
  if (MASCULINE_A_NOUNS.has(lower)) return 'm';
  if (FEMININE_SOFT_SIGN_NOUNS.has(lower)) return 'f';

  if (lower.endsWith('о') || lower.endsWith('е') || lower.endsWith('ё')) {
    return 'n';
  }
  if (lower.endsWith('а') || lower.endsWith('я')) {
    return 'f';
  }
  // Words ending in a hard consonant (not ь, not й, not vowels) are overwhelmingly masculine in nominative singular
  if (/[бвгджзклмнпрстфхцчшщ]$/u.test(lower)) {
    return 'm';
  }
  return null;
}

/**
 * Fixes Russian adjective gender agreement errors from speech-to-text
 * (e.g. "Идеальная собачье Рождество" -> "Идеальное собачье Рождество").
 */
export function fixAdjectiveGenderAgreement(text: string): string {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return text;

  const result = [...tokens];
  // Traverse right-to-left so chains of adjectives ("Идеальная собачье Рождество") propagate from the noun
  for (let i = result.length - 2; i >= 0; i--) {
    const currRaw = result[i];
    const nextRaw = result[i + 1];
    // Only adjust clean alphabetic words without trailing punctuation separating clauses
    if (/[,.:;!?()«»"']$/.test(currRaw)) continue;

    const adj = getAdjectiveGenderAndStem(currRaw);
    if (!adj) continue;

    const targetGender = detectWordGender(nextRaw);
    if (!targetGender || targetGender === adj.gender) continue;

    const inflected = inflectAdjective(adj.stem, targetGender, adj.ending);
    if (inflected && inflected !== currRaw.toLowerCase()) {
      const startsUpper = currRaw[0] === currRaw[0].toUpperCase() && currRaw[0] !== currRaw[0].toLowerCase();
      result[i] = startsUpper ? inflected.charAt(0).toUpperCase() + inflected.slice(1) : inflected;
    }
  }
  return result.join(' ');
}

/**
 * Common cinema & speech-to-text corrections, supporting both Russian misrecognitions
 * and Android TV voice engine outputs in Latin/English characters.
 */
export function normalizeSpeechResult(text: string): string {
  let cleaned = cleanSpokenInput(text);

  // Common spoken variants, title compoundings, English speech recognition artifacts and phonetic mistakes
  cleaned = cleaned.replace(/(?<!\p{L})(?:ган[г]?стер[\s-]*л[аеэи]нд[а]?|gangst(?:er|a)s?(?:'?s)?[\s-]*l[ae]nd)(?!\p{L})/giu, 'Гангстерленд');
  cleaned = cleaned.replace(/(?<!\p{L})(?:король\s+т[ао][улн][сц][\p{L}]+|tulsa[\s-]*king|талса[\s-]*кинг)(?!\p{L})/giu, 'Король Талсы');
  cleaned = cleaned.replace(/(?<!\p{L})(?:ла[\s-]+ла[\s-]+л[аеэ]нд|la[\s-]*la[\s-]*land)(?!\p{L})/giu, 'Ла-Ла Ленд');
  cleaned = cleaned.replace(/(?<!\p{L})(?:дэд[\s-]*пул|дед[\s-]*пул|deadpool)(?!\p{L})/giu, 'Дэдпул');
  cleaned = cleaned.replace(/(?<!\p{L})(?:аква[\s-]*мен|aquaman)(?!\p{L})/giu, 'Аквамен');
  cleaned = cleaned.replace(/(?<!\p{L})(?:бэт[\s-]*мен|batman)(?!\p{L})/giu, 'Бэтмен');
  cleaned = cleaned.replace(/(?<!\p{L})(?:человек[\s-]+паук|спайдер[\s-]*мен|spider[\s-]*man)(?!\p{L})/giu, 'Человек-паук');
  cleaned = cleaned.replace(/(?<!\p{L})(?:гарри\s+пот[т]?ер|harry\s+potter)(?!\p{L})/giu, 'Гарри Поттер');
  cleaned = cleaned.replace(/(?<!\p{L})(?:принци?полу[\s-]*кровка|принц\s+полукровка)(?!\p{L})/giu, 'Принц-полукровка');
  cleaned = cleaned.replace(/(?<!\p{L})(?:властелин\s+колец|lord\s+of\s+the\s+rings)(?!\p{L})/giu, 'Властелин колец');
  cleaned = cleaned.replace(/(?<!\p{L})(?:игра\s+престолов|game\s+of\s+thrones)(?!\p{L})/giu, 'Игра престолов');
  cleaned = cleaned.replace(/(?<!\p{L})(?:звездные\s+войны|звёздные\s+войны|star\s+wars)(?!\p{L})/giu, 'Звёздные войны');
  cleaned = cleaned.replace(/(?<!\p{L})(?:во\s+все\s+тяжкие|вовсе\s+тяжкие|breaking\s+bad)(?!\p{L})/giu, 'Во все тяжкие');
  cleaned = cleaned.replace(/(?<!\p{L})(?:острые\s+козырьки|peaky\s+blinders)(?!\p{L})/giu, 'Острые козырьки');
  cleaned = cleaned.replace(/(?<!\p{L})(?:игра\s+в\s+кальмара|squid\s+game)(?!\p{L})/giu, 'Игра в кальмара');
  cleaned = cleaned.replace(/(?<!\p{L})(?:саша[\s-]+таня)(?!\p{L})/giu, 'СашаТаня');
  cleaned = cleaned.replace(/(?<!\p{L})(?:джент[е]?льмены|the\s+gentlemen)(?!\p{L})/giu, 'Джентльмены');
  cleaned = cleaned.replace(/(?<!\p{L})(?:о[п]+ен[гх]еймер|oppenheimer)(?!\p{L})/giu, 'Оппенгеймер');
  cleaned = cleaned.replace(/(?<!\p{L})(?:интерстел[л]?ер|интерстел[л]?ар|interstellar)(?!\p{L})/giu, 'Интерстеллар');
  cleaned = cleaned.replace(/(?<!\p{L})(?:бойцовский\s+клуб|fight\s+club)(?!\p{L})/giu, 'Бойцовский клуб');
  cleaned = cleaned.replace(/(?<!\p{L})(?:зеленая\s+миля|зелёная\s+миля|green\s+mile)(?!\p{L})/giu, 'Зелёная миля');
  cleaned = cleaned.replace(/(?<!\p{L})(?:побег\s+из\s+шоушенка|shawshank\s+redemption)(?!\p{L})/giu, 'Побег из Шоушенка');
  cleaned = cleaned.replace(/(?<!\p{L})(?:криминальное\s+чтиво|pulp\s+fiction)(?!\p{L})/giu, 'Криминальное чтиво');
  cleaned = cleaned.replace(/(?<!\p{L})(?:один\s+дома|home\s+alone)(?!\p{L})/giu, 'Один дома');
  cleaned = cleaned.replace(/(?<!\p{L})(?:чбд)(?!\p{L})/giu, 'Что было дальше');

  cleaned = cleaned.replace(/^[.,!?:;\-–—\s]+|[.,!?:;\-–—\s]+$/g, '').trim();
  cleaned = fixAdjectiveGenderAgreement(cleaned);
  if (cleaned.length > 0) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  return cleaned;
}

/**
 * Strips web search suffixes (e.g. "смотреть онлайн", seasons, years, episodes) from auto-suggestions.
 */
export function cleanSuggestionSuffixes(s: string): string {
  let res = s || '';
  res = res.replace(/\s*(?:[-–—|/]\s*)?\b\d+\s*(?:сезон(?:ы|а)?|season(?:s)?|сери(?:и|я|й)|series|выпуск(?:и|ов)?|эпизод(?:ы|а)?|episode(?:s)?|часть).*$/iu, '').trim();
  res = res.replace(/\s*(?:[-–—|/]\s*)?(?:сезон(?:ы|а)?|season(?:s)?|сери(?:и|я|й)|series|выпуск(?:и|ов)?|эпизод(?:ы|а)?|episode(?:s)?|часть)(?:\s*\d+)?.*$/iu, '').trim();
  res = res.replace(/\s+(смотреть(\s+онлайн)?|в\s+хорошем\s+качестве|аудио(книга)?|слушать(\s+онлайн)?|актеры|актори|рутуб|вк|ютуб|книга|википедия|дата\s+выхода|голосование|участники|все\s+серии|отзывы|трейлер).*$/gi, '').trim();
  res = res.replace(/\s*(?:[-–—|/]\s*)?(?:19\d\d|20\d\d)(?:\s*года?)?.*$/iu, '').trim();
  res = res.replace(/\s*\b\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?.*$/iu, '').trim();
  res = res.replace(/\s+\d+$/u, '').trim();
  return res.trim();
}

/**
 * Validates that candidate is an authentic typo/phonetic spelling fix, not an unrelated or translated title.
 */
export function hasActualCorrection(original: string, candidate: string): boolean {
  const normOriginal = original.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  const normCandidate = candidate.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!normOriginal || !normCandidate) return false;
  if (normOriginal === normCandidate) return false;

  // Never allow candidate to introduce new numbers/digits if original had none
  const origHasDigits = /\d/.test(normOriginal);
  const candHasDigits = /\d/.test(normCandidate);
  if (!origHasDigits && candHasDigits) {
    return false;
  }

  const origWords = normOriginal.split(/\s+/).filter(Boolean);
  const candWords = normCandidate.split(/\s+/).filter(Boolean);

  // Candidate stripped of suffixes must match
  const cleanCand = cleanSuggestionSuffixes(candidate).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  const cleanOrig = cleanSuggestionSuffixes(original).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (cleanCand === cleanOrig || cleanCand === normOriginal) {
    return false;
  }

  // 1. Same word count: check word-by-word typo distance (<= 2 for words >= 7 letters, <= 1 for shorter)
  if (origWords.length === candWords.length) {
    let typoFound = false;
    for (let i = 0; i < origWords.length; i++) {
      const ow = origWords[i];
      const cw = candWords[i];
      if (ow === cw) continue;

      const adjOw = getAdjectiveGenderAndStem(ow);
      const adjCw = getAdjectiveGenderAndStem(cw);
      const isAdjectiveGenderFix = adjOw && adjCw && adjOw.stem === adjCw.stem && adjOw.stem.length >= 3;

      if (!isAdjectiveGenderFix) {
        // Reject prefix/suffix expansions (e.g. "хутор" -> "хуторок", "волк" -> "волки")
        if (Math.min(ow.length, cw.length) >= 3 && (cw.startsWith(ow) || ow.startsWith(cw))) {
          return false;
        }

        const dist = levenshteinDistance(ow, cw);
        const maxAllowedDist = ow.length >= 7 ? 2 : 1;
        if (dist <= maxAllowedDist) {
          typoFound = true;
        } else {
          // Word completely changed or unrelated -> reject!
          return false;
        }
      } else {
        typoFound = true;
      }
    }
    return typoFound;
  }

  // 2. Joining compound words (e.g. "гангстер ленд" -> "гангстерленд", "интер стеллар" -> "интерстеллар")
  if (candWords.length < origWords.length) {
    const noSpaceOrig = normOriginal.replace(/\s+/g, '');
    const noSpaceCand = normCandidate.replace(/\s+/g, '');

    if (Math.abs(noSpaceOrig.length - noSpaceCand.length) <= 2) {
      const dist = levenshteinDistance(noSpaceOrig, noSpaceCand);
      const maxAllowedDist = Math.min(noSpaceOrig.length, noSpaceCand.length) >= 4 ? 2 : 1;
      if (dist <= maxAllowedDist) {
        return true;
      }
    }
  }

  return false;
}

function normalizeLatinForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/^(?:the|a|an)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class VoiceCorrector {
  private cache = new Map<string, string>();

  /**
   * Fast, synchronous (0ms) phonetic and speech engine correction.
   */
  normalizeFast(text: string): string {
    if (!text || typeof text !== 'string') return text;
    return normalizeSpeechResult(text);
  }

  private async lookupTmdbRussianTitle(normalized: string, isLatinQuery: boolean): Promise<string | null> {
    const tmdbQueries: string[] = [];
    if (isLatinQuery) {
      tmdbQueries.push(normalized);
    }
    if (normalized.includes(' ')) {
      const merged = normalized.replace(/\s+/g, '');
      if (merged.length >= 4 && !tmdbQueries.includes(merged)) {
        tmdbQueries.push(merged);
      }
    }
    if (!isLatinQuery && !tmdbQueries.includes(normalized)) {
      tmdbQueries.push(normalized);
    }

    const normInputLatin = normalizeLatinForMatch(normalized);

    for (const qTmdb of tmdbQueries) {
      try {
        const tmdbUrl = `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(qTmdb)}&api_key=4ef0d7355d9ffb5151e987764708ce96&language=ru-RU`;
        let tmdbData: any = null;
        try {
          const raw = await fetchHtmlPage(tmdbUrl, { timeout: 2000 });
          tmdbData = JSON.parse(raw);
        } catch {
          const res = await fetch(tmdbUrl, { signal: AbortSignal.timeout(1500) });
          if (res.ok) tmdbData = await res.json();
        }

        const results = Array.isArray(tmdbData?.results)
          ? tmdbData.results.filter((r: any) => r && (r.media_type === 'movie' || r.media_type === 'tv'))
          : [];
        if (results.length === 0) continue;

        if (isLatinQuery) {
          // Pass 1: find a Russian-titled movie/TV whose original title matches the spoken Latin query
          // (ignoring leading articles like "The" and punctuation, e.g. "Flash" -> "The Flash" -> "Флэш")
          const matched = results.find((r: any) => {
            const cand = (r.title || r.name || '').trim();
            if (!cand || !/[а-яё]/i.test(cand)) return false;
            const origRaw = (r.original_title || r.original_name || '').trim();
            if (!origRaw) return false;
            const normOrig = normalizeLatinForMatch(origRaw);
            const maxDist = Math.max(3, Math.floor(normInputLatin.length * 0.25));
            return normOrig === normInputLatin || levenshteinDistance(normOrig, normInputLatin) <= maxDist;
          });
          if (matched) {
            return (matched.title || matched.name).trim();
          }

          // Pass 2: fallback for non-English originals searched by English title (e.g. "Money Heist" -> "Бумажный дом")
          const fallback = results.slice(0, 5).find((r: any) => {
            const cand = (r.title || r.name || '').trim();
            return Boolean(cand && /[а-яё]/i.test(cand));
          });
          if (fallback) {
            return (fallback.title || fallback.name).trim();
          }
        } else {
          // Cyrillic query: only accept authentic typo/phonetic corrections (e.g. "флеш" -> "Флэш")
          for (const r of results.slice(0, 8)) {
            const cand = (r.title || r.name || '').trim();
            if (cand && hasActualCorrection(normalized, cand)) {
              return cand;
            }
          }
        }
      } catch {}
    }

    return null;
  }

  async correctVoiceQuery(spokenText: string): Promise<string> {
    if (!spokenText || typeof spokenText !== 'string') return spokenText;

    const normalized = normalizeSpeechResult(spokenText);
    if (normalized.length < 2) return spokenText;

    const lowerCleaned = normalized.toLowerCase();
    if (this.cache.has(lowerCleaned)) {
      return this.cache.get(lowerCleaned)!;
    }

    // If normalized rule already corrected it (e.g. "gangster land" -> "Гангстерленд", "Король Танцы" -> "Король Талсы")
    if (normalized.toLowerCase() !== spokenText.trim().toLowerCase()) {
      this.cache.set(lowerCleaned, normalized);
      return normalized;
    }

    const isLatinQuery = /[a-z]/i.test(normalized) && !/[а-яё]/i.test(normalized);
    if (isLatinQuery) {
      const translated = await this.lookupTmdbRussianTitle(normalized, true);
      if (translated) {
        this.cache.set(lowerCleaned, translated);
        return translated;
      }
    }

    // 1. Yandex Speller: check dictionary spelling first so valid words (e.g. "Хутор") aren't replaced by other titles
    let spellerChecked = false;
    let spellerHasErrors = false;
    try {
      const url = 'https://speller.yandex.net/services/spellservice.json/checkText?lang=ru,en&text=' + encodeURIComponent(normalized);
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        spellerChecked = true;
        const items = await res.json() as Array<{ word: string; s: string[] }>;
        if (Array.isArray(items) && items.length > 0) {
          spellerHasErrors = true;
          let corrected = normalized;
          for (const item of items) {
            if (item.word && item.s && item.s[0]) {
              const regex = new RegExp(`(?<!\\p{L})${item.word}(?!\\p{L})`, 'giu');
              corrected = corrected.replace(regex, item.s[0]);
            }
          }
          corrected = corrected.replace(/^[.,!?:;\-–—\s]+|[.,!?:;\-–—\s]+$/g, '').trim();
          if (corrected.length > 0) {
            corrected = corrected.charAt(0).toUpperCase() + corrected.slice(1);
          }
          if (hasActualCorrection(normalized, corrected)) {
            this.cache.set(lowerCleaned, corrected);
            return corrected;
          }
        }
      }
    } catch {}

    const allowWordReplacement = !spellerChecked || spellerHasErrors;

    // 2. Check local novelties in memory (0ms) strictly via hasActualCorrection
    try {
      const novelties = noveltiesService.getCachedNovelties('all');
      const origWordCount = normalized.trim().split(/\s+/).filter(Boolean).length;
      for (const item of novelties) {
        if (!item?.title) continue;
        const candWordCount = item.title.trim().split(/\s+/).filter(Boolean).length;
        if (!allowWordReplacement && candWordCount >= origWordCount) continue;
        if (hasActualCorrection(normalized, item.title)) {
          this.cache.set(lowerCleaned, item.title);
          return item.title;
        }
      }
    } catch {}

    // 3 & 4. Run Google Suggest and TMDB multi search in parallel to minimize voice modal latency
    const suggestTask = (async (): Promise<string | null> => {
      try {
        const suggestUrl = 'https://suggestqueries.google.com/complete/search?client=chrome&hl=ru&gl=ru&q=' + encodeURIComponent(normalized);
        let data: any = null;
        try {
          const raw = await fetchHtmlPage(suggestUrl, { timeout: 2200 });
          data = JSON.parse(raw);
        } catch {
          try {
            const res = await fetch(suggestUrl, { signal: AbortSignal.timeout(1500) });
            if (res.ok) data = await res.json();
          } catch {}
        }

        const origWordCount = normalized.trim().split(/\s+/).filter(Boolean).length;
        const suggestions = Array.isArray(data?.[1]) ? (data[1] as string[]) : [];
        for (const rawSug of suggestions) {
          const cleaned = cleanSuggestionSuffixes(rawSug);
          if (!cleaned || cleaned.length < 2) continue;
          const candWordCount = cleaned.trim().split(/\s+/).filter(Boolean).length;
          if (!allowWordReplacement && candWordCount >= origWordCount) continue;
          if (hasActualCorrection(normalized, cleaned)) {
            let formatted = cleaned.replace(/^[.,!?:;\-–—\s]+|[.,!?:;\-–—\s]+$/g, '').trim();
            if (formatted.length > 0) {
              formatted = formatted.charAt(0).toUpperCase() + formatted.slice(1);
            }
            return formatted;
          }
        }
      } catch {}
      return null;
    })();

    const tmdbTask = !isLatinQuery
      ? this.lookupTmdbRussianTitle(normalized, false)
      : Promise.resolve<string | null>(null);

    const [suggestCorrected, tmdbCorrected] = await Promise.all([suggestTask, tmdbTask]);
    const parallelCorrected = suggestCorrected || tmdbCorrected;
    if (parallelCorrected) {
      this.cache.set(lowerCleaned, parallelCorrected);
      return parallelCorrected;
    }

    // No correction needed: return normalized input
    this.cache.set(lowerCleaned, normalized);
    return normalized;
  }
}

export const voiceCorrector = new VoiceCorrector();
