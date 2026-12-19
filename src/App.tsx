import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AppSettings, DynamicRange, Resolution, SortField, TorrentResult } from './shared/types';
import { TVStorage } from './services/storage';
import { TVSearchEngine } from './services/search-engine';
import { SpeechService } from './services/speech-service';
import { AndroidBridge } from './services/android-bridge';
import { TVHeader } from './components/TVHeader';
import { TVHistoryChip } from './components/TVHistoryChip';
import { TVFilters } from './components/TVFilters';
import { TVResultCard } from './components/TVResultCard';
import { TVResultRow } from './components/TVResultRow';
import { TVActionModal } from './components/TVActionModal';
import { TVSettingsModal } from './components/TVSettingsModal';
import { TVVoiceModal } from './components/TVVoiceModal';
import { TVYearModal } from './components/TVYearModal';
import { TVSeasonModal } from './components/TVSeasonModal';
import { TVSearchSpinner } from './components/TVSearchSpinner';
import { TVNoveltiesGrid, clearNoveltiesSessionSnapshot } from './components/TVNoveltiesGrid';
import { TVMediaDetailModal } from './components/TVMediaDetailModal';
import { TVUpdateModal } from './components/TVUpdateModal';
import { UpdateService, type AppUpdateInfo } from './services/update-service';
import { noveltiesService, type MediaDetails, type NoveltyItem } from './services/novelties-service';
import { posterService, preloadPosterImage, resolveNativeImageSrc } from './services/poster-service';
import { voiceCorrector } from './services/voice-corrector';
import { fetchHtmlPage, warmupSearchConnections } from './services/http-client';
import { resolveTorrentMagnet } from './services/magnet-resolver';
import { parseRemoteKey } from './lib/tv-navigation';
import { dismissMobilePopupOnBack } from './lib/useMobileDismissOnBack';
import { interleaveResultsByProvider } from './lib/filter-engine';
import { useTVResponsiveLayout } from './lib/useTVResponsiveLayout';
import { extractReleaseFilename, extractDynamicRange, extractDnFromMagnet, isDualDvHdr, hasExplicitSdr } from './lib/metadata';
import { setCachedRange } from './lib/range-cache';

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(TVStorage.getSettings);
  const [history, setHistory] = useState<string[]>(TVStorage.getHistory);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TorrentResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchProgress, setSearchProgress] = useState<{
    completed: number;
    total: number;
    trackerStates: Record<string, string>;
  }>({
    completed: 0,
    total: 4,
    trackerStates: {}
  });

  // Filters & View Mode
  const [selectedResolution, setSelectedResolution] = useState<Resolution | 'all'>('all');
  const [selectedRange, setSelectedRange] = useState<DynamicRange | 'all'>('all');
  const [selectedYear, setSelectedYear] = useState<number | 'all'>('all');
  const [selectedSeason, setSelectedSeason] = useState<number | 'all'>('all');
  const [sortField, setSortField] = useState<SortField>('relevance');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>(() => settings.viewMode || 'list');
  const [activeTab, setActiveTab] = useState<'found' | 'history' | 'favorites'>('found');
  const activeTabRef = useRef<'found' | 'history' | 'favorites'>('found');
  activeTabRef.current = activeTab;
  const [favorites, setFavorites] = useState<TorrentResult[]>(() => {
    const list = TVStorage.getFavorites();
    posterService.enrichResultsWithKnownPosters(list, false);
    return list;
  });
  const [watchHistory, setWatchHistory] = useState<TorrentResult[]>(() => {
    const list = TVStorage.getWatchHistory();
    posterService.enrichResultsWithKnownPosters(list, false);
    return list;
  });
  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedTorrentIds, setSelectedTorrentIds] = useState<Set<string>>(new Set());
  const [visibleResultLimit, setVisibleResultLimit] = useState<number>(45);
  const visibleResultLimitRef = useRef<number>(45);
  visibleResultLimitRef.current = visibleResultLimit;
  const displayedLenRef = useRef<number>(0);
  const displayedResultsRef = useRef<TorrentResult[]>([]);

  // Modals & UI States
  const [selectedItem, setSelectedItem] = useState<TorrentResult | null>(null);
  const [selectedNovelty, setSelectedNovelty] = useState<NoveltyItem | null>(null);
  const [historyItemToDelete, setHistoryItemToDelete] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceReady, setVoiceReady] = useState(false);
  const [recognizedVoiceText, setRecognizedVoiceText] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [yearDropdownOpen, setYearDropdownOpen] = useState(false);
  const [seasonModalOpen, setSeasonModalOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [isEnrichingYear, setIsEnrichingYear] = useState(false);
  const toastTimerRef = useRef<any>(null);
  const toastRef = useRef<string | null>(null);
  toastRef.current = toast;

  // Synchronous state refs for resilient TV remote navigation and immediate cancellation
  const isSearchingRef = useRef(false);
  const isSearchedRef = useRef(false);
  isSearchingRef.current = searching;
  isSearchedRef.current = searched;

  const isSelectModeRef = useRef(false);
  isSelectModeRef.current = isSelectMode;

  const voiceOpenRef = useRef(false);
  voiceOpenRef.current = voiceOpen;

  const selectedItemRef = useRef<TorrentResult | null>(null);
  selectedItemRef.current = selectedItem;

  const selectedNoveltyRef = useRef<NoveltyItem | null>(null);
  selectedNoveltyRef.current = selectedNovelty;

  const historyItemToDeleteRef = useRef<string | null>(null);
  historyItemToDeleteRef.current = historyItemToDelete;
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsOpen;

  const yearDropdownOpenRef = useRef(false);
  yearDropdownOpenRef.current = yearDropdownOpen;

  const seasonModalOpenRef = useRef(false);
  seasonModalOpenRef.current = seasonModalOpen;

  const updateModalOpenRef = useRef(false);
  updateModalOpenRef.current = updateModalOpen;

  const processBackActionRef = useRef<() => boolean>(() => false);

  const searchEngine = useMemo(() => new TVSearchEngine(() => settings), [settings]);

  // Preload search providers & HTML parser chunk silently after initial UI renders so the 1st search starts with 0ms compile lag
  useEffect(() => {
    const t = setTimeout(() => searchEngine.preloadProviders(), 1200);
    return () => clearTimeout(t);
  }, [searchEngine]);
  const currentRequestId = useRef<string | null>(null);
  const searchGenerationRef = useRef<number>(0);
  const lastBackPressRef = useRef<number>(0);
  const lastExitPressRef = useRef<number>(0);
  const modalOpenTimeRef = useRef<number>(0);
  const keyReleasedTimeRef = useRef<number>(0);
  const isKeyReleasedRef = useRef<boolean>(false);
  const historyItemToDeleteIndexRef = useRef<number | null>(null);
  const deleteModalDangerBtnRef = useRef<HTMLButtonElement | null>(null);
  const voiceReadyTimerRef = useRef<any>(null);
  const voiceFocusTimersRef = useRef<any[]>([]);
  const clearVoiceFocusTimers = () => {
    voiceFocusTimersRef.current.forEach((t) => clearTimeout(t));
    voiceFocusTimersRef.current = [];
  };
  const lastVoiceSearchTimeRef = useRef<number>(0);
  const lastFocusedTorrentIdRef = useRef<string | null>(null);
  const pendingActionFocusRef = useRef<string | null>(null);
  const lastFocusedNoveltyIdRef = useRef<number | null>(null);
  const lastFocusedNoveltyDomIdRef = useRef<string | null>(null);
  const pendingNoveltyFocusRef = useRef<{ id: number | null; domId: string | null } | null>(null);
  const openNoveltySeqRef = useRef<number>(0);
  const savedNoveltyScrollTopRef = useRef<number>(0);
  const isSearchFromNoveltyRef = useRef<boolean>(false);
  const pendingVoiceFocusAfterCancelRef = useRef<boolean>(false);
  const [restoreNoveltyDomId, setRestoreNoveltyDomId] = useState<string | null>(null);
  const justClosedModalTimeRef = useRef<number>(0);
  const justCancelledSearchTimeRef = useRef<number>(0);
  const tvJumpReturnRef = useRef<{ itemId: string; target: 'settings' | 'filter' } | null>(null);
  const deleteModalPointerRef = useRef<boolean>(false);
  const resultsAreaRef = useRef<HTMLElement | null>(null);
  const pendingTabScrollRef = useRef(false);
  const enrichedYearsRef = useRef<Set<string>>(new Set());
  const enrichedSeasonsRef = useRef<Set<string>>(new Set());
  const enrichingYearCountRef = useRef(0);
  useTVResponsiveLayout(resultsAreaRef, activeTab);
  useLayoutEffect(() => {
    if (!pendingTabScrollRef.current) return;
    pendingTabScrollRef.current = false;
    resultsAreaRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeTab]);

  const handleOpenNovelty = async (item: NoveltyItem) => {
    pendingNoveltyFocusRef.current = null;
    const seq = ++openNoveltySeqRef.current;
    lastFocusedNoveltyIdRef.current = item.id;
    lastFocusedNoveltyDomIdRef.current = `novelty-item-${item.mediaType}-${item.id}`;
    const dubbingReady = item.sourceType === 'filmix-episodes' && !item.dubsResolved
      ? noveltiesService.resolveFilmixItemDubs(item).catch(() => item.dubbingStudios || [])
      : Promise.resolve(item.dubbingStudios || []);

    // 1. Resolve full details AND external ratings BEFORE opening modal so ratings never pop in after open
    let details = noveltiesService.getCachedDetails(item.id, item.mediaType);
    const needsRetryMissing = Boolean(
      details &&
      (!details.kpRating || !details.imdbRating) &&
      !noveltiesService.hasCheckedMissingRatingsThisSession(item.id, item.mediaType)
    );
    const hasResolvedRatings = Boolean(details && details.fullResolved && details.ratingsResolved && !needsRetryMissing);
    if (!details || !details.fullResolved || !hasResolvedRatings || noveltiesService.needsCredits(details)) {
      try {
        const fetched = await Promise.race([
          noveltiesService.fetchMediaDetails(item.id, item.mediaType),
          new Promise<MediaDetails | null>((resolve) =>
            setTimeout(() => resolve(noveltiesService.getCachedDetails(item.id, item.mediaType) || null), 10000)
          )
        ]);
        if (fetched) {
          details = fetched;
        }
      } catch {
        details = noveltiesService.getCachedDetails(item.id, item.mediaType);
      }
    }
    const dubbingStudios = await dubbingReady;
    if (openNoveltySeqRef.current !== seq) return;

    const resolvedCountry =
      (details && details.country) ||
      item.country ||
      posterService.getCachedCountry(item.title, item.year);

    // Build fully enriched item with all details and ratings ready
    const enrichedItem: NoveltyItem = {
      ...item,
      dubbingStudios: dubbingStudios.length ? dubbingStudios : item.dubbingStudios,
      country: resolvedCountry,
      director: (details && details.director) || item.director,
      actors: (details && details.actors && details.actors.length > 0) ? details.actors : item.actors,
      genres: (details && details.genres && details.genres.length > 0) ? details.genres : item.genres,
      runtime: (details && details.runtime) || item.runtime,
      seasonsCount: (details && details.seasonsCount) || item.seasonsCount,
      kpRating: (details && details.kpRating) || item.kpRating,
      imdbRating: (details && details.imdbRating) || item.imdbRating,
      tmdbRating: (details && details.tmdbRating) || item.tmdbRating,
      trailerYoutubeId: (details && details.trailerYoutubeId) || item.trailerYoutubeId,
      is4k: item.is4k || (details && details.is4k)
    };

    // 2. Preload only the poster image (backdrop is completely removed for performance)
    const posterUrl = enrichedItem.posterPath || (details && details.posterPath);
    if (posterUrl) {
      await new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => resolve();
        img.onerror = () => resolve();
        img.src = posterUrl;
        if (img.complete) {
          resolve();
        } else {
          setTimeout(resolve, 150);
        }
      });
    }

    // 3. Open modal: only if user hasn't cancelled or opened another card in the meantime
    if (openNoveltySeqRef.current !== seq) return;
    setSelectedNovelty(enrichedItem);
  };

  const handleCloseNovelty = () => {
    openNoveltySeqRef.current++;
    if (selectedNoveltyRef.current) {
      pendingNoveltyFocusRef.current = {
        id: lastFocusedNoveltyIdRef.current,
        domId: lastFocusedNoveltyDomIdRef.current
      };
    }
    setSelectedNovelty(null);
  };

  useLayoutEffect(() => {
    if (selectedNovelty || !pendingNoveltyFocusRef.current) return;
    const target = pendingNoveltyFocusRef.current;
    const deadline = performance.now() + 250;
    let frame = 0;
    const cancel = () => {
      pendingNoveltyFocusRef.current = null;
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', cancel, true);
      window.removeEventListener('pointerdown', cancel, true);
    };
    const restoreFocus = () => {
      let card: HTMLElement | null = target.domId ? document.getElementById(target.domId) : null;
      if (!card && target.id != null) {
        card =
          document.getElementById(`novelty-item-${target.id}`) ||
          document.querySelector<HTMLElement>(`[id^="novelty-item-"][id$="-${target.id}"]`);
      }
      if (card) {
        card.focus({ preventScroll: true });
        if (document.activeElement === card) {
          card.scrollIntoView({ block: 'nearest', behavior: 'auto' });
          if (resultsAreaRef.current && resultsAreaRef.current.scrollLeft !== 0) {
            resultsAreaRef.current.scrollLeft = 0;
          }
          cancel();
          return;
        }
      }
      if (performance.now() < deadline) {
        frame = requestAnimationFrame(restoreFocus);
      } else {
        cancel();
      }
    };
    restoreFocus();
    if (!pendingNoveltyFocusRef.current) return;
    window.addEventListener('keydown', cancel, true);
    window.addEventListener('pointerdown', cancel, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', cancel, true);
      window.removeEventListener('pointerdown', cancel, true);
    };
  }, [selectedNovelty]);

  const restoreTorrentFocus = (preferredId?: string | null) => {
    if (document.documentElement.getAttribute('data-device') !== 'tv') return;
    const targetId = preferredId || lastFocusedTorrentIdRef.current;
    const focusResult = (el: HTMLElement) => {
      el.focus({ preventScroll: true });
      const area = document.querySelector<HTMLElement>('.tv-results-area');
      if (!area) return;
      const areaRect = area.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      if (rect.top < areaRect.top || rect.bottom > areaRect.bottom) {
        el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    };
    if (targetId) {
      const el = document.getElementById(`torrent-item-${targetId}`);
      if (el) {
        focusResult(el);
        return;
      }
    }
    const firstItem = document.querySelector<HTMLElement>('.tv-row-item, .tv-card');
    if (firstItem) {
      focusResult(firstItem);
      return;
    }
    const activeTabBtn = document.querySelector<HTMLButtonElement>('.tv-section-tab-btn.active');
    activeTabBtn?.focus({ preventScroll: true });
  };

  const handleCloseYearModal = () => {
    setYearDropdownOpen(false);
    if (document.documentElement.getAttribute('data-device') !== 'tv') return;
    setTimeout(() => {
      document.getElementById('tv-filter-btn-year')?.focus({ preventScroll: true });
    }, 50);
  };

  const handleCloseSeasonModal = () => {
    setSeasonModalOpen(false);
    if (document.documentElement.getAttribute('data-device') !== 'tv') return;
    setTimeout(() => {
      document.getElementById('tv-filter-btn-season')?.focus({ preventScroll: true });
    }, 50);
  };

  const handleCloseActionModal = () => {
    const targetId = selectedItem?.id || lastFocusedTorrentIdRef.current;
    justClosedModalTimeRef.current = Date.now();
    openTorrentSeqRef.current++;
    pendingActionFocusRef.current = targetId;
    setSelectedItem(null);
  };

  useLayoutEffect(() => {
    if (selectedItem || !pendingActionFocusRef.current) return;
    const targetId = pendingActionFocusRef.current;
    pendingActionFocusRef.current = null;
    restoreTorrentFocus(targetId);
  }, [selectedItem]);

  const justDeletedAtRef = useRef<number>(0);
  const openTorrentSeqRef = useRef<number>(0);

  const handleSelectItem = useCallback(async (item: TorrentResult) => {
    if (Date.now() - justDeletedAtRef.current < 320) return;
    const seq = ++openTorrentSeqRef.current;
    lastFocusedTorrentIdRef.current = item.id;
    let metadataUpdates: Partial<TorrentResult> | null = null;
    // Enrich item synchronously with cached poster & country before opening modal
    if (!item.posterUrl) {
      const cachedPoster = posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles);
      if (cachedPoster) {
        item.posterUrl = cachedPoster;
        metadataUpdates = { posterUrl: cachedPoster };
      }
    }
    if (!item.country) {
      const cachedCountry = posterService.getCachedCountry(item.title, item.year, item.alternativeTitles);
      if (cachedCountry) {
        item.country = cachedCountry;
        metadataUpdates = { ...(metadataUpdates || {}), country: cachedCountry };
      }
    }
    // Start preloading the poster immediately (in parallel with ratings) so TVActionModal opens with zero blink
    const posterPreloadPromise = item.posterUrl
      ? Promise.race([
          preloadPosterImage(item.posterUrl),
          new Promise<void>((resolve) => setTimeout(resolve, 600))
        ])
      : Promise.resolve();
    // Wait for ratings before opening TVActionModal so ratings appear immediately instead of popping in after open
    const cachedRatings = posterService.getCachedRatings(item.title, item.year, item.alternativeTitles);
    if (!cachedRatings) {
      try {
        await Promise.all([
          posterPreloadPromise,
          Promise.race([
            posterService.resolveRatings(item.title, item.year, item.contentType, item.alternativeTitles),
            new Promise<void>((resolve) => setTimeout(resolve, 4200))
          ])
        ]);
      } catch {}
    } else {
      await posterPreloadPromise.catch(() => {});
    }
    if (openTorrentSeqRef.current !== seq) return;
    setSelectedItem(item);
    // Defer storage writes slightly so modal navigation stays instant
    setTimeout(() => {
      if (metadataUpdates) {
        TVStorage.updateItemMetadata(item.id, metadataUpdates, item.title, item.year);
      }
      if (item.posterUrl) {
        resolveNativeImageSrc(item.posterUrl).catch(() => {});
      }
    }, 300);
  }, []);

  const prefetchRatingsBatch = useCallback((sourceItems: TorrentResult[], maxUnique = 30, reqGen?: number) => {
    const targetGen = reqGen ?? searchGenerationRef.current;
    const queue: TorrentResult[] = [];
    const seen = new Set<string>();
    for (const it of sourceItems) {
      const rKey = `${(it.title || '').toLowerCase()}:${it.year ?? ''}`;
      if (seen.has(rKey)) continue;
      seen.add(rKey);
      if (!posterService.getCachedRatings(it.title, it.year, it.alternativeTitles)) {
        queue.push(it);
        if (queue.length >= maxUnique) break;
      }
    }
    if (queue.length === 0) return;
    const workersCount = Math.min(3, queue.length);
    let qIdx = 0;
    const worker = async () => {
      while (qIdx < queue.length) {
        if (searchGenerationRef.current !== targetGen) break;
        const cur = queue[qIdx++];
        await posterService
          .resolveRatings(cur.title, cur.year, cur.contentType, cur.alternativeTitles)
          .catch(() => {});
      }
    };
    for (let w = 0; w < workersCount; w++) {
      worker().catch(() => {});
    }
  }, []);

  const focusPrefetchTimerRef = useRef<any>(null);

  const handleFocusResultItem = useCallback((id: string, idx?: number) => {
    lastFocusedTorrentIdRef.current = id;
    const list = displayedResultsRef.current;
    const foundIdx = idx !== undefined ? idx : list.findIndex((r) => r.id === id);
    if (foundIdx >= 0) {
      if (focusPrefetchTimerRef.current) {
        clearTimeout(focusPrefetchTimerRef.current);
      }
      focusPrefetchTimerRef.current = setTimeout(() => {
        focusPrefetchTimerRef.current = null;
        prefetchRatingsBatch(list.slice(foundIdx, foundIdx + 6), 4);
      }, 60);
    }
    if (
      idx !== undefined &&
      idx >= visibleResultLimitRef.current - 12 &&
      visibleResultLimitRef.current < displayedLenRef.current
    ) {
      setVisibleResultLimit((prev) => Math.min(displayedLenRef.current, prev + 45));
    }
  }, [prefetchRatingsBatch]);

  const handleCloseVoice = (shouldFocusVoice = true) => {
    if (voiceReadyTimerRef.current) {
      clearTimeout(voiceReadyTimerRef.current);
      voiceReadyTimerRef.current = null;
    }
    clearVoiceFocusTimers();
    SpeechService.stopListening();
    setVoiceOpen(false);
    setVoiceReady(false);
    setRecognizedVoiceText(null);
    setVoiceError(null);

    if (shouldFocusVoice && (document.documentElement.getAttribute('data-device') || 'tv') === 'tv') {
      const focusVoice = (onlyIfUnfocused = false) => {
        if (onlyIfUnfocused) {
          const active = document.activeElement;
          if (active && active !== document.body && active !== document.documentElement) return;
        }
        const voiceBtn = document.querySelector<HTMLButtonElement>('.tv-voice-btn');
        voiceBtn?.focus({ preventScroll: true });
      };
      focusVoice(false);
      voiceFocusTimersRef.current.push(setTimeout(() => focusVoice(true), 80));
      voiceFocusTimersRef.current.push(setTimeout(() => focusVoice(true), 200));
      voiceFocusTimersRef.current.push(setTimeout(() => focusVoice(true), 450));
    }
  };

  const handleCloseSettings = () => {
    setSettingsOpen(false);
    if (document.documentElement.getAttribute('data-device') !== 'tv') return;
    const focusSettingsBtn = (onlyIfUnfocused = false) => {
      if (onlyIfUnfocused) {
        const active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement) return;
      }
      const settingsBtn = document.querySelector<HTMLButtonElement>('.tv-settings-icon-btn');
      settingsBtn?.focus({ preventScroll: true });
    };
    focusSettingsBtn(false);
    setTimeout(() => focusSettingsBtn(true), 60);
    setTimeout(() => focusSettingsBtn(true), 180);
    setTimeout(() => focusSettingsBtn(true), 400);
  };

  const showToast = (message: string, duration = 2000) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(message);
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, duration);
  };

  const hideToast = (onlyIfMessage?: string) => {
    setToast((prev) => {
      if (onlyIfMessage && prev !== onlyIfMessage) return prev;
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      return null;
    });
  };

  const handleSetViewMode = (mode: 'grid' | 'list') => {
    setViewMode(mode);
    const latest = TVStorage.getSettings();
    const updated = { ...latest, viewMode: mode };
    setSettings(updated);
    TVStorage.saveSettings(updated);
    resultsAreaRef.current?.scrollTo({ top: 0, behavior: 'auto' });
  };

  useEffect(() => {
    if (historyItemToDelete) {
      modalOpenTimeRef.current = Date.now();
      keyReleasedTimeRef.current = 0;
      isKeyReleasedRef.current = false;

      const handleGlobalKeyUp = (e: KeyboardEvent) => {
        if (
          e.key === 'Enter' ||
          e.key === 'Select' ||
          e.key === 'Ok' ||
          e.key === ' ' ||
          e.keyCode === 13 ||
          e.keyCode === 23 ||
          e.keyCode === 66
        ) {
          isKeyReleasedRef.current = true;
          keyReleasedTimeRef.current = Date.now();
        }
      };

      // Default focus on "Удалить" button (TV D-pad only)
      const isTv = (document.documentElement.getAttribute('data-device') || 'tv') === 'tv';
      const focusDeleteBtn = () => {
        if (!isTv) return;
        deleteModalDangerBtnRef.current?.focus();
        const deleteBtn = document.querySelector<HTMLButtonElement>('.tv-history-delete-btn.danger');
        deleteBtn?.focus();
      };
      focusDeleteBtn();
      const focusTimer = isTv ? setTimeout(focusDeleteBtn, 40) : null;
      const focusTimer2 = isTv ? setTimeout(focusDeleteBtn, 120) : null;

      window.addEventListener('keyup', handleGlobalKeyUp, { capture: true });

      return () => {
        if (focusTimer) clearTimeout(focusTimer);
        if (focusTimer2) clearTimeout(focusTimer2);
        window.removeEventListener('keyup', handleGlobalKeyUp, { capture: true });
      };
    } else {
      isKeyReleasedRef.current = false;
      keyReleasedTimeRef.current = 0;
      modalOpenTimeRef.current = 0;
    }
  }, [historyItemToDelete]);

  const canPerformDialogAction = (isPointerClick = false) => {
    if (isPointerClick) {
      return Date.now() - modalOpenTimeRef.current >= 120;
    }
    if (!isKeyReleasedRef.current) return false;
    if (Date.now() - modalOpenTimeRef.current < 400) return false;
    if (Date.now() - keyReleasedTimeRef.current < 250) return false;
    return true;
  };

  // Focus microphone button on app startup (TV only) and apply device/resolution class
  useEffect(() => {
    const devMode = AndroidBridge.applyDeviceLayoutAttributes();
    if (devMode === 'tv' && AndroidBridge.is720pScreen()) {
      document.body.classList.add('tv-mode-720p');
      document.documentElement.classList.add('tv-mode-720p');
    } else {
      document.body.classList.remove('tv-mode-720p');
      document.documentElement.classList.remove('tv-mode-720p');
    }
    let readyTimer: any = null;
    let failsafeTimer: any = null;
    let notified = false;
    const minPaintPassedAt = Date.now() + 250;

    const finishSplash = () => {
      if (notified) return;
      notified = true;
      if (readyTimer) clearTimeout(readyTimer);
      if (failsafeTimer) clearTimeout(failsafeTimer);
      window.removeEventListener('tv-novelties-screen1-ready', onScreen1Ready);
      window.removeEventListener('tv-novelties-startup-error', showStartupError);
      AndroidBridge.notifyAppReady();
    };

    const onScreen1Ready = () => {
      if (!document.querySelector('.tv-novelties-grid .tv-novelty-card')) {
        showStartupError();
        return;
      }
      const wait = Math.max(0, minPaintPassedAt - Date.now());
      if (wait > 0) {
        readyTimer = setTimeout(finishSplash, wait);
      } else {
        requestAnimationFrame(finishSplash);
      }
    };

    const showStartupError = () => {
      if (notified) return;
      const panel = document.createElement('div');
      panel.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#060911;color:white;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:16px';
      const message = document.createElement('p');
      message.textContent = 'Не удалось загрузить киноновинки.';
      const retry = document.createElement('button');
      retry.textContent = 'Повторить';
      retry.onclick = () => window.location.reload();
      panel.append(message, retry);
      document.body.appendChild(panel);
      retry.focus();
      finishSplash();
    };

    const frame = requestAnimationFrame(() => {
      if (devMode === 'tv') {
        const voiceBtn = document.querySelector<HTMLButtonElement>('.tv-voice-btn');
        if (voiceBtn) {
          voiceBtn.focus({ preventScroll: true });
        }
      }
      if (TVStorage.getSettings().showNovelties === false) {
        readyTimer = setTimeout(finishSplash, 250);
      } else {
        window.addEventListener('tv-novelties-screen1-ready', onScreen1Ready, { once: true });
        window.addEventListener('tv-novelties-startup-error', showStartupError, { once: true });
        if ((window as any)._noveltiesScreenReady) onScreen1Ready();
        failsafeTimer = setTimeout(showStartupError, 25000);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      if (readyTimer) clearTimeout(readyTimer);
      if (failsafeTimer) clearTimeout(failsafeTimer);
      window.removeEventListener('tv-novelties-screen1-ready', onScreen1Ready);
      window.removeEventListener('tv-novelties-startup-error', showStartupError);
    };
  }, []);

  // Warm up and pre-resolve posters and country for recent watch history and favorites after Screen 1 settles (limited to latest 12 items)
  useEffect(() => {
    let started = false;
    const triggerWarmup = () => {
      if (started) return;
      started = true;
      window.removeEventListener('tv-novelties-screen1-ready', triggerWarmup);
      clearTimeout(fallbackDelay);
      setTimeout(() => {
        warmUpSavedPosters();
      }, 250);
    };
    window.addEventListener('tv-novelties-screen1-ready', triggerWarmup, { once: true });
    const fallbackDelay = setTimeout(triggerWarmup, 2900);
    const warmUpSavedPosters = async () => {
      const hist = TVStorage.getWatchHistory();
      const favs = TVStorage.getFavorites();

      // Limit startup warmup strictly to the latest 12 items across history and favorites
      const seenIds = new Set<string>();
      const recentItems: TorrentResult[] = [];
      for (const it of [...hist, ...favs]) {
        if (seenIds.has(it.id)) continue;
        seenIds.add(it.id);
        recentItems.push(it);
        if (recentItems.length >= 12) break;
      }

      // Preload already known URLs into browser cache and native image cache immediately
      for (const it of recentItems) {
        if (it.posterUrl) {
          preloadPosterImage(it.posterUrl);
          resolveNativeImageSrc(it.posterUrl).catch(() => {});
        }
      }

      // 2. Resolve missing posters in background for those latest 12 items
      const missing = recentItems.filter((it) => !it.posterUrl);
      if (missing.length > 0) {
        await posterService.preloadResultsPosters(missing, 3500);
        let histChanged = false;
        for (const it of hist.slice(0, 12)) {
          if (it.posterUrl) {
            preloadPosterImage(it.posterUrl);
            TVStorage.updateItemMetadata(it.id, { posterUrl: it.posterUrl, country: it.country }, it.title, it.year);
            histChanged = true;
          }
        }
        let favsChanged = false;
        for (const it of favs.slice(0, 12)) {
          if (it.posterUrl) {
            preloadPosterImage(it.posterUrl);
            TVStorage.updateItemMetadata(it.id, { posterUrl: it.posterUrl, country: it.country }, it.title, it.year);
            favsChanged = true;
          }
        }
        if (histChanged) setWatchHistory([...hist]);
        if (favsChanged) setFavorites([...favs]);
      }
    };
    return () => {
      window.removeEventListener('tv-novelties-screen1-ready', triggerWarmup);
      clearTimeout(fallbackDelay);
    };
  }, []);

  // Auto-check for updates on app startup (if enabled in settings)
  useEffect(() => {
    if (settings.autoCheckUpdates === false) return;
    const timer = setTimeout(async () => {
      try {
        const info = await UpdateService.checkForUpdates(false);
        if (info.hasUpdate) {
          setAvailableUpdate(info);
          setUpdateModalOpen(true);
        }
      } catch (e) {
        // Silent fail on background check
      }
    }, 4000);
    return () => clearTimeout(timer);
  }, [settings.autoCheckUpdates]);

  const historyRowRef = useRef<HTMLDivElement | null>(null);

  const ensureChipVisible = (chip: HTMLElement) => {
    const device = document.documentElement.getAttribute('data-device') || '';
    const inputMode = document.documentElement.getAttribute('data-input') || '';
    if (device.startsWith('mobile') || inputMode === 'touch') {
      return;
    }
    const container = historyRowRef.current;
    if (!container) return;

    const idx = parseInt(chip.getAttribute('data-index') || '0', 10);
    if (idx === 0) {
      container.scrollLeft = 0;
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();

    const is720 = document.documentElement.classList.contains('tv-mode-720p') || document.body.classList.contains('tv-mode-720p');
    const marginFromRight = is720 ? 80 : 260;
    const marginFromLeft = is720 ? 40 : 160;

    if (chipRect.right > containerRect.right - marginFromRight) {
      const delta = chipRect.right - (containerRect.right - marginFromRight);
      container.scrollLeft += delta;
    } else if (chipRect.left < containerRect.left + marginFromLeft) {
      const delta = (containerRect.left + marginFromLeft) - chipRect.left;
      container.scrollLeft = Math.max(0, container.scrollLeft - delta);
    }
  };

  const resetFilters = () => {
    setSelectedResolution('all');
    setSelectedRange('all');
    setSelectedYear('all');
    setSelectedSeason('all');
    setSortField('relevance');
    setSortDirection('desc');
  };

  const handleCloseDeleteModal = () => {
    (window as any)._lastHistoryModalCloseTime = Date.now();
    const returnIdx = historyItemToDeleteIndexRef.current;
    setHistoryItemToDelete(null);

    setTimeout(() => {
      const chips = Array.from(document.querySelectorAll<HTMLElement>('.tv-history-chip'));
      if (returnIdx !== null && chips[returnIdx]) {
        chips[returnIdx].focus({ preventScroll: true });
        ensureChipVisible(chips[returnIdx]);
      } else if (chips.length > 0) {
        chips[0].focus({ preventScroll: true });
        ensureChipVisible(chips[0]);
      } else {
        const voiceBtn = document.querySelector<HTMLElement>('.tv-voice-btn, .tv-search-input');
        voiceBtn?.focus();
      }
    }, 150);
  };

  const handleDeleteHistoryItem = (queryToDelete: string) => {
    (window as any)._lastHistoryModalCloseTime = Date.now();
    const deletedIdx = historyItemToDeleteIndexRef.current ?? 0;
    const updated = TVStorage.removeHistoryItem(queryToDelete);
    setHistory(updated);
    setHistoryItemToDelete(null);
    showToast(`Удалено из истории: «${queryToDelete}»`);

    setTimeout(() => {
      const chips = Array.from(document.querySelectorAll<HTMLElement>('.tv-history-chip'));
      if (chips.length > 0) {
        const nextIdx = Math.min(deletedIdx, chips.length - 1);
        const targetChip = chips[nextIdx];
        if (targetChip) {
          targetChip.focus({ preventScroll: true });
          ensureChipVisible(targetChip);
        }
      } else {
        const voiceBtn = document.querySelector<HTMLElement>('.tv-voice-btn, .tv-search-input');
        voiceBtn?.focus();
      }
    }, 150);
  };

  const handleCancelSearch = () => {
    justCancelledSearchTimeRef.current = Date.now();
    (window as any)._isSearching = false;
    try {
      AndroidBridge.setSearchSpinnerActive(false);
    } catch {}
    if (focusPrefetchTimerRef.current) {
      clearTimeout(focusPrefetchTimerRef.current);
      focusPrefetchTimerRef.current = null;
    }
    searchGenerationRef.current++;
    try {
      if (currentRequestId.current) {
        searchEngine.cancel(currentRequestId.current);
        currentRequestId.current = null;
      }
      searchEngine.cancelAll();
    } catch {}

    isSearchingRef.current = false;
    isSearchedRef.current = false;
    lastExitPressRef.current = 0;
    enrichedYearsRef.current.clear();
    enrichedSeasonsRef.current.clear();
    setIsEnrichingYear(false);
    setSearching(false);
    setSearched(false);
    setResults([]);
    setQuery('');
    setActiveTab('found');
    resetFilters();

    const returnToNoveltyDomId = isSearchFromNoveltyRef.current ? lastFocusedNoveltyDomIdRef.current : null;
    isSearchFromNoveltyRef.current = false;
    clearVoiceFocusTimers();

    try {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    } catch {}

    if (returnToNoveltyDomId) {
      pendingVoiceFocusAfterCancelRef.current = false;
      setRestoreNoveltyDomId(returnToNoveltyDomId);
      return;
    }

    // Immediately reset scroll position of the main results area and window
    if (resultsAreaRef.current) {
      resultsAreaRef.current.scrollTop = 0;
      resultsAreaRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;

    // Defer TV voice-button focus until after Home commit & layout paint settle
    if ((document.documentElement.getAttribute('data-device') || 'tv') === 'tv') {
      pendingVoiceFocusAfterCancelRef.current = true;
    }
  };

  // Remote Back Button & Native Android Back Handling
  const processBackAction = () => {
    if (dismissMobilePopupOnBack()) return true;
    // PRIORITY 0: If Action modal (release menu) is open: close it
    if (selectedItemRef.current) {
      handleCloseActionModal();
      return true;
    }

    // PRIORITY 1: If search is in progress (spinner is showing): CANCEL SEARCH IMMEDIATELY!
    if (isSearchingRef.current || searching || (window as any)._isSearching) {
      handleCancelSearch();
      return true;
    }

    const now = Date.now();
    if (now - lastBackPressRef.current < 200) {
      return true; // Ignore accidental bounce / duplicate keypress within 200ms
    }
    if (now - justCancelledSearchTimeRef.current < 650) {
      return true; // Ignore accidental second Back press right while returning from search results
    }
    lastBackPressRef.current = now;

    // If toast is currently visible, dismiss it immediately on Back
    if (toastRef.current) {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      setToast(null);
    }

    // If History Delete modal is open: close it
    if (historyItemToDeleteRef.current) {
      handleCloseDeleteModal();
      return true;
    }

    // 0. If Select mode is active: cancel selection mode and restore focus to the item
    if (isSelectModeRef.current) {
      handleCancelSelectMode();
      return true;
    }

    // 1. If Voice modal is open: close it
    if (voiceOpenRef.current) {
      handleCloseVoice();
      return true;
    }

    // 1.5. If Update modal is open: delete downloaded APK, close modal and focus check update button in settings
    if (updateModalOpenRef.current) {
      AndroidBridge.deleteDownloadedApk();
      setUpdateModalOpen(false);
      setTimeout(() => {
        document.getElementById('tv-check-update-btn')?.focus();
      }, 60);
      return true;
    }

    // 2. Action modal already handled at Priority 0

    // 3. If Settings catalog dropdown is open: close only the dropdown
    if (settingsOpenRef.current && (window as any)._onSettingsDropdownBack && (window as any)._onSettingsDropdownBack()) {
      return true;
    }

    // 3.1. If Settings modal is open: close it and focus microphone button
    if (settingsOpenRef.current) {
      handleCloseSettings();
      return true;
    }

    // 4. If Year dropdown or Season modal is open: close it and restore focus to its filter button
    if (seasonModalOpenRef.current) {
      handleCloseSeasonModal();
      return true;
    }
    if (yearDropdownOpenRef.current) {
      handleCloseYearModal();
      return true;
    }

    // 5. If search is in progress OR search results are showing: cancel immediately and return to novelties
    if (isSearchingRef.current || isSearchedRef.current || searching || searched || results.length > 0) {
      handleCancelSearch();
      return true;
    }

    // 5.8. If Full Overview modal is open inside Novelty detail: close only full overview and focus search button
    if ((window as any)._onFullOverviewBack && (window as any)._onFullOverviewBack()) {
      return true;
    }

    // 6. If Novelty media detail modal is open: close it and restore focus
    if (selectedNoveltyRef.current) {
      handleCloseNovelty();
      return true;
    }

    // 6.5. If user is in "Просмотренное" or "Избранное" tab:
    // return to the home screen ("Найденное" / "Киноновинки") on single back press
    if (activeTabRef.current !== 'found') {
      tvJumpReturnRef.current = null;
      activeTabRef.current = 'found';
      lastExitPressRef.current = 0;
      lastBackPressRef.current = now + 200;
      setIsSelectMode(false);
      setSelectedTorrentIds(new Set());
      setActiveTab('found');
      if ((document.documentElement.getAttribute('data-device') || 'tv') === 'tv') {
        requestAnimationFrame(() => {
          if (resultsAreaRef.current) {
            resultsAreaRef.current.scrollTop = 0;
          }
          setTimeout(() => {
            if (resultsAreaRef.current) {
              resultsAreaRef.current.scrollTop = 0;
            }
            const foundTabBtn = document.querySelector<HTMLButtonElement>('.tv-section-tab-btn');
            if (foundTabBtn) {
              foundTabBtn.focus({ preventScroll: true });
            } else {
              const voiceBtn = document.querySelector<HTMLButtonElement>('.tv-voice-btn');
              voiceBtn?.focus({ preventScroll: true });
            }
          }, 60);
        });
      }
      return true;
    }

    // 7. On the main empty screen: double back press within 2000ms to exit
    if (now - lastExitPressRef.current < 2000) {
      AndroidBridge.exitApp();
      return true;
    } else {
      lastExitPressRef.current = now;
      showToast('Нажмите «Назад» еще раз для выхода');
      return true;
    }
  };

  processBackActionRef.current = processBackAction;

  useEffect(() => {
    // Direct cancel handler callable directly from Android native KeyEvent
    (window as any)._onAndroidCancelSearch = () => {
      if (dismissMobilePopupOnBack()) return true;
      if (selectedItemRef.current) {
        handleCloseActionModal();
        return true;
      }
      if (isSearchingRef.current || (window as any)._isSearching || searching) {
        handleCancelSearch();
        return true;
      }
      return false;
    };

    // Global listener for Android Native Back button from MainActivity.java
    (window as any)._onAndroidBackPressed = () => {
      try {
        return processBackActionRef.current();
      } catch (err) {
        console.error('Error in _onAndroidBackPressed:', err);
        return false;
      }
    };

    // Keyboard BACK key (for PC preview / Browser / Android KeyEvent)
    const handleKeyDown = (e: KeyboardEvent) => {
      if (updateModalOpenRef.current) {
        return;
      }
      const action = parseRemoteKey(e);
      if (action === 'BACK' || e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
        if ((window as any)._onFullOverviewBack && (window as any)._onFullOverviewBack()) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (selectedItemRef.current) {
          handleCloseActionModal();
          return;
        }
        if (isSearchingRef.current || (window as any)._isSearching) {
          handleCancelSearch();
          return;
        }
        processBackActionRef.current();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  // Handle resume from external video player / speech recognition / prevent jump to settings icon
  useEffect(() => {
    const handleResume = () => {
      justClosedModalTimeRef.current = Date.now();
      if (selectedNoveltyRef.current) {
        window.dispatchEvent(new Event('torrfilm-novelty-resume'));
        return;
      }
      if (isSearchingRef.current || (window as any)._isSearching) {
        clearVoiceFocusTimers();
        const cancelBtn = document.getElementById('tv-cancel-search-btn');
        cancelBtn?.focus({ preventScroll: true });
        return;
      }
      if (Date.now() - lastVoiceSearchTimeRef.current < 3000 && !selectedItem) {
        if ((document.documentElement.getAttribute('data-device') || 'tv') !== 'tv') return;
        clearVoiceFocusTimers();
        const focusVoice = () => {
          const voiceBtn = document.querySelector<HTMLButtonElement>('.tv-voice-btn');
          voiceBtn?.focus({ preventScroll: true });
        };
        focusVoice();
        voiceFocusTimersRef.current.push(setTimeout(focusVoice, 80));
        voiceFocusTimersRef.current.push(setTimeout(focusVoice, 200));
        voiceFocusTimersRef.current.push(setTimeout(focusVoice, 450));
        return;
      }
      if (selectedItem) {
        const focusModalButton = () => {
          const modalBox = document.querySelector('.tv-action-box');
          if (modalBox) {
            const active = document.activeElement;
            if (active && modalBox.contains(active)) {
              return;
            }
            const firstBtn = modalBox.querySelector<HTMLButtonElement>('.tv-action-btn');
            if (firstBtn) {
              firstBtn.focus({ preventScroll: true });
            }
          }
        };

        focusModalButton();
        setTimeout(focusModalButton, 50);
        setTimeout(focusModalButton, 150);
        setTimeout(focusModalButton, 350);
      } else if (lastFocusedTorrentIdRef.current) {
        setTimeout(() => {
          restoreTorrentFocus(lastFocusedTorrentIdRef.current);
        }, 100);
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.classList.contains('tv-settings-btn')) {
        if (Date.now() - justClosedModalTimeRef.current < 600 && lastFocusedTorrentIdRef.current) {
          e.preventDefault();
          target.blur();
          restoreTorrentFocus(lastFocusedTorrentIdRef.current);
        }
      }
    };

    (window as any)._onAndroidResume = handleResume;
    window.addEventListener('focus', handleResume);
    window.addEventListener('focusin', handleFocusIn);
    return () => {
      delete (window as any)._onAndroidResume;
      window.removeEventListener('focus', handleResume);
      window.removeEventListener('focusin', handleFocusIn);
    };
  }, [selectedItem]);

  useEffect(() => {
    let lastTouchTime = 0;

    const onTouchStart = () => {
      lastTouchTime = Date.now();
      const root = document.documentElement;
      if (root.getAttribute('data-input') !== 'touch') {
        root.setAttribute('data-input', 'touch');
      }
    };

    const onNavKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'ArrowLeft' ||
        e.key === 'ArrowRight' ||
        e.key === 'Enter' ||
        e.key === 'Select' ||
        e.key === 'Ok' ||
        e.key === 'Tab' ||
        e.keyCode === 19 ||
        e.keyCode === 20 ||
        e.keyCode === 21 ||
        e.keyCode === 22 ||
        e.keyCode === 23 ||
        e.keyCode === 66
      ) {
        const root = document.documentElement;
        if (root.getAttribute('data-input') !== 'dpad') {
          root.setAttribute('data-input', 'dpad');
        }
      }
    };

    const blurOnTouchClick = (e: MouseEvent) => {
      // Only blur on real touch taps (never on remote D-Pad / Enter clicks)
      if (Date.now() - lastTouchTime > 700) return;
      const root = document.documentElement;
      const device = root.getAttribute('data-device') || '';
      const inputMode = root.getAttribute('data-input') || '';
      if (!device.startsWith('mobile') || inputMode !== 'touch') return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const focusable = target.closest('button, [role="button"], [tabindex="0"]') as HTMLElement | null;
      if (!focusable) return;
      const tag = focusable.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || focusable.isContentEditable) return;
      requestAnimationFrame(() => {
        if (document.activeElement === focusable) {
          focusable.blur();
        }
      });
    };

    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    document.addEventListener('keydown', onNavKeyDown, true);
    document.addEventListener('click', blurOnTouchClick, true);
    return () => {
      document.removeEventListener('touchstart', onTouchStart, true);
      document.removeEventListener('keydown', onNavKeyDown, true);
      document.removeEventListener('click', blurOnTouchClick, true);
    };
  }, []);

  const filterByQualityAndRange = (items: TorrentResult[]): TorrentResult[] => {
    let list = items;
    if (selectedResolution !== 'all') {
      if (selectedResolution === 'sd') {
        list = list.filter(
          (item) =>
            item.resolution === '480p' ||
            item.resolution === '360p' ||
            item.resolution === '576p'
        );
      } else {
        list = list.filter((item) => item.resolution === selectedResolution);
      }
    }
    if (selectedRange !== 'all') {
      if (selectedRange === 'hdr') {
        list = list.filter(
          (item) =>
            item.dynamicRange === 'hdr' ||
            item.dynamicRange === 'hdr10' ||
            item.dynamicRange === 'hdr10plus' ||
            item.dynamicRange === 'dolby-vision'
        );
      } else if (selectedRange === 'sdr') {
        list = list.filter((item) => item.dynamicRange === 'sdr');
      } else {
        list = list.filter((item) => item.dynamicRange === selectedRange);
      }
    }
    return list;
  };

  // Extract all unique years found in active view (dynamically restricted by selected quality, range, and season)
  const availableYears = useMemo(() => {
    const rawSource = activeTab === 'found' ? results : activeTab === 'history' ? watchHistory : favorites;
    const source = filterByQualityAndRange(rawSource);
    
    // When a specific season is selected:
    // Prefer standalone/specific releases of that season to find the precise release year,
    // avoiding omnibus 'all seasons (2013-2020)' packs that inflate the years list.
    let targetSource = source;
    if (selectedSeason !== 'all') {
      const specificSeasonReleases = source.filter(
        (item) => item.season === selectedSeason && (!item.seasonEnd || item.seasonEnd === selectedSeason)
      );
      if (specificSeasonReleases.length > 0) {
        targetSource = specificSeasonReleases;
      } else {
        targetSource = source.filter(
          (item) =>
            item.season === selectedSeason ||
            (item.season !== undefined &&
              item.seasonEnd !== undefined &&
              selectedSeason >= item.season &&
              selectedSeason <= item.seasonEnd)
        );
      }
    }

    const set = new Set<number>();
    for (const item of targetSource) {
      if (item.year && item.year >= 1930 && item.year <= 2035) {
        set.add(item.year);
      }
      // If it's a specific single-season release, its yearEnd (if identical or present) is also valid
      if (item.yearEnd && item.yearEnd >= 1930 && item.yearEnd <= 2035) {
        set.add(item.yearEnd);
      }
    }
    return Array.from(set).sort((a, b) => b - a);
  }, [activeTab, results, watchHistory, favorites, selectedResolution, selectedRange, selectedSeason]);

  // Extract all unique seasons found in active view (dynamically restricted by selected resolution, range, and year)
  const availableSeasons = useMemo(() => {
    const rawSource = activeTab === 'found' ? results : activeTab === 'history' ? watchHistory : favorites;
    let source = filterByQualityAndRange(rawSource);

    // When a specific year is selected:
    // Prefer releases strictly issued in that year to isolate the specific seasons that came out then
    if (selectedYear !== 'all') {
      const exactYearReleases = source.filter(
        (item) => item.year === selectedYear && (!item.yearEnd || item.yearEnd === selectedYear)
      );
      if (exactYearReleases.length > 0) {
        source = exactYearReleases;
      } else {
        source = source.filter(
          (item) =>
            item.year === selectedYear ||
            (item.year && item.yearEnd && selectedYear >= item.year && selectedYear <= item.yearEnd)
        );
      }
    }

    const set = new Set<number>();
    for (const item of source) {
      if (item.contentType === 'series' || item.season !== undefined) {
        if (item.season && item.season >= 1 && item.season <= 60) {
          set.add(item.season);
        }
        if (item.seasonEnd && item.seasonEnd >= 1 && item.seasonEnd <= 60) {
          const start = item.season || 1;
          for (let s = start; s <= item.seasonEnd; s++) {
            set.add(s);
          }
        }
      }
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [activeTab, results, watchHistory, favorites, selectedResolution, selectedRange, selectedYear]);

  // Season block is active ONLY if series are found matching current filters (quality, range, year)
  const isSeriesSearch = useMemo(() => {
    return availableSeasons.length > 0;
  }, [availableSeasons]);

  // Automatically reset selected season if it's no longer available under the current active filters
  useEffect(() => {
    if (selectedSeason !== 'all' && !availableSeasons.includes(selectedSeason)) {
      setSelectedSeason('all');
    }
  }, [availableSeasons, selectedSeason]);

  // Automatically reset selected year if it's no longer available under active filters
  useEffect(() => {
    if (selectedYear !== 'all') {
      if (availableYears.length > 0 && !availableYears.includes(selectedYear)) {
        setSelectedYear('all');
      }
    }
  }, [availableYears, selectedYear]);

  // Shared background supplementary fetcher for year and season filters
  const fetchSupplementaryResults = async (
    cacheSet: Set<string>,
    cacheKey: string,
    targetQuery: string,
    reqPrefix: string
  ) => {
    if (activeTab !== 'found' || !query.trim() || isSearchingRef.current) return;
    if (cacheSet.has(cacheKey)) return;
    cacheSet.add(cacheKey);

    const currentGen = searchGenerationRef.current;
    const reqId = `${reqPrefix}_${Date.now()}`;

    enrichingYearCountRef.current += 1;
    setIsEnrichingYear(true);

    try {
      const response = await searchEngine.search({
        requestId: reqId,
        query: targetQuery,
        exact: false,
        contentType: 'all'
      });

      if (searchGenerationRef.current !== currentGen || activeTab !== 'found') return;
      const newItems = response.results || [];
      if (newItems.length === 0) return;

      // Enrich with known posters
      posterService.enrichResultsWithKnownPosters(newItems);
      const missingPosters = newItems.filter((it) => !it.posterUrl || !it.country);
      if (missingPosters.length > 0) {
        await posterService.preloadResultsPosters(newItems, 1500);
        posterService.enrichResultsWithKnownPosters(newItems);
      }

      const visibleWithPosters = newItems.filter((it) => it.posterUrl);
      if (visibleWithPosters.length > 0) {
        const nativeResolvePromises = visibleWithPosters.map((it) =>
          resolveNativeImageSrc(it.posterUrl).catch(() => it.posterUrl)
        );
        await Promise.race([
          Promise.all(nativeResolvePromises),
          new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
      }

      if (searchGenerationRef.current !== currentGen || activeTab !== 'found') return;

      setResults((prev) => {
        const seenIds = new Set(prev.map((it) => it.id));
        const seenKeys = new Set(prev.map((it) => it.torrentUrl || it.magnetUrl || it.rawTitle));
        const toAdd: TorrentResult[] = [];
        for (const it of newItems) {
          const key = it.torrentUrl || it.magnetUrl || it.rawTitle;
          if (!seenIds.has(it.id) && !seenKeys.has(key)) {
            seenIds.add(it.id);
            seenKeys.add(key);
            toAdd.push(it);
          }
        }
        if (toAdd.length === 0) return prev;
        return [...prev, ...toAdd];
      });
    } catch (_) {
      // Supplementary background search fails gracefully without UI disruption
    } finally {
      enrichingYearCountRef.current = Math.max(0, enrichingYearCountRef.current - 1);
      if (searchGenerationRef.current === currentGen && enrichingYearCountRef.current === 0) {
        setIsEnrichingYear(false);
      }
    }
  };

  // Supplementary background query when filtering by a specific year
  const fetchSupplementaryYearResults = async (year: number) => {
    if (activeTab !== 'found' || !query.trim() || isSearchingRef.current) return;
    const cleanQ = query.trim().replace(/\s*\((?:19|20)\d{2}\)\s*/g, ' ').trim();
    if (!cleanQ) return;
    // If the search query already explicitly contains this 4-digit year, it was already queried
    if (new RegExp(`\\b${year}\\b`).test(cleanQ)) return;

    await fetchSupplementaryResults(
      enrichedYearsRef.current,
      `${cleanQ.toLowerCase()}_${year}`,
      `${cleanQ} ${year}`,
      `supp_year_${year}`
    );
  };

  // Supplementary background query when filtering by a specific season
  const fetchSupplementarySeasonResults = async (season: number) => {
    if (activeTab !== 'found' || !query.trim() || isSearchingRef.current) return;
    const rawQ = query.trim();
    // If the search query already explicitly contains this season, it was already queried
    if (new RegExp(`(?:\\b${season}\\s*сезон|сезон\\s*${season}\\b|\\bS0?${season}\\b)`, 'iu').test(rawQ)) return;
    const cleanQ = rawQ
      .replace(/\s*\((?:19|20)\d{2}\)\s*/g, ' ')
      .replace(/\s*(?:\d+\s*сезон|сезон\s*\d+)\s*/giu, ' ')
      .trim();
    if (!cleanQ) return;

    await fetchSupplementaryResults(
      enrichedSeasonsRef.current,
      `${cleanQ.toLowerCase()}_s${season}`,
      `${cleanQ} ${season} сезон`,
      `supp_season_${season}`
    );
  };

  // Automatically fetch supplementary releases when a specific year filter is selected
  // (skipped when a specific season is already selected, as season is narrower than year)
  useEffect(() => {
    if (
      selectedYear !== 'all' &&
      selectedSeason === 'all' &&
      activeTab === 'found' &&
      query.trim() &&
      !isSearchingRef.current
    ) {
      fetchSupplementaryYearResults(selectedYear);
    }
  }, [selectedYear, selectedSeason, activeTab, query]);

  // Automatically fetch supplementary releases when a specific season filter is selected
  useEffect(() => {
    if (selectedSeason !== 'all' && activeTab === 'found' && query.trim() && !isSearchingRef.current) {
      fetchSupplementarySeasonResults(selectedSeason);
    }
  }, [selectedSeason, activeTab, query]);

  // Restore focus to TV voice button only AFTER Home grid commit & paint have settled
  useEffect(() => {
    if (!pendingVoiceFocusAfterCancelRef.current) return;
    if (searching || searched || activeTab !== 'found' || restoreNoveltyDomId) return;

    let cancelled = false;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      if (resultsAreaRef.current) {
        resultsAreaRef.current.scrollTop = 0;
      }
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;

      raf2 = requestAnimationFrame(() => {
        if (cancelled || !pendingVoiceFocusAfterCancelRef.current) return;
        pendingVoiceFocusAfterCancelRef.current = false;
        if (isSearchingRef.current || isSearchedRef.current || activeTabRef.current !== 'found') return;
        if ((document.documentElement.getAttribute('data-device') || 'tv') !== 'tv') return;
        const voiceBtn =
          document.getElementById('tv-voice-search-btn') ||
          document.querySelector<HTMLButtonElement>('.tv-voice-btn');
        voiceBtn?.focus({ preventScroll: true });
      });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [searching, searched, activeTab, restoreNoveltyDomId]);

  // Execute Search
  const handleSearch = async (customQuery?: string, isAutoRetry = false, fromNovelty = false) => {
    pendingVoiceFocusAfterCancelRef.current = false;
    clearVoiceFocusTimers();
    setIsSelectMode(false);
    setSelectedTorrentIds(new Set());
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const rawQ = (customQuery ?? query).trim();
    if (!rawQ) return;

    // Fast synchronous voice / typo normalization (0ms)
    const normalizedQ = voiceCorrector.normalizeFast(rawQ);
    const q = normalizedQ || rawQ;

    // Extract year from query if user explicitly typed e.g. "Майор Пэйн 1995"
    const matchYear = q.match(/\b(19\d{2}|20\d{2})\b/);
    const qYear = matchYear ? parseInt(matchYear[1], 10) : undefined;

    // Parallel prefetch poster, country and native image during tracker search
    const movieInfoPrefetchPromise = posterService
      .resolveMovieInfo(q, qYear)
      .then(async (info) => {
        if (info?.url) {
          preloadPosterImage(info.url);
          await resolveNativeImageSrc(info.url).catch(() => {});
        }
        return info;
      })
      .catch(() => null);

    const countryPrefetchPromise = posterService.resolveCountry(q, qYear).catch(() => null);
    posterService.resolveRatings(q, qYear).catch(() => {});

    setQuery(q);
    if (!fromNovelty && !isAutoRetry) {
      isSearchFromNoveltyRef.current = false;
      setRestoreNoveltyDomId(null);
    }

    setActiveTab('found');
    const reqGen = ++searchGenerationRef.current;
    isSearchingRef.current = true;
    isSearchedRef.current = true;
    (window as any)._isSearching = true;
    AndroidBridge.setSearchSpinnerActive(true);
    setSearching(true);
    setSearched(true);
    setResults([]);
    resetFilters();
    enrichedYearsRef.current.clear();
    enrichedSeasonsRef.current.clear();
    setIsEnrichingYear(false);
    const updatedHistory = TVStorage.addHistory(q);
    setHistory(updatedHistory);

    const enabledProviders = settings.providers.filter((p) => p.enabled && p.id !== 'rutracker');
    const totalCount = enabledProviders.length || 4;
    const initialTrackerStates: Record<string, 'searching' | 'ok' | 'error'> = {};
    for (const p of enabledProviders) {
      initialTrackerStates[p.id] = 'searching';
    }
    setSearchProgress({
      completed: 0,
      total: totalCount,
      trackerStates: initialTrackerStates
    });

    const reqId = `${Date.now()}`;
    currentRequestId.current = reqId;

    try {
      const response = await searchEngine.search(
        {
          requestId: reqId,
          query: q,
          exact: false,
          contentType: 'all'
        },
        (payload) => {
          if (!isSearchingRef.current || searchGenerationRef.current !== reqGen || currentRequestId.current !== payload.requestId) return;
          if (payload.providerState) {
            setSearchProgress((prev) => {
              const updated = {
                ...prev.trackerStates,
                [payload.providerState.id]: payload.providerState.status
              };
              const doneCount = Object.values(updated).filter(
                (s) => s === 'ok' || s === 'error'
              ).length;
              return {
                completed: doneCount,
                total: prev.total,
                trackerStates: updated
              };
            });
          }
          if (payload.batch && payload.batch.length > 0) {
            posterService.enrichResultsWithKnownPosters(payload.batch);
          }
        }
      );

      if (isSearchingRef.current && searchGenerationRef.current === reqGen && currentRequestId.current === reqId) {
        const results = response.results || [];

        // 1. Apply parallel query poster & country prefetch with tight 300ms ceiling so slower TVs don't stall
        const [queryMovieInfo, queryCountry] = await Promise.race([
          Promise.all([movieInfoPrefetchPromise, countryPrefetchPromise]),
          new Promise<[any, any]>((resolve) =>
            setTimeout(
              () => resolve([null, posterService.getCachedCountry(q, qYear) || null]),
              300
            )
          )
        ]);

        if (queryMovieInfo?.url) {
          const normQ = q.trim().toLowerCase();
          for (const it of results) {
            if (!it.posterUrl) {
              const itTitleNorm = (it.title || '').trim().toLowerCase();
              const hasMatchingAlt = (it.alternativeTitles || []).some(
                (alt) => alt.trim().toLowerCase() === normQ
              );
              // Only apply query poster if the release title actually corresponds to the searched movie
              if (itTitleNorm === normQ || itTitleNorm.includes(normQ) || normQ.includes(itTitleNorm) || hasMatchingAlt) {
                // STRICT YEAR & TYPE ENFORCEMENT:
                // Never apply a movie poster to a series/reality release (or vice versa), even within +/- 1 year!
                const isYearCompatible = (queryMovieInfo.year && it.year)
                  ? Math.abs(it.year - queryMovieInfo.year) <= 1
                  : !it.year; // If item has no year, okay to use query poster
                const isTypeCompatible =
                  !queryMovieInfo.contentType ||
                  !it.contentType ||
                  (queryMovieInfo.contentType === 'movie') === (it.contentType === 'movie');

                if (isYearCompatible && isTypeCompatible) {
                  it.posterUrl = queryMovieInfo.url;
                  if (!it.country && (queryMovieInfo.country || queryCountry)) {
                    it.country = queryMovieInfo.country || queryCountry;
                  }
                }
              }
            }
          }
        }
        if (queryCountry) {
          for (const it of results) {
            if (!it.country) {
              const isYearCompatible = (queryMovieInfo?.year && it.year)
                ? Math.abs(it.year - queryMovieInfo.year) <= 1
                : !it.year;
              const isTypeCompatible =
                !queryMovieInfo?.contentType ||
                !it.contentType ||
                (queryMovieInfo.contentType === 'movie') === (it.contentType === 'movie');
              if (isYearCompatible && isTypeCompatible) {
                it.country = queryCountry;
              }
            }
          }
        }

        // 2. Instant cross-pollination from TorrentKino & internal title/country cache (0ms)
        posterService.enrichResultsWithKnownPosters(results);

        // 3. Wait briefly (max 500ms) for first 6 posters ONLY in grid view; in list view show results immediately!
        if (viewMode === 'grid') {
          const topVisible = results.slice(0, 6);
          const missingTop = topVisible.filter((it) => !it.posterUrl);
          if (missingTop.length > 0) {
            await posterService.preloadResultsPosters(topVisible, 500);
            posterService.enrichResultsWithKnownPosters(results);
          }

          const visibleWithPosters = topVisible.filter((it) => it.posterUrl);
          if (visibleWithPosters.length > 0) {
            const nativeResolvePromises = visibleWithPosters.map((it) =>
              resolveNativeImageSrc(it.posterUrl).catch(() => it.posterUrl)
            );
            await Promise.race([
              Promise.all(nativeResolvePromises),
              new Promise((resolve) => setTimeout(resolve, 350))
            ]);
          }
        }

        if (!isSearchingRef.current || searchGenerationRef.current !== reqGen || currentRequestId.current !== reqId) return;

        if (results.length === 0 && !isAutoRetry) {
          try {
            const corrected = await voiceCorrector.correctVoiceQuery(q);
            if (corrected && corrected.trim() && corrected.toLowerCase() !== q.toLowerCase()) {
              handleSearch(corrected.trim(), true);
              return;
            }
          } catch {}
        }

        isSearchingRef.current = false;
        (window as any)._isSearching = false;
        AndroidBridge.setSearchSpinnerActive(false);
        setSearching(false);
        setVisibleResultLimit(45);
        setResults(results);

        // Smooth concurrency-limited rating prefetch for top unique results BEFORE offscreen poster batch saturates WebView sockets
        prefetchRatingsBatch(results.slice(0, 45), 24, reqGen);

        // Defer background poster & country enrichment in small batches so UI renders and cancels instantaneously
        setTimeout(async () => {
          if (searchGenerationRef.current !== reqGen || currentRequestId.current !== reqId) return;

          const backgroundFirstBatch = results.slice(0, 15);
          if (backgroundFirstBatch.some((it) => !it.posterUrl || !it.country)) {
            await posterService.preloadResultsPosters(backgroundFirstBatch, 2500).catch(() => {});
            if (searchGenerationRef.current !== reqGen) return;
            posterService.enrichResultsWithKnownPosters(results);
          }

          const seenOffscreen = new Set<string>();
          const offscreenTargets = results.slice(15, 50).filter((it) => {
            const key = `${(it.title || '').toLowerCase()}:${it.year ?? ''}`;
            if (seenOffscreen.has(key)) return false;
            seenOffscreen.add(key);
            return !it.posterUrl || !it.country;
          });

          for (let i = 0; i < offscreenTargets.length; i += 3) {
            if (searchGenerationRef.current !== reqGen || currentRequestId.current !== reqId) return;
            const batch = offscreenTargets.slice(i, i + 3);
            await Promise.allSettled(
              batch.map(async (it) => {
                if (searchGenerationRef.current !== reqGen) return;
                if (!it.posterUrl) {
                  const u = await posterService
                    .resolvePoster(it.title, it.year, it.pageUrl, it.contentType, it.season, it.alternativeTitles)
                    .catch(() => null);
                  if (u && searchGenerationRef.current === reqGen) {
                    it.posterUrl = u;
                    preloadPosterImage(u);
                    resolveNativeImageSrc(u).catch(() => {});
                  }
                } else {
                  preloadPosterImage(it.posterUrl);
                  resolveNativeImageSrc(it.posterUrl).catch(() => {});
                }
                if (!it.country && searchGenerationRef.current === reqGen) {
                  const c = await posterService
                    .resolveCountry(it.title, it.year, it.contentType, it.alternativeTitles)
                    .catch(() => null);
                  if (c && searchGenerationRef.current === reqGen) it.country = c;
                }
              })
            );
          }
        }, 250);
      }
    } catch (err: any) {
      (window as any)._isSearching = false;
      if (!isSearchingRef.current || searchGenerationRef.current !== reqGen || currentRequestId.current !== reqId) return;
      showToast(err.message || 'Ошибка поиска');
    } finally {
      (window as any)._isSearching = false;
      if (isSearchingRef.current && searchGenerationRef.current === reqGen && currentRequestId.current === reqId) {
        isSearchingRef.current = false;
        AndroidBridge.setSearchSpinnerActive(false);
        setSearching(false);
      }
    }
  };

  // Keep native Android layer aware when the Cancel Search spinner is the top-most interactive UI
  useEffect(() => {
    const isSpinnerTopMost = Boolean(
      searching &&
      activeTab === 'found' &&
      !settingsOpen &&
      !voiceOpen &&
      !updateModalOpen &&
      !selectedItem &&
      !selectedNovelty &&
      !yearDropdownOpen &&
      !seasonModalOpen &&
      !historyItemToDelete
    );
    AndroidBridge.setSearchSpinnerActive(isSpinnerTopMost);
    return () => {
      if (isSpinnerTopMost) {
        AndroidBridge.setSearchSpinnerActive(false);
      }
    };
  }, [
    searching,
    activeTab,
    settingsOpen,
    voiceOpen,
    updateModalOpen,
    selectedItem,
    selectedNovelty,
    yearDropdownOpen,
    seasonModalOpen,
    historyItemToDelete,
  ]);

  // Automatically focus the Quality filter pill when search completes with results
  useEffect(() => {
    if (!searching && searched && activeTab === 'found' && results.length > 0) {
      const focusQualityFilter = () => {
        const device = document.documentElement.getAttribute('data-device') || 'tv';
        const inputMode = document.documentElement.getAttribute('data-input') || 'dpad';
        if (device !== 'tv' && inputMode !== 'dpad') return true;
        if (settingsOpen || voiceOpen || updateModalOpen || selectedItem || selectedNovelty || yearDropdownOpen || seasonModalOpen || historyItemToDelete) {
          return true;
        }
        const active = document.activeElement;
        if (
          active &&
          active !== document.body &&
          active !== document.documentElement &&
          (active.closest('.tv-filters-wrapper') ||
            active.closest('.tv-results-area') ||
            active.classList.contains('tv-pill') ||
            active.classList.contains('tv-card') ||
            active.classList.contains('tv-row-item'))
        ) {
          return true;
        }

        const qualityGroup = document.querySelector('.tv-quality-filter-group');
        const filterBtn =
          qualityGroup?.querySelector<HTMLButtonElement>('.tv-pill.active:not([disabled])') ||
          qualityGroup?.querySelector<HTMLButtonElement>('#tv-first-filter-quality:not([disabled])') ||
          qualityGroup?.querySelector<HTMLButtonElement>('.tv-pill:not([disabled])') ||
          document.getElementById('tv-first-filter-quality');

        if (filterBtn && !filterBtn.hasAttribute('disabled')) {
          filterBtn.focus({ preventScroll: true });
          return document.activeElement === filterBtn;
        }
        return false;
      };

      focusQualityFilter();
      const t1 = setTimeout(focusQualityFilter, 60);
      const t2 = setTimeout(focusQualityFilter, 180);
      const t3 = setTimeout(focusQualityFilter, 400);
      const t4 = setTimeout(focusQualityFilter, 750);

      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
        clearTimeout(t3);
        clearTimeout(t4);
      };
    }
  }, [searching, searched, activeTab, results.length]);

  const handleSearchFromNovelty = (searchQuery: string) => {
    // Keep the current page's image requests warm while search results are open.
    document.querySelectorAll<HTMLImageElement>('.tv-novelties-grid .tv-novelty-poster-img').forEach((img) => {
      const rect = img.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight) {
        preloadPosterImage(img.currentSrc || img.src, 12000, 'high').catch(() => {});
      }
    });
    isSearchFromNoveltyRef.current = true;
    savedNoveltyScrollTopRef.current = resultsAreaRef.current?.scrollTop ?? 0;
    if (selectedNovelty) {
      lastFocusedNoveltyIdRef.current = selectedNovelty.id;
      lastFocusedNoveltyDomIdRef.current = `novelty-item-${selectedNovelty.mediaType}-${selectedNovelty.id}`;
    }
    if (selectedNovelty?.country) {
      posterService.cacheCountry(searchQuery, selectedNovelty.country, selectedNovelty.year);
    }
    selectedNoveltyRef.current = null;
    setSelectedNovelty(null);
    setQuery(searchQuery);
    setActiveTab('found');
    handleSearch(searchQuery, false, true);
  };

  // Voice Search Handler
  const handleVoiceSearch = () => {
    // Prevent trailing keyup/click from cancelling search from accidentally triggering voice search
    if (Date.now() - justCancelledSearchTimeRef.current < 450) {
      return;
    }
    lastVoiceSearchTimeRef.current = Date.now();
    warmupSearchConnections();
    if (voiceReadyTimerRef.current) {
      clearTimeout(voiceReadyTimerRef.current);
      voiceReadyTimerRef.current = null;
    }

    setVoiceError(null);
    setRecognizedVoiceText(null);
    setVoiceReady(false);
    setVoiceOpen(true);

    // Fallback safety timer only if native onReady callback doesn't fire
    voiceReadyTimerRef.current = setTimeout(() => {
      setVoiceReady(true);
    }, 2800);

    SpeechService.startListening({
      onReady: () => {
        if (voiceReadyTimerRef.current) {
          clearTimeout(voiceReadyTimerRef.current);
          voiceReadyTimerRef.current = null;
        }
        setVoiceReady(true);
      },
      onResult: async (spokenText) => {
        if (voiceReadyTimerRef.current) {
          clearTimeout(voiceReadyTimerRef.current);
          voiceReadyTimerRef.current = null;
        }
        setVoiceReady(true);
        // Instant synchronous normalization (0ms) so correct title shows on screen immediately
        const fastQuery = voiceCorrector.normalizeFast(spokenText);
        setRecognizedVoiceText(fastQuery);
        setQuery(fastQuery);

        const t0 = Date.now();
        let finalQuery = fastQuery;
        try {
          const deepCorrectionPromise = voiceCorrector.correctVoiceQuery(fastQuery);
          const timeoutPromise = new Promise<string>((resolve) => setTimeout(() => resolve(fastQuery), 800));
          const corrected = await Promise.race([deepCorrectionPromise, timeoutPromise]);
          if (corrected && corrected.trim() && corrected.toLowerCase() !== fastQuery.toLowerCase()) {
            finalQuery = corrected.trim();
            setRecognizedVoiceText(finalQuery);
            setQuery(finalQuery);
          }
        } catch {}

        const remainingDelay = Math.max(100, 500 - (Date.now() - t0));
        setTimeout(() => {
          clearVoiceFocusTimers();
          handleCloseVoice(false);
          handleSearch(finalQuery);
        }, remainingDelay);
      },
      onError: (_err) => {
        if (voiceReadyTimerRef.current) {
          clearTimeout(voiceReadyTimerRef.current);
          voiceReadyTimerRef.current = null;
        }
        clearVoiceFocusTimers();
        handleCloseVoice(true);
        showToast('Речь не распознана');
      },
      onEnd: () => {
        // Closed on timeout or cancel
      }
    });
  };

  // Filter & Sort Engine
  const filterAndSort = (items: TorrentResult[], isWatchHistory = false) => {
    let list = [...filterByQualityAndRange(items)];

    // Year Filter
    if (selectedYear !== 'all') {
      list = list.filter((item) => {
        if (item.year === selectedYear) return true;
        if (item.year && item.yearEnd && selectedYear >= item.year && selectedYear <= item.yearEnd) return true;
        return false;
      });
    }

    // Season Filter (Active only for series)
    if (selectedSeason !== 'all') {
      list = list.filter((item) => {
        if (item.season === selectedSeason) return true;
        if (
          item.season !== undefined &&
          item.seasonEnd !== undefined &&
          selectedSeason >= item.season &&
          selectedSeason <= item.seasonEnd
        ) {
          return true;
        }
        return false;
      });
    }

    // Sort
    if (sortField === 'relevance') {
      if (isWatchHistory) {
        // In Watch History: preserve strict chronological watch order (newest watched first)
        return sortDirection === 'asc' ? [...list].reverse() : list;
      }
      // Search results come out of searchEngine.search already interleaved with sortDirection === 'desc'.
      // Skip redundant O(N log N) re-interleaving when no filters changed the default order.
      const isDefaultUnfilteredFound =
        items === results &&
        sortDirection === 'desc' &&
        selectedResolution === 'all' &&
        selectedRange === 'all' &&
        selectedYear === 'all' &&
        selectedSeason === 'all';
      if (isDefaultUnfilteredFound) {
        return items;
      }
      return interleaveResultsByProvider(list, sortDirection);
    }

    const mult = sortDirection === 'asc' ? 1 : -1;
    list.sort((a, b) => {
      if (sortField === 'seeds') {
        return ((a.seeds ?? 0) - (b.seeds ?? 0)) * mult;
      }
      if (sortField === 'size') {
        return ((a.sizeBytes ?? 0) - (b.sizeBytes ?? 0)) * mult;
      }
      if (sortField === 'published') {
        return (a.publishedAt || '').localeCompare(b.publishedAt || '') * mult;
      }
      if (sortField === 'title') {
        return a.title.localeCompare(b.title) * mult;
      }
      return 0;
    });

    return list;
  };

  const filteredFound = useMemo(
    () => filterAndSort(results, false),
    [results, selectedResolution, selectedRange, selectedYear, selectedSeason, sortField, sortDirection]
  );

  const filteredHistory = useMemo(
    () => filterAndSort(watchHistory, true),
    [watchHistory, selectedResolution, selectedRange, selectedYear, selectedSeason, sortField, sortDirection]
  );

  const filteredFavorites = useMemo(
    () => filterAndSort(favorites, false),
    [favorites, selectedResolution, selectedRange, selectedYear, selectedSeason, sortField, sortDirection]
  );

  const displayedResults =
    activeTab === 'found' ? filteredFound : activeTab === 'history' ? filteredHistory : filteredFavorites;
  displayedLenRef.current = displayedResults.length;
  displayedResultsRef.current = displayedResults;

  useEffect(() => {
    setVisibleResultLimit(45);
    if (displayedResults.length > 0) {
      prefetchRatingsBatch(displayedResults.slice(0, 45), 20);
    }
  }, [activeTab, selectedResolution, selectedRange, selectedYear, selectedSeason, sortField, sortDirection, results, prefetchRatingsBatch]);

  useEffect(() => {
    tvJumpReturnRef.current = null;
    if (resultsAreaRef.current && resultsAreaRef.current.scrollTop !== 0) {
      resultsAreaRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [selectedResolution, selectedRange, selectedYear, selectedSeason, sortField, sortDirection]);

  const handleJumpFromResultToSettings = useCallback((item: TorrentResult) => {
    tvJumpReturnRef.current = { itemId: item.id, target: 'settings' };
    const settingsBtn = document.querySelector<HTMLButtonElement>('.tv-settings-icon-btn');
    settingsBtn?.focus({ preventScroll: true });
  }, []);

  const handleJumpFromResultToQualityFilter = useCallback((item: TorrentResult) => {
    tvJumpReturnRef.current = { itemId: item.id, target: 'filter' };
    const filterTarget = document.querySelector<HTMLElement>(
      '.tv-quality-filter-group .tv-pill.active, #tv-first-filter-quality'
    );
    filterTarget?.focus({ preventScroll: true });
  }, []);

  const handleTryReturnFromJump = useCallback((): boolean => {
    if (document.documentElement.getAttribute('data-device') !== 'tv') return false;
    const saved = tvJumpReturnRef.current;
    if (!saved) return false;
    tvJumpReturnRef.current = null;
    restoreTorrentFocus(saved.itemId);
    return true;
  }, []);

  const handleRestoreNoveltiesComplete = useCallback(() => {
    setRestoreNoveltyDomId(null);
  }, []);

  const handleToggleFavorite = (item: TorrentResult) => {
    if (!item.posterUrl) {
      const cached = posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles);
      if (cached) item.posterUrl = cached;
    }
    if (!item.country) {
      const cachedCountry = posterService.getCachedCountry(item.title, item.year, item.alternativeTitles);
      if (cachedCountry) item.country = cachedCountry;
    }
    const { isFavorite, favorites: updated } = TVStorage.toggleFavorite(item);
    setFavorites(updated);
    showToast(isFavorite ? 'Раздача добавлена в Избранное ❤️' : 'Раздача удалена из Избранного');
  };

  // Actions
  const launchingTorrServerRef = useRef(false);

  const ensureMagnetResolved = async (item: TorrentResult): Promise<string | null> => {
    return resolveTorrentMagnet(item);
  };

  const handlePlayTorrServer = async (item: TorrentResult) => {
    if (launchingTorrServerRef.current) return;
    launchingTorrServerRef.current = true;

    try {
      lastFocusedTorrentIdRef.current = item.id;
      if (!item.posterUrl) {
        const cached = posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles);
        if (cached) item.posterUrl = cached;
      }
      if (!item.country) {
        const cachedCountry = posterService.getCachedCountry(item.title, item.year, item.alternativeTitles);
        if (cachedCountry) item.country = cachedCountry;
      }

      const hadMagnetReady = Boolean(item.magnetUrl && item.magnetUrl.startsWith('magnet:?'));
      if (!hadMagnetReady) {
        showToast('Получение magnet-ссылки...');
      }

      const magnet = (await ensureMagnetResolved(item)) || item.magnetUrl;
      if (!magnet) {
        showToast('Не удалось получить magnet-ссылку для этой раздачи');
        return;
      }

      // Launch TorrServer intent FIRST before heavy storage serialization & React state updates
      showToast('Отправка в TorrServer...');
      const res = await AndroidBridge.playInTorrServer(
        settings.torrserverUrl || 'http://localhost:8090',
        item,
        magnet
      );
      if (res.ok) {
        showToast('Запуск потокового воспроизведения в плеере');
      } else {
        showToast(res.error || 'Ошибка связи с TorrServer');
      }

      // Persist watch history & item metadata right after launch dispatch
      setTimeout(() => {
        if (magnet && (!item.dynamicRange || item.dynamicRange === 'unknown')) {
          const dn = extractDnFromMagnet(magnet);
          if (dn) {
            const range = hasExplicitSdr(dn) ? 'sdr' : extractDynamicRange(dn);
            if (range && range !== 'unknown') {
              item.dynamicRange = range;
              try {
                localStorage.setItem(`tf_range_v6_${item.id}`, range);
              } catch {}
            }
          }
        }
        const updatedHistory = TVStorage.addWatchHistory(item);
        setWatchHistory(updatedHistory);
        TVStorage.updateItemMetadata(
          item.id,
          { magnetUrl: magnet, posterUrl: item.posterUrl, country: item.country, dynamicRange: item.dynamicRange },
          item.title,
          item.year
        );
      }, 0);
    } finally {
      launchingTorrServerRef.current = false;
    }
  };

  const handleOpenMagnet = async (item: TorrentResult) => {
    lastFocusedTorrentIdRef.current = item.id;
    if (!item.posterUrl) {
      const cached = posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles);
      if (cached) item.posterUrl = cached;
    }
    if (!item.country) {
      const cachedCountry = posterService.getCachedCountry(item.title, item.year, item.alternativeTitles);
      if (cachedCountry) item.country = cachedCountry;
    }
    // Add to watch history when opened in external player / torrent app
    const updatedHistory = TVStorage.addWatchHistory(item);
    setWatchHistory(updatedHistory);

    showToast('Получение magnet-ссылки...');
    const magnet = await ensureMagnetResolved(item);
    if (!magnet) {
      showToast('Magnet-ссылка недоступна для этого релиза');
      return;
    }
    TVStorage.updateItemMetadata(
      item.id,
      { magnetUrl: magnet, posterUrl: item.posterUrl, country: item.country, dynamicRange: item.dynamicRange },
      item.title,
      item.year
    );
    await AndroidBridge.openMagnet(magnet);
    showToast('Ссылка открыта в торрент-клиенте');
    handleCloseActionModal();
  };

  const handleCopyMagnet = async (item: TorrentResult) => {
    showToast('Получение magnet-ссылки...');
    const magnet = await ensureMagnetResolved(item);
    if (!magnet) {
      showToast('Magnet-ссылка отсутствует');
      return;
    }
    TVStorage.updateItemMetadata(
      item.id,
      { magnetUrl: magnet, posterUrl: item.posterUrl, country: item.country, dynamicRange: item.dynamicRange },
      item.title,
      item.year
    );
    await AndroidBridge.copyToClipboard(magnet);
    showToast('Magnet-ссылка скопирована в буфер обмена 📋');
  };

  const handleOpenPage = (item: TorrentResult) => {
    if (item.pageUrl) {
      const opened = AndroidBridge.openExternalUrl(item.pageUrl);
      if (!opened) {
        showToast('Чтобы выполнить это действие, установите браузер!');
      }
    }
  };

  const handleSaveSettings = (newSettings: AppSettings) => {
    tvJumpReturnRef.current = null;
    const prevBypassActive = settings.bypassBlocking !== false;
    const nextBypassActive = newSettings.bypassBlocking !== false;
    const bypassChanged = nextBypassActive !== prevBypassActive;
    const prevCatalog = TVStorage.getNoveltiesCatalogSource(settings);
    const nextCatalog = TVStorage.getNoveltiesCatalogSource(newSettings);
    const sourceChanged = prevCatalog !== nextCatalog;
    setSettings(newSettings);
    TVStorage.saveSettings(newSettings);
    if (newSettings.uiScaleMode) {
      localStorage.setItem('tv_ui_scale_mode', newSettings.uiScaleMode);
    }
    if (newSettings.uiDeviceMode) {
      if (newSettings.uiDeviceMode === 'auto') {
        localStorage.removeItem('tv_ui_device_mode');
      } else {
        localStorage.setItem('tv_ui_device_mode', newSettings.uiDeviceMode);
      }
    }
    const devMode = AndroidBridge.applyDeviceLayoutAttributes();
    const is720p = devMode === 'tv' && AndroidBridge.is720pScreen();
    if (is720p) {
      document.body.classList.add('tv-mode-720p');
      document.documentElement.classList.add('tv-mode-720p');
    } else {
      document.body.classList.remove('tv-mode-720p');
      document.documentElement.classList.remove('tv-mode-720p');
    }
    window.dispatchEvent(new Event('tv-device-mode-changed'));
    if (bypassChanged || sourceChanged) {
      clearNoveltiesSessionSnapshot();
      posterService.clearRussianPosterCache();
      noveltiesService.clearCache();
    }
    // 1. Сначала уведомление о сохранении настроек
    showToast('Настройки сохранены', 2000);

    // 2. А через секунду — уведомление о смене активного каталога
    if (sourceChanged || bypassChanged) {
      const sourceName =
        nextCatalog === 'filmru' ? 'Film.ru' : nextCatalog === 'torrentkino' ? 'TorrentKino' : 'TMDb';
      setTimeout(() => {
        showToast(`Выбран каталог ${sourceName}`, 2000);
      }, 1000);
    }
  };

  const handleClearHistory = () => {
    TVStorage.clearHistory();
    setHistory([]);
    showToast('История поиска очищена', 2000);
  };

  const handleClearWatchHistory = () => {
    TVStorage.clearWatchHistory();
    setWatchHistory([]);
    setSelectedTorrentIds(new Set());
    setIsSelectMode(false);
    showToast('История просмотров очищена', 2000);
  };

  const handleTabChange = (tab: 'found' | 'history' | 'favorites') => {
    tvJumpReturnRef.current = null;
    if (tab !== activeTabRef.current) {
      pendingTabScrollRef.current = true;
    } else {
      resultsAreaRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }
    setVisibleResultLimit(45);
    setActiveTab(tab);
    setIsSelectMode(false);
    setSelectedTorrentIds(new Set());
    if (tab === 'favorites' || tab === 'history') {
      resetFilters();
      if (tab === 'favorites') {
        const favs = TVStorage.getFavorites();
        for (const it of favs) {
          if (it.posterUrl) {
            preloadPosterImage(it.posterUrl);
          }
        }
        setFavorites(favs);
        const missing = favs.filter((it) => !it.posterUrl);
        if (missing.length > 0) {
          posterService
            .preloadResultsPosters(missing, 2500)
            .then(() => {
              let changed = false;
              for (const it of favs) {
                if (it.posterUrl) {
                  TVStorage.updateItemMetadata(it.id, { posterUrl: it.posterUrl, country: it.country }, it.title, it.year);
                  changed = true;
                }
              }
              if (changed) {
                setFavorites([...favs]);
              }
            })
            .catch(() => {});
        }
      } else if (tab === 'history') {
        const hist = TVStorage.getWatchHistory();
        for (const it of hist) {
          if (it.posterUrl) {
            preloadPosterImage(it.posterUrl);
          }
        }
        setWatchHistory(hist);
        const missing = hist.filter((it) => !it.posterUrl);
        if (missing.length > 0) {
          posterService
            .preloadResultsPosters(missing, 2500)
            .then(() => {
              let changed = false;
              for (const it of hist) {
                if (it.posterUrl) {
                  TVStorage.updateItemMetadata(it.id, { posterUrl: it.posterUrl, country: it.country }, it.title, it.year);
                  changed = true;
                }
              }
              if (changed) {
                setWatchHistory([...hist]);
              }
            })
            .catch(() => {});
        }
      }
    }
  };

  const handleToggleSelectTorrent = useCallback((item: TorrentResult) => {
    setSelectedTorrentIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) {
        next.delete(item.id);
      } else {
        next.add(item.id);
      }
      return next;
    });
  }, []);

  const selectModeOpenedAtRef = useRef<number>(0);
  const awaitingLongPressReleaseRef = useRef<boolean>(false);
  const longPressReleasedAtRef = useRef<number>(0);

  const handleLongPressTorrent = useCallback((item: TorrentResult) => {
    if (activeTabRef.current === 'history') {
      lastFocusedTorrentIdRef.current = item.id;
      selectModeOpenedAtRef.current = Date.now();
      awaitingLongPressReleaseRef.current = true;
      longPressReleasedAtRef.current = 0;

      const onOkKeyUp = (ev: KeyboardEvent) => {
        if (
          ev.key === 'Enter' ||
          ev.key === 'Select' ||
          ev.key === 'Ok' ||
          ev.key === ' ' ||
          ev.keyCode === 13 ||
          ev.keyCode === 23 ||
          ev.keyCode === 66
        ) {
          ev.preventDefault();
          ev.stopPropagation();
          awaitingLongPressReleaseRef.current = false;
          longPressReleasedAtRef.current = Date.now();
          window.removeEventListener('keyup', onOkKeyUp, true);
        }
      };
      window.addEventListener('keyup', onOkKeyUp, true);
      // Fallback in case long-press was triggered via pointer/contextmenu (no keyup)
      setTimeout(() => {
        if (awaitingLongPressReleaseRef.current && Date.now() - selectModeOpenedAtRef.current >= 2200) {
          awaitingLongPressReleaseRef.current = false;
          longPressReleasedAtRef.current = Date.now() - 200;
          window.removeEventListener('keyup', onOkKeyUp, true);
        }
      }, 2250);

      setIsSelectMode(true);
      setSelectedTorrentIds(new Set([item.id]));
      if ((document.documentElement.getAttribute('data-device') || 'tv') === 'tv') {
        setTimeout(() => {
          document.querySelector<HTMLButtonElement>('.tv-selection-delete-btn')?.focus({ preventScroll: true });
        }, 60);
      }
    }
  }, []);

  const handleDeleteSelected = () => {
    if (awaitingLongPressReleaseRef.current) return;
    if (longPressReleasedAtRef.current > 0 && Date.now() - longPressReleasedAtRef.current < 180) return;
    if (selectedTorrentIds.size === 0) return;

    const currentList = displayedResults;
    const deletedId = lastFocusedTorrentIdRef.current;
    const deletedIdx = currentList.findIndex((it) => it.id === deletedId);

    const ids = Array.from(selectedTorrentIds);
    justDeletedAtRef.current = Date.now();
    const updated = TVStorage.removeWatchHistory(ids);
    setWatchHistory(updated);
    setSelectedTorrentIds(new Set());
    setIsSelectMode(false);
    showToast(`Удалено из истории: ${ids.length}`);

    const remainingList = currentList.filter((it) => !ids.includes(it.id));
    const nextItem =
      remainingList.length > 0
        ? remainingList[Math.min(Math.max(0, deletedIdx), remainingList.length - 1)]
        : null;
    const nextTargetId = nextItem?.id || null;
    lastFocusedTorrentIdRef.current = nextTargetId;

    const restoreAfterDelete = () => {
      if ((document.documentElement.getAttribute('data-device') || 'tv') !== 'tv') return;
      if (nextTargetId) {
        restoreTorrentFocus(nextTargetId);
      } else {
        const activeTabBtn =
          document.querySelector<HTMLButtonElement>('.tv-section-tab-btn.active') ||
          document.querySelectorAll<HTMLButtonElement>('.tv-section-tab-btn')[1];
        activeTabBtn?.focus({ preventScroll: true });
      }
    };
    requestAnimationFrame(restoreAfterDelete);
    setTimeout(restoreAfterDelete, 40);
    setTimeout(restoreAfterDelete, 150);
  };

  const handleCancelSelectMode = () => {
    const targetId = lastFocusedTorrentIdRef.current;
    awaitingLongPressReleaseRef.current = false;
    setSelectedTorrentIds(new Set());
    setIsSelectMode(false);
    requestAnimationFrame(() => restoreTorrentFocus(targetId));
    setTimeout(() => restoreTorrentFocus(targetId), 40);
    setTimeout(() => restoreTorrentFocus(targetId), 150);
  };

  return (
    <div className="tv-app-container theme-dark">
      {/* Top Header with Voice, Input, Settings */}
      <TVHeader
        query={query}
        setQuery={setQuery}
        onSearch={() => handleSearch()}
        onVoiceClick={handleVoiceSearch}
        onOpenSettings={() => setSettingsOpen(true)}
        onSettingsArrowDown={handleTryReturnFromJump}
        onToast={showToast}
        onHideToast={hideToast}
        history={history}
        searching={searching}
      />

      {/* History Chips (always render container so novelties never shift layout) */}
      {!searched && activeTab === 'found' && (
        <div className="tv-history-row" ref={historyRowRef}>
          <span className="tv-history-label">Недавние:</span>
          {history.length > 0 ? (
            history.slice(0, 15).map((q, idx, arr) => (
              <TVHistoryChip
                key={`${q}-${idx}`}
                query={q}
                index={idx}
                total={arr.length}
                onSelect={(searchQ) => handleSearch(searchQ)}
                onLongPress={(delQ) => { historyItemToDeleteIndexRef.current = idx; setHistoryItemToDelete(delQ); }}
                onFocusChip={ensureChipVisible}
                onNavigateRight={() => {
                  if (idx < arr.length - 1) {
                    const chips = Array.from(document.querySelectorAll<HTMLElement>('.tv-history-chip'));
                    const nextChip = chips[idx + 1];
                    if (nextChip) {
                      nextChip.focus({ preventScroll: true });
                    }
                  }
                }}
                onNavigateLeft={() => {
                  if (idx > 0) {
                    const chips = Array.from(document.querySelectorAll<HTMLElement>('.tv-history-chip'));
                    const prevChip = chips[idx - 1];
                    if (prevChip) {
                      prevChip.focus({ preventScroll: true });
                    }
                  }
                }}
                onNavigateDown={() => {
                  const target = document.querySelector<HTMLElement>(
                    '.tv-section-tab-btn.active, .tv-section-tab-btn, .tv-novelties-tab.is-active, .tv-novelties-tab, .tv-novelties-refresh-btn, .tv-novelty-card'
                  );
                  target?.focus({ preventScroll: true });
                }}
                onNavigateUp={() => {
                  const target = document.querySelector<HTMLElement>('.tv-search-input, .tv-voice-btn');
                  target?.focus({ preventScroll: true });
                }}
              />
            ))
          ) : (
            <div className="tv-history-empty-container">
              {Array.from({ length: 6 }).map((_, i) => (
                <span key={i} className="tv-history-empty-text">
                  история поиска пуста
                </span>
              ))}
            </div>
          )}
          {history.length > 0 && (
            <div className="tv-history-end-spacer" style={{ width: 400, minWidth: 400, flexShrink: 0 }} />
          )}
        </div>
      )}

      {/* Filter Row with Quality, HDR, Year, Sections & Sort */}
      <TVFilters
        selectedResolution={selectedResolution}
        setSelectedResolution={setSelectedResolution}
        selectedRange={selectedRange}
        setSelectedRange={setSelectedRange}
        availableYears={availableYears}
        selectedYear={selectedYear}
        onOpenYearModal={() => setYearDropdownOpen(true)}
        availableSeasons={availableSeasons}
        selectedSeason={selectedSeason}
        isSeriesActive={isSeriesSearch}
        onOpenSeasonModal={() => setSeasonModalOpen(true)}
        sortField={sortField}
        setSortField={setSortField}
        sortDirection={sortDirection}
        setSortDirection={setSortDirection}
        viewMode={viewMode}
        setViewMode={handleSetViewMode}
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        foundCount={filteredFound.length}
        historyCount={watchHistory.length}
        favoritesCount={favorites.length}
        disabledTorrentFilters={activeTab === 'found' && (!searched || searching)}
        onFilterArrowDown={handleTryReturnFromJump}
      />

      {/* Main Content Area */}
      <main
        ref={resultsAreaRef}
        inert={Boolean(selectedNovelty)}
        className={`tv-results-area ${
          (displayedResults.length === 0 && (activeTab !== 'found' || searched || searching)) ||
          (activeTab === 'found' && !searched && !searching && settings.showNovelties === false)
            ? 'is-empty'
            : ''
        }`}
        tabIndex={-1}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollLeft !== 0) {
            el.scrollLeft = 0;
          }
          if (visibleResultLimit < displayedResults.length) {
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 650) {
              setVisibleResultLimit((prev) => Math.min(displayedResults.length, prev + 45));
            }
          }
        }}
        onFocus={(e) => {
          if (e.target === e.currentTarget) {
            const firstItem = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(
              '.tv-novelties-tab.is-active, .tv-novelties-tab, .tv-novelties-refresh-btn, .tv-row-item, .tv-card, .tv-novelty-card'
            )).find((el) => el.offsetParent !== null);
            firstItem?.focus({ preventScroll: true });
          }
        }}
      >
        {settings.showNovelties !== false && (
          <div style={{ display: activeTab === 'found' && !searched && !searching ? 'block' : 'none' }}>
            <TVNoveltiesGrid
              key={`${settings.bypassBlocking !== false ? 'bypass' : 'direct'}-${TVStorage.getNoveltiesCatalogSource(settings)}`}
              onSelectMedia={handleOpenNovelty}
              onFocusItem={(id, domId) => {
                lastFocusedNoveltyIdRef.current = id;
                if (domId) {
                  lastFocusedNoveltyDomIdRef.current = domId;
                }
              }}
              onToast={showToast}
              bypassBlocking={settings.bypassBlocking}
              ruCatalogSource={settings.ruCatalogSource}
              noveltiesCatalog={TVStorage.getNoveltiesCatalogSource(settings)}
              noveltiesLayout={settings.noveltiesLayout === '2x9' ? '2x9' : '1x5'}
              isVisible={activeTab === 'found' && !searched && !searching}
              navigationBlocked={Boolean(selectedNovelty)}
              restoreScrollTop={restoreNoveltyDomId ? savedNoveltyScrollTopRef.current : null}
              restoreFocusDomId={restoreNoveltyDomId}
              onRestoreComplete={handleRestoreNoveltiesComplete}
            />
          </div>
        )}

        {activeTab === 'found' && !searched && !searching && settings.showNovelties === false && (
          <div className="tv-novelties-disabled-placeholder">
              <div className="tv-novelties-disabled-icon-wrap">
                <svg
                  className="tv-novelties-disabled-svg"
                  viewBox="0 0 96 96"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                >
                  <defs>
                    <linearGradient id="tfSearchGrad" x1="12" y1="12" x2="84" y2="84" gradientUnits="userSpaceOnUse">
                      <stop offset="0%" stopColor="#38bdf8" />
                      <stop offset="100%" stopColor="#818cf8" />
                    </linearGradient>
                    <linearGradient id="tfLensGrad" x1="20" y1="20" x2="60" y2="60" gradientUnits="userSpaceOnUse">
                      <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.25" />
                      <stop offset="100%" stopColor="#818cf8" stopOpacity="0.05" />
                    </linearGradient>
                    <filter id="tfGlow" x="0" y="0" width="96" height="96" filterUnits="userSpaceOnUse">
                      <feGaussianBlur stdDeviation="6" result="blur" />
                      <feComposite in="SourceGraphic" in2="blur" operator="over" />
                    </filter>
                  </defs>
                  {/* Outer Glow Circle */}
                  <circle cx="42" cy="42" r="28" fill="url(#tfLensGrad)" stroke="url(#tfSearchGrad)" strokeWidth="4.5" filter="url(#tfGlow)" />
                  {/* Subtle inner lens ring */}
                  <circle cx="42" cy="42" r="21" stroke="#38bdf8" strokeWidth="1.2" strokeOpacity="0.4" strokeDasharray="3 3" />
                  {/* Lens Light Reflection Arc */}
                  <path d="M 28 32 A 18 18 0 0 1 48 24" stroke="#ffffff" strokeWidth="2.5" strokeLinecap="round" strokeOpacity="0.75" />
                  {/* Sleek Ergonomic Handle */}
                  <path d="M 62 62 L 82 82" stroke="url(#tfSearchGrad)" strokeWidth="6" strokeLinecap="round" filter="url(#tfGlow)" />
                  <path d="M 68 68 L 78 78" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeOpacity="0.6" />
                </svg>
              </div>
              <div className="tv-novelties-disabled-line1">Введите название фильма/сериала</div>
              <div className="tv-novelties-disabled-line2">или озвучьте его в микрофон!</div>
            </div>
        )}

        {/* Circular Spinner shown while search is in progress */}
        {searching && activeTab === 'found' && (
          <TVSearchSpinner query={query} onCancel={handleCancelSearch} />
        )}

        {activeTab === 'found' && searched && !searching && filteredFound.length === 0 && (
          <div className="tv-empty-state">
            <span className="tv-empty-icon">🔍</span>
            <h2 className="tv-empty-title">Ничего не найдено</h2>
            <p className="tv-empty-desc">
              Попробуйте изменить запрос, снять фильтры по качеству или годам, либо проверьте активность трекеров в настройках.
            </p>
          </div>
        )}

        {activeTab === 'history' && filteredHistory.length === 0 && (
          <div className="tv-empty-state">
            <span className="tv-empty-icon">👁️</span>
            <h2 className="tv-empty-title">История просмотров пуста</h2>
            <p className="tv-empty-desc">
              Здесь будут отображаться раздачи, запущенные через кнопку «Смотреть онлайн»
            </p>
          </div>
        )}

        {activeTab === 'favorites' && filteredFavorites.length === 0 && (
          <div className="tv-empty-state">
            <span className="tv-empty-icon">❤️</span>
            <h2 className="tv-empty-title">В избранном пока пусто</h2>
            <p className="tv-empty-desc">
              Откройте любую найденную раздачу и нажмите «Добавить раздачу в избранное»
            </p>
          </div>
        )}

        {((activeTab === 'found' && searched && !searching) || activeTab !== 'found') && displayedResults.length > 0 && (
          viewMode === 'list' ? (
            /* NUM / LazyMediaTVDeluxe Style List (Столбик) */
            <div className="tv-results-list">
              {displayedResults.slice(0, visibleResultLimit).map((item, idx) => (
                <TVResultRow
                  key={item.id}
                  item={item}
                  index={idx}
                  onSelect={handleSelectItem}
                  onFocusItem={handleFocusResultItem}
                  isSelectMode={isSelectMode && selectedTorrentIds.has(item.id)}
                  isSelected={selectedTorrentIds.has(item.id)}
                  onToggleSelect={handleToggleSelectTorrent}
                  onLongPress={handleLongPressTorrent}
                  onLongPressArrowRight={handleJumpFromResultToSettings}
                  onLongPressArrowLeft={handleJumpFromResultToQualityFilter}
                />
              ))}
            </div>
          ) : (
            /* Grid Style Cards (Сетка) */
            <div
              className={`tv-results-grid${
                (document.documentElement.getAttribute('data-device') || 'tv') === 'tv' &&
                (() => {
                  const rows = Math.ceil(Math.min(displayedResults.length, visibleResultLimit) / 2);
                  return rows >= 3 && rows % 2 === 1;
                })()
                  ? ' has-odd-last-row'
                  : ''
              }`}
            >
              {displayedResults.slice(0, visibleResultLimit).map((item, idx) => (
                <TVResultCard
                  key={item.id}
                  item={item}
                  index={idx}
                  onSelect={handleSelectItem}
                  onFocusItem={handleFocusResultItem}
                  isSelectMode={isSelectMode && selectedTorrentIds.has(item.id)}
                  isSelected={selectedTorrentIds.has(item.id)}
                  onToggleSelect={handleToggleSelectTorrent}
                  onLongPress={handleLongPressTorrent}
                  onLongPressArrowRight={handleJumpFromResultToSettings}
                  onLongPressArrowLeft={handleJumpFromResultToQualityFilter}
                />
              ))}
            </div>
          )
        )}
      </main>

      {/* Floating Selection Action Bar */}
      {isSelectMode && (
        <div className="tv-selection-bar">
          <div className="tv-selection-info">
            Удалить раздачу из истории?
          </div>
          <div className="tv-selection-buttons">
            <button
              type="button"
              className="tv-selection-delete-btn"
              onMouseDown={() => {
                awaitingLongPressReleaseRef.current = false;
                longPressReleasedAtRef.current = 0;
              }}
              onClick={handleDeleteSelected}
              onKeyDown={(e) => {
                if (
                  e.repeat ||
                  awaitingLongPressReleaseRef.current ||
                  (longPressReleasedAtRef.current > 0 && Date.now() - longPressReleasedAtRef.current < 180)
                ) {
                  if (
                    e.key === 'Enter' ||
                    e.key === 'Select' ||
                    e.key === 'Ok' ||
                    e.key === ' ' ||
                    e.keyCode === 13 ||
                    e.keyCode === 23 ||
                    e.keyCode === 66
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                  }
                }
                if (e.key === 'ArrowRight' || e.keyCode === 39) {
                  e.preventDefault();
                  e.stopPropagation();
                  document.querySelector<HTMLButtonElement>('.tv-selection-cancel-btn')?.focus({ preventScroll: true });
                } else if (e.key === 'ArrowUp' || e.keyCode === 38 || e.key === 'ArrowDown' || e.keyCode === 40 || e.key === 'ArrowLeft' || e.keyCode === 37) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
              disabled={selectedTorrentIds.size === 0}
              tabIndex={0}
            >
              Удалить
            </button>
            <button
              type="button"
              className="tv-selection-cancel-btn"
              onClick={handleCancelSelectMode}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.keyCode === 37) {
                  e.preventDefault();
                  e.stopPropagation();
                  document.querySelector<HTMLButtonElement>('.tv-selection-delete-btn')?.focus({ preventScroll: true });
                } else if (e.key === 'ArrowUp' || e.keyCode === 38 || e.key === 'ArrowDown' || e.keyCode === 40 || e.key === 'ArrowRight' || e.keyCode === 39) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
              tabIndex={0}
            >
              Отмена
            </button>
          </div>
        </div>
      )}

      {/* Voice Recognition Modal */}
      <TVVoiceModal
        isOpen={voiceOpen}
        onClose={handleCloseVoice}
        isReady={voiceReady}
        recognizedText={recognizedVoiceText}
        error={voiceError}
      />

      {/* Torrent Action Dialog */}
      {selectedItem && (
        <TVActionModal
          key={selectedItem.id}
          item={selectedItem}
          torrserverUrl={settings.torrserverUrl || 'http://localhost:8090'}
          isFavorite={favorites.some((f) => f.id === selectedItem.id)}
          onToggleFavorite={handleToggleFavorite}
          onClose={handleCloseActionModal}
          onPlayTorrServer={handlePlayTorrServer}
          onOpenMagnet={handleOpenMagnet}
          onCopyMagnet={handleCopyMagnet}
          onOpenPage={handleOpenPage}
        />
      )}

      {/* Settings Dialog */}
      <TVSettingsModal
        isOpen={settingsOpen}
        settings={settings}
        onSave={handleSaveSettings}
        onClose={handleCloseSettings}
        onClearHistory={handleClearHistory}
        onClearWatchHistory={handleClearWatchHistory}
        onToast={showToast}
        onHideToast={hideToast}
        onTriggerUpdate={(info) => {
          setAvailableUpdate(info);
          setUpdateModalOpen(true);
        }}
      />

      {/* App Update Modal Dialog */}
      <TVUpdateModal
        isOpen={updateModalOpen}
        updateInfo={availableUpdate}
        onClose={() => {
          AndroidBridge.deleteDownloadedApk();
          setUpdateModalOpen(false);
          setTimeout(() => {
            document.getElementById('tv-check-update-btn')?.focus();
          }, 60);
        }}
        onToast={showToast}
      />

      {/* Year Selection Modal Dialog */}
      <TVYearModal
        isOpen={yearDropdownOpen}
        years={availableYears}
        selectedYear={selectedYear}
        onSelectYear={(year) => {
          setSelectedYear(year);
          if (document.documentElement.getAttribute('data-device') !== 'tv') return;
          setTimeout(() => {
            document.getElementById('tv-filter-btn-year')?.focus({ preventScroll: true });
          }, 50);
        }}
        onClose={handleCloseYearModal}
      />

      {/* Season Selection Modal Dialog */}
      <TVSeasonModal
        isOpen={seasonModalOpen}
        seasons={availableSeasons}
        selectedSeason={selectedSeason}
        onSelectSeason={(season) => {
          setSelectedSeason(season);
          if (document.documentElement.getAttribute('data-device') !== 'tv') return;
          setTimeout(() => {
            document.getElementById('tv-filter-btn-season')?.focus({ preventScroll: true });
          }, 50);
        }}
        onClose={handleCloseSeasonModal}
      />

      {/* Novelty Media Detail Modal — keyed per card so stale poster/details from previous cards never flash */}
      {selectedNovelty && (
        <TVMediaDetailModal
          key={`${selectedNovelty.mediaType}-${selectedNovelty.id}`}
          item={selectedNovelty}
          onClose={handleCloseNovelty}
          onSearchTorrent={handleSearchFromNovelty}
        />
      )}

      {/* Delete Single History Item Modal */}
      {historyItemToDelete && (
        <div
          className="tv-modal-overlay"
          onClick={() => handleCloseDeleteModal()}
        >
          <div
            className="tv-history-delete-box"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="tv-history-delete-icon">🗑️</div>
            <h3 className="tv-history-delete-title">Удалить из истории поиска?</h3>
            <div className="tv-history-delete-query">«{historyItemToDelete}»</div>
            <div className="tv-history-delete-actions">
              <button
                type="button"
                ref={deleteModalDangerBtnRef}
                className="tv-history-delete-btn danger"
                onPointerDown={() => {
                  deleteModalPointerRef.current = true;
                }}
                onClick={(e) => {
                  const isPointer = deleteModalPointerRef.current || e.detail > 0;
                  deleteModalPointerRef.current = false;
                  if (!canPerformDialogAction(isPointer)) return;
                  if (historyItemToDelete) {
                    handleDeleteHistoryItem(historyItemToDelete);
                  }
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' ||
                    e.key === 'Select' ||
                    e.key === 'Ok' ||
                    e.key === ' ' ||
                    e.keyCode === 13 ||
                    e.keyCode === 23 ||
                    e.keyCode === 66
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat || !canPerformDialogAction()) return;
                    if (historyItemToDelete) {
                      handleDeleteHistoryItem(historyItemToDelete);
                    }
                    return;
                  }
                  if (e.key === 'ArrowRight' || e.keyCode === 39) {
                    e.preventDefault();
                    const cancelBtn = document.querySelector<HTMLElement>('.tv-history-delete-btn.cancel');
                    cancelBtn?.focus();
                  }
                }}
                tabIndex={0}
              >
                Удалить
              </button>
              <button
                type="button"
                className="tv-history-delete-btn cancel"
                onPointerDown={() => {
                  deleteModalPointerRef.current = true;
                }}
                onClick={(e) => {
                  const isPointer = deleteModalPointerRef.current || e.detail > 0;
                  deleteModalPointerRef.current = false;
                  if (!canPerformDialogAction(isPointer)) return;
                  handleCloseDeleteModal();
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' ||
                    e.key === 'Select' ||
                    e.key === 'Ok' ||
                    e.key === ' ' ||
                    e.keyCode === 13 ||
                    e.keyCode === 23 ||
                    e.keyCode === 66
                  ) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.repeat || !canPerformDialogAction()) return;
                    handleCloseDeleteModal();
                    return;
                  }
                  if (e.key === 'ArrowLeft' || e.keyCode === 37) {
                    e.preventDefault();
                    const dangerBtn = document.querySelector<HTMLElement>('.tv-history-delete-btn.danger');
                    dangerBtn?.focus();
                  }
                }}
                tabIndex={0}
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {(toast || isEnrichingYear) && (
        <div className="tv-toast">{toast || 'Подгрузка дополнительных раздач...'}</div>
      )}
    </div>
  );
}
