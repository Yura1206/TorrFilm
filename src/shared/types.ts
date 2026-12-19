export type ContentType = 'all' | 'movie' | 'series' | 'reality';
export type LanguageStatus = 'confirmed' | 'unknown';
export type Resolution = '360p' | '480p' | '576p' | '720p' | '1080p' | '1440p' | '2160p' | 'sd' | 'unknown';
export type DynamicRange = 'sdr' | 'hdr' | 'hdr10' | 'hdr10plus' | 'dolby-vision' | 'unknown';

export interface TorrentResult {
  id: string;
  providerId: string;
  providerName: string;
  providerItemId?: string;
  rawTitle: string;
  title: string;
  alternativeTitles: string[];
  year?: number;
  yearEnd?: number;
  contentType: Exclude<ContentType, 'all'>;
  season?: number;
  seasonEnd?: number;
  part?: number;
  resolution: Resolution;
  dynamicRange: DynamicRange;
  releaseFilename?: string;
  languageStatus: LanguageStatus;
  sizeBytes?: number;
  sizeLabel: string;
  fileCount?: number;
  seeds?: number;
  leeches?: number;
  publishedAt?: string;
  updatedAt?: string;
  pageUrl: string;
  torrentUrl?: string;
  magnetUrl?: string;
  relevance: number;
  posterUrl?: string;
  country?: string;
}

export interface ProviderState {
  id: string;
  name: string;
  enabled: boolean;
  status: 'idle' | 'searching' | 'ok' | 'error' | 'disabled';
  message?: string;
  note?: string;
  received?: number;
  requiresAuth?: boolean;
  authorized?: boolean;
}

export interface SearchRequest {
  requestId: string;
  query: string;
  exact: boolean;
  contentType: ContentType;
  page?: number;
}

export interface SearchResponse {
  requestId: string;
  results: TorrentResult[];
  providerStates: ProviderState[];
  cancelled?: boolean;
  hasMore?: boolean;
}

export type RuTrackerAuthMode = 'DIRECT' | 'GATEWAY';

export interface RuTrackerAuth {
  authorized: boolean;
  cookie?: string;
  userAgent?: string;
  authMode?: RuTrackerAuthMode;
  username?: string;
  updatedAt?: string;
}

export interface AppSettings {
  showUnconfirmedLanguage: boolean;
  providers: Array<Pick<ProviderState, 'id' | 'name' | 'enabled'> & { note?: string; requiresAuth?: boolean; authorized?: boolean }>;
  qualityAliases: Array<{ term: string; resolution: Exclude<Resolution, 'unknown'> }>;
  rutrackerAuth?: RuTrackerAuth;
  torrserverUrl?: string;
  preferredPlayer?: string;
  viewMode?: 'grid' | 'list';
  theme?: 'dark';
  bypassBlocking?: boolean;
  showNovelties?: boolean;
  noveltiesLayout?: '1x5' | '2x9';
  cloudflareWorkerUrl?: string;
  backupWorkerUrl?: string;
  launcherBannerStyle?: 'standard' | 'custom';
  uiScaleMode?: 'auto' | 'compact' | 'standard';
  uiDeviceMode?: 'auto' | 'tv' | 'mobile';
  ruCatalogSource?: 'torrentkino' | 'filmru';
  noveltiesCatalog?: 'tmdb' | 'torrentkino' | 'filmru';
  autoCheckUpdates?: boolean;
  updateChannel?: 'stable' | 'beta';
}

export type RuCatalogSource = 'torrentkino' | 'filmru';
export type NoveltiesCatalogSource = 'tmdb' | 'torrentkino' | 'filmru';

export interface FilterState {
  resolutions: Resolution[];
  dynamicRanges: DynamicRange[];
  seasons: number[];
  parts: number[];
  language: 'confirmed' | 'all';
  providers?: string[];
  years?: number[];
}

export type SortField = 'relevance' | 'title' | 'seeds' | 'size' | 'published' | 'updated';
export interface SortState {
  field: SortField;
  direction: 'asc' | 'desc';
}

export interface SearchStreamPayload {
  requestId: string;
  batch: TorrentResult[];
  providerState: ProviderState;
}
