/**
 * Utility for resolving and formatting production country names in Russian
 */

const COMMON_COUNTRY_RU: Record<string, string> = {
  US: 'США',
  USA: 'США',
  RU: 'Россия',
  RUS: 'Россия',
  SU: 'СССР',
  GB: 'Великобритания',
  UK: 'Великобритания',
  FR: 'Франция',
  DE: 'Германия',
  IT: 'Италия',
  ES: 'Испания',
  CA: 'Канада',
  AU: 'Австралия',
  KR: 'Южная Корея',
  JP: 'Япония',
  CN: 'Китай',
  HK: 'Гонконг',
  TW: 'Тайвань',
  IN: 'Индия',
  BR: 'Бразилия',
  MX: 'Мексика',
  SE: 'Швеция',
  NO: 'Норвегия',
  DK: 'Дания',
  FI: 'Финляндия',
  NL: 'Нидерланды',
  BE: 'Бельгия',
  AT: 'Австрия',
  CH: 'Швейцария',
  PL: 'Польша',
  CZ: 'Чехия',
  TR: 'Турция',
  UA: 'Украина',
  BY: 'Беларусь',
  KZ: 'Казахстан',
  IE: 'Ирландия',
  NZ: 'Новая Зеландия',
  ZA: 'ЮАР',
  IL: 'Израиль',
  IS: 'Исландия',
  GR: 'Греция',
  PT: 'Португалия',
  HU: 'Венгрия',
  RO: 'Румыния',
  RS: 'Сербия',
  HR: 'Хорватия',
  TH: 'Таиланд',
  VN: 'Вьетнам',
  ID: 'Индонезия',
  AR: 'Аргентина',
  CL: 'Чили',
  CO: 'Колумбия'
};

const ENGLISH_COUNTRY_RU: Record<string, string> = {
  'united states of america': 'США',
  'united states': 'США',
  'usa': 'США',
  'russia': 'Россия',
  'russian federation': 'Россия',
  'ussr': 'СССР',
  'soviet union': 'СССР',
  'united kingdom': 'Великобритания',
  'great britain': 'Великобритания',
  'england': 'Великобритания',
  'france': 'Франция',
  'germany': 'Германия',
  'italy': 'Италия',
  'spain': 'Испания',
  'canada': 'Канада',
  'australia': 'Австралия',
  'south korea': 'Южная Корея',
  'korea': 'Южная Корея',
  'japan': 'Япония',
  'china': 'Китай',
  'hong kong': 'Гонконг',
  'taiwan': 'Тайвань',
  'india': 'Индия',
  'sweden': 'Швеция',
  'norway': 'Норвегия',
  'denmark': 'Дания',
  'finland': 'Финляндия',
  'netherlands': 'Нидерланды',
  'belgium': 'Бельгия',
  'austria': 'Австрия',
  'switzerland': 'Швейцария',
  'poland': 'Польша',
  'czech republic': 'Чехия',
  'turkey': 'Турция',
  'ukraine': 'Украина',
  'belarus': 'Беларусь',
  'kazakhstan': 'Казахстан',
  'ireland': 'Ирландия',
  'new zealand': 'Новая Зеландия',
  'south africa': 'ЮАР',
  'mexico': 'Мексика',
  'brazil': 'Бразилия',
  'argentina': 'Аргентина',
  'israel': 'Израиль',
  'iceland': 'Исландия'
};

const STUDIO_PATTERN = /(?:pictures|studios?|films?|cinema|entertainment|production[s]?|media|television|corp|inc|ltd|gmbh|llc|universal|paramount|warner|columbia|disney|marvel|sony|mgm|lionsgate|fox|netflix|hbo|amazon|apple|blumhouse|dreamworks|legendary|miramax|tristar|searchlight|constantin|gaumont|canal\+?|pathe|bbc|студи[яие]|кинокомпани[яие]|киностуди[яие]|компани[яие]|телеканал|продюсер|амедиа|вгтрк|мосфильм|ленфильм|ств)/iu;

const KNOWN_CYRILLIC_COUNTRIES: Record<string, string> = {
  'сша': 'США',
  'америка': 'США',
  'соединенные штаты': 'США',
  'соединенные штаты америки': 'США',
  'россия': 'Россия',
  'рф': 'Россия',
  'российская федерация': 'Россия',
  'ссср': 'СССР',
  'великобритания': 'Великобритания',
  'англия': 'Великобритания',
  'соединенное королевство': 'Великобритания',
  'франция': 'Франция',
  'германия': 'Германия',
  'италия': 'Италия',
  'испания': 'Испания',
  'канада': 'Канада',
  'австралия': 'Австралия',
  'южная корея': 'Южная Корея',
  'корея': 'Южная Корея',
  'япония': 'Япония',
  'китай': 'Китай',
  'гонконг': 'Гонконг',
  'тайвань': 'Тайвань',
  'индия': 'Индия',
  'бразилия': 'Бразилия',
  'мексика': 'Мексика',
  'швеция': 'Швеция',
  'норвегия': 'Норвегия',
  'дания': 'Дания',
  'финляндия': 'Финляндия',
  'нидерланды': 'Нидерланды',
  'голландия': 'Нидерланды',
  'бельгия': 'Бельгия',
  'австрия': 'Австрия',
  'швейцария': 'Швейцария',
  'польша': 'Польша',
  'чехия': 'Чехия',
  'турция': 'Турция',
  'украина': 'Украина',
  'беларусь': 'Беларусь',
  'белоруссия': 'Беларусь',
  'казахстан': 'Казахстан',
  'ирландия': 'Ирландия',
  'новая зеландия': 'Новая Зеландия',
  'юар': 'ЮАР',
  'южно-африканская республика': 'ЮАР',
  'израиль': 'Израиль',
  'исландия': 'Исландия',
  'греция': 'Греция',
  'португалия': 'Португалия',
  'венгрия': 'Венгрия',
  'румыния': 'Румыния',
  'сербия': 'Сербия',
  'хорватия': 'Хорватия',
  'таиланд': 'Таиланд',
  'вьетнам': 'Вьетнам',
  'индонезия': 'Индонезия',
  'аргентина': 'Аргентина',
  'чили': 'Чили',
  'колумбия': 'Колумбия',
  'эстония': 'Эстония',
  'латвия': 'Латвия',
  'литва': 'Литва',
  'грузия': 'Грузия',
  'армения': 'Армения',
  'азербайджан': 'Азербайджан',
  'узбекистан': 'Узбекистан',
  'кипр': 'Кипр',
  'болгария': 'Болгария',
  'словакия': 'Словакия',
  'словения': 'Словения',
  'сингапур': 'Сингапур',
  'малайзия': 'Малайзия',
  'филиппины': 'Филиппины',
  'египет': 'Египет',
  'иран': 'Иран',
  'ирак': 'Ирак',
  'перу': 'Перу',
  'уругвай': 'Уругвай',
  'венесуэла': 'Венесуэла',
  'куба': 'Куба',
  'лихтенштейн': 'Лихтенштейн',
  'люксембург': 'Люксембург',
  'мальта': 'Мальта',
  'монако': 'Монако'
};

let intlDisplayNames: Intl.DisplayNames | null = null;
try {
  if (typeof Intl !== 'undefined' && Intl.DisplayNames) {
    intlDisplayNames = new Intl.DisplayNames(['ru'], { type: 'region' });
  }
} catch {}

/**
 * Format a single country item (code or name) into clean Russian name
 */
export function formatCountryName(val?: string | null): string {
  if (!val) return '';
  const trimmed = val.trim();
  if (!trimmed) return '';

  // Reject studio / company names immediately
  if (STUDIO_PATTERN.test(trimmed)) {
    return '';
  }

  const upper = trimmed.toUpperCase();
  if (COMMON_COUNTRY_RU[upper]) {
    return COMMON_COUNTRY_RU[upper];
  }

  const lower = trimmed.toLowerCase();
  if (ENGLISH_COUNTRY_RU[lower]) {
    return ENGLISH_COUNTRY_RU[lower];
  }

  // Check known Cyrillic country names
  if (/[а-яё]/i.test(trimmed)) {
    const cleanCyr = lower
      .replace(/^[гс]\.\s*/i, '')
      .replace(/[\(\[\{].*?[\)\]\}]/g, '')
      .trim();
    if (KNOWN_CYRILLIC_COUNTRIES[cleanCyr]) {
      return KNOWN_CYRILLIC_COUNTRIES[cleanCyr];
    }
    // Substring match for compound country names (e.g. "Россия (РФ)")
    for (const [key, name] of Object.entries(KNOWN_CYRILLIC_COUNTRIES)) {
      if (cleanCyr === key || cleanCyr.startsWith(key + ' ') || cleanCyr.endsWith(' ' + key)) {
        return name;
      }
    }
    return '';
  }

  // Try Intl fallback for 2-letter ISO codes
  if (upper.length === 2 && intlDisplayNames) {
    try {
      const res = intlDisplayNames.of(upper);
      if (res && res !== upper && !STUDIO_PATTERN.test(res)) return res;
    } catch {}
  }

  // Unrecognized string (e.g. random English studio name) is strictly discarded
  return '';
}

const LANGUAGE_TO_COUNTRY_RU: Record<string, string> = {
  ru: 'Россия',
  en: 'США',
  fr: 'Франция',
  de: 'Германия',
  it: 'Италия',
  es: 'Испания',
  ja: 'Япония',
  ko: 'Южная Корея',
  zh: 'Китай',
  hi: 'Индия',
  tr: 'Турция',
  sv: 'Швеция',
  no: 'Норвегия',
  da: 'Дания',
  fi: 'Финляндия',
  nl: 'Нидерланды',
  pl: 'Польша',
  pt: 'Бразилия',
  th: 'Таиланд'
};

/**
 * Infer primary country name from original language ISO code
 */
export function inferCountryFromLanguage(lang?: string | null): string | undefined {
  if (!lang) return undefined;
  const clean = lang.trim().toLowerCase();
  return LANGUAGE_TO_COUNTRY_RU[clean];
}

/**
 * Format a list of countries (from TMDB, Kino Mail, or comma-separated string)
 */
export function formatCountries(
  list?: Array<string | { iso_3166_1?: string; name?: string }> | string | null,
  max: number = 2
): string | undefined {
  if (!list) return undefined;

  let items: string[] = [];

  if (typeof list === 'string') {
    items = list
      .split(/[,;\/|]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (Array.isArray(list)) {
    items = list
      .map((item) => {
        if (typeof item === 'string') return item;
        return item.iso_3166_1 || item.name || '';
      })
      .filter(Boolean);
  }

  const formatted: string[] = [];
  for (const it of items) {
    const f = formatCountryName(it);
    if (f && !formatted.includes(f)) {
      formatted.push(f);
      if (formatted.length >= max) break;
    }
  }

  return formatted.length > 0 ? formatted.join(', ') : undefined;
}

/**
 * Extract country from release description or topic text
 */
export function extractCountryFromText(text: string): string | undefined {
  if (!text) return undefined;

  // Convert HTML breaks and block tags to newlines, then strip tags
  const plainText = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');

  const match = plainText.match(/(?:^|[^\p{L}\p{N}])(?:Страна|Производство)\s*:\s*([^\r\n|]+)/iu);
  if (!match || !match[1]) return undefined;

  let raw = match[1].trim();

  // Strip common trailing labels
  raw = raw.split(/(?:Жанр|Год|Режиссер|Продолжительность|Перевод|Качество|Субтитры|В ролях|Озвучка|Время)/iu)[0].trim();

  // Strip studios separated by slash or comma
  raw = raw.replace(/\s*[\/,]\s*(?:Universal|Paramount|Warner|Sony|Disney|Columbia|Pictures|Studios|Films|Entertainment|Media|Production|Студия|Кинокомпания).*$/iu, '');

  return formatCountries(raw, 2);
}
