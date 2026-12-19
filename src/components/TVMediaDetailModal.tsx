import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { noveltiesService, type MediaDetails, type NoveltyItem } from '../services/novelties-service';
import { posterService, toWorkerProxiedImageUrl, toAlternativeCdnImageUrl, resolveNativeImageSrc } from '../services/poster-service';
import { parseRemoteKey } from '../lib/tv-navigation';
import { AndroidBridge } from '../services/android-bridge';
import { inferCountryFromLanguage, formatCountries } from '../lib/countries';
import { TVStorage } from '../services/storage';
import { CloseIcon } from './CloseIcon';

interface TVMediaDetailModalProps {
  item: NoveltyItem | null;
  onClose: () => void;
  onSearchTorrent: (searchQuery: string) => void;
}

function getDialogRemoteAction(event: KeyboardEvent) {
  if (event.keyCode === 19) return 'UP';
  if (event.keyCode === 20) return 'DOWN';
  if (event.keyCode === 21) return 'LEFT';
  if (event.keyCode === 22) return 'RIGHT';
  if (event.keyCode === 23 || event.keyCode === 66) return 'ENTER';
  return parseRemoteKey(event);
}

export const TVMediaDetailModal: React.FC<TVMediaDetailModalProps> = ({
  item,
  onClose,
  onSearchTorrent
}) => {
  const [details, setDetails] = useState<MediaDetails | null>(() => {
    if (!item) return null;
    const c = noveltiesService.getCachedDetails(item.id, item.mediaType);
    const rawCountry =
      c?.country ||
      item.country ||
      posterService.getCachedCountry(item.title, item.year) ||
      (item.originalLanguage ? inferCountryFromLanguage(item.originalLanguage) : undefined);
    const country = rawCountry ? formatCountries(rawCountry, 2) : undefined;
    const backdropPath = c?.backdropPath || item.backdropPath || null;
    const posterPath = item.posterPath || c?.posterPath || null;

    if (c) {
      return {
        ...c,
        country: country || c.country,
        backdropPath: backdropPath || c.backdropPath,
        posterPath: posterPath || c.posterPath,
        director: c.director || item.director,
        actors: (c.actors && c.actors.length > 0) ? c.actors : (item.actors || []),
        genres: (c.genres && c.genres.length > 0) ? c.genres : (item.genres || []),
        kpRating: c.kpRating || item.kpRating,
        imdbRating: c.imdbRating || item.imdbRating,
        tmdbRating: c.tmdbRating || item.tmdbRating,
        runtime: c.runtime || item.runtime,
        seasonsCount: c.seasonsCount || item.seasonsCount,
        trailerYoutubeId: c.trailerYoutubeId || item.trailerYoutubeId,
        is4k: item.is4k || c.is4k,
        episodeLabel: item.episodeLabel || c.episodeLabel,
        episodeText: item.episodeText || c.episodeText,
        seasonNumber: item.seasonNumber || c.seasonNumber,
        dubbingStudios: item.sourceType === 'filmix-episodes'
          ? item.dubbingStudios
          : (item.dubbingStudios && item.dubbingStudios.length > 0) ? item.dubbingStudios : c.dubbingStudios,
        sourceType: item.sourceType || c.sourceType
      };
    }

    return {
      id: item.id,
      mediaType: item.mediaType,
      title: item.title,
      originalTitle: item.originalTitle,
      originalLanguage: item.originalLanguage,
      overview: item.overview,
      posterPath,
      backdropPath,
      releaseDate: item.releaseDate,
      year: item.year,
      genres: item.genres || [],
      actors: item.actors || [],
      director: item.director,
      runtime: item.runtime,
      seasonsCount: item.seasonsCount,
      kpRating: item.kpRating,
      imdbRating: item.imdbRating,
      tmdbRating: item.tmdbRating || (item.voteAverage && item.voteAverage > 0 ? item.voteAverage.toFixed(1) : undefined),
      trailerYoutubeId: item.trailerYoutubeId,
      is4k: item.is4k,
      country,
      episodeLabel: item.episodeLabel,
      episodeText: item.episodeText,
      seasonNumber: item.seasonNumber,
      dubbingStudios: item.dubbingStudios,
      sourceType: item.sourceType
    };
  });
  const [ratingsLoaded, setRatingsLoaded] = useState<boolean>(() => {
    if (!item) return false;
    const c = noveltiesService.getCachedDetails(item.id, item.mediaType);
    return Boolean(
      (c && (c.ratingsResolved || c.kpRating || c.imdbRating)) ||
      item.kpRating ||
      item.imdbRating ||
      item.tmdbRating
    );
  });
  const [detailsLoaded, setDetailsLoaded] = useState<boolean>(() => {
    if (!item) return false;
    const c = noveltiesService.getCachedDetails(item.id, item.mediaType);
    return Boolean((c && c.fullResolved) || (item.overview && item.overview.trim().length > 0));
  });
  const [nativePosterSrc, setNativePosterSrc] = useState<string | null>(() => {
    if (!item?.posterPath) return null;
    const usesRuCatalog = TVStorage.getNoveltiesCatalogSource() !== 'tmdb';
    if (usesRuCatalog && posterService.isRussianDirectPosterUrl(item.posterPath)) {
      return item.posterPath;
    }
    return null;
  });
  const [showFullOverview, setShowFullOverview] = useState(false);
  const [isSynopsisFocused, setIsSynopsisFocused] = useState(false);
  const showFullOverviewRef = useRef(false);
  showFullOverviewRef.current = showFullOverview;

  const searchBtnRef = useRef<HTMLButtonElement | null>(null);
  const trailerBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const synopsisBtnRef = useRef<HTMLButtonElement | null>(null);
  const synopsisTextRef = useRef<HTMLParagraphElement | null>(null);
  const overviewCloseBtnRef = useRef<HTMLButtonElement | null>(null);
  const overviewScrollRef = useRef<HTMLDivElement | null>(null);
  const overviewTextRef = useRef<HTMLDivElement | null>(null);
  const [canOverviewScroll, setCanOverviewScroll] = useState<boolean>(false);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [isOverviewOverflowing, setIsOverviewOverflowing] = useState<boolean>(() => {
    const text = (item?.overview || '').trim();
    return text.length > (AndroidBridge.is720pScreen() ? 120 : 180);
  });

  // Measure synchronously before paint if full overview text truly overflows dialog height
  useLayoutEffect(() => {
    if (!showFullOverview) {
      setCanOverviewScroll(false);
      return;
    }
    const checkScrollable = () => {
      const scrollEl = overviewScrollRef.current;
      const textEl = overviewTextRef.current;
      if (!scrollEl) return;
      if (textEl) {
        const cs = window.getComputedStyle(scrollEl);
        const padTop = parseFloat(cs.paddingTop) || 0;
        const padBottom = parseFloat(cs.paddingBottom) || 0;
        const availableForText = scrollEl.clientHeight - padTop - padBottom;
        const textHeight = textEl.scrollHeight;
        setCanOverviewScroll(textHeight > availableForText + 4);
      } else {
        setCanOverviewScroll(scrollEl.scrollHeight > scrollEl.clientHeight + 6);
      }
    };
    checkScrollable();
    const rafId = requestAnimationFrame(checkScrollable);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(checkScrollable);
      if (overviewScrollRef.current) ro.observe(overviewScrollRef.current);
      if (overviewTextRef.current) ro.observe(overviewTextRef.current);
    }
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [showFullOverview, details?.overview, item?.overview]);

  // Measure synchronously before paint if synopsis text overflows 5 lines
  useLayoutEffect(() => {
    let animId: number | null = null;
    const checkOverflow = () => {
      const el = synopsisTextRef.current;
      if (!el) {
        setIsOverviewOverflowing(false);
        return;
      }
      const style = window.getComputedStyle(el);
      const fontSize = parseFloat(style.fontSize) || (AndroidBridge.is720pScreen() ? 14 : 17);
      const lineHeight = parseFloat(style.lineHeight) || (fontSize * (AndroidBridge.is720pScreen() ? 1.4 : 1.55));
      const threshold = Math.max(14, Math.round(lineHeight * 0.7));
      const isClamped = (el.scrollHeight - el.clientHeight) >= threshold;
      setIsOverviewOverflowing(isClamped);
    };

    checkOverflow();
    animId = requestAnimationFrame(checkOverflow);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && synopsisTextRef.current) {
      observer = new ResizeObserver(() => {
        checkOverflow();
      });
      observer.observe(synopsisTextRef.current);
    }

    return () => {
      if (animId) cancelAnimationFrame(animId);
      observer?.disconnect();
    };
  }, [details?.overview, item?.overview, item?.id]);

  // Always reset full overview and synopsis focus when item changes
  useEffect(() => {
    setShowFullOverview(false);
    setIsSynopsisFocused(false);
    (window as any)._onFullOverviewBack = null;
  }, [item?.id, item?.mediaType]);

  const handleCloseModal = () => {
    setShowFullOverview(false);
    setIsSynopsisFocused(false);
    (window as any)._onFullOverviewBack = null;
    onClose();
  };

  const closeFullOverview = () => {
    setShowFullOverview(false);
    setIsSynopsisFocused(false);
    (window as any)._onFullOverviewBack = null;
    setTimeout(() => {
      searchBtnRef.current?.focus();
    }, 60);
  };

  useEffect(() => {
    let active = true;
    const usesRuCatalog = TVStorage.getNoveltiesCatalogSource() !== 'tmdb';
    const rawPoster = details?.posterPath || item?.posterPath;
    const title = details?.title || item?.title || '';
    const year = details?.year || item?.year;
    const kpId = (details as any)?.kinopoiskId || (item as any)?.kinopoiskId || (item as any)?.kpId;
    const mediaType = details?.mediaType || item?.mediaType || 'movie';
    const originalTitle = details?.originalTitle || item?.originalTitle;

    if (usesRuCatalog) {
      if (rawPoster && posterService.isRussianDirectPosterUrl(rawPoster)) {
        setNativePosterSrc(rawPoster);
      } else if (rawPoster) {
        resolveNativeImageSrc(rawPoster)
          .then((src) => {
            if (active) setNativePosterSrc(src);
          })
          .catch(() => {
            if (active) setNativePosterSrc(rawPoster);
          });
      } else {
        posterService
          .resolveRussianDirectPoster(
            title,
            year,
            kpId,
            mediaType,
            originalTitle ? [originalTitle] : undefined
          )
          .then((ruUrl) => {
            if (active && ruUrl) {
              setNativePosterSrc(ruUrl);
            }
          })
          .catch(() => {});
      }
    } else if (rawPoster) {
      resolveNativeImageSrc(rawPoster)
        .then((src) => {
          if (active) setNativePosterSrc(src);
        })
        .catch(() => {
          if (active) setNativePosterSrc(rawPoster);
        });
    } else if (item?.sourceType === 'filmix-episodes') {
      posterService
        .resolveMovieInfo(title, year, undefined, 'series', undefined, originalTitle ? [originalTitle] : undefined)
        .then((info) => {
          if (active && info?.url) {
            setNativePosterSrc(info.url);
          }
        })
        .catch(() => {});
    } else {
      setNativePosterSrc(null);
    }

    return () => {
      active = false;
    };
  }, [details?.posterPath, item?.posterPath, details?.title, item?.title, details?.year, item?.year]);

  // Focus close button (✕) when full overview opens & register Android Back listener (TV D-pad only)
  useEffect(() => {
    if (showFullOverview) {
      (window as any)._onFullOverviewBack = () => {
        closeFullOverview();
        return true;
      };
      const device = document.documentElement.getAttribute('data-device') || 'tv';
      const inputMode = document.documentElement.getAttribute('data-input') || '';
      if (device === 'tv' && inputMode !== 'touch') {
        const focusClose = () => {
          overviewCloseBtnRef.current?.focus({ preventScroll: true });
        };
        focusClose();
        setTimeout(focusClose, 30);
        setTimeout(focusClose, 100);
      }
      return () => {
        (window as any)._onFullOverviewBack = null;
      };
    } else {
      (window as any)._onFullOverviewBack = null;
    }
  }, [showFullOverview]);

  // Dedicated Remote Back button & Escape key listener
  useEffect(() => {
    if (!item) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const action = getDialogRemoteAction(e);
      if (action === 'BACK' || e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
        if (showFullOverviewRef.current) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation?.();
          closeFullOverview();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [item, onClose]);

  useEffect(() => {
    if (!item) {
      setDetails(null);
      setNativePosterSrc(null);
      setRatingsLoaded(false);
      setDetailsLoaded(false);
      return;
    }

    let active = true;

    // Check if details are already in cache or passed pre-resolved via item
    const cached = noveltiesService.getCachedDetails(item.id, item.mediaType);
    const rawInitialCountry =
      cached?.country ||
      item.country ||
      posterService.getCachedCountry(item.title, item.year) ||
      (item.originalLanguage ? inferCountryFromLanguage(item.originalLanguage) : undefined);
    const initialCountry = rawInitialCountry ? formatCountries(rawInitialCountry, 2) : undefined;
    const upgradePosterQuality = (url?: string | null): string | null => {
      if (!url) return null;
      const isMobileDevice = typeof document !== 'undefined' &&
        (document.documentElement.getAttribute('data-device')?.startsWith('mobile') ||
         document.documentElement.getAttribute('data-input') === 'touch');
      if (isMobileDevice) {
        return url
          .replace(/\/t\/p\/(?:w500|w780)\//i, '/t/p/w342/')
          .replace(/\/orig\//i, '/thumbs/w400/')
          .replace(/(film\.ru\/sites\/default\/files\/)(?!styles\/)/i, '$1styles/thumb_260x400/public/');
      }
      if (AndroidBridge.getDeviceLayoutMode() === 'tv' && TVStorage.getSettings().noveltiesLayout === '1x5') {
        return url
          .replace(/\/t\/p\/(?:w342|w500|w780|original)\//i, '/t/p/w500/')
          .replace(/(filmix\.[^?#]*?)\/(?:orig|thumbs\/w\d+)\//i, '$1/thumbs/w400/')
          .replace(/\/styles\/thumb_260x400\/public\//i, '/');
      }
      return url
        .replace(/\/t\/p\/(?:w342|w500)\//i, '/t/p/w780/')
        .replace(/\/thumbs\/w\d+\//i, '/orig/')
        .replace(/\/styles\/thumb_260x400\/public\//i, '/');
    };
    const rawInitialPoster = item.posterPath || cached?.posterPath || null;
    const initialPoster = upgradePosterQuality(rawInitialPoster);
    const hasRatings = Boolean(
      (cached && (cached.ratingsResolved || cached.kpRating || cached.imdbRating)) ||
      item.kpRating ||
      item.imdbRating ||
      item.tmdbRating
    );

    const pickBestDubs = (a?: string[], b?: string[]): string[] | undefined => {
      if (a && a.length >= (b?.length || 0)) return a;
      return b && b.length > 0 ? b : a;
    };

    const initialDubs = item.sourceType === 'filmix-episodes'
      ? item.dubbingStudios
      : pickBestDubs(item.dubbingStudios, cached?.dubbingStudios);

    if (cached) {
      setDetails({
        ...cached,
        country: initialCountry || cached.country,
        posterPath: initialPoster || cached.posterPath,
        director: cached.director || item.director,
        actors: (cached.actors && cached.actors.length > 0) ? cached.actors : (item.actors || []),
        genres: (cached.genres && cached.genres.length > 0) ? cached.genres : (item.genres || []),
        kpRating: cached.kpRating || item.kpRating,
        imdbRating: cached.imdbRating || item.imdbRating,
        tmdbRating: cached.tmdbRating || item.tmdbRating,
        runtime: cached.runtime || item.runtime,
        seasonsCount: cached.seasonsCount || item.seasonsCount,
        trailerYoutubeId: cached.trailerYoutubeId || item.trailerYoutubeId,
        is4k: item.is4k || cached.is4k,
        episodeLabel: item.episodeLabel || cached.episodeLabel,
        episodeText: item.episodeText || cached.episodeText,
        seasonNumber: item.seasonNumber || cached.seasonNumber,
        dubbingStudios: initialDubs,
        sourceType: item.sourceType || cached.sourceType
      });
      setRatingsLoaded(hasRatings);
      setDetailsLoaded(Boolean(cached.fullResolved || (cached.overview && cached.overview.trim().length > 0)));
      if (cached.fullResolved && (cached.ratingsResolved || cached.kpRating || cached.imdbRating)) {
        return;
      }
    } else {
      setDetails({
        id: item.id,
        mediaType: item.mediaType,
        title: item.title,
        originalTitle: item.originalTitle,
        originalLanguage: item.originalLanguage,
        overview: item.overview,
        posterPath: initialPoster,
        backdropPath: null,
        releaseDate: item.releaseDate,
        year: item.year,
        genres: item.genres || [],
        actors: item.actors || [],
        director: item.director,
        runtime: item.runtime,
        seasonsCount: item.seasonsCount,
        kpRating: item.kpRating,
        imdbRating: item.imdbRating,
        tmdbRating: item.tmdbRating,
        trailerYoutubeId: item.trailerYoutubeId,
        is4k: item.is4k,
        country: initialCountry,
        episodeLabel: item.episodeLabel,
        episodeText: item.episodeText,
        seasonNumber: item.seasonNumber,
        dubbingStudios: item.dubbingStudios,
        sourceType: item.sourceType
      });
      setRatingsLoaded(hasRatings);
      setDetailsLoaded(Boolean(item.overview && item.overview.trim().length > 0));
    }

    noveltiesService
      .fetchMediaDetails(item.id, item.mediaType)
      .then((fullDetails) => {
        if (!active) return;
        const rawResolvedCountry =
          fullDetails.country ||
          initialCountry ||
          posterService.getCachedCountry(item.title, item.year);
        const resolvedCountry = rawResolvedCountry ? formatCountries(rawResolvedCountry, 2) : undefined;
        setDetails((prev) => ({
          ...fullDetails,
          country: resolvedCountry,
          backdropPath: null,
          is4k: item.is4k || fullDetails.is4k,
          posterPath: initialPoster || upgradePosterQuality(fullDetails.posterPath),
          episodeLabel: item.episodeLabel || fullDetails.episodeLabel || prev?.episodeLabel,
          episodeText: item.episodeText || fullDetails.episodeText || prev?.episodeText,
          seasonNumber: item.seasonNumber || fullDetails.seasonNumber || prev?.seasonNumber,
          dubbingStudios: item.sourceType === 'filmix-episodes'
            ? item.dubbingStudios
            : pickBestDubs(pickBestDubs(item.dubbingStudios, prev?.dubbingStudios), fullDetails.dubbingStudios),
          sourceType: item.sourceType || fullDetails.sourceType || prev?.sourceType
        }));
        setRatingsLoaded(true);
        setDetailsLoaded(true);

        if (!resolvedCountry) {
          posterService
            .resolveCountry(
              item.title,
              item.year,
              item.mediaType === 'movie' ? 'movie' : 'series',
              item.originalTitle ? [item.originalTitle] : undefined
            )
            .then((c) => {
              if (c && active) {
                const cleanC = formatCountries(c, 2);
                if (cleanC) {
                  setDetails((prev) => (prev ? { ...prev, country: cleanC } : prev));
                }
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        if (!active) return;
        setRatingsLoaded(true);
        setDetailsLoaded(true);
      });

    return () => {
      active = false;
    };
  }, [item]);

  // Focus primary action button «Искать торренты» synchronously by default when modal opens (TV D-pad only)
  useLayoutEffect(() => {
    if (!item) return;
    const device = document.documentElement.getAttribute('data-device') || 'tv';
    const inputMode = document.documentElement.getAttribute('data-input') || '';
    if (device !== 'tv' || inputMode === 'touch') {
      return;
    }
    if (searchBtnRef.current) {
      searchBtnRef.current.focus({ preventScroll: true });
    }
  }, [item]);

  useLayoutEffect(() => {
    if (!item || document.documentElement.getAttribute('data-device') !== 'tv') return;
    const focusSearch = () => {
      if (!showFullOverviewRef.current) searchBtnRef.current?.focus({ preventScroll: true });
    };
    const keepFocusInDialog = (e: KeyboardEvent) => {
      const action = getDialogRemoteAction(e);
      if (!['UP', 'DOWN', 'LEFT', 'RIGHT', 'ENTER'].includes(action) && e.key !== 'Tab') return;
      const overlay = modalRef.current?.closest('.tv-media-detail-overlay');
      if (overlay?.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      focusSearch();
    };
    window.addEventListener('torrfilm-novelty-resume', focusSearch);
    window.addEventListener('keydown', keepFocusInDialog, true);
    return () => {
      window.removeEventListener('torrfilm-novelty-resume', focusSearch);
      window.removeEventListener('keydown', keepFocusInDialog, true);
    };
  }, [item]);

  if (!item) return null;

  const handleSearchClick = () => {
    const query = noveltiesService.getSearchQuery(details || item);
    onSearchTorrent(query);
  };

  const handleTrailerClick = () => {
    if (currentDetails.trailerYoutubeId) {
      AndroidBridge.openYouTube(currentDetails.trailerYoutubeId);
    } else {
      const q = encodeURIComponent(`${currentDetails.title} трейлер`);
      AndroidBridge.openYouTube(`https://www.youtube.com/results?search_query=${q}`);
    }
  };

  const currentDetails = details || {
    id: item.id,
    mediaType: item.mediaType,
    title: item.title,
    originalTitle: item.originalTitle,
    originalLanguage: item.originalLanguage,
    overview: item.overview,
    posterPath: item.posterPath,
    backdropPath: item.backdropPath,
    releaseDate: item.releaseDate,
    year: item.year,
    genres: [],
    actors: item.actors || [],
    director: item.director,
    is4k: item.is4k,
    country:
      item.country ||
      posterService.getCachedCountry(item.title, item.year) ||
      (item.originalLanguage ? inferCountryFromLanguage(item.originalLanguage) : undefined)
  };

  const displayYear = currentDetails.year || item.year;
  const hasTrailer = Boolean(currentDetails.trailerYoutubeId);
  const durationText =
    currentDetails.runtime && currentDetails.runtime > 0
      ? `${currentDetails.runtime} мин.`
      : currentDetails.seasonsCount && currentDetails.seasonsCount > 0
      ? `${currentDetails.seasonsCount} сезон${currentDetails.seasonsCount > 1 ? 'а' : ''}`
      : undefined;

  return (
    <div
      className="tv-modal-overlay tv-media-detail-overlay"
      onClick={handleCloseModal}
      onKeyDown={(e) => {
        if (document.documentElement.getAttribute('data-device') !== 'tv') return;
        const action = getDialogRemoteAction(e as unknown as KeyboardEvent);
        if (e.key === 'Tab') {
          const scope = showFullOverviewRef.current
            ? e.currentTarget.querySelector('.tv-overview-modal-dialog')
            : modalRef.current;
          const buttons = Array.from(scope?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') || [])
            .filter((button) => button.getClientRects().length > 0);
          if (buttons.length) {
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[(index + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus({ preventScroll: true });
          }
          e.preventDefault();
          e.stopPropagation();
        } else if (['UP', 'DOWN', 'LEFT', 'RIGHT'].includes(action)) {
          if (!e.defaultPrevented && !showFullOverviewRef.current) {
            const active = document.activeElement;
            if (active === closeBtnRef.current) {
              if (action === 'DOWN' || action === 'LEFT') trailerBtnRef.current?.focus({ preventScroll: true });
            } else if (action === 'UP' && active !== synopsisBtnRef.current) {
              closeBtnRef.current?.focus({ preventScroll: true });
            } else if (action === 'RIGHT' && active === trailerBtnRef.current) {
              closeBtnRef.current?.focus({ preventScroll: true });
            } else if (action === 'LEFT') searchBtnRef.current?.focus({ preventScroll: true });
            else if (action === 'RIGHT') trailerBtnRef.current?.focus({ preventScroll: true });
            else if (action === 'DOWN' && isOverviewOverflowing) synopsisBtnRef.current?.focus({ preventScroll: true });
            else if (action === 'UP' && active === synopsisBtnRef.current) searchBtnRef.current?.focus({ preventScroll: true });
          }
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="tv-media-detail-dialog"
        ref={modalRef}
        onClick={(e) => e.stopPropagation()}
        tabIndex={-1}
        style={{
          display: 'flex',
          flexDirection: 'column',
          height: AndroidBridge.is720pScreen() ? '480px' : '580px',
          minHeight: AndroidBridge.is720pScreen() ? '480px' : '580px',
          maxHeight: AndroidBridge.is720pScreen() ? '480px' : '580px',
          animation: 'none',
          transition: 'none',
          contain: 'layout paint'
        }}
      >
        {/* Static gradient background */}
        <div className="tv-media-backdrop-gradient" />
        {(currentDetails.posterPath || currentDetails.backdropPath) && (
          <img
            src={nativePosterSrc || currentDetails.posterPath || currentDetails.backdropPath}
            alt=""
            className="tv-media-mobile-backdrop-img"
            aria-hidden="true"
            decoding="sync"
            referrerPolicy="no-referrer"
            onError={(e) => {
              const img = e.currentTarget as HTMLImageElement;
              const fallback = currentDetails.backdropPath || currentDetails.posterPath || '';
              if (fallback && img.src !== fallback) {
                img.src = fallback;
              }
            }}
          />
        )}

        {/* Modal Close Button (Top-Right) */}
        <button
          ref={closeBtnRef}
          type="button"
          className="tv-media-close-btn"
          onClick={handleCloseModal}
          title="Закрыть (Назад)"
          tabIndex={0}
        >
          {document.documentElement.getAttribute('data-device') === 'tv' ? <CloseIcon /> : '✕'}
        </button>

        {/* Modal Body Container */}
        <div
          className="tv-media-detail-content"
          style={{
            height: '100%',
            minHeight: '100%',
            flex: 1,
            display: 'flex',
            flexDirection: 'row',
            padding: '38px 44px',
            boxSizing: 'border-box'
          }}
        >
          {/* Left Column: Poster Art */}
          <div
            className="tv-media-poster-col"
            style={{
              width: AndroidBridge.is720pScreen() ? '205px' : '280px',
              minWidth: AndroidBridge.is720pScreen() ? '205px' : '280px',
              marginRight: AndroidBridge.is720pScreen() ? '20px' : '40px',
              display: 'flex',
              flexDirection: 'column',
              flexShrink: 0
            }}
          >
            {currentDetails.posterPath ? (
              <img
                src={nativePosterSrc || currentDetails.posterPath}
                alt={currentDetails.title}
                className="tv-media-detail-poster"
                decoding="sync"
                referrerPolicy="no-referrer"
                onError={(e) => {
                  const img = e.currentTarget as HTMLImageElement;
                  const currentSrc = img.src || '';
                  if (currentSrc.includes('filmix.') && currentSrc.includes('/orig/')) {
                    img.src = currentSrc.replace(/\/orig\//i, '/thumbs/w400/');
                    return;
                  }
                  const usesRuCatalog = TVStorage.getNoveltiesCatalogSource() !== 'tmdb';
                  if (usesRuCatalog) {
                    const fallbackKpId = (currentDetails as any)?.kinopoiskId || (item as any)?.kinopoiskId || (item as any)?.kpId;
                    posterService
                      .resolveRussianDirectPoster(
                        currentDetails.title,
                        currentDetails.year,
                        fallbackKpId,
                        currentDetails.mediaType,
                        currentDetails.originalTitle ? [currentDetails.originalTitle] : undefined
                      )
                      .then((ruUrl) => {
                        if (ruUrl && img.src !== ruUrl) {
                          img.src = ruUrl;
                        }
                      })
                      .catch(() => {});
                  } else {
                    const workerUrl = toWorkerProxiedImageUrl(currentDetails.posterPath || currentSrc);
                    if (workerUrl && workerUrl !== currentSrc) {
                      resolveNativeImageSrc(workerUrl).then((s) => { img.src = s; });
                    } else {
                      const backup = toAlternativeCdnImageUrl(currentDetails.posterPath || currentSrc);
                      resolveNativeImageSrc(backup).then((s) => { img.src = s; });
                    }
                  }
                }}
              />
            ) : (
              <div className="tv-media-detail-poster-placeholder">
                <span>🎬</span>
              </div>
            )}

            {/* Ratings Badges Row under Poster (КП, IMDb, TMDb) - flush with poster edges */}
            <div
              className="tv-media-poster-ratings-wrapper"
              style={{
                minHeight: AndroidBridge.is720pScreen() ? '30px' : '38px',
                height: AndroidBridge.is720pScreen() ? '30px' : '38px',
                marginTop: AndroidBridge.is720pScreen() ? '8px' : '14px',
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                boxSizing: 'border-box'
              }}
            >
              {ratingsLoaded ? (
                (currentDetails.kpRating || currentDetails.imdbRating || (currentDetails.tmdbRating && parseFloat(currentDetails.tmdbRating) > 0)) ? (
                <div
                  className="tv-media-poster-ratings"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    width: '100%',
                    boxSizing: 'border-box',
                    margin: 0
                  }}
                >
                  {/* Kinopoisk Rating */}
                  {currentDetails.kpRating ? (
                    <div
                      className="tv-rating-badge kp"
                      title="Рейтинг Кинопоиск"
                      style={{
                        flex: 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '7px 10px',
                        borderRadius: '9px',
                        fontWeight: 800,
                        fontSize: '13px',
                        marginRight: (currentDetails.imdbRating || (currentDetails.tmdbRating && parseFloat(currentDetails.tmdbRating) > 0)) ? '12px' : '0px',
                        boxSizing: 'border-box'
                      }}
                    >
                      <span className="tv-rating-logo" style={{ fontSize: '10px', fontWeight: 900, padding: '2px 4px', borderRadius: '4px', marginRight: '5px', flexShrink: 0 }}>КП</span>
                      <span className="tv-rating-val" style={{ fontSize: '13px', fontWeight: 800, whiteSpace: 'nowrap' }}>{currentDetails.kpRating}</span>
                    </div>
                  ) : null}

                  {/* IMDb Rating */}
                  {currentDetails.imdbRating ? (
                    <div
                      className="tv-rating-badge imdb"
                      title="Рейтинг IMDb"
                      style={{
                        flex: 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '7px 10px',
                        borderRadius: '9px',
                        fontWeight: 800,
                        fontSize: '13px',
                        marginRight: (currentDetails.tmdbRating && parseFloat(currentDetails.tmdbRating) > 0) ? '12px' : '0px',
                        boxSizing: 'border-box'
                      }}
                    >
                      <span className="tv-rating-logo" style={{ fontSize: '10px', fontWeight: 900, padding: '2px 4px', borderRadius: '4px', marginRight: '5px', flexShrink: 0 }}>IMDb</span>
                      <span className="tv-rating-val" style={{ fontSize: '13px', fontWeight: 800, whiteSpace: 'nowrap' }}>{currentDetails.imdbRating}</span>
                    </div>
                  ) : null}

                  {/* TMDB Rating */}
                  {currentDetails.tmdbRating && parseFloat(currentDetails.tmdbRating) > 0 ? (
                    <div
                      className="tv-rating-badge tmdb"
                      title="Рейтинг TMDB"
                      style={{
                        flex: 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '7px 10px',
                        borderRadius: '9px',
                        fontWeight: 800,
                        fontSize: '13px',
                        boxSizing: 'border-box'
                      }}
                    >
                      <span className="tv-rating-logo" style={{ fontSize: '10px', fontWeight: 900, padding: '2px 4px', borderRadius: '4px', marginRight: '5px', flexShrink: 0 }}>TMDB</span>
                      <span className="tv-rating-val" style={{ fontSize: '13px', fontWeight: 800, whiteSpace: 'nowrap' }}>{currentDetails.tmdbRating}</span>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div
                  className="tv-media-poster-ratings"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '100%',
                    boxSizing: 'border-box',
                    margin: 0
                  }}
                >
                  <div
                    style={{
                      width: '100%',
                      textAlign: 'center',
                      padding: '7px 10px',
                      background: 'rgba(255, 255, 255, 0.06)',
                      border: '1px solid rgba(255, 255, 255, 0.12)',
                      borderRadius: '8px',
                      color: 'rgba(255, 255, 255, 0.55)',
                      fontSize: '12px',
                      fontWeight: 600,
                      letterSpacing: '0.01em'
                    }}
                  >
                    Рейтинг не сформирован
                  </div>
                </div>
              )
            ) : (
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'rgba(255, 255, 255, 0.03)',
                  borderRadius: '8px'
                }}
              />
            )}
            </div>
          </div>

          {/* Right Column: Information, Actions & Synopsis */}
          <div className="tv-media-info-col">
            {/* Header row with Title (Reduced by ~30% from 32px to 22px for 1-line fit) */}
            <div
              className="tv-media-header-row"
              style={{
                display: 'flex',
                alignItems: 'center',
                marginBottom: '10px',
                paddingRight: '40px',
                minHeight: '36px'
              }}
            >
              <h1
                className="tv-media-title"
                title={currentDetails.title}
                style={{
                  margin: 0,
                  fontSize: '22px',
                  fontWeight: 800,
                  color: '#ffffff',
                  lineHeight: '1.25',
                  letterSpacing: '-0.01em',
                  maxWidth: '100%'
                }}
              >
                {currentDetails.title}
              </h1>
            </div>

            <div className="tv-media-subline" style={{ marginBottom: '10px', minHeight: '28px', display: 'flex', alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden' }}>
              {displayYear > 1950 && displayYear <= new Date().getFullYear() + 2 && <span className="tv-media-year">{displayYear}</span>}
              <span className="tv-media-type-tag">
                {currentDetails.mediaType === 'movie' ? 'Фильм' : (currentDetails.genres?.some((g: string) => /шоу|reality/i.test(g)) ? 'Телешоу' : 'Сериал')}
              </span>
              {currentDetails.country && (
                <span className="tv-media-country-tag">
                  {currentDetails.country}
                </span>
              )}
              {currentDetails.is4k && (
                <span
                  className="tv-media-4k-tag"
                  style={{
                    background: 'rgba(245, 158, 11, 0.25)',
                    border: '1px solid #f59e0b',
                    color: '#fbbf24',
                    padding: '3px 8px',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: 800,
                    marginRight: '12px',
                    display: 'inline-block'
                  }}
                >
                  4K UHD
                </span>
              )}
              {currentDetails.episodeText && (
                <span className="tv-media-episode-tag">
                  {currentDetails.episodeText}
                </span>
              )}
              {durationText && <span className="tv-media-runtime">⏱ {durationText}</span>}
            </div>

            {currentDetails.dubbingStudios && currentDetails.dubbingStudios.length > 0 && (() => {
              const garbageRe = /^(?:\d+\s*сезон|\d+(?:\s*[-–]\s*\d+)?\s*сери[яий]|расширенная\s*версия|режисс[её]рская\s*версия|театральная\s*версия|полная\s*версия|без\s*цензуры|uncut|extended|director'?s\s*cut|special\s*edition|4k|uhd|hdr|sdr|1080p?|720p?|ukr|rus|eng|dms|vo)$/iu;
              const formatDubTag = (s: string): string => {
                const t = s.trim();
                if (/^mvo$/i.test(t)) return 'Многоголосый перевод';
                if (/^dvo$/i.test(t)) return 'Двухголосый перевод';
                if (/^avo$/i.test(t)) return 'Авторский перевод';
                if (/^(?:dub|дубляж)$/i.test(t)) return 'Дубляж';
                if (/^(?:sub|subs|subtitles|субтитры)$/i.test(t)) return 'Субтитры';
                return t;
              };
              const seenDubKeys = new Set<string>();
              let uniqueDubs = currentDetails.dubbingStudios
                .map(formatDubTag)
                .filter((studio) => {
                  const trimmed = studio.trim();
                  if (!trimmed || garbageRe.test(trimmed)) return false;
                  const k = trimmed.toLowerCase().replace(/ё/g, 'е').replace(/[-–—_\s]+/g, '');
                  if (!k || seenDubKeys.has(k)) return false;
                  seenDubKeys.add(k);
                  return true;
                });
              const hasOrigFull = uniqueDubs.some((s) => /^оригинальная\s+озвучка$/iu.test(s.trim()));
              const isRuSeries = Boolean(item.isRussianOriginal) || (
                typeof currentDetails.country === 'string' &&
                /(?:россия|ссср)/iu.test(currentDetails.country) &&
                (!currentDetails.originalTitle || /[а-яё]/iu.test(currentDetails.originalTitle))
              );
              if (isRuSeries && hasOrigFull) {
                uniqueDubs = ['Оригинальная озвучка'];
              } else if (hasOrigFull) {
                uniqueDubs = uniqueDubs.filter((s) => !/^(?:оригинал|оригинальная|original)$/iu.test(s.trim()));
              }
              if (uniqueDubs.length === 0) return null;
              return (
                <div className="tv-media-dubs-row">
                  {uniqueDubs.map((studio) => (
                    <span key={studio} className="tv-media-dub-tag">
                      {studio}
                    </span>
                  ))}
                </div>
              );
            })()}

            {/* Genres Row - Fixed 1-row height so action buttons never shift when genres load */}
            <div
              className="tv-media-genres-row"
              style={{
                height: '34px',
                minHeight: '34px',
                maxHeight: '34px',
                marginBottom: '12px',
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'nowrap',
                overflow: 'hidden',
                gap: '6px'
              }}
            >
              {(() => {
                const cleanGenres = (currentDetails.genres || []).filter((g) => !/^(?:сериалы?|фильмы?)$/iu.test(g.trim()));
                return cleanGenres.length > 0 ? (
                  cleanGenres.slice(0, 4).map((g) => (
                    <span key={g} className="tv-media-genre-pill" style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
                      {g}
                    </span>
                  ))
                ) : (
                  <span style={{ visibility: 'hidden', height: '22px', display: 'inline-block' }}>&nbsp;</span>
                );
              })()}
            </div>

            {/* Action Buttons Row */}
            <div
              className="tv-media-actions-row"
              style={{
                display: 'flex',
                alignItems: 'center',
                marginTop: '0px',
                marginBottom: '20px'
              }}
            >
              <button
                ref={searchBtnRef}
                type="button"
                className="tv-media-search-btn"
                onClick={handleSearchClick}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.keyCode === 39) {
                    e.preventDefault();
                    trailerBtnRef.current?.focus();
                  } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
                    if (isOverviewOverflowing) {
                      e.preventDefault();
                      synopsisBtnRef.current?.focus();
                    }
                  }
                }}
              >
                <span className="tv-media-btn-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="10.5" cy="10.5" r="6.8" />
                    <path d="M8 8.2a3.6 3.6 0 0 1 4.2-.6" opacity="0.65" />
                    <path d="M15.6 15.6L21 21" strokeWidth="2.6" />
                  </svg>
                </span>
                <span className="tv-media-btn-text">ИСКАТЬ ТОРРЕНТЫ</span>
              </button>

              <button
                ref={trailerBtnRef}
                type="button"
                className="tv-media-trailer-btn"
                onClick={handleTrailerClick}
                tabIndex={0}
                title={hasTrailer ? 'Смотреть трейлер на YouTube' : 'Искать трейлер на YouTube'}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft' || e.keyCode === 37) {
                    e.preventDefault();
                    searchBtnRef.current?.focus();
                  } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
                    if (isOverviewOverflowing) {
                      e.preventDefault();
                      synopsisBtnRef.current?.focus();
                    }
                  }
                }}
              >
                <span className="tv-media-btn-icon">▶</span>
                <span className="tv-media-btn-text">СМОТРЕТЬ ТРЕЙЛЕР</span>
              </button>
            </div>

            {/* Synopsis */}
            {currentDetails.overview ? (
              <div
                className="tv-media-synopsis-box"
                style={{ marginBottom: '16px', minHeight: AndroidBridge.is720pScreen() ? '138px' : '168px' }}
              >
                <h3 className="tv-media-section-heading" style={{ marginBottom: '6px' }}>
                  О {currentDetails.mediaType === 'movie' ? 'фильме' : 'сериале'}:
                </h3>
                <p
                  ref={synopsisTextRef}
                  className="tv-media-synopsis-text"
                  style={{
                    display: '-webkit-box',
                    WebkitBoxOrient: 'vertical',
                    WebkitLineClamp: 5,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    lineHeight: AndroidBridge.is720pScreen() ? '20px' : '26px',
                    maxHeight: AndroidBridge.is720pScreen() ? '100px' : '130px',
                    fontSize: AndroidBridge.is720pScreen() ? '14px' : '17px',
                    margin: 0
                  }}
                >
                  {currentDetails.overview}
                </p>
                {isOverviewOverflowing && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: AndroidBridge.is720pScreen() ? '6px' : '10px' }}>
                    <button
                      ref={synopsisBtnRef}
                      type="button"
                      className="tv-synopsis-action-btn focusable"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowFullOverview(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowUp' || e.keyCode === 38) {
                          e.preventDefault();
                          trailerBtnRef.current?.focus();
                        } else if (e.key === 'ArrowLeft' || e.keyCode === 37) {
                          e.preventDefault();
                          searchBtnRef.current?.focus();
                        } else if (
                          e.key === 'Enter' ||
                          e.key === ' ' ||
                          e.key === 'Select' ||
                          e.key === 'Ok' ||
                          e.keyCode === 13 ||
                          e.keyCode === 23 ||
                          e.keyCode === 66
                        ) {
                          e.preventDefault();
                          setShowFullOverview(true);
                        }
                      }}
                    >
                      <span style={{ fontSize: '15px', marginRight: '6px' }}>📄</span>
                      <span>ПОДРОБНЕЕ...</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div
                className="tv-media-synopsis-box"
                style={{
                  marginBottom: '16px',
                  minHeight: AndroidBridge.is720pScreen() ? '138px' : '168px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <div style={{ color: 'rgba(255, 255, 255, 0.35)', fontSize: '13px' }}>
                  {detailsLoaded ? 'Описание отсутствует' : 'Загрузка описания...'}
                </div>
              </div>
            )}

            {/* Director & Key Cast */}
            <div
              className="tv-media-credits-box"
              style={{
                minHeight: AndroidBridge.is720pScreen() ? '38px' : '46px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-start'
              }}
            >
              {currentDetails.director ? (
                <div className="tv-media-credit-line">
                  <span className="tv-credit-label">Режиссёр:</span>
                  <span className="tv-credit-val">{currentDetails.director}</span>
                </div>
              ) : null}

              {currentDetails.actors && currentDetails.actors.length > 0 ? (
                <div className="tv-media-credit-line">
                  <span className="tv-credit-label">В главных ролях:</span>
                  <span className="tv-credit-val">{currentDetails.actors.join(', ')}</span>
                </div>
              ) : (
                <div className="tv-media-credit-line" style={{ visibility: 'hidden' }}>
                  <span className="tv-credit-label">В главных ролях:</span>
                  <span className="tv-credit-val">&nbsp;</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Full Overview Modal Dialog */}
      {showFullOverview && (
        <div
          className="tv-modal-overlay tv-overview-modal-overlay"
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.85)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999
          }}
          onClick={closeFullOverview}
        >
          <div
            className="tv-overview-modal-dialog"
            onClick={(e) => e.stopPropagation()}
            tabIndex={-1}
            onKeyDown={(e) => {
              const action = parseRemoteKey(e as any);
              if (e.key === 'Escape' || e.keyCode === 27 || action === 'BACK') {
                e.preventDefault();
                e.stopPropagation();
                closeFullOverview();
                return;
              }
              if (action === 'DOWN' || e.key === 'ArrowDown' || e.keyCode === 40) {
                if (canOverviewScroll && overviewScrollRef.current) {
                  e.preventDefault();
                  overviewScrollRef.current.scrollBy({ top: 110, behavior: 'smooth' });
                } else {
                  e.preventDefault();
                }
              } else if (action === 'UP' || e.key === 'ArrowUp' || e.keyCode === 38) {
                if (canOverviewScroll && overviewScrollRef.current && overviewScrollRef.current.scrollTop > 10) {
                  e.preventDefault();
                  overviewScrollRef.current.scrollBy({ top: -110, behavior: 'smooth' });
                } else {
                  e.preventDefault();
                  overviewCloseBtnRef.current?.focus({ preventScroll: true });
                }
              }
            }}
            style={{
              width: AndroidBridge.is720pScreen() ? '88vw' : '75vw',
              maxWidth: AndroidBridge.is720pScreen() ? '860px' : '1050px',
              height: 'auto',
              minHeight: 0,
              maxHeight: AndroidBridge.is720pScreen() ? '88vh' : '84vh',
              background: '#14171f',
              border: '1.5px solid rgba(255, 255, 255, 0.16)',
              borderRadius: '20px',
              boxShadow: '0 24px 60px rgba(0, 0, 0, 0.9), 0 0 1px rgba(255, 255, 255, 0.2)',
              display: 'flex',
              flexDirection: 'column',
              outline: 'none',
              position: 'relative',
              overflow: 'hidden',
              boxSizing: 'border-box'
            }}
          >
            {/* Modal Header */}
            <div
              className="tv-overview-modal-header"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: AndroidBridge.is720pScreen() ? '16px 24px' : '22px 34px',
                borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
                background: '#181c26'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, flex: 1 }}>
                <div
                  className="tv-overview-modal-icon"
                  style={{
                    width: AndroidBridge.is720pScreen() ? '38px' : '48px',
                    height: AndroidBridge.is720pScreen() ? '38px' : '48px',
                    minWidth: AndroidBridge.is720pScreen() ? '38px' : '48px',
                    borderRadius: '12px',
                    background: 'rgba(255, 255, 255, 0.07)',
                    border: '1px solid rgba(255, 255, 255, 0.12)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: AndroidBridge.is720pScreen() ? '20px' : '26px',
                    marginRight: AndroidBridge.is720pScreen() ? '14px' : '22px',
                    flexShrink: 0
                  }}
                >
                  🎬
                </div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <h2
                    className="tv-overview-modal-title"
                    style={{
                      margin: 0,
                      fontSize: AndroidBridge.is720pScreen() ? '20px' : '24px',
                      fontWeight: 800,
                      color: '#ffffff',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      lineHeight: '1.25'
                    }}
                  >
                    {currentDetails.title}
                  </h2>
                  <span
                    className="tv-overview-modal-subtitle"
                    style={{ fontSize: AndroidBridge.is720pScreen() ? '11px' : '13px', color: '#38bdf8', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}
                  >
                    Полное описание
                  </span>
                </div>
              </div>

              <button
                ref={overviewCloseBtnRef}
                type="button"
                className="tv-media-close-btn tv-overview-close-btn tv-mobile-close-btn focusable"
                onClick={closeFullOverview}
                title="Назад к карточке"
                tabIndex={0}
                style={{ position: 'static', flexShrink: 0 }}
              >
                {(typeof document !== 'undefined' && document.documentElement.getAttribute('data-device')?.startsWith('mobile')) ? (
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
                ) : (
                  '✕'
                )}
              </button>
            </div>

            {/* Description content (vertically centered when fits, top-aligned and scrollable when exceeds) */}
            <div
              ref={overviewScrollRef}
              className={`tv-overview-content-scroll ${canOverviewScroll ? 'has-overview-scroll' : ''}`}
              tabIndex={-1}
              style={{
                flex: '0 1 auto',
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: canOverviewScroll ? 'flex-start' : 'center',
                alignItems: 'center',
                padding: AndroidBridge.is720pScreen() ? '20px 38px' : '28px 54px',
                overflowY: canOverviewScroll ? 'auto' : 'hidden',
                overflowX: 'hidden',
                scrollbarWidth: canOverviewScroll ? 'thin' : 'none',
                scrollbarColor: canOverviewScroll ? 'rgba(148, 163, 184, 0.55) transparent' : undefined,
                boxSizing: 'border-box',
                outline: 'none',
                WebkitTapHighlightColor: 'transparent'
              }}
            >
              <div
                ref={overviewTextRef}
                className="tv-full-overview-text"
                tabIndex={-1}
                style={{
                  width: '100%',
                  lineHeight: AndroidBridge.is720pScreen() ? '1.62' : '1.68',
                  color: '#f1f5f9',
                  fontSize: AndroidBridge.is720pScreen() ? '17px' : '21px',
                  fontWeight: 500,
                  whiteSpace: 'pre-line',
                  textAlign: 'left',
                  outline: 'none',
                  WebkitTapHighlightColor: 'transparent'
                }}
              >
                {currentDetails.overview}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
