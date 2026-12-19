import type { AppSettings, NoveltiesCatalogSource, ProviderState, RuTrackerAuth, TorrentResult } from '../shared/types';
import { detectContentType } from '../lib/metadata';
import {
  DEFAULT_CLOUDFLARE_WORKER_URL,
  DEFAULT_BACKUP_WORKER_URL
} from '../shared/network-constants';

const SETTINGS_KEY = 'torrent_navigator_tv_settings';
const HISTORY_KEY = 'torrent_navigator_tv_history';
const FAVORITES_KEY = 'torrent_navigator_tv_favorites';
const WATCH_HISTORY_KEY = 'torrent_navigator_tv_watch_history';

const defaultProviders: ProviderState[] = [
  { id: 'rutor', name: 'RuTor', enabled: true, status: 'idle' },
  { id: 'nnmclub', name: 'NNM', enabled: true, status: 'idle' },
  { id: 'megapeer', name: 'MegaPeer', enabled: true, status: 'idle' },
  { id: 'torrentkino', name: 'TorrentKino', enabled: true, status: 'idle' },
  { id: 'rutracker', name: 'RuTracker', enabled: false, status: 'idle', requiresAuth: true, authorized: false }
];

const defaultSettings: AppSettings = {
  showUnconfirmedLanguage: true,
  providers: defaultProviders,
  qualityAliases: [],
  torrserverUrl: 'http://localhost:8090',
  viewMode: 'list',
  theme: 'dark',
  bypassBlocking: true,
  showNovelties: true,
  noveltiesLayout: '1x5',
  cloudflareWorkerUrl: DEFAULT_CLOUDFLARE_WORKER_URL,
  backupWorkerUrl: DEFAULT_BACKUP_WORKER_URL,
  launcherBannerStyle: 'standard',
  uiDeviceMode: 'auto',
  ruCatalogSource: 'torrentkino',
  noveltiesCatalog: 'torrentkino',
  autoCheckUpdates: true,
  updateChannel: 'stable'
};

export type StorageMetadataEnricher = (items: TorrentResult[]) => void;
let storageEnricher: StorageMetadataEnricher | null = null;

export function setStorageEnricher(enricher: StorageMetadataEnricher): void {
  storageEnricher = enricher;
}

export class TVStorage {
  static getSettings(): AppSettings {
    try {
      const data = localStorage.getItem(SETTINGS_KEY);
      if (!data) return defaultSettings;
      const parsed = JSON.parse(data);
      if (parsed.backupWorkerUrl && (parsed.backupWorkerUrl.includes('vercel.app') || !parsed.backupWorkerUrl.includes('supabase.co'))) {
        parsed.backupWorkerUrl = defaultSettings.backupWorkerUrl;
      }
      if (!parsed.cloudflareWorkerUrl || parsed.cloudflareWorkerUrl.includes('workers.dev') || parsed.cloudflareWorkerUrl.includes('pocitariiuri')) {
        parsed.cloudflareWorkerUrl = defaultSettings.cloudflareWorkerUrl;
      }
      const ruCatalogSource = parsed.ruCatalogSource === 'filmru' ? 'filmru' : 'torrentkino';
      const isBypass = parsed.bypassBlocking !== false;
      const rawCatalog = parsed.noveltiesCatalog;
      let noveltiesCatalog: NoveltiesCatalogSource =
        rawCatalog === 'tmdb' || rawCatalog === 'torrentkino' || rawCatalog === 'filmru'
          ? rawCatalog
          : (isBypass ? ruCatalogSource : 'tmdb');
      if (isBypass && noveltiesCatalog === 'tmdb') {
        noveltiesCatalog = ruCatalogSource;
      }
      const noveltiesLayout = (parsed.noveltiesLayout === '2x9' || parsed.noveltiesLayout === '2x10' || parsed.noveltiesLayout === '2x8') ? '2x9' : '1x5';
      let rutrackerAuth: RuTrackerAuth | undefined = parsed.rutrackerAuth;
      if (rutrackerAuth?.authorized && rutrackerAuth.authMode === 'DIRECT') {
        // Clear legacy WebView direct sessions so Edge gateway session is used cleanly
        rutrackerAuth = { authorized: false };
        try {
          parsed.rutrackerAuth = rutrackerAuth;
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(parsed));
        } catch {}
      }
      const isRtAuthorized = Boolean(rutrackerAuth?.authorized && rutrackerAuth?.cookie);
      return {
        ...defaultSettings,
        ...parsed,
        rutrackerAuth,
        theme: 'dark',
        ruCatalogSource,
        noveltiesCatalog,
        noveltiesLayout,
        providers: defaultSettings.providers.map((def) => {
          const found = parsed.providers?.find((p: any) => p.id === def.id);
          const merged = found ? { ...def, ...found } : def;
          if (merged.id === 'rutracker') {
            merged.requiresAuth = true;
            merged.authorized = isRtAuthorized;
            // RuTracker can only be enabled if user is actually authorized
            merged.enabled = isRtAuthorized && Boolean(merged.enabled);
          }
          return merged;
        })
      };
    } catch {
      return defaultSettings;
    }
  }

  static getNoveltiesCatalogSource(overrideSettings?: AppSettings): NoveltiesCatalogSource {
    const s = overrideSettings || this.getSettings();
    const isBypass = s.bypassBlocking !== false;
    const ruFallback = s.ruCatalogSource === 'filmru' ? 'filmru' : 'torrentkino';
    const raw = s.noveltiesCatalog;
    const resolved: NoveltiesCatalogSource =
      raw === 'tmdb' || raw === 'torrentkino' || raw === 'filmru'
        ? raw
        : (isBypass ? ruFallback : 'tmdb');
    if (isBypass && resolved === 'tmdb') {
      return ruFallback;
    }
    return resolved;
  }

  static getRuCatalogSource(): 'torrentkino' | 'filmru' {
    const s = this.getSettings();
    if (s.noveltiesCatalog === 'filmru') return 'filmru';
    if (s.noveltiesCatalog === 'torrentkino') return 'torrentkino';
    return s.ruCatalogSource === 'filmru' ? 'filmru' : 'torrentkino';
  }

  static setRuCatalogSource(source: 'torrentkino' | 'filmru'): void {
    const current = this.getSettings();
    this.saveSettings({ ...current, ruCatalogSource: source, noveltiesCatalog: source });
  }

  static saveSettings(settings: AppSettings): void {
    try {
      let toSave = settings;
      if (toSave.rutrackerAuth === undefined) {
        const raw = localStorage.getItem(SETTINGS_KEY);
        if (raw) {
          const existing = JSON.parse(raw);
          if (existing?.rutrackerAuth) {
            toSave = { ...toSave, rutrackerAuth: existing.rutrackerAuth };
          }
        }
      }
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(toSave));
    } catch {
      // Ignore
    }
  }

  static getRuTrackerAuth(): RuTrackerAuth {
    const s = this.getSettings();
    return s.rutrackerAuth || { authorized: false };
  }

  static setRuTrackerAuth(auth: RuTrackerAuth): void {
    const current = this.getSettings();
    const isAuthorized = Boolean(auth.authorized && auth.cookie);
    const providers = current.providers.map((p) => {
      if (p.id === 'rutracker') {
        return {
          ...p,
          requiresAuth: true,
          authorized: isAuthorized,
          // Automatically enable RuTracker when logging in
          enabled: isAuthorized ? true : false
        };
      }
      return p;
    });
    this.saveSettings({ ...current, rutrackerAuth: auth, providers });
  }

  static clearRuTrackerAuth(): void {
    this.setRuTrackerAuth({ authorized: false });
  }

  static getHistory(): string[] {
    try {
      const data = localStorage.getItem(HISTORY_KEY);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  }

  static addHistory(query: string): string[] {
    const q = query.trim();
    if (!q) return this.getHistory();
    const list = this.getHistory().filter((item) => item.toLowerCase() !== q.toLowerCase());
    list.unshift(q);
    const updated = list.slice(0, 30);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
    return updated;
  }

  static removeHistoryItem(query: string): string[] {
    const q = query.trim().toLowerCase();
    const list = this.getHistory().filter((item) => item.toLowerCase() !== q);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
    } catch {
      // Ignore
    }
    return list;
  }

  static clearHistory(): void {
    try {
      localStorage.removeItem(HISTORY_KEY);
    } catch {
      // Ignore
    }
  }

  static getFavorites(): TorrentResult[] {
    try {
      const data = localStorage.getItem(FAVORITES_KEY);
      if (!data) return [];
      const list: TorrentResult[] = JSON.parse(data);
      if (!Array.isArray(list)) return [];
      let contentTypeUpdated = false;
      for (const item of list) {
        if (item && item.contentType !== 'reality') {
          const detected = detectContentType(`${item.title || ''} ${item.rawTitle || ''}`);
          if (detected === 'reality') {
            item.contentType = 'reality';
            contentTypeUpdated = true;
          }
        }
      }
      if (storageEnricher) {
        const prevJson = JSON.stringify(list);
        storageEnricher(list);
        const newJson = JSON.stringify(list);
        if (contentTypeUpdated || prevJson !== newJson) {
          try {
            localStorage.setItem(FAVORITES_KEY, newJson);
          } catch {}
        }
      } else if (contentTypeUpdated) {
        try {
          localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
        } catch {}
      }
      return list;
    } catch {
      return [];
    }
  }

  static isFavorite(id: string): boolean {
    return this.getFavorites().some((f) => f.id === id);
  }

  static toggleFavorite(torrent: TorrentResult): { isFavorite: boolean; favorites: TorrentResult[] } {
    const list = this.getFavorites();
    const idx = list.findIndex((f) => f.id === torrent.id);
    let updated: TorrentResult[];
    let added = false;
    if (idx >= 0) {
      updated = list.filter((f) => f.id !== torrent.id);
      added = false;
    } else {
      const item = { ...torrent };
      if (storageEnricher && (!item.posterUrl || !item.country)) {
        storageEnricher([item]);
      }
      updated = [item, ...list];
      added = true;
    }
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
    return { isFavorite: added, favorites: updated };
  }

  static getWatchHistory(): TorrentResult[] {
    try {
      const data = localStorage.getItem(WATCH_HISTORY_KEY);
      if (!data) return [];
      const list: TorrentResult[] = JSON.parse(data);
      if (!Array.isArray(list)) return [];
      let contentTypeUpdated = false;
      for (const item of list) {
        if (item && item.contentType !== 'reality') {
          const detected = detectContentType(`${item.title || ''} ${item.rawTitle || ''}`);
          if (detected === 'reality') {
            item.contentType = 'reality';
            contentTypeUpdated = true;
          }
        }
      }
      if (storageEnricher) {
        const prevJson = JSON.stringify(list);
        storageEnricher(list);
        const newJson = JSON.stringify(list);
        if (contentTypeUpdated || prevJson !== newJson) {
          try {
            localStorage.setItem(WATCH_HISTORY_KEY, newJson);
          } catch {}
        }
      } else if (contentTypeUpdated) {
        try {
          localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(list));
        } catch {}
      }
      return list;
    } catch {
      return [];
    }
  }

  static addWatchHistory(torrent: TorrentResult): TorrentResult[] {
    const item = { ...torrent };
    if (storageEnricher && (!item.posterUrl || !item.country)) {
      storageEnricher([item]);
    }
    const list = this.getWatchHistory().filter((it) => it.id !== item.id);
    list.unshift(item);
    const updated = list.slice(0, 100);
    try {
      localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
    return updated;
  }

  static clearWatchHistory(): void {
    try {
      localStorage.removeItem(WATCH_HISTORY_KEY);
    } catch {
      // Ignore
    }
  }

  static removeWatchHistory(ids: string[]): TorrentResult[] {
    const idSet = new Set(ids);
    const updated = this.getWatchHistory().filter((item) => !idSet.has(item.id));
    try {
      localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
    return updated;
  }

  static updateItemMetadata(
    id: string,
    data: Partial<TorrentResult>,
    title?: string,
    year?: number
  ): void {
    if (!id && !title) return;

    // 1. Update favorites
    try {
      const favs = this.getFavorites();
      let favsChanged = false;
      for (const item of favs) {
        let itemChanged = false;
        const isSameMovie = Boolean(title && item.title === title && (!year || item.year === year));
        const isExactTorrent = item.id === id;

        if (isExactTorrent || isSameMovie) {
          if (data.posterUrl && item.posterUrl !== data.posterUrl) {
            item.posterUrl = data.posterUrl;
            itemChanged = true;
          }
          if (data.country && item.country !== data.country) {
            item.country = data.country;
            itemChanged = true;
          }
        }

        if (isExactTorrent) {
          if (data.dynamicRange && item.dynamicRange !== data.dynamicRange && data.dynamicRange !== 'unknown') {
            item.dynamicRange = data.dynamicRange;
            itemChanged = true;
          }
          if (data.releaseFilename && item.releaseFilename !== data.releaseFilename) {
            item.releaseFilename = data.releaseFilename;
            itemChanged = true;
          }
          if (data.magnetUrl && item.magnetUrl !== data.magnetUrl && data.magnetUrl.startsWith('magnet:?')) {
            item.magnetUrl = data.magnetUrl;
            itemChanged = true;
          }
          if (data.rawTitle && item.rawTitle !== data.rawTitle) {
            item.rawTitle = data.rawTitle;
            itemChanged = true;
          }
        }

        if (itemChanged) {
          favsChanged = true;
        }
      }
      if (favsChanged) {
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(favs));
      }
    } catch {}

    // 2. Update watch history
    try {
      const history = this.getWatchHistory();
      let historyChanged = false;
      for (const item of history) {
        let itemChanged = false;
        const isSameMovie = Boolean(title && item.title === title && (!year || item.year === year));
        const isExactTorrent = item.id === id;

        if (isExactTorrent || isSameMovie) {
          if (data.posterUrl && item.posterUrl !== data.posterUrl) {
            item.posterUrl = data.posterUrl;
            itemChanged = true;
          }
          if (data.country && item.country !== data.country) {
            item.country = data.country;
            itemChanged = true;
          }
        }

        if (isExactTorrent) {
          if (data.dynamicRange && item.dynamicRange !== data.dynamicRange && data.dynamicRange !== 'unknown') {
            item.dynamicRange = data.dynamicRange;
            itemChanged = true;
          }
          if (data.releaseFilename && item.releaseFilename !== data.releaseFilename) {
            item.releaseFilename = data.releaseFilename;
            itemChanged = true;
          }
          if (data.magnetUrl && item.magnetUrl !== data.magnetUrl && data.magnetUrl.startsWith('magnet:?')) {
            item.magnetUrl = data.magnetUrl;
            itemChanged = true;
          }
          if (data.rawTitle && item.rawTitle !== data.rawTitle) {
            item.rawTitle = data.rawTitle;
            itemChanged = true;
          }
        }

        if (itemChanged) {
          historyChanged = true;
        }
      }
      if (historyChanged) {
        localStorage.setItem(WATCH_HISTORY_KEY, JSON.stringify(history));
      }
    } catch {}
  }

  static updateItemPoster(id: string, posterUrl: string, title?: string, year?: number): void {
    if (!posterUrl) return;
    this.updateItemMetadata(id, { posterUrl }, title, year);
  }
}
