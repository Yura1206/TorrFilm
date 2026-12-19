import React, { useEffect, useLayoutEffect, useState, useRef, useCallback } from 'react';
import { noveltiesService, decodeHtmlEntities, formatRussianDateInWords, type NoveltyItem, type NoveltiesFilter } from '../services/novelties-service';
import {
  posterService,
  extractOriginalImageUrl,
  isRussianDirectPosterUrl,
  toAlternativeCdnImageUrl,
  STORAGE_KEY_RU_DIRECT,
  preloadPosterImage,
  isPosterPreloaded
} from '../services/poster-service';
import { TVStorage } from '../services/storage';
import { AndroidBridge } from '../services/android-bridge';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';
import { useMobileDismissOnBack } from '../lib/useMobileDismissOnBack';
export { preloadPosterImage };

interface TVNoveltiesGridProps {
  onSelectMedia: (item: NoveltyItem) => void;
  onFocusItem?: (id: number, domId?: string) => void;
  onToast?: (message: string) => void;
  bypassBlocking?: boolean;
  ruCatalogSource?: 'torrentkino' | 'filmru';
  noveltiesCatalog?: 'tmdb' | 'torrentkino' | 'filmru';
  noveltiesLayout?: '1x5' | '2x9';
  isVisible?: boolean;
  navigationBlocked?: boolean;
  restoreScrollTop?: number | null;
  restoreFocusDomId?: string | null;
  onRestoreComplete?: () => void;
}

interface NoveltiesSessionSnapshot {
  filter: NoveltiesFilter;
  catalog: 'tmdb' | 'torrentkino' | 'filmru';
  bypassBlocking: boolean;
  pool: NoveltyItem[];
  renderedCount: number;
  page: number;
  hasMore: boolean;
  scrollTop: number;
  focusedDomId: string | null;
}

let lastNoveltiesSessionSnapshot: NoveltiesSessionSnapshot | null = null;

// A preload timeout does not mean the visible images have been painted.
function notifyNoveltiesScreenReady() {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const grid = document.querySelector<HTMLElement>('.tv-novelties-grid');
    const images = grid ? Array.from(grid.querySelectorAll<HTMLImageElement>('img.tv-novelty-poster-img')) : [];
    const visible = images.filter((img) => {
      const rect = img.getBoundingClientRect();
      return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    const ready = visible.map((img) => {
      img.fetchPriority = 'high';
      return new Promise<void>((resolve) => {
        const finish = () => {
          img.removeEventListener('load', finish);
          img.removeEventListener('error', finish);
          if (img.complete && img.naturalWidth && img.decode) img.decode().catch(() => {}).then(resolve);
          else resolve();
        };
        if (img.complete) finish();
        else {
          img.addEventListener('load', finish, { once: true });
          img.addEventListener('error', finish, { once: true });
        }
      });
    });
    Promise.race([
      Promise.all(ready),
      new Promise<void>((resolve) => setTimeout(resolve, 12000))
    ]).then(() => {
      const cards = grid ? Array.from(grid.querySelectorAll<HTMLElement>('.tv-novelty-card')).filter((card) => {
        const rect = card.getBoundingClientRect();
        return rect.width > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
      }) : [];
      const complete = cards.length > 0 && cards.every((card) => {
        const img = card.querySelector<HTMLImageElement>('img.tv-novelty-poster-img');
        return img && img.complete && img.naturalWidth > 0;
      });
      if (!(window as any)._noveltiesScreenReady && !complete) {
        window.dispatchEvent(new Event('tv-novelties-startup-error'));
        return;
      }
      (window as any)._noveltiesScreenReady = true;
      window.dispatchEvent(new CustomEvent('tv-novelties-screen1-ready'));
    });
  }));
}
let hasSessionAutoRefreshedAll = false;
const tabSessionPoolCache = new Map<string, { pool: NoveltyItem[]; page: number; hasMore: boolean }>();

function formatGridPosterUrl(url: string | null | undefined, useCompactThumb: boolean, isEpisode = false): string {
  if (!url) return '';
  if (useCompactThumb) {
    let out = url
      .replace(/\/t\/p\/(?:w500|w780)\//i, '/t/p/w342/')
      .replace(/\/orig\//i, '/thumbs/w400/');
    if (out.includes('film.ru/sites/default/files/') && !out.includes('/styles/')) {
      out = out.replace(/(film\.ru\/sites\/default\/files\/)(?!styles\/)/i, '$1styles/thumb_260x400/public/');
    }
    return out;
  }
  if (isEpisode && /filmix\./i.test(url)) {
    return url.replace(/\/(?:orig|thumbs\/w\d+)\//i, '/thumbs/w400/');
  }
  return url
    .replace(/\/t\/p\/(?:w342|w500|w780|original)\//i, '/t/p/w500/')
    .replace(/\/thumbs\/w\d+\//i, '/orig/')
    .replace(/\/styles\/thumb_260x400\/public\//i, '/');
}

export function clearNoveltiesSessionSnapshot(): void {
  lastNoveltiesSessionSnapshot = null;
}

interface NoveltyCardItemProps {
  item: NoveltyItem;
  index: number;
  is4kTab: boolean;
  isTwoRow?: boolean;
  isSectionEndRow?: boolean;
  shouldRenderMedia?: boolean;
  posterPriority?: 'high' | 'low' | 'auto';
  isBypassActive: boolean;
  ruPoster?: string;
  ruFailed?: boolean;
  refreshKey: number;
  onSelect: (item: NoveltyItem) => void;
  onFocus: (e: React.FocusEvent<HTMLButtonElement>, item: NoveltyItem, index: number) => void;
  onBlur: () => void;
}

const NoveltyTitleBanner: React.FC<{
  setterRef: React.MutableRefObject<((msg: string | null) => void) | null>;
}> = React.memo(({ setterRef }) => {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    setterRef.current = setText;
    return () => {
      if (setterRef.current === setText) {
        setterRef.current = null;
      }
    };
  }, [setterRef]);

  if (!text) return null;
  return (
    <div className="tv-title-notification" role="status">
      <div className="tv-title-notification-badge">Полное название</div>
      <div className="tv-title-notification-text">{text}</div>
    </div>
  );
});

function formatDubbingCountLabel(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod10 === 1 && mod100 !== 11) return `${count} озвучка`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} озвучки`;
  return `${count} озвучек`;
}

const NoveltyCardItem: React.FC<NoveltyCardItemProps> = React.memo(({
  item,
  index,
  is4kTab,
  isTwoRow,
  isSectionEndRow,
  shouldRenderMedia = true,
  posterPriority = 'auto',
  isBypassActive,
  ruPoster,
  ruFailed,
  refreshKey,
  onSelect,
  onFocus,
  onBlur
}) => {
  const isMobileLayout = useDeviceLayoutMode() !== 'tv';
  const useCompactThumb = Boolean(isTwoRow || isMobileLayout);

  // Determine initial target poster URL based on bypass mode and direct Russian source resolution
  let initialTargetUrl: string | null = null;
    if (isBypassActive) {
      if (ruPoster) {
        initialTargetUrl = formatGridPosterUrl(ruPoster, useCompactThumb, item.sourceType === 'filmix-episodes');
      } else if (item.posterPath && !item.posterPath.includes('tmdb.org')) {
        initialTargetUrl = formatGridPosterUrl(item.posterPath, useCompactThumb, item.sourceType === 'filmix-episodes');
      } else {
        initialTargetUrl = null;
      }
    } else {
      // Bypass OFF -> direct TMDB URL
      initialTargetUrl = formatGridPosterUrl(extractOriginalImageUrl(item.posterPath), useCompactThumb, item.sourceType === 'filmix-episodes');
    }

  const [currentUrl, setCurrentUrl] = useState<string | null>(initialTargetUrl);
  const [hasError, setHasError] = useState(false);

  // Sync state when external props update
  useEffect(() => {
    let target: string | null = null;
    if (isBypassActive) {
      const rawTarget = ruPoster || (item.posterPath && !item.posterPath.includes('tmdb.org') ? item.posterPath : null);
      target = rawTarget ? formatGridPosterUrl(rawTarget, useCompactThumb, item.sourceType === 'filmix-episodes') : null;
    } else {
      target = formatGridPosterUrl(extractOriginalImageUrl(item.posterPath), useCompactThumb, item.sourceType === 'filmix-episodes');
    }
    setCurrentUrl(target);
    setHasError(false);
  }, [ruPoster, ruFailed, isBypassActive, useCompactThumb, item.posterPath, refreshKey]);

  const handleImageError = () => {
    if (currentUrl && currentUrl.includes('filmix.') && currentUrl.includes('/orig/')) {
      setCurrentUrl(currentUrl.replace(/\/orig\//i, '/thumbs/w400/'));
      return;
    }
    if (currentUrl && currentUrl.includes('/styles/thumb_260x400/public/')) {
      setCurrentUrl(currentUrl.replace(/\/styles\/thumb_260x400\/public\//i, '/'));
      return;
    }
    if (isBypassActive) {
      if (currentUrl && isRussianDirectPosterUrl(currentUrl) && !currentUrl.includes('url=')) {
        const gatewayUrl = toAlternativeCdnImageUrl(currentUrl);
        if (gatewayUrl && gatewayUrl !== currentUrl) {
          setCurrentUrl(gatewayUrl);
          return;
        }
      }
      setHasError(true);
    } else {
      if (ruPoster && ruPoster !== currentUrl) {
        setCurrentUrl(ruPoster);
        return;
      }
      setHasError(true);
    }
  };

  const posterBoxRef = useRef<HTMLDivElement>(null);

  // Fallback for legacy WebViews without native CSS aspect-ratio support (e.g. Android 9 AOSP TV box)
  useEffect(() => {
    const supportsAspectRatio =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('aspect-ratio', '2 / 3');

    if (!supportsAspectRatio) {
      const el = posterBoxRef.current;
      if (!el) return;
      const card = el.closest('.tv-novelty-card') as HTMLElement | null;
      const updateDimensions = () => {
        // Measure parent grid card width (not posterBox itself, in case legacy <button> shrunk child width)
        const cardW = card ? (card.clientWidth || card.getBoundingClientRect().width - 4) : 0;
        const w = cardW > 20 ? cardW : (el.offsetWidth || el.getBoundingClientRect().width);
        if (w > 20) {
          const pxW = Math.round(w);
          const pxH = Math.round(w * 1.5);
          el.style.setProperty('width', `${pxW}px`, 'important');
          el.style.setProperty('height', `${pxH}px`, 'important');
          el.style.setProperty('padding-top', '0px', 'important');
        }
      };
      updateDimensions();
      const rafId = typeof requestAnimationFrame !== 'undefined' ? requestAnimationFrame(updateDimensions) : 0;
      window.addEventListener('resize', updateDimensions);
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateDimensions) : null;
      if (card) ro?.observe(card);
      ro?.observe(el);
      return () => {
        if (rafId && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId);
        window.removeEventListener('resize', updateDimensions);
        ro?.disconnect();
      };
    }
  }, [isTwoRow]);

  const handleCardClick = () => {
    const rawPoster = !hasError && currentUrl ? currentUrl : item.posterPath;
    const modalPoster = rawPoster ? rawPoster.replace(/\/styles\/thumb_260x400\/public\//i, '/') : rawPoster;
    onSelect(modalPoster ? { ...item, posterPath: modalPoster } : item);
  };

  return (
    <button
      id={`novelty-item-${item.mediaType}-${item.id}`}
      data-novelty-index={index}
      type="button"
      className={`tv-novelty-card ${isSectionEndRow ? 'is-section-end-row' : ''}`}
      onClick={handleCardClick}
      onFocus={(e) => onFocus(e, item, index)}
      onBlur={onBlur}
      tabIndex={0}
    >
      <div ref={posterBoxRef} className="tv-novelty-poster-box">
        {shouldRenderMedia && currentUrl && !hasError ? (
          <img
            src={currentUrl}
            alt={item.title}
            loading="eager"
            fetchPriority={posterPriority}
            decoding="async"
            className="tv-novelty-poster-img"
            style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
            referrerPolicy="no-referrer"
            onError={handleImageError}
          />
        ) : null}

        {/* Badges row strictly prevented from overlapping */}
        {shouldRenderMedia && (
        <div className="tv-novelty-badges-row">
          <span className={`tv-novelty-type-badge ${item.sourceType === 'filmix-episodes' || item.episodeLabel ? 'is-episode' : item.mediaType}`}>
            {item.sourceType === 'filmix-episodes'
              ? (item.episodeNumberText || item.episodeLabel || 'Серия')
              : (item.episodeLabel || (item.mediaType === 'movie' ? 'Фильм' : 'Сериал'))}
          </span>

          {item.sourceType === 'filmix-episodes' ? (
            item.seasonText ? (
              <span className="tv-novelty-year-badge is-season">
                {item.seasonText}
              </span>
            ) : null
          ) : is4kTab ? (
            <span className="tv-novelty-year-badge badge-4k">
              {item.year > 1950 && item.year <= new Date().getFullYear() + 2 ? `4K\u200a·\u200a${item.year}` : '4K UHD'}
            </span>
          ) : item.year > 1950 && item.year <= new Date().getFullYear() + 2 ? (
            <span className="tv-novelty-year-badge">
              {item.year}
            </span>
          ) : null}
        </div>
        )}

        {shouldRenderMedia && item.sourceType === 'filmix-episodes' && (
          <div
            className="tv-novelty-dub-badge tv-novelty-date-badge"
            title={`Добавлено на Filmix: ${formatRussianDateInWords(item.addedDate || item.releaseDate)}`}
          >
            {formatRussianDateInWords(item.addedDate || item.releaseDate)}
          </div>
        )}

        {shouldRenderMedia && item.sourceType !== 'filmix-episodes' && (item.isRussianOriginal || (item.dubbingStudios && item.dubbingStudios.length > 0)) && (
          <div
            className="tv-novelty-dub-badge"
            title={item.isRussianOriginal ? 'Оригинальная озвучка' : item.dubbingStudios?.join(', ')}
          >
            {item.isRussianOriginal || item.dubbingStudios?.[0] === 'Оригинальная озвучка'
              ? 'Оригинальная озвучка'
              : formatDubbingCountLabel(item.dubbingStudios!.length)}
          </div>
        )}
      </div>

      <div className="tv-novelty-info">
        <div className="tv-novelty-title" title={item.title}>
          {item.title}
        </div>
      </div>
    </button>
  );
});

export const TVNoveltiesGrid: React.FC<TVNoveltiesGridProps> = ({
  onSelectMedia,
  onFocusItem,
  onToast,
  bypassBlocking,
  ruCatalogSource,
  noveltiesCatalog,
  noveltiesLayout = '1x5',
  isVisible = true,
  navigationBlocked = false,
  restoreScrollTop = null,
  restoreFocusDomId = null,
  onRestoreComplete
}) => {
  const isTwoRow = noveltiesLayout === '2x9';
  const cols = isTwoRow ? 9 : 5;
  const colsRef = useRef(cols);
  colsRef.current = cols;
  const isTwoRowRef = useRef(isTwoRow);
  isTwoRowRef.current = isTwoRow;
  const initialRenderCount = isTwoRow ? 18 : 15; // Screen 1 (2 rows) gets 100% socket priority on startup in 2x9
  const lookaheadAhead = isTwoRow ? 108 : 30; // Preload 12 rows ahead in 2x9, 6 rows in 1x5

  const isBypassEnabled = bypassBlocking !== undefined
    ? bypassBlocking
    : TVStorage.getSettings().bypassBlocking !== false;

  const requestedCatalog = noveltiesCatalog || ruCatalogSource || TVStorage.getNoveltiesCatalogSource();
  const activeCatalog: 'tmdb' | 'torrentkino' | 'filmru' =
    isBypassEnabled && requestedCatalog === 'tmdb'
      ? (ruCatalogSource === 'filmru' ? 'filmru' : 'torrentkino')
      : requestedCatalog;

  // Controls direct RU catalog poster rendering (TorrentKino / Film.ru vs TMDb)
  const isBypassActive = activeCatalog !== 'tmdb';
  const prevBypassRef = useRef(isBypassEnabled);
  const prevSourceRef = useRef(activeCatalog);
  const loadSeqRef = useRef<number>(0);
  const mountSnapshotRef = useRef<NoveltiesSessionSnapshot | null>(
    restoreFocusDomId &&
      lastNoveltiesSessionSnapshot &&
      lastNoveltiesSessionSnapshot.pool.length > 0 &&
      lastNoveltiesSessionSnapshot.catalog === activeCatalog &&
      lastNoveltiesSessionSnapshot.bypassBlocking === isBypassEnabled
      ? lastNoveltiesSessionSnapshot
      : null
  );
  const isRestoringSnapshotRef = useRef<boolean>(Boolean(mountSnapshotRef.current));
  const [filter, setFilter] = useState<NoveltiesFilter>(
    () => mountSnapshotRef.current?.filter || 'all'
  );
  const filterRef = useRef(filter);
  filterRef.current = filter;

  // Synchronous cache read for 0ms synchronized initial app render (only if real persisted cache exists)
  const initialCached = mountSnapshotRef.current
    ? mountSnapshotRef.current.pool
    : (noveltiesService.hasCachedNovelties('all') ? noveltiesService.getCachedNovelties('all') : []);
  const poolRef = useRef<NoveltyItem[]>(initialCached);
  const [items, setItems] = useState<NoveltyItem[]>(() =>
    mountSnapshotRef.current
      ? mountSnapshotRef.current.pool.slice(0, Math.max(mountSnapshotRef.current.renderedCount, initialRenderCount))
      : initialCached.slice(0, initialRenderCount)
  );
  const itemsRef = useRef<NoveltyItem[]>(items);
  itemsRef.current = items;

  const pageRef = useRef(
    mountSnapshotRef.current
      ? mountSnapshotRef.current.page
      : Math.max(1, Math.ceil(initialCached.length / 20))
  );
  const hasMoreRef = useRef(mountSnapshotRef.current ? mountSnapshotRef.current.hasMore : true);
  const isFetchingPageRef = useRef(false);
  const fetchPoolPromiseRef = useRef<Promise<void> | null>(null);
  const isRevealingRowRef = useRef(false);
  const isLoadingFilterRef = useRef(false);

  const [loading, setLoading] = useState(false);

  const pendingDownRef = useRef<number | null>(null);

  const [ruPosters, setRuPosters] = useState<Record<string, string>>(() => {
    try {
      localStorage.removeItem('torrfilm_ru_posters_v1');
      localStorage.removeItem('torrfilm_ru_posters_v2');
      localStorage.removeItem('torrfilm_tk_posters_v1');
      const raw = localStorage.getItem(STORAGE_KEY_RU_DIRECT);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [failedRu, setFailedRu] = useState<Record<string, boolean>>({});

  const ruPostersRef = useRef(ruPosters);
  ruPostersRef.current = ruPosters;
  const failedRuRef = useRef(failedRu);
  failedRuRef.current = failedRu;
  const inFlightRef = useRef<Set<string>>(new Set());
  const saveTimerRef = useRef<any>(null);

  const [refreshKey, setRefreshKey] = useState(0);
  const [poolVersion, setPoolVersion] = useState(0);
  const [screen1Ready, setScreen1Ready] = useState(false);
  const screen1ReadyRef = useRef(false);
  const bannerSetterRef = useRef<((msg: string | null) => void) | null>(null);
  const notificationTimerRef = useRef<any>(null);
  const notificationDebounceRef = useRef<any>(null);
  const prefetchTimerRef = useRef<any>(null);
  const lastKeyActivityRef = useRef<number>(0);
  const lastMoveStepTimeRef = useRef<number>(0);
  const navFramePendingRef = useRef<boolean>(false);
  const idleRevealHandleRef = useRef<{ type: 'ric' | 'timer'; id: any } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [mobileCatOpen, setMobileCatOpen] = useState(false);
  const deviceMode = useDeviceLayoutMode();
  useMobileDismissOnBack(deviceMode === 'mobile-portrait' && mobileCatOpen, () => setMobileCatOpen(false));
  const isMobile = deviceMode === 'mobile-portrait' || deviceMode === 'mobile-landscape';
  const isMobileRef = useRef(isMobile);
  isMobileRef.current = isMobile;
  const isComponentMountedRef = useRef(true);
  const backgroundEpisodesControllerRef = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!isVisible) return;
    const controller = new AbortController();
    backgroundEpisodesControllerRef.current = controller;
    return () => {
      controller.abort();
      if (backgroundEpisodesControllerRef.current === controller) {
        backgroundEpisodesControllerRef.current = null;
      }
    };
  }, [isVisible]);
  useEffect(() => {
    isComponentMountedRef.current = true;
    return () => {
      isComponentMountedRef.current = false;
    };
  }, []);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollAreaRef = useRef<HTMLElement | null>(null);
  const refreshBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedIdRef = useRef<number | null>(null);
  const lastFocusedDomIdRef = useRef<string | null>(mountSnapshotRef.current?.focusedDomId || null);
  const [posterWindowRow, setPosterWindowRow] = useState<number>(() => {
    const snap = mountSnapshotRef.current;
    if (snap && snap.focusedDomId) {
      const idx = snap.pool.findIndex((it) => `novelty-item-${it.mediaType}-${it.id}` === snap.focusedDomId);
      if (idx > 0) {
        const row = Math.floor(idx / cols);
        return isTwoRow ? Math.floor(row / 2) * 2 : row;
      }
    }
    return 0;
  });
  const posterWindowRowRef = useRef<number>(posterWindowRow);
  posterWindowRowRef.current = posterWindowRow;

  const getScrollArea = useCallback((): HTMLElement | null => {
    if (scrollAreaRef.current && scrollAreaRef.current.isConnected) {
      return scrollAreaRef.current;
    }
    const el = document.querySelector<HTMLElement>('.tv-results-area');
    scrollAreaRef.current = el;
    return el;
  }, []);

  const saveSessionSnapshot = useCallback(() => {
    if (poolRef.current.length === 0) return;
    lastNoveltiesSessionSnapshot = {
      filter: filterRef.current,
      catalog: activeCatalog,
      bypassBlocking: isBypassEnabled,
      pool: poolRef.current,
      renderedCount: itemsRef.current.length,
      page: pageRef.current,
      hasMore: hasMoreRef.current,
      scrollTop: getScrollArea()?.scrollTop ?? 0,
      focusedDomId: lastFocusedDomIdRef.current
    };
  }, [getScrollArea, activeCatalog, isBypassEnabled]);

  useEffect(() => {
    return () => {
      saveSessionSnapshot();
    };
  }, [saveSessionSnapshot]);

  // Restore exact scroll & card focus synchronously before paint when returning from novelty search
  useLayoutEffect(() => {
    if (!isVisible) return;
    const scrollArea = getScrollArea();
    const targetDomId = restoreFocusDomId || mountSnapshotRef.current?.focusedDomId || null;
    const targetScrollTop = restoreScrollTop ?? mountSnapshotRef.current?.scrollTop ?? null;

    if (restoreFocusDomId && targetDomId) {
      const index = itemsRef.current.findIndex((item) => `novelty-item-${item.mediaType}-${item.id}` === targetDomId);
      if (index >= 0) {
        const row = Math.floor(index / Math.max(1, colsRef.current));
        const band = isTwoRowRef.current ? Math.floor(row / 2) * 2 : row;
        posterWindowRowRef.current = band;
        setPosterWindowRow(band);
      }
      if (scrollArea && targetScrollTop !== null) {
        scrollArea.scrollTop = targetScrollTop;
        if (scrollArea.scrollLeft !== 0) scrollArea.scrollLeft = 0;
      }
      const card = document.getElementById(targetDomId);
      if (card) {
        const img = card.querySelector<HTMLImageElement>('img');
        if (img) {
          img.fetchPriority = 'high';
          img.decode?.().catch(() => {});
        }
        card.focus({ preventScroll: true });
      }
      const raf = requestAnimationFrame(() => {
        if (scrollArea && targetScrollTop !== null && Math.abs(scrollArea.scrollTop - targetScrollTop) > 2) {
          scrollArea.scrollTop = targetScrollTop;
        }
        const el =
          document.getElementById(targetDomId) ||
          document.querySelector<HTMLElement>('.tv-novelty-card') ||
          document.getElementById('tv-voice-search-btn');
        if (el && document.activeElement !== el) {
          el.focus({ preventScroll: true });
        }
        if (scrollArea && scrollArea.scrollLeft !== 0) scrollArea.scrollLeft = 0;
        onRestoreComplete?.();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [isVisible, restoreFocusDomId, restoreScrollTop, getScrollArea, onRestoreComplete]);

  // Ensure novelties container starts at top (scrollTop 0) on initial fresh mount
  useLayoutEffect(() => {
    if (mountSnapshotRef.current || restoreFocusDomId) return;
    const scrollArea = getScrollArea();
    if (scrollArea) {
      scrollArea.scrollTop = 0;
      scrollArea.scrollTo({ top: 0, behavior: 'auto' });
    }
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, []);

  // Helper to resolve poster URL for an item
  const getItemPosterUrl = useCallback(
    (it: NoveltyItem): string => {
      if (!it) return '';
      const twoRow = isTwoRowRef.current || isMobileRef.current;
      if (isBypassActive) {
        if (ruPostersRef.current[it.title]) return formatGridPosterUrl(ruPostersRef.current[it.title], twoRow, it.sourceType === 'filmix-episodes');
        if (it.posterPath && !it.posterPath.includes('tmdb.org')) return formatGridPosterUrl(it.posterPath, twoRow, it.sourceType === 'filmix-episodes');
        return '';
      }
      return formatGridPosterUrl(extractOriginalImageUrl(it.posterPath), twoRow, it.sourceType === 'filmix-episodes');
    },
    [isBypassActive]
  );

  const getItemBackdropUrl = useCallback(
    (it: NoveltyItem): string => {
      if (!it) return '';
      if (isBypassActive) {
        if (it.backdropPath && !it.backdropPath.includes('tmdb.org')) return it.backdropPath;
        if (ruPostersRef.current[it.title]) return ruPostersRef.current[it.title];
        if (it.posterPath && !it.posterPath.includes('tmdb.org')) return it.posterPath;
        return '';
      }
      return it.backdropPath || extractOriginalImageUrl(it.posterPath);
    },
    [isBypassActive]
  );

  // Stable row alignment helper: always positions the active row cleanly under the filters without chopping posters
  const alignCardToRow = useCallback((cardEl: HTMLElement) => {
    const scrollArea = getScrollArea();
    if (!scrollArea || !cardEl) return;

    if (scrollArea.scrollLeft !== 0) {
      scrollArea.scrollLeft = 0;
    }

    const rawIdx = cardEl.getAttribute('data-novelty-index');
    const cardIdx = rawIdx !== null ? parseInt(rawIdx, 10) : NaN;
    if (!Number.isNaN(cardIdx) && cardIdx < colsRef.current) {
      if (scrollArea.scrollTop !== 0) {
        scrollArea.scrollTo({ top: 0, behavior: 'auto' });
      }
      return;
    }

    const areaRect = scrollArea.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    const is720p = AndroidBridge.is720pScreen();
    // In 2x9, align strictly near top so previous row's titles/cards never peek above
    const targetTopOffset = isTwoRowRef.current ? 4 : (is720p ? 38 : 36);
    const scrollDelta = cardRect.top - (areaRect.top + targetTopOffset);

    if (Math.abs(scrollDelta) > 3) {
      scrollArea.scrollBy({ top: scrollDelta, behavior: 'auto' });
    }
  }, [getScrollArea]);

  // Fetch next page into the candidate pool
  const fetchNextPageIntoPool = useCallback(async (minTotalPool = 0) => {
    if (isLoadingFilterRef.current || !hasMoreRef.current) return;
    if (isFetchingPageRef.current && fetchPoolPromiseRef.current) {
      await fetchPoolPromiseRef.current;
      if (poolRef.current.length >= minTotalPool || !hasMoreRef.current || isLoadingFilterRef.current) {
        return;
      }
    }
    if (isFetchingPageRef.current) return;
    const seq = loadSeqRef.current;
    const targetFilter = filterRef.current;
    isFetchingPageRef.current = true;
    const runFetch = (async () => {
      try {
        let attempts = 0;
        while (hasMoreRef.current && attempts < 8) {
          if (loadSeqRef.current !== seq || filterRef.current !== targetFilter) break;
          attempts++;
          const nextPage = pageRef.current + 1;
          const res = await noveltiesService.fetchNovelties(targetFilter, nextPage);
          if (loadSeqRef.current !== seq || filterRef.current !== targetFilter) break;
          pageRef.current = nextPage;
          hasMoreRef.current = res.hasMore;

          if (res.items && res.items.length > 0) {
            const currentPool = poolRef.current;
            const existingIds = new Set(currentPool.map((i) => `${i.mediaType}:${i.id}`));
            const merged = targetFilter === 'episodes'
              ? noveltiesService.mergeEpisodeFeed(currentPool, res.items)
              : [...currentPool, ...res.items.filter((i) => !existingIds.has(`${i.mediaType}:${i.id}`))];
            if (merged.length !== currentPool.length || merged.some((item, index) => item !== currentPool[index])) {
              poolRef.current = merged;
              if (targetFilter === 'episodes') {
                const byId = new Map(merged.map((item) => [item.id, item]));
                setItems((prev) => prev.map((item) => byId.get(item.id) || item));
              }
              noveltiesService.setCachedNovelties(targetFilter, poolRef.current);
              tabSessionPoolCache.set(`${activeCatalog}:${targetFilter}`, {
                pool: poolRef.current,
                page: pageRef.current,
                hasMore: hasMoreRef.current
              });
              setPoolVersion((v) => v + 1);
              if (poolRef.current.length >= minTotalPool) {
                break;
              }
            }
          }
          if (!res.hasMore) {
            break;
          }
        }
      } catch (err) {
        console.error('Failed to fetch next page into pool:', err);
      } finally {
        if (loadSeqRef.current === seq) {
          isFetchingPageRef.current = false;
          fetchPoolPromiseRef.current = null;
        }
      }
    })();
    fetchPoolPromiseRef.current = runFetch;
    await runFetch;
  }, []);

  // Reveal next row of 5 cards: preloads all 5 posters in parallel, then appends to items
  const revealNextRowRef = useRef<() => Promise<void>>(() => Promise.resolve());

  const revealNextRow = useCallback(async () => {
    if (isLoadingFilterRef.current || isRevealingRowRef.current) return;
    const seq = loadSeqRef.current;
    const targetFilter = filterRef.current;
    isRevealingRowRef.current = true;

    const currentCount = itemsRef.current.length;
    const rowCols = Math.max(1, colsRef.current);
    const step = isTwoRowRef.current ? 18 : 10;
    const buffer = isTwoRowRef.current ? 72 : 20;

    // Only block on network if pool doesn't even have one full step ready yet
    if (poolRef.current.length < currentCount + step && hasMoreRef.current) {
      await fetchNextPageIntoPool(currentCount + step);
      if (isLoadingFilterRef.current || loadSeqRef.current !== seq || filterRef.current !== targetFilter) {
        if (loadSeqRef.current === seq) {
          isRevealingRowRef.current = false;
        }
        return;
      }
    }

    let nextBatch = poolRef.current.slice(currentCount, currentCount + step);
    if (hasMoreRef.current && nextBatch.length < rowCols) {
      await fetchNextPageIntoPool(currentCount + rowCols);
      if (isLoadingFilterRef.current || loadSeqRef.current !== seq || filterRef.current !== targetFilter) {
        if (loadSeqRef.current === seq) {
          isRevealingRowRef.current = false;
        }
        return;
      }
      nextBatch = poolRef.current.slice(currentCount, currentCount + step);
    }
    if (hasMoreRef.current && nextBatch.length >= rowCols) {
      const fullRowsLen = Math.floor(nextBatch.length / rowCols) * rowCols;
      if (fullRowsLen >= rowCols) {
        nextBatch = nextBatch.slice(0, fullRowsLen);
      }
    }
    if (nextBatch.length === 0) {
      isRevealingRowRef.current = false;
      return;
    }

    // Warm the next batch without blocking focus movement.
    const urls = nextBatch.map((it) => getItemPosterUrl(it)).filter(Boolean);
    [...new Set(urls)].forEach((u) => preloadPosterImage(u, 3000, 'auto'));

    // Append next batch immediately so D-Pad navigation never stalls waiting for images
    const nextList = [...itemsRef.current, ...nextBatch];
    itemsRef.current = nextList;
    setItems(nextList);

    isRevealingRowRef.current = false;

    // If user was waiting to move down to this row, focus on the very next frame (~16ms)
    if (pendingDownRef.current !== null) {
      const targetIdx = pendingDownRef.current;
      pendingDownRef.current = null;
      const focusPending = (retriesLeft: number) => {
        if (targetIdx < itemsRef.current.length) {
          const targetItem = itemsRef.current[targetIdx];
          const targetCard = document.getElementById(`novelty-item-${targetItem.mediaType}-${targetItem.id}`);
          if (targetCard) {
            alignCardToRow(targetCard);
            targetCard.focus({ preventScroll: true });
            return;
          }
        }
        if (retriesLeft > 0) {
          requestAnimationFrame(() => focusPending(retriesLeft - 1));
        }
      };
      requestAnimationFrame(() => focusPending(2));
    }

    // Keep pool topped up ahead of the user so future downward scrolls never wait for network
    if (poolRef.current.length < nextList.length + buffer && hasMoreRef.current) {
      fetchNextPageIntoPool(nextList.length + buffer).catch(() => {});
    }
  }, [fetchNextPageIntoPool, getItemPosterUrl, getItemBackdropUrl, alignCardToRow]);

  revealNextRowRef.current = revealNextRow;

  const shouldPausePrefetch = useCallback(() => {
    return Date.now() - lastKeyActivityRef.current < 650;
  }, []);

  const scheduleIdleReveal = useCallback(() => {
    if (idleRevealHandleRef.current) {
      if (idleRevealHandleRef.current.type === 'ric' && typeof (window as any).cancelIdleCallback === 'function') {
        (window as any).cancelIdleCallback(idleRevealHandleRef.current.id);
      } else {
        clearTimeout(idleRevealHandleRef.current.id);
      }
      idleRevealHandleRef.current = null;
    }
    const run = () => {
      idleRevealHandleRef.current = null;
      revealNextRowRef.current();
    };
    if (typeof (window as any).requestIdleCallback === 'function') {
      const id = (window as any).requestIdleCallback(run, { timeout: 220 });
      idleRevealHandleRef.current = { type: 'ric', id };
    } else {
      const id = setTimeout(run, 180);
      idleRevealHandleRef.current = { type: 'timer', id };
    }
  }, []);

  // Touch / wheel scroll pagination for mobile devices (and mouse scroll on desktop)
  useLayoutEffect(() => {
    if (!isVisible) return;
    const checkScrollLoadMore = () => {
      if (isLoadingFilterRef.current || isRevealingRowRef.current || itemsRef.current.length === 0) return;
      if (!hasMoreRef.current && poolRef.current.length <= itemsRef.current.length) return;
      const scrollArea = getScrollArea();
      if (!scrollArea) return;
      const remaining = scrollArea.scrollHeight - (scrollArea.scrollTop + scrollArea.clientHeight);
      if (remaining < 900) {
        revealNextRowRef.current();
      }
    };

    const scrollArea = getScrollArea();
    if (!scrollArea) return;
    scrollArea.addEventListener('scroll', checkScrollLoadMore, { passive: true });
    window.addEventListener('resize', checkScrollLoadMore, { passive: true });
    const rafId = requestAnimationFrame(checkScrollLoadMore);
    return () => {
      scrollArea.removeEventListener('scroll', checkScrollLoadMore);
      window.removeEventListener('resize', checkScrollLoadMore);
      cancelAnimationFrame(rafId);
    };
  }, [getScrollArea, isVisible, items.length]);

  const resolveSingleRowPosters = useCallback(async (
    rowItems: NoveltyItem[],
    isCancelled: () => boolean = () => false,
    signal?: AbortSignal
  ) => {
    if (isCancelled()) return false;
    const chunk = rowItems.filter((it) => {
      if (!it || !it.title) return false;
      if (it.posterPath && !it.posterPath.includes('tmdb.org') && !/filmix\./i.test(it.posterPath)) return false;
      if (ruPostersRef.current[it.title] || failedRuRef.current[it.title] || inFlightRef.current.has(it.title)) {
        return false;
      }
      inFlightRef.current.add(it.title);
      return true;
    });
    if (chunk.length === 0) return false;

    const ruBatch: Record<string, string> = {};
    const failBatch: Record<string, boolean> = {};

    await Promise.all(
      chunk.map(async (it) => {
        try {
          let poster: string | null = null;
          if (isBypassActive) {
            poster = await Promise.race([
              posterService.resolveRussianDirectPoster(
                it.title,
                it.year,
                (it as any).kpId || (it as any).kinopoiskId,
                it.mediaType,
                it.originalTitle ? [it.originalTitle] : undefined,
                undefined,
                signal
              ),
              new Promise<null>((r) => setTimeout(() => r(null), 3500))
            ]);
          }
          if (isCancelled()) return;
          if (!poster && (!isBypassActive || it.sourceType === 'filmix-episodes' || filterRef.current === 'episodes')) {
            const info = await Promise.race([
              posterService.resolveMovieInfo(
                it.title,
                it.year,
                undefined,
                'series',
                undefined,
                it.originalTitle ? [it.originalTitle] : undefined
              ),
              new Promise<null>((r) => setTimeout(() => r(null), 2200))
            ]);
            if (isCancelled()) return;
            if (info?.url && !/filmix\./i.test(info.url)) {
              poster = info.url;
            }
            if (!poster && !isBypassActive) {
              const filmRuPoster = await Promise.race([
                posterService.searchFilmRuPoster(
                  it.title,
                  it.year,
                  it.originalTitle ? [it.originalTitle] : undefined,
                  'series',
                  signal
                ),
                new Promise<null>((r) => setTimeout(() => r(null), 1800))
              ]);
              if (isCancelled()) return;
              if (filmRuPoster) {
                poster = filmRuPoster;
              }
            }
          }
          if (poster) {
            ruBatch[it.title] = poster;
            if (!/filmix\./i.test(poster)) {
              it.posterPath = poster;
            }
          } else {
            failBatch[it.title] = true;
          }
        } catch {
          failBatch[it.title] = true;
        } finally {
          inFlightRef.current.delete(it.title);
        }
      })
    );

    if (!isComponentMountedRef.current || isCancelled()) return false;

    let changed = false;
    if (Object.keys(ruBatch).length > 0) {
      changed = true;
      setRuPosters((prev) => {
        const next = { ...prev, ...ruBatch };
        ruPostersRef.current = next;
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = setTimeout(() => {
          try {
            localStorage.setItem(STORAGE_KEY_RU_DIRECT, JSON.stringify(next));
          } catch {}
        }, 600);
        return next;
      });
    }

    if (Object.keys(failBatch).length > 0) {
      setFailedRu((prev) => {
        const next = { ...prev, ...failBatch };
        failedRuRef.current = next;
        return next;
      });
    }

    return changed;
  }, [isBypassActive]);

  const resolveEpisodeRowsSequentially = useCallback(async (
    targetItems: NoveltyItem[],
    rowCols: number,
    isCancelled: () => boolean,
    signal?: AbortSignal,
    priority: 'high' | 'auto' | 'low' = 'high'
  ) => {
    const colsSafe = Math.max(1, rowCols);
    for (let i = 0; i < targetItems.length; i += colsSafe) {
      if (isCancelled()) return;
      const rowSlice = targetItems.slice(i, i + colsSafe);
      await resolveSingleRowPosters(rowSlice, isCancelled, signal);
      if (isCancelled()) return;
      const rowUrls = [
        ...new Set(
          rowSlice
            .map((it) => {
              const resolved = ruPostersRef.current[it.title];
              if (resolved) return formatGridPosterUrl(resolved, isTwoRowRef.current || isMobileRef.current, it.sourceType === 'filmix-episodes');
              return getItemPosterUrl(it);
            })
            .filter((u) => u && !isPosterPreloaded(u))
        )
      ];
      if (rowUrls.length > 0) {
        if (i === 0) {
          await Promise.race([
            Promise.all(rowUrls.map((u) => preloadPosterImage(u, 1500, priority))),
            new Promise<void>((r) => setTimeout(r, 1500))
          ]);
        } else {
          rowUrls.forEach((u) => preloadPosterImage(u, 1800, priority).catch(() => {}));
        }
      }
    }
  }, [resolveSingleRowPosters, getItemPosterUrl]);

  // Load filter novelties: instant cache-first display (0ms), then background row preloading
  const loadFilterNovelties = useCallback(async (targetFilter: NoveltiesFilter, forceRefresh = false) => {
    const seq = ++loadSeqRef.current;
    if (!forceRefresh && isRestoringSnapshotRef.current && mountSnapshotRef.current?.filter === targetFilter) {
      isRestoringSnapshotRef.current = false;
      screen1ReadyRef.current = true;
      setScreen1Ready(true);
      notifyNoveltiesScreenReady();
      return;
    }
    isRestoringSnapshotRef.current = false;
    posterWindowRowRef.current = 0;
    setPosterWindowRow(0);

    pendingDownRef.current = null;
    isRevealingRowRef.current = false;
    isFetchingPageRef.current = false;
    fetchPoolPromiseRef.current = null;
    hasMoreRef.current = true;
    screen1ReadyRef.current = false;
    setScreen1Ready(false);

    if (forceRefresh) {
      lastNoveltiesSessionSnapshot = null;
      tabSessionPoolCache.delete(`${activeCatalog}:${targetFilter}`);
      setLoading(true);
      noveltiesService.clearFilterCache(targetFilter);
      poolRef.current = [];
      itemsRef.current = [];
      setItems([]);
    }

    const sessionEntry = !forceRefresh ? tabSessionPoolCache.get(`${activeCatalog}:${targetFilter}`) : undefined;
    const hasRealCache = Boolean(sessionEntry && sessionEntry.pool.length > 0) || noveltiesService.hasCachedNovelties(targetFilter);
    const cachedPool = sessionEntry?.pool?.length
      ? sessionEntry.pool
      : (forceRefresh || !hasRealCache)
        ? []
        : noveltiesService.getCachedNovelties(targetFilter);
    const cached = targetFilter === 'episodes' ? noveltiesService.mergeEpisodeFeed(cachedPool) : cachedPool;
    const twoRowMode = isTwoRowRef.current;
    const rowCols = Math.max(1, colsRef.current);
    const screenOneCount = twoRowMode ? 36 : 15;
    const visiblePageCount = rowCols * (twoRowMode ? 2 : 1);
    const priorityRowsCount = twoRowMode ? 18 : 10; // First 2 rows in both 2x9 (18) and 1x5 (10)
    const minCachedCount = twoRowMode ? 27 : 10;
    const alignToFullRows = (list: NoveltyItem[], maxCount: number) => {
      const capped = Math.min(list.length, maxCount);
      const fullRowsCount = Math.floor(capped / rowCols) * rowCols;
      return list.slice(0, fullRowsCount >= rowCols ? fullRowsCount : capped);
    };

    if (cached.length >= minCachedCount) {
      if (targetFilter === 'episodes') {
        const firstTwoRows = cached.slice(0, visiblePageCount);
        const hasUnresolvedInFirstTwo = firstTwoRows.some(
          (it) =>
            it &&
            it.title &&
            (!it.posterPath || /filmix\./i.test(it.posterPath) || it.posterPath.includes('tmdb.org')) &&
            !ruPostersRef.current[it.title] &&
            !failedRuRef.current[it.title]
        );
        if (hasUnresolvedInFirstTwo) {
          itemsRef.current = [];
          setItems([]);
          setLoading(true);
          const scrollAreaEarly = getScrollArea();
          if (scrollAreaEarly && scrollAreaEarly.scrollTop !== 0) {
            scrollAreaEarly.scrollTop = 0;
          }
          await resolveEpisodeRowsSequentially(
            firstTwoRows,
            rowCols,
            () => loadSeqRef.current !== seq || filterRef.current !== 'episodes'
          );
          if (loadSeqRef.current !== seq) return;
          noveltiesService.setCachedNovelties('episodes', cached);
        }
      }

      const initialSlice = alignToFullRows(cached, screenOneCount);
      if (isBypassActive && targetFilter !== 'episodes') {
        await resolveSingleRowPosters(initialSlice.slice(0, visiblePageCount), () => loadSeqRef.current !== seq);
        if (loadSeqRef.current !== seq) return;
      }
      // Warm up first two rows in background without blocking already-cached cards behind a spinner
      const unpreloadedFirstTwo = initialSlice
        .slice(0, visiblePageCount)
        .map((it) => getItemPosterUrl(it))
        .filter((u) => u && !isPosterPreloaded(u));
      if (unpreloadedFirstTwo.length > 0) {
        if (targetFilter === 'all' && !sessionEntry) {
          // On initial cold launch of 'all', wait briefly so Screen 1 appears with posters painted
          itemsRef.current = [];
          setItems([]);
          setLoading(true);
          await Promise.race([
            Promise.all(unpreloadedFirstTwo.map((u) => preloadPosterImage(u, 2500, 'high'))),
            new Promise<void>((r) => setTimeout(r, 2500))
          ]);
          if (loadSeqRef.current !== seq) return;
        } else {
          // For tab switches (movie, tv, episodes, 4k), render cached cards immediately & warm in background
          for (const u of unpreloadedFirstTwo) {
            preloadPosterImage(u, 2500, 'high').catch(() => {});
          }
        }
      }

      isLoadingFilterRef.current = false;
      poolRef.current = cached;
      pageRef.current = sessionEntry?.page ?? (cached.length > 30 ? Math.max(1, Math.ceil(cached.length / 20)) : 1);
      hasMoreRef.current = sessionEntry?.hasMore ?? true;
      tabSessionPoolCache.set(`${activeCatalog}:${targetFilter}`, {
        pool: cached,
        page: pageRef.current,
        hasMore: hasMoreRef.current
      });
      itemsRef.current = initialSlice;
      setItems(initialSlice);
      setLoading(false);
      const scrollArea = getScrollArea();
      if (scrollArea && scrollArea.scrollTop !== 0) {
        scrollArea.scrollTop = 0;
      }

      if (targetFilter === 'episodes' && !forceRefresh && noveltiesService.shouldAutoUpdateEpisodes()) {
        const backgroundController = backgroundEpisodesControllerRef.current;
        setTimeout(async () => {
          const isCancelled = () =>
            !backgroundController || backgroundController.signal.aborted ||
            loadSeqRef.current !== seq || filterRef.current !== 'episodes';
          if (isCancelled()) return;
          try {
            noveltiesService.clearFilterCache('episodes');
            const fresh = await noveltiesService.fetchNovelties('episodes', 1, backgroundController?.signal);
            if (isCancelled()) return;
            let freshItems = fresh.items || [];
            let freshPage = 1;
            let freshHasMore = fresh.hasMore;
            const minAutoPool = twoRowMode ? 36 : 20;
            while (freshHasMore && freshItems.length < minAutoPool && freshPage < 3) {
              const nextRes = await noveltiesService.fetchNovelties('episodes', freshPage + 1, backgroundController?.signal);
              if (isCancelled()) return;
              freshPage += 1;
              freshHasMore = nextRes.hasMore;
              if (nextRes.items && nextRes.items.length > 0) {
              freshItems = noveltiesService.mergeEpisodeFeed(freshItems, nextRes.items);
              } else {
                break;
              }
            }
            if (freshItems.length > 0) {
              await resolveEpisodeRowsSequentially(
                freshItems.slice(0, priorityRowsCount),
                rowCols,
                isCancelled,
                backgroundController?.signal
              );
              if (isCancelled()) return;
              noveltiesService.setCachedNovelties('episodes', freshItems);
              poolRef.current = freshItems;
              pageRef.current = freshPage;
              hasMoreRef.current = freshHasMore;
              const nextSlice = alignToFullRows(freshItems, Math.max(screenOneCount, itemsRef.current.length));
              itemsRef.current = nextSlice;
              setItems(nextSlice);
              setPoolVersion((v) => v + 1);
            }
          } catch {}
        }, 250);
      }

      // Give Screen 1 posters 100% network priority first before starting deeper row preloads or detail fetches
      const firstUrls = initialSlice.slice(0, visiblePageCount).map((it) => getItemPosterUrl(it)).filter(Boolean);
      Promise.race([
        Promise.all(firstUrls.map((u) => preloadPosterImage(u, 2600, 'high'))),
        new Promise<void>((r) => setTimeout(r, 2600))
      ]).then(() => {
        if (loadSeqRef.current !== seq || filterRef.current !== targetFilter) return;
        screen1ReadyRef.current = true;
        setScreen1Ready(true);
        notifyNoveltiesScreenReady();
        requestAnimationFrame(() => {
          if (loadSeqRef.current !== seq || filterRef.current !== targetFilter) return;
          if (poolRef.current.length < itemsRef.current.length + (twoRowMode ? 72 : 15) && hasMoreRef.current) {
            fetchNextPageIntoPool().catch(() => {});
          }
        });
      });
      return;
    }

    if (!forceRefresh) {
      poolRef.current = [];
      itemsRef.current = [];
      setItems([]);
      const scrollArea = getScrollArea();
      if (scrollArea && scrollArea.scrollTop !== 0) {
        scrollArea.scrollTop = 0;
      }
    }
    isLoadingFilterRef.current = true;
    setLoading(true);
    let initialPool: NoveltyItem[] = [];

    try {
      const res1 = await noveltiesService.fetchNovelties(targetFilter, 1);
      if (loadSeqRef.current !== seq) return;
      initialPool = res1.items || [];
      // Start known poster downloads while subsequent feed pages are being fetched.
      initialPool.slice(0, visiblePageCount).forEach((item) => {
        const url = getItemPosterUrl(item);
        if (url) preloadPosterImage(url, 12000, 'high').catch(() => {});
      });
      hasMoreRef.current = res1.hasMore;
      pageRef.current = 1;

      const minFetchPool = isTwoRowRef.current ? 36 : 25;
      const maxInitialPages = targetFilter === '4k' ? 6 : 3;
      while (hasMoreRef.current && initialPool.length < minFetchPool && pageRef.current < maxInitialPages) {
        try {
          const nextP = pageRef.current + 1;
          const resNext = await noveltiesService.fetchNovelties(targetFilter, nextP);
          if (loadSeqRef.current !== seq) return;
          pageRef.current = nextP;
          hasMoreRef.current = resNext.hasMore;
          if (resNext.items && resNext.items.length > 0) {
            const existingIds = new Set(initialPool.map((i) => `${i.mediaType}:${i.id}`));
            initialPool = targetFilter === 'episodes'
              ? noveltiesService.mergeEpisodeFeed(initialPool, resNext.items)
              : [...initialPool, ...resNext.items.filter((i) => !existingIds.has(`${i.mediaType}:${i.id}`))];
          }
          if (!resNext.hasMore) {
            break;
          }
        } catch {
          break;
        }
      }

      if (loadSeqRef.current !== seq) return;
      if (targetFilter === 'episodes' && initialPool.length > 0) {
        await resolveEpisodeRowsSequentially(
          initialPool.slice(0, visiblePageCount),
          rowCols,
          () => loadSeqRef.current !== seq || filterRef.current !== 'episodes'
        );
        if (loadSeqRef.current !== seq) return;
      } else if (initialPool.length > 0) {
        const firstPage = initialPool.slice(0, visiblePageCount);
        if (isBypassActive) {
          await resolveSingleRowPosters(firstPage, () => loadSeqRef.current !== seq);
        }
        if (loadSeqRef.current !== seq) return;
        const urls = firstPage.map((it) => getItemPosterUrl(it)).filter(Boolean);
        await Promise.race([
          Promise.all(urls.map((u) => preloadPosterImage(u, 2600, 'high'))),
          new Promise<void>((res) => setTimeout(res, 2600))
        ]);
        if (loadSeqRef.current !== seq) return;
      }
      if (initialPool.length > 0) {
        noveltiesService.setCachedNovelties(targetFilter, initialPool);
        if (targetFilter === 'all') {
          hasSessionAutoRefreshedAll = true;
          noveltiesService.setLastUpdatedTime();
        }
      }
    } catch (err) {
      console.error('Error fetching initial novelties:', err);
    }

    if (loadSeqRef.current !== seq) return;
    isLoadingFilterRef.current = false;
    poolRef.current = initialPool;
    setLoading(false);

    if (initialPool.length === 0) {
      setItems([]);
      itemsRef.current = [];
      screen1ReadyRef.current = true;
      setScreen1Ready(true);
      notifyNoveltiesScreenReady();
      return;
    }

    const initialSlice = alignToFullRows(initialPool, screenOneCount);
    tabSessionPoolCache.set(`${activeCatalog}:${targetFilter}`, {
      pool: initialPool,
      page: pageRef.current,
      hasMore: hasMoreRef.current
    });
    setItems(initialSlice);
    itemsRef.current = initialSlice;

    const firstUrls = initialSlice.slice(0, visiblePageCount).map((it) => getItemPosterUrl(it)).filter(Boolean);
    Promise.race([
      Promise.all(firstUrls.map((u) => preloadPosterImage(u, 2600, 'high'))),
      new Promise<void>((r) => setTimeout(r, 2600))
    ]).then(() => {
      if (loadSeqRef.current !== seq || filterRef.current !== targetFilter) return;
      screen1ReadyRef.current = true;
      setScreen1Ready(true);
      notifyNoveltiesScreenReady();
      requestAnimationFrame(() => {
        if (loadSeqRef.current !== seq || filterRef.current !== targetFilter) return;
        if (isTwoRowRef.current && poolRef.current.length > 18 && itemsRef.current.length <= 18) {
          const next36 = poolRef.current.slice(0, 36);
          itemsRef.current = next36;
          setItems(next36);
        }
      });
    });
  }, [getItemPosterUrl, fetchNextPageIntoPool, resolveEpisodeRowsSequentially, resolveSingleRowPosters, isBypassActive]);

  // When noveltiesLayout changes (1x5 <-> 2x9), ensure enough rows are rendered and reset scroll to top
  useEffect(() => {
    const targetCount = isTwoRow ? 36 : 15;
    if (poolRef.current.length > 0) {
      if (isTwoRow && itemsRef.current.length < targetCount) {
        const expanded = poolRef.current.slice(0, targetCount);
        itemsRef.current = expanded;
        setItems(expanded);
        if (poolRef.current.length < expanded.length + 18 && hasMoreRef.current) {
          fetchNextPageIntoPool().catch(() => {});
        }
      } else if (!isTwoRow && itemsRef.current.length > 15) {
        const compact = poolRef.current.slice(0, 15);
        itemsRef.current = compact;
        setItems(compact);
      }
    }
    const scrollArea = document.querySelector<HTMLElement>('.tv-results-area');
    if (scrollArea) {
      scrollArea.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [isTwoRow, fetchNextPageIntoPool]);

  // When bypass mode or catalog source changes, reset cache and reload
  useEffect(() => {
    const bypassChanged = prevBypassRef.current !== isBypassEnabled;
    const sourceChanged = prevSourceRef.current !== activeCatalog;
    if (bypassChanged || sourceChanged) {
      prevBypassRef.current = isBypassEnabled;
      prevSourceRef.current = activeCatalog;
      lastNoveltiesSessionSnapshot = null;
      hasSessionAutoRefreshedAll = false;
      mountSnapshotRef.current = null;
      lastFocusedIdRef.current = null;
      lastFocusedDomIdRef.current = null;
      const scrollArea = getScrollArea();
      if (scrollArea) {
        scrollArea.scrollTop = 0;
        scrollArea.scrollLeft = 0;
      }
      posterService.clearRussianPosterCache();
      noveltiesService.clearFilterCache();
      try {
        localStorage.removeItem(STORAGE_KEY_RU_DIRECT);
      } catch {}
      setRuPosters({});
      setFailedRu({});
      inFlightRef.current.clear();
      setRefreshKey((k) => k + 1);
      loadFilterNovelties(filterRef.current, true);
    }
  }, [isBypassEnabled, activeCatalog, loadFilterNovelties, getScrollArea]);

  // Tab switching: load novelties for selected filter
  useEffect(() => {
    loadFilterNovelties(filter);
  }, [filter, loadFilterNovelties]);

  // Warm the visible page first, then the next page, then nearby pages while idle.
  useEffect(() => {
    if (!isVisible || items.length === 0 || !screen1Ready) return;

    if (poolRef.current.length < items.length + lookaheadAhead && hasMoreRef.current) {
      fetchNextPageIntoPool(items.length + lookaheadAhead).catch(() => {});
    }

    let active = true;
    const signal = backgroundEpisodesControllerRef.current?.signal;
    const cancelled = () => !active || Boolean(signal?.aborted);
    const colsSafe = Math.max(1, colsRef.current);
    const pageRows = isTwoRowRef.current ? 2 : 1;
    const pageSize = colsSafe * pageRows;
    const start = Math.max(0, posterWindowRowRef.current * colsSafe);
    const pool = poolRef.current;

    const warmPage = async (from: number, priority: 'high' | 'auto' | 'low') => {
      const page = pool.slice(from, from + pageSize);
      const loads: Promise<void>[] = [];
      for (let i = 0; i < page.length && !cancelled(); i += colsSafe) {
        const row = page.slice(i, i + colsSafe);
        if (isBypassActive || filterRef.current === 'episodes') {
          await resolveSingleRowPosters(row, cancelled, signal);
        }
        if (cancelled()) return;
        for (const item of row) {
          const url = getItemPosterUrl(item);
          if (url && !isPosterPreloaded(url)) loads.push(preloadPosterImage(url, 2200, priority));
        }
      }
      await Promise.race([
        Promise.all(loads),
        new Promise<void>((resolve) => setTimeout(resolve, 1200))
      ]);
    };

    const run = async () => {
      await warmPage(start, 'high');
      if (cancelled()) return;
      await warmPage(start + pageSize, 'auto');
      if (cancelled()) return;
      // Keep a reserve behind and ahead of the focus without competing with navigation.
      await new Promise<void>((resolve) => setTimeout(resolve, 600));
      const reservePages = Math.ceil(lookaheadAhead / pageSize);
      for (let distance = 1; distance <= reservePages && !cancelled(); distance++) {
        while (!cancelled() && shouldPausePrefetch()) {
          await new Promise<void>((resolve) => setTimeout(resolve, 180));
        }
        if (cancelled()) return;
        const behind = start - distance * pageSize;
        const ahead = start + (distance + 1) * pageSize;
        if (behind >= 0) await warmPage(behind, 'low');
        if (!cancelled() && ahead < pool.length) await warmPage(ahead, 'low');
      }
    };
    const timer = setTimeout(() => { run().catch(() => {}); }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isVisible, items.length, screen1Ready, posterWindowRow, isBypassActive, poolVersion, lookaheadAhead, fetchNextPageIntoPool, resolveSingleRowPosters, getItemPosterUrl, shouldPausePrefetch]);

  const resolvedEpisodeDubsRef = useRef<WeakSet<NoveltyItem>>(new WeakSet());

  // Resolve dubbing for the focused page and its successor before older cards.
  useEffect(() => {
    if (!isVisible || filter !== 'episodes' || items.length === 0) return;
    let active = true;
    const colsSafe = Math.max(1, colsRef.current);
    const pageSize = colsSafe * (isTwoRowRef.current ? 2 : 1);
    const start = Math.max(0, posterWindowRow * colsSafe);
    const pending = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.sourceType === 'filmix-episodes' &&
        !item.dubsResolved && !resolvedEpisodeDubsRef.current.has(item));
    const current = pending.filter(({ index }) => index >= start && index < start + pageSize);
    const next = pending.filter(({ index }) => index >= start + pageSize && index < start + pageSize * 2);
    const rest = pending
      .filter(({ index }) => index < start || index >= start + pageSize * 2)
      .sort((a, b) => Math.abs(a.index - start) - Math.abs(b.index - start));

    const load = async (group: typeof pending, idle: boolean) => {
      for (let i = 0; i < group.length && active; i += 4) {
        while (active && idle && shouldPausePrefetch()) {
          await new Promise<void>((resolve) => setTimeout(resolve, 180));
        }
        if (!active) return;
        await Promise.all(group.slice(i, i + 4).map(async ({ item }) => {
          try {
            await noveltiesService.resolveFilmixItemDubs(item);
          } catch {}
          resolvedEpisodeDubsRef.current.add(item);
        }));
        if (active && filterRef.current === 'episodes') {
          noveltiesService.setCachedNovelties('episodes', poolRef.current);
        }
      }
    };
    const run = async () => {
      await load(current, false);
      await load(next, false);
      await new Promise<void>((resolve) => setTimeout(resolve, 600));
      await load(rest, true);
    };
    const timer = setTimeout(() => { run().catch(() => {}); }, 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [isVisible, filter, items, posterWindowRow, shouldPausePrefetch]);

  useEffect(() => {
    if (!isVisible || !screen1Ready || items.length === 0) return;
    const pageSize = Math.max(1, colsRef.current) * (isTwoRowRef.current ? 2 : 1);
    const start = Math.max(0, posterWindowRow * colsRef.current);
    const timer = setTimeout(() => {
      if (shouldPausePrefetch()) return;
      const nearby = poolRef.current.slice(start, start + pageSize * 2);
      noveltiesService.prefetchDetails(nearby, shouldPausePrefetch).catch(() => {});
    }, 700);
    return () => clearTimeout(timer);
  }, [isVisible, screen1Ready, items.length, posterWindowRow, shouldPausePrefetch]);

  // Silently pre-warm 'movie' and 'tv' tabs (never '4k') after Screen 1 settles so tab switching is instant
  useEffect(() => {
    if (!isVisible || !screen1Ready) return;
    const timer = setTimeout(() => {
      if (!isComponentMountedRef.current) return;
      const signal = backgroundEpisodesControllerRef.current?.signal;
      if (signal?.aborted || shouldPausePrefetch()) return;
      const targets: Array<'movie' | 'tv'> = ['movie', 'tv'];
      targets.forEach((tab) => {
        if (filterRef.current === tab) return;
        const preloadTabPosters = (list: NoveltyItem[]) => {
          const count = isTwoRowRef.current ? 18 : 10;
          for (const it of list.slice(0, count)) {
            const url = getItemPosterUrl(it);
            if (url) preloadPosterImage(url, 3000, 'low').catch(() => {});
          }
        };
        if (noveltiesService.hasCachedNovelties(tab)) {
          preloadTabPosters(noveltiesService.getCachedNovelties(tab));
        } else if (activeCatalog === 'torrentkino') {
          noveltiesService.fetchNovelties(tab, 1, signal).then((res) => {
            if (!isComponentMountedRef.current || signal?.aborted || !res.items || res.items.length === 0) return;
            preloadTabPosters(res.items);
          }).catch(() => {});
        }
      });
    }, 900);
    return () => clearTimeout(timer);
  }, [isVisible, screen1Ready, activeCatalog, getItemPosterUrl, shouldPausePrefetch]);

  // Pre-warm "Новые серии" while the novelties screen is visible.
  useEffect(() => {
    if (!isVisible || !screen1Ready || filter === 'episodes') return;
    const controller = backgroundEpisodesControllerRef.current;
    if (!controller) return;
    let cancelled = false;
    const isCancelled = () =>
      cancelled || controller.signal.aborted || !isComponentMountedRef.current || filterRef.current === 'episodes';
    const needsInitial = !noveltiesService.hasCachedEpisodes();
    const needsScheduled = noveltiesService.shouldAutoUpdateEpisodes();
    const minNeeded = isTwoRowRef.current ? 27 : 10;
    const existingCached = noveltiesService.hasCachedEpisodes() ? noveltiesService.getCachedNovelties('episodes') : [];
    const needsMoreItems = existingCached.length < minNeeded;
    const priorityCount = isTwoRowRef.current ? 18 : 10;
    const needsPosterResolve = existingCached.slice(0, priorityCount).some(
      (it) =>
        it &&
        it.title &&
        (!it.posterPath || /filmix\./i.test(it.posterPath) || it.posterPath.includes('tmdb.org')) &&
        !ruPostersRef.current[it.title] &&
        !failedRuRef.current[it.title]
    );
    const needsPosterPreload = existingCached
      .slice(0, priorityCount)
      .some((it) => {
        const u = it ? getItemPosterUrl(it) : '';
        return Boolean(u && !isPosterPreloaded(u));
      });
    if (!needsInitial && !needsScheduled && !needsMoreItems && !needsPosterResolve && !needsPosterPreload) return;

    const timer = setTimeout(async () => {
      if (isCancelled()) return;
      try {
        let pool: NoveltyItem[] = [];
        let pageNum = 1;
        let hasMore = true;

        if (noveltiesService.shouldAutoUpdateEpisodes() || !noveltiesService.hasCachedEpisodes() || needsMoreItems) {
          if (noveltiesService.shouldAutoUpdateEpisodes()) {
            noveltiesService.clearFilterCache('episodes');
          }
          const res1 = await noveltiesService.fetchNovelties('episodes', 1, controller.signal);
          if (isCancelled()) return;
          pool = res1.items || [];
          hasMore = res1.hasMore;
          const targetCount = isTwoRowRef.current ? 36 : 15;
          while (hasMore && pool.length < targetCount && pageNum < 3) {
            const nextRes = await noveltiesService.fetchNovelties('episodes', pageNum + 1, controller.signal);
            if (isCancelled()) return;
            pageNum += 1;
            hasMore = nextRes.hasMore;
            if (nextRes.items && nextRes.items.length > 0) {
              pool = noveltiesService.mergeEpisodeFeed(pool, nextRes.items);
            } else {
              break;
            }
          }
        } else {
          pool = noveltiesService.getCachedNovelties('episodes');
        }

        if (isCancelled() || pool.length === 0) return;

        const rowCols = Math.max(1, colsRef.current);
        const pCount = isTwoRowRef.current ? 18 : 10;
        const firstTwoRows = pool.slice(0, pCount);
        await resolveEpisodeRowsSequentially(
          firstTwoRows,
          rowCols,
          isCancelled,
          controller.signal,
          'low'
        );
        if (isCancelled()) return;

        noveltiesService.setCachedNovelties('episodes', pool);
        tabSessionPoolCache.set(`${activeCatalog}:episodes`, {
          pool,
          page: pageNum,
          hasMore
        });

        for (const it of firstTwoRows) {
          const url = getItemPosterUrl(it);
          if (url) preloadPosterImage(url, 3000, 'low').catch(() => {});
        }
      } catch {}
    }, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isVisible, screen1Ready, filter, activeCatalog, resolveEpisodeRowsSequentially, getItemPosterUrl]);

  // Auto-update novelties silently in the background once every 24h after Screen 1 settles
  useEffect(() => {
    if (!screen1Ready || hasSessionAutoRefreshedAll) return;
    if (!noveltiesService.shouldAutoUpdate()) {
      hasSessionAutoRefreshedAll = true;
      return;
    }

    const timer = setTimeout(async () => {
      if (hasSessionAutoRefreshedAll || !isComponentMountedRef.current) return;
      if (!noveltiesService.shouldAutoUpdate()) {
        hasSessionAutoRefreshedAll = true;
        return;
      }
      hasSessionAutoRefreshedAll = true;
      try {
        const previousCached = noveltiesService.getCachedNovelties('all');
        noveltiesService.clearFilterCache('all');
        const res1 = await noveltiesService.fetchNovelties('all', 1);
        if (!isComponentMountedRef.current || !res1.items || res1.items.length === 0) return;

        let freshPool = res1.items;
        let freshPage = 1;
        let freshHasMore = res1.hasMore;
        const minFetchPool = isTwoRowRef.current ? 36 : 25;
        while (freshHasMore && freshPool.length < minFetchPool && freshPage < 3) {
          try {
            const nextP = freshPage + 1;
            const resNext = await noveltiesService.fetchNovelties('all', nextP);
            freshPage = nextP;
            freshHasMore = resNext.hasMore;
            if (resNext.items && resNext.items.length > 0) {
              const seen = new Set(freshPool.map((i) => `${i.mediaType}:${i.id}`));
              const unique = resNext.items.filter((i) => !seen.has(`${i.mediaType}:${i.id}`));
              freshPool = [...freshPool, ...unique];
            }
            if (!resNext.hasMore) break;
          } catch {
            break;
          }
        }

        if (!isComponentMountedRef.current || freshPool.length === 0) return;
        noveltiesService.setCachedNovelties('all', freshPool);
        // 'all' already seeded 'movie' and 'tv' for TMDB/Film.ru; for TorrentKino, refresh them too.
        // Keep 'episodes' untouched (own 6h schedule) and clear '4k' so it loads fresh only when opened.
        noveltiesService.clearFilterCache('4k');
        noveltiesService.clearPersistedFilterCache('4k');
        tabSessionPoolCache.delete(`${activeCatalog}:4k`);
        if (activeCatalog === 'torrentkino') {
          for (const tab of ['movie', 'tv'] as const) {
            if (filterRef.current !== tab) {
              noveltiesService.clearFilterCache(tab);
              noveltiesService.clearPersistedFilterCache(tab);
              tabSessionPoolCache.delete(`${activeCatalog}:${tab}`);
              noveltiesService.fetchNovelties(tab, 1).catch(() => {});
            }
          }
        }
        noveltiesService.setLastUpdatedTime();

        const oldTop = previousCached.slice(0, 15).map((i) => `${i.mediaType}:${i.id}`).join(',');
        const newTop = freshPool.slice(0, 15).map((i) => `${i.mediaType}:${i.id}`).join(',');
        if (oldTop === newTop) return;

        if (filterRef.current === 'all' && !isLoadingFilterRef.current) {
          const scrollArea = getScrollArea();
          const atTop = !scrollArea || scrollArea.scrollTop < 40;
          if (atTop) {
            const sliceCount = isTwoRowRef.current ? Math.max(itemsRef.current.length, 18) : Math.max(itemsRef.current.length, 15);
            const nextSlice = freshPool.slice(0, sliceCount);
            poolRef.current = freshPool;
            pageRef.current = freshPage;
            hasMoreRef.current = freshHasMore;
            itemsRef.current = nextSlice;
            setItems(nextSlice);
            setPoolVersion((v) => v + 1);
          }
        }
      } catch {
        // Silent background refresh failure keeps cached novelties intact
      }
    }, 1800);

    return () => clearTimeout(timer);
  }, [screen1Ready, getScrollArea]);

  // Manual refresh on button press
  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      if (filter === 'episodes') {
        tabSessionPoolCache.delete(`${activeCatalog}:episodes`);
        await loadFilterNovelties('episodes', true);
      } else if (filter === '4k') {
        tabSessionPoolCache.delete(`${activeCatalog}:4k`);
        await loadFilterNovelties('4k', true);
      } else {
        // 'all', 'movie', or 'tv': refresh all three core sections together
        const coreTabs: Array<'all' | 'movie' | 'tv'> = ['all', 'movie', 'tv'];
        for (const t of coreTabs) {
          tabSessionPoolCache.delete(`${activeCatalog}:${t}`);
          if (t !== filter) {
            noveltiesService.clearFilterCache(t);
            noveltiesService.clearPersistedFilterCache(t);
          }
        }
        await loadFilterNovelties(filter, true);
        if (filter !== 'all') {
          // Fetching 'all' also seeds fresh 'movie' & 'tv' for TMDB/Film.ru
          noveltiesService.fetchNovelties('all', 1).catch(() => {});
        }
        if (activeCatalog === 'torrentkino') {
          for (const t of coreTabs) {
            if (t !== filter && t !== 'all') {
              noveltiesService.fetchNovelties(t, 1).catch(() => {});
            }
          }
        }
        noveltiesService.setLastUpdatedTime();
      }
      onToast?.('Новинки фильмов и сериалов успешно загружены');
      setTimeout(() => {
        const firstCard = document.querySelector<HTMLElement>('.tv-novelty-card');
        if (firstCard) {
          firstCard.focus({ preventScroll: true });
          const scrollArea = document.querySelector('.tv-results-area');
          if (scrollArea) scrollArea.scrollTo({ top: 0, behavior: 'auto' });
        }
      }, 100);
    } catch {
      onToast?.('Не удалось обновить раздел с новинками');
      refreshBtnRef.current?.focus({ preventScroll: true });
    } finally {
      setRefreshing(false);
    }
  };

  const handleFilterChange = (newFilter: NoveltiesFilter) => {
    if (filter === newFilter) return;
    posterWindowRowRef.current = 0;
    setPosterWindowRow(0);
    const minNeeded = isTwoRowRef.current ? 27 : 10;
    const sessionReady = tabSessionPoolCache.get(`${activeCatalog}:${newFilter}`);
    const persistedReady = noveltiesService.hasCachedNovelties(newFilter)
      ? noveltiesService.getCachedNovelties(newFilter)
      : [];
    const hasEnoughCached =
      (sessionReady && sessionReady.pool.length >= minNeeded) ||
      persistedReady.length >= minNeeded;
    if (!hasEnoughCached) {
      itemsRef.current = [];
      setItems([]);
      setLoading(true);
      const scrollArea = getScrollArea();
      if (scrollArea && scrollArea.scrollTop !== 0) {
        scrollArea.scrollTop = 0;
      }
    }
    setFilter(newFilter);
  };

  const handleTabKeyDown = (e: React.KeyboardEvent) => {
    const scrollBehavior: ScrollBehavior = 'auto';

    if (e.key === 'ArrowRight' || e.keyCode === 39 || e.key === 'ArrowLeft' || e.keyCode === 37) {
      const container = containerRef.current;
      const tabs = container ? Array.from(container.querySelectorAll<HTMLElement>('.tv-novelties-tab')) : [];
      const currentIdx = tabs.indexOf(e.currentTarget as HTMLElement);
      if (currentIdx !== -1 && tabs.length > 0) {
        const isRight = e.key === 'ArrowRight' || e.keyCode === 39;
        const nextIdx = isRight ? currentIdx + 1 : currentIdx - 1;
        if (nextIdx >= 0 && nextIdx < tabs.length) {
          e.preventDefault();
          e.stopPropagation();
          tabs[nextIdx].focus({ preventScroll: true });
          const scrollArea = getScrollArea();
          if (scrollArea && scrollArea.scrollLeft !== 0) scrollArea.scrollLeft = 0;
        } else {
          e.preventDefault();
          e.stopPropagation();
        }
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.keyCode === 40) {
      if (items.length > 0) {
        e.preventDefault();
        const firstCard = document.getElementById(`novelty-item-${items[0].mediaType}-${items[0].id}`);
        if (firstCard) {
          firstCard.focus({ preventScroll: true });
        }
        const scrollArea = document.querySelector('.tv-results-area');
        if (scrollArea && scrollArea.scrollTop !== 0) {
          scrollArea.scrollTo({ top: 0, behavior: scrollBehavior });
        }
      }
    } else if (e.key === 'ArrowUp' || e.keyCode === 38) {
      e.preventDefault();
      const sectionSwitcher = document.querySelector<HTMLElement>(
        '.tv-section-tab-btn.active, .tv-section-tab-btn'
      );
      if (sectionSwitcher) {
        sectionSwitcher.focus({ preventScroll: true });
      } else {
        const historyChip = document.querySelector<HTMLElement>('.tv-history-chip');
        if (historyChip) {
          historyChip.focus({ preventScroll: true });
        } else {
          const topTarget = document.querySelector<HTMLElement>('.tv-search-input, .tv-voice-btn');
          topTarget?.focus({ preventScroll: true });
        }
      }
    }
  };

  const handleCardKeyDown = useCallback((e: KeyboardEvent, index: number) => {
    const key = e.key;
    const code = e.keyCode;
    const isDown = key === 'ArrowDown' || key === 'Down' || code === 40 || code === 20;
    const isUp = key === 'ArrowUp' || key === 'Up' || code === 38 || code === 19;
    const isRight = key === 'ArrowRight' || key === 'Right' || code === 39 || code === 22;
    const isLeft = key === 'ArrowLeft' || key === 'Left' || code === 37 || code === 21;
    const isNavKey = isDown || isUp || isRight || isLeft;
    if (!isNavKey) return;

    const now = Date.now();
    lastKeyActivityRef.current = now;

    // Prevent skipping cards: allow at most 1 focus step per rendered animation frame
    const minStepMs = e.repeat ? 95 : 45;
    if (navFramePendingRef.current || now - lastMoveStepTimeRef.current < minStepMs) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    lastMoveStepTimeRef.current = now;
    navFramePendingRef.current = true;
    requestAnimationFrame(() => {
      navFramePendingRef.current = false;
    });
    setTimeout(() => {
      navFramePendingRef.current = false;
    }, 100);

    const scrollBehavior: ScrollBehavior = 'auto';
    const currentItems = itemsRef.current;
    const c = colsRef.current;
    const twoRow = isTwoRowRef.current;
    const row = Math.floor(index / c);

    // Row Navigation Down (5 cards/row in 1x5, 9 cards/row with 2-row section paging in 2x9)
    if (isDown) {
      e.preventDefault();
      e.stopPropagation();
      const nextIndex = index + c;
      const bufferThreshold = twoRow ? c * 6 : 10;
      if (nextIndex < currentItems.length) {
        const target = currentItems[nextIndex];
        const nextCard = document.getElementById(`novelty-item-${target.mediaType}-${target.id}`);
        if (nextCard) {
          if (twoRow) {
            if (row % 2 === 1) {
              alignCardToRow(nextCard);
            }
          } else {
            alignCardToRow(nextCard);
          }
          nextCard.focus({ preventScroll: true });
        }
        // Keep buffer rows ahead in DOM and reveal during idle gaps so active D-Pad scroll never hitches
        if (nextIndex >= currentItems.length - bufferThreshold) {
          scheduleIdleReveal();
        }
      } else if (poolRef.current.length >= currentItems.length + c || (!hasMoreRef.current && poolRef.current.length > currentItems.length)) {
        // Items already available in memory pool (at least 1 full row if more pages exist): reveal immediately
        const step = twoRow ? c * 2 : c * 2;
        let nextBatch = poolRef.current.slice(currentItems.length, currentItems.length + step);
        if (hasMoreRef.current && nextBatch.length > c) {
          const fullRowsLen = Math.floor(nextBatch.length / c) * c;
          if (fullRowsLen >= c) nextBatch = nextBatch.slice(0, fullRowsLen);
        }
        nextBatch.map((it) => getItemPosterUrl(it)).filter(Boolean).forEach((u) => preloadPosterImage(u));
        const nextList = [...currentItems, ...nextBatch];
        itemsRef.current = nextList;
        setItems(nextList);
        if (poolRef.current.length < nextList.length + bufferThreshold && hasMoreRef.current) {
          fetchNextPageIntoPool(nextList.length + bufferThreshold).catch(() => {});
        }
        const focusRevealed = (retriesLeft: number) => {
          if (nextIndex < itemsRef.current.length) {
            const target = itemsRef.current[nextIndex];
            const targetCard = document.getElementById(`novelty-item-${target.mediaType}-${target.id}`);
            if (targetCard) {
              if (!twoRow || row % 2 === 1) {
                alignCardToRow(targetCard);
              }
              targetCard.focus({ preventScroll: true });
              return;
            }
          }
          if (retriesLeft > 0) {
            requestAnimationFrame(() => focusRevealed(retriesLeft - 1));
          }
        };
        requestAnimationFrame(() => focusRevealed(2));
      } else if (hasMoreRef.current) {
        // User reached end of cached pool and needs next network page
        pendingDownRef.current = nextIndex;
        revealNextRowRef.current();
      }
    }

    // Row Navigation Up
    if (isUp) {
      pendingDownRef.current = null;
      const prevIndex = index - c;
      if (prevIndex >= 0) {
        e.preventDefault();
        e.stopPropagation();
        const prevItem = currentItems[prevIndex];
        const prevCard = document.getElementById(`novelty-item-${prevItem.mediaType}-${prevItem.id}`);
        if (prevCard) {
          prevCard.focus({ preventScroll: true });
          if (twoRow) {
            if (row === 1) {
              // Moving from Row 1 to Row 0 of first section: scroll to exact top
              const scrollArea = getScrollArea();
              if (scrollArea) {
                scrollArea.scrollTo({ top: 0, behavior: scrollBehavior });
              }
            } else if (row % 2 === 0 && row >= 2) {
              // Moving from top row of Section K to bottom row of Section K-1: reveal entire Section K-1
              const sectionTopIdx = (row - 2) * c;
              if (sectionTopIdx === 0) {
                const scrollArea = getScrollArea();
                if (scrollArea) {
                  scrollArea.scrollTo({ top: 0, behavior: scrollBehavior });
                }
              } else {
                const topItem = currentItems[sectionTopIdx];
                const sectionTopCard = document.getElementById(`novelty-item-${topItem.mediaType}-${topItem.id}`);
                if (sectionTopCard) {
                  alignCardToRow(sectionTopCard);
                }
              }
            }
            // If row % 2 === 1 && row >= 3: moving from Row 2 to Row 1 of SAME section -> no scroll needed
          } else {
            if (prevIndex < c) {
              // Moving back up to Row 0: ensure scroll is exactly at top 0
              const scrollArea = getScrollArea();
              if (scrollArea) {
                scrollArea.scrollTo({ top: 0, behavior: scrollBehavior });
              }
            } else {
              alignCardToRow(prevCard);
            }
          }
        }
      } else {
        // Top row: jump up directly to the 'Обновить' button in 1 click
        e.preventDefault();
        e.stopPropagation();
        const refreshBtn = document.querySelector<HTMLElement>('.tv-novelties-refresh-btn');
        if (refreshBtn) {
          refreshBtn.focus({ preventScroll: true });
        } else {
          const activeTab =
            document.querySelector<HTMLElement>('.tv-novelties-tab.is-active') ||
            document.querySelector<HTMLElement>('.tv-novelties-tab');
          if (activeTab) {
            activeTab.focus({ preventScroll: true });
          }
        }
        const scrollArea = getScrollArea();
        if (scrollArea && scrollArea.scrollTop !== 0) {
          scrollArea.scrollTo({ top: 0, behavior: scrollBehavior });
        }
      }
    }

    // Left / Right navigation within the row
    if (isRight) {
      e.preventDefault();
      e.stopPropagation();
      const nextIndex = index + 1;
      if (Math.floor(nextIndex / c) === row && nextIndex < currentItems.length) {
        const nextItem = currentItems[nextIndex];
        const nextCard = document.getElementById(`novelty-item-${nextItem.mediaType}-${nextItem.id}`);
        if (nextCard) {
          nextCard.focus({ preventScroll: true });
          const scrollArea = getScrollArea();
          if (scrollArea && scrollArea.scrollLeft !== 0) scrollArea.scrollLeft = 0;
        }
      }
    } else if (isLeft) {
      e.preventDefault();
      e.stopPropagation();
      const prevIndex = index - 1;
      if (Math.floor(prevIndex / c) === row && prevIndex >= 0) {
        const prevItem = currentItems[prevIndex];
        const prevCard = document.getElementById(`novelty-item-${prevItem.mediaType}-${prevItem.id}`);
        if (prevCard) {
          prevCard.focus({ preventScroll: true });
          const scrollArea = getScrollArea();
          if (scrollArea && scrollArea.scrollLeft !== 0) scrollArea.scrollLeft = 0;
        }
      }
    }
  }, [alignCardToRow, fetchNextPageIntoPool, getItemPosterUrl, getScrollArea, scheduleIdleReveal]);

  const arrowHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const arrowHoldKeyRef = useRef<'ArrowRight' | 'ArrowLeft' | null>(null);
  const arrowHoldTriggeredRef = useRef<boolean>(false);

  const clearArrowHold = useCallback(() => {
    if (arrowHoldTimerRef.current) {
      clearTimeout(arrowHoldTimerRef.current);
      arrowHoldTimerRef.current = null;
    }
    arrowHoldKeyRef.current = null;
  }, []);

  const startArrowHold = useCallback(
    (dir: 'ArrowRight' | 'ArrowLeft') => {
      if (document.documentElement.getAttribute('data-device') !== 'tv') return;
      if (arrowHoldTriggeredRef.current) return;
      if (arrowHoldKeyRef.current === dir && arrowHoldTimerRef.current) return;
      clearArrowHold();
      arrowHoldKeyRef.current = dir;
      arrowHoldTimerRef.current = setTimeout(() => {
        arrowHoldTimerRef.current = null;
        arrowHoldKeyRef.current = null;
        arrowHoldTriggeredRef.current = true;
        posterWindowRowRef.current = 0;
        setPosterWindowRow(0);
        const scrollArea = getScrollArea();
        if (scrollArea && scrollArea.scrollTop !== 0) {
          scrollArea.scrollTo({ top: 0, behavior: 'auto' });
        }
        const target =
          dir === 'ArrowRight'
            ? document.querySelector<HTMLButtonElement>('.tv-settings-icon-btn')
            : document.querySelector<HTMLButtonElement>('.tv-voice-btn');
        target?.focus({ preventScroll: true });
        requestAnimationFrame(() => {
          const sa = getScrollArea();
          if (sa && sa.scrollTop !== 0) {
            sa.scrollTo({ top: 0, behavior: 'auto' });
          }
          if (target && document.activeElement !== target) {
            target.focus({ preventScroll: true });
          }
        });
      }, 450);
    },
    [clearArrowHold, getScrollArea]
  );

  // Capture-phase native listener intercepts D-Pad arrows before React bubble or WebView Spatial Navigation
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !isVisible || navigationBlocked) return;
    const onCaptureKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const activeCard = activeEl?.closest<HTMLButtonElement>('.tv-novelty-card');
      if (!activeCard || !container.contains(activeCard)) {
        clearArrowHold();
        return;
      }
      const rawIdx = activeCard.getAttribute('data-novelty-index');
      if (rawIdx === null) return;
      const idx = parseInt(rawIdx, 10);
      if (Number.isNaN(idx)) return;

      const key = e.key;
      const code = e.keyCode;
      const isRight = key === 'ArrowRight' || key === 'Right' || code === 39 || code === 22;
      const isLeft = key === 'ArrowLeft' || key === 'Left' || code === 37 || code === 21;
      const isUp = key === 'ArrowUp' || key === 'Up' || code === 38 || code === 19;
      const isDown = key === 'ArrowDown' || key === 'Down' || code === 40 || code === 20;
      const c = colsRef.current;
      const isLeftmost = idx % c === 0;
      const isRightmost = idx % c === c - 1 || idx === itemsRef.current.length - 1;

      if (isRight) {
        if (isRightmost) {
          startArrowHold('ArrowRight');
        } else {
          clearArrowHold();
        }
      } else if (isLeft) {
        if (isLeftmost) {
          startArrowHold('ArrowLeft');
        } else {
          clearArrowHold();
        }
      } else if (isUp || isDown) {
        clearArrowHold();
        arrowHoldTriggeredRef.current = false;
      }
      handleCardKeyDown(e, idx);
    };
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (!arrowHoldTriggeredRef.current) return;
      const key = e.key;
      const code = e.keyCode;
      if (
        key === 'ArrowRight' ||
        key === 'Right' ||
        code === 39 ||
        code === 22 ||
        key === 'ArrowLeft' ||
        key === 'Left' ||
        code === 37 ||
        code === 21
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onWindowKeyUp = (e: KeyboardEvent) => {
      const key = e.key;
      const code = e.keyCode;
      if (
        key === 'ArrowRight' ||
        key === 'Right' ||
        code === 39 ||
        code === 22 ||
        key === 'ArrowLeft' ||
        key === 'Left' ||
        code === 37 ||
        code === 21
      ) {
        clearArrowHold();
        arrowHoldTriggeredRef.current = false;
      }
    };
    container.addEventListener('keydown', onCaptureKeyDown, { capture: true });
    window.addEventListener('keydown', onWindowKeyDown, { capture: true });
    window.addEventListener('keyup', onWindowKeyUp, { capture: true });
    return () => {
      clearArrowHold();
      arrowHoldTriggeredRef.current = false;
      container.removeEventListener('keydown', onCaptureKeyDown, { capture: true });
      window.removeEventListener('keydown', onWindowKeyDown, { capture: true });
      window.removeEventListener('keyup', onWindowKeyUp, { capture: true });
    };
  }, [clearArrowHold, handleCardKeyDown, isVisible, navigationBlocked, startArrowHold]);

  const handleCardSelect = useCallback((selectedItem: NoveltyItem) => {
    const domId = `novelty-item-${selectedItem.mediaType}-${selectedItem.id}`;
    lastFocusedIdRef.current = selectedItem.id;
    lastFocusedDomIdRef.current = domId;
    saveSessionSnapshot();
    onFocusItem?.(selectedItem.id, domId);
    onSelectMedia(selectedItem);
  }, [onFocusItem, onSelectMedia, saveSessionSnapshot]);

  const handleCardFocus = useCallback((e: React.FocusEvent<HTMLButtonElement>, focusedItem: NoveltyItem, itemIdx: number) => {
    const domId = `novelty-item-${focusedItem.mediaType}-${focusedItem.id}`;
    lastFocusedIdRef.current = focusedItem.id;
    lastFocusedDomIdRef.current = domId;
    onFocusItem?.(focusedItem.id, domId);

    if (!isMobileRef.current) {
      const row = Math.floor(itemIdx / colsRef.current);
      const focusedBand = isTwoRowRef.current ? Math.floor(row / 2) * 2 : row;
      if (focusedBand !== posterWindowRowRef.current) {
        posterWindowRowRef.current = focusedBand;
        requestAnimationFrame(() => {
          if (isComponentMountedRef.current && posterWindowRowRef.current === focusedBand) {
            setPosterWindowRow(focusedBand);
          }
        });
      }
    }

    // Defer details prefetch & title-clamp layout measurement so D-Pad focus/scroll never blocks on reflow or network
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    const delayMs = shouldPausePrefetch() ? 700 : 320;
    prefetchTimerRef.current = setTimeout(() => {
      if (!screen1ReadyRef.current || shouldPausePrefetch()) return;
      const list = itemsRef.current;
      noveltiesService.prefetchDetails([
        focusedItem,
        ...list.slice(itemIdx + 1, itemIdx + (isTwoRowRef.current ? 5 : 4))
      ], shouldPausePrefetch).catch(() => {});
    }, delayMs);

    if (notificationDebounceRef.current) clearTimeout(notificationDebounceRef.current);
    if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current);

    const deviceAttr = document.documentElement.getAttribute('data-device') || '';
    const inputAttr = document.documentElement.getAttribute('data-input') || '';
    if (deviceAttr.startsWith('mobile') || inputAttr === 'touch') {
      bannerSetterRef.current?.(null);
      return;
    }

    const cardEl = e.currentTarget;
    notificationDebounceRef.current = setTimeout(() => {
      const titleEl = cardEl.isConnected ? cardEl.querySelector<HTMLElement>('.tv-novelty-title') : null;
      let isClamped = false;
      if (titleEl) {
        const clampedH = titleEl.clientHeight;
        if (titleEl.scrollHeight - clampedH > 3 || titleEl.scrollWidth - titleEl.clientWidth > 2) {
          isClamped = true;
        } else {
          // Some Chromium builds clamp scrollHeight when -webkit-line-clamp is active;
          // briefly measure natural wrapped height on the single focused label.
          const prevClamp = titleEl.style.getPropertyValue('-webkit-line-clamp');
          const prevMaxH = titleEl.style.getPropertyValue('max-height');
          const prevDisplay = titleEl.style.getPropertyValue('display');
          titleEl.style.setProperty('-webkit-line-clamp', 'unset', 'important');
          titleEl.style.setProperty('max-height', 'none', 'important');
          titleEl.style.setProperty('display', 'block', 'important');
          const fullH = titleEl.scrollHeight;
          if (prevClamp) titleEl.style.setProperty('-webkit-line-clamp', prevClamp);
          else titleEl.style.removeProperty('-webkit-line-clamp');
          if (prevMaxH) titleEl.style.setProperty('max-height', prevMaxH);
          else titleEl.style.removeProperty('max-height');
          if (prevDisplay) titleEl.style.setProperty('display', prevDisplay);
          else titleEl.style.removeProperty('display');
          isClamped = fullH - clampedH > 3;
        }
      } else {
        isClamped = focusedItem.title.trim().length > (isTwoRowRef.current ? 24 : 38);
      }

      if (isClamped) {
        bannerSetterRef.current?.(decodeHtmlEntities(focusedItem.title));
        notificationTimerRef.current = setTimeout(() => {
          bannerSetterRef.current?.(null);
        }, 3000);
      } else {
        bannerSetterRef.current?.(null);
      }
    }, 250);
  }, [onFocusItem, shouldPausePrefetch]);

  const handleCardBlur = useCallback(() => {
    if (prefetchTimerRef.current) clearTimeout(prefetchTimerRef.current);
    if (notificationDebounceRef.current) clearTimeout(notificationDebounceRef.current);
    if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current);

    const deviceAttr = document.documentElement.getAttribute('data-device') || '';
    const inputAttr = document.documentElement.getAttribute('data-input') || '';
    if (deviceAttr.startsWith('mobile') || inputAttr === 'touch') {
      bannerSetterRef.current?.(null);
      return;
    }
    bannerSetterRef.current?.(null);
  }, []);

  return (
    <div className={`tv-novelties-container ${isTwoRow ? 'is-layout-2x9' : ''}`} ref={containerRef}>
      {/* Novelties Header & Category Tabs (Aligned to the left edge with first card) */}
      <div className="tv-novelties-header">
        <h2 className="tv-novelties-title">Киноновинки</h2>

        {deviceMode === 'mobile-portrait' ? (
          <div className="tv-novelties-tabs tv-mobile-novelties-controls">
            <button
              ref={refreshBtnRef}
              type="button"
              className={`tv-novelties-tab tv-novelties-refresh-btn ${refreshing ? 'is-refreshing' : ''}`}
              onClick={handleRefresh}
              tabIndex={0}
              title="Обновить раздел с новинками"
              aria-busy={refreshing}
            >
              <span className={`tv-refresh-icon ${refreshing ? 'is-spinning' : ''}`}>🔄</span>
              <span className="tv-refresh-text">{refreshing ? 'Обновление...' : 'Обновить'}</span>
            </button>
            <button
              type="button"
              className="tv-novelties-tab is-active tv-mobile-cat-trigger"
              onClick={() => setMobileCatOpen(true)}
            >
              <span>
                {filter === 'all' ? 'Все новинки' : filter === 'movie' ? 'Фильмы' : filter === 'tv' ? 'Сериалы' : filter === 'episodes' ? 'Новые серии' : '4К'}
              </span>
              <span className="tv-year-btn-arrow">▾</span>
            </button>
          </div>
        ) : (
        <div className="tv-novelties-tabs" role="tablist">
          <button
            ref={refreshBtnRef}
            type="button"
            className={`tv-novelties-tab tv-novelties-refresh-btn ${refreshing ? 'is-refreshing' : ''}`}
            onClick={handleRefresh}
            onKeyDown={handleTabKeyDown}
            tabIndex={0}
            title="Обновить раздел с новинками"
            aria-busy={refreshing}
          >
            <span className={`tv-refresh-icon ${refreshing ? 'is-spinning' : ''}`}>🔄</span>
            <span className="tv-refresh-text">{refreshing ? 'Обновление...' : 'Обновить'}</span>
          </button>

          <button
            type="button"
            className={`tv-novelties-tab ${filter === 'all' ? 'is-active' : ''}`}
            onClick={() => handleFilterChange('all')}
            onKeyDown={handleTabKeyDown}
            tabIndex={0}
          >
            Все новинки
          </button>
          <button
            type="button"
            className={`tv-novelties-tab ${filter === 'movie' ? 'is-active' : ''}`}
            onClick={() => handleFilterChange('movie')}
            onKeyDown={handleTabKeyDown}
            tabIndex={0}
          >
            Фильмы
          </button>
          <button
            type="button"
            className={`tv-novelties-tab ${filter === 'tv' ? 'is-active' : ''}`}
            onClick={() => handleFilterChange('tv')}
            onKeyDown={handleTabKeyDown}
            tabIndex={0}
          >
            Сериалы
          </button>
          <button
            type="button"
            className={`tv-novelties-tab ${filter === 'episodes' ? 'is-active' : ''}`}
            onClick={() => handleFilterChange('episodes')}
            onKeyDown={handleTabKeyDown}
            tabIndex={0}
          >
            Новые серии
          </button>
          <button
            type="button"
            className={`tv-novelties-tab ${filter === '4k' ? 'is-active' : ''}`}
            onClick={() => handleFilterChange('4k')}
            onKeyDown={handleTabKeyDown}
            tabIndex={0}
          >
            4К
          </button>
        </div>
        )}
      </div>

      {mobileCatOpen && deviceMode === 'mobile-portrait' && (
        <div className="tv-modal-overlay" onClick={() => setMobileCatOpen(false)}>
          <div className="tv-year-dialog-box tv-mobile-dropdown-box" onClick={(e) => e.stopPropagation()}>
            <div className="tv-year-dialog-header">
              <span className="tv-year-dialog-title">Категория новинок</span>
              <button type="button" className="tv-mobile-close-btn" aria-label="Закрыть" onClick={() => setMobileCatOpen(false)}>
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
              </button>
            </div>
            <div className="tv-mobile-dropdown-list">
              {([
                { id: 'all' as const, label: 'Все новинки' },
                { id: 'movie' as const, label: 'Фильмы' },
                { id: 'tv' as const, label: 'Сериалы' },
                { id: 'episodes' as const, label: 'Новые серии' },
                { id: '4k' as const, label: '4К' }
              ]).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`tv-year-dialog-pill tv-mobile-dropdown-item ${filter === cat.id ? 'active' : ''}`}
                  onClick={() => {
                    handleFilterChange(cat.id);
                    setMobileCatOpen(false);
                  }}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Initial loading spinner if no items yet */}
      {items.length === 0 && loading && (
        <div
          className="tv-novelties-initial-loading"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '100px 0',
            width: '100%'
          }}
        >
          <div
            className="tv-circular-spinner"
            style={{
              width: 50,
              height: 50,
              borderWidth: 4,
              marginBottom: 16
            }}
          />
          <span
            style={{
              fontSize: '20px',
              fontWeight: 700,
              color: '#38bdf8',
              letterSpacing: '0.02em'
            }}
          >
            Загрузка новинок...
          </span>
        </div>
      )}

      {/* Novelties Grid */}
      {items.length > 0 && (
        <div className={`tv-novelties-grid ${isTwoRow ? 'is-layout-2x9' : ''}`}>
          {items.map((item, index) => {
            const is4kTab = filter === '4k';
            const cardRow = Math.floor(index / cols);
            const shouldRenderMedia =
              isMobile ||
              (index < (isTwoRow ? 18 : 15) && posterWindowRow <= 2) ||
              (cardRow >= Math.max(0, posterWindowRow - 4) && cardRow <= posterWindowRow + 5);
            const pageRows = isTwoRow ? 2 : 1;
            const posterPriority = cardRow >= posterWindowRow && cardRow < posterWindowRow + pageRows
              ? 'high'
              : cardRow >= posterWindowRow + pageRows && cardRow < posterWindowRow + pageRows * 2
                ? 'auto' : 'low';

            return (
              <NoveltyCardItem
                key={`${item.mediaType}:${item.id}`}
                item={item}
                index={index}
                is4kTab={is4kTab}
                isTwoRow={isTwoRow}
                isSectionEndRow={isTwoRow && Math.floor(index / 9) % 2 === 1}
                shouldRenderMedia={shouldRenderMedia}
                posterPriority={posterPriority}
                isBypassActive={isBypassActive}
                ruPoster={ruPosters[item.title]}
                ruFailed={failedRu[item.title]}
                refreshKey={refreshKey}
                onSelect={handleCardSelect}
                onFocus={handleCardFocus}
                onBlur={handleCardBlur}
              />
            );
          })}
        </div>
      )}

      {/* Floating Notification for Long Titles (3 seconds) — isolated component so grid never re-renders on focus */}
      <NoveltyTitleBanner setterRef={bannerSetterRef} />
    </div>
  );
};
