import React, { useEffect, useState, useRef } from 'react';
import type { TorrentResult } from '../shared/types';
import { posterService, resolveNativeImageSrc, getCachedNativeImageSrc, preloadPosterImage } from '../services/poster-service';
import { TVStorage } from '../services/storage';
import { formatDynamicRange } from '../lib/metadata';

interface TVResultCardProps {
  item: TorrentResult;
  index?: number;
  isFocused?: boolean;
  onSelect: (item: TorrentResult) => void;
  onFocusItem?: (id: string, index?: number) => void;
  isSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (item: TorrentResult) => void;
  onLongPress?: (item: TorrentResult) => void;
  onLongPressArrowRight?: (item: TorrentResult) => void;
  onLongPressArrowLeft?: (item: TorrentResult) => void;
}

export const TVResultCard: React.FC<TVResultCardProps> = React.memo(({
  item,
  index,
  onSelect,
  onFocusItem,
  isSelectMode,
  isSelected,
  onToggleSelect,
  onLongPress,
  onLongPressArrowRight,
  onLongPressArrowLeft
}) => {
  const cachedInitial = item.posterUrl || posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles, item.contentType);
  if (!item.posterUrl && cachedInitial) {
    item.posterUrl = cachedInitial;
  }
  const [posterUrl, setPosterUrl] = useState<string | null>(cachedInitial || null);
  const [displaySrc, setDisplaySrc] = useState<string | null>(
    () => getCachedNativeImageSrc(cachedInitial) || cachedInitial || null
  );
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const longPressTimerRef = useRef<any>(null);
  const isLongPressRef = useRef(false);
  const handledByKeyRef = useRef(false);
  const arrowHoldTimerRef = useRef<any>(null);
  const arrowHoldKeyRef = useRef<'ArrowRight' | 'ArrowLeft' | null>(null);
  const arrowHoldTriggeredRef = useRef(false);

  const clearArrowHold = () => {
    if (arrowHoldTimerRef.current) {
      clearTimeout(arrowHoldTimerRef.current);
      arrowHoldTimerRef.current = null;
    }
    arrowHoldKeyRef.current = null;
  };

  const startArrowHold = (dir: 'ArrowRight' | 'ArrowLeft') => {
    if (document.documentElement.getAttribute('data-device') !== 'tv') return;
    if (arrowHoldKeyRef.current === dir && (arrowHoldTimerRef.current || arrowHoldTriggeredRef.current)) return;
    clearArrowHold();
    arrowHoldKeyRef.current = dir;
    arrowHoldTriggeredRef.current = false;
    arrowHoldTimerRef.current = setTimeout(() => {
      arrowHoldTimerRef.current = null;
      arrowHoldTriggeredRef.current = true;
      if (dir === 'ArrowRight') {
        onLongPressArrowRight?.(item);
      } else {
        onLongPressArrowLeft?.(item);
      }
    }, 450);
  };

  useEffect(() => {
    return () => {
      clearArrowHold();
    };
  }, []);

  useEffect(() => {
    if (cachedInitial) {
      preloadPosterImage(cachedInitial);
    }
  }, [cachedInitial]);

  useEffect(() => {
    let active = true;
    if (posterUrl) {
      preloadPosterImage(posterUrl);
      const cached = getCachedNativeImageSrc(posterUrl) || posterUrl;
      if (cached && cached !== displaySrc) {
        setDisplaySrc(cached);
      } else if (!cached) {
        resolveNativeImageSrc(posterUrl)
          .then((src) => {
            if (active && src) {
              setDisplaySrc(src);
              preloadPosterImage(src);
            }
          })
          .catch(() => {
            if (active) setDisplaySrc(posterUrl);
          });
      }
    } else {
      setDisplaySrc(null);
    }
    return () => {
      active = false;
    };
  }, [posterUrl]);

  useEffect(() => {
    if (item.posterUrl && item.posterUrl !== posterUrl) {
      setPosterUrl(item.posterUrl);
      setDisplaySrc(getCachedNativeImageSrc(item.posterUrl) || item.posterUrl);
    }
  }, [item.posterUrl]);

  useEffect(() => {
    let active = true;
    if (!posterUrl && !item.posterUrl) {
      const fastCached = posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles, item.contentType);
      if (fastCached) {
        setPosterUrl(fastCached);
        setDisplaySrc(getCachedNativeImageSrc(fastCached) || fastCached);
        item.posterUrl = fastCached;
        TVStorage.updateItemPoster(item.id, fastCached, item.title, item.year);
        preloadPosterImage(fastCached);
        return;
      }
      posterService
        .resolvePoster(item.title, item.year, item.pageUrl, item.contentType, item.season, item.alternativeTitles)
        .then((url) => {
          if (active && url) {
            setPosterUrl(url);
            setDisplaySrc(getCachedNativeImageSrc(url) || url);
            item.posterUrl = url;
            TVStorage.updateItemPoster(item.id, url, item.title, item.year);
            preloadPosterImage(url);
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [posterUrl, item.posterUrl, item.title, item.year, item.pageUrl, item.contentType, item.season]);

  const handlePosterError = () => {
    if (!posterUrl) return;
    const currentFailed = posterUrl;
    posterService
      .resolveAlternativePoster(item.title, item.year, item.pageUrl, item.contentType, item.season, currentFailed, item.alternativeTitles)
      .then((altUrl) => {
        if (altUrl && altUrl !== currentFailed) {
          setPosterUrl(altUrl);
          item.posterUrl = altUrl;
          TVStorage.updateItemPoster(item.id, altUrl, item.title, item.year);
        } else {
          setPosterUrl(null);
          item.posterUrl = undefined;
        }
      })
      .catch(() => {
        setPosterUrl(null);
        item.posterUrl = undefined;
      });
  };

  const formatSubline = () => {
    const isReality = item.contentType === 'reality';
    const isSeries = !isReality && (item.contentType === 'series' || !!item.season);
    const typeName = isReality ? 'Телешоу' : isSeries ? 'Сериал' : 'Фильм';

    if (item.year) {
      const yearStr = item.yearEnd && item.yearEnd !== item.year ? `${item.year}-${item.yearEnd}` : `${item.year}`;
      const yearPart = `${typeName} ${yearStr} года`;
      if ((isSeries || isReality) && item.season) {
        return `${yearPart} • Сезон ${item.season}`;
      }
      return yearPart;
    }

    if ((isSeries || isReality) && item.season) {
      return `${typeName} • Сезон ${item.season}`;
    }

    return typeName;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const key = e.key;
    const code = e.keyCode;
    const currentEl = cardRef.current;
    const cards = currentEl?.parentElement?.children;
    const currentIdx = index ?? (cards && currentEl ? Array.prototype.indexOf.call(cards, currentEl) : -1);
    const cardAt = (idx: number) => cards?.item(idx) as HTMLElement | null | undefined;
    // 1-Click single remote button navigation down across table/grid rows
    if (key === 'ArrowDown' || key === 'Down' || code === 40 || code === 20) {
      e.preventDefault();
      e.stopPropagation();
      if (currentEl && cards) {
        const lastIdx = cards.length - 1;
        const curRow = Math.floor(currentIdx / 2);
        const lastRow = Math.floor(lastIdx / 2);
        if (currentIdx !== -1 && curRow < lastRow) {
          const nextIdx = Math.min(currentIdx + 2, lastIdx);
          const nextCard = cardAt(nextIdx);
          if (!nextCard) return;
          const scrollArea = document.querySelector<HTMLElement>('.tv-results-area');
          const curPage = Math.floor(currentIdx / 4);
          const nextPage = Math.floor(nextIdx / 4);

          if (scrollArea && nextPage !== curPage) {
            const pageStart = cardAt(nextPage * 4) || nextCard;
            const areaRect = scrollArea.getBoundingClientRect();
            const targetRect = pageStart.getBoundingClientRect();
            const scrollDelta = targetRect.top - (areaRect.top + 12);
            scrollArea.scrollBy({ top: scrollDelta, behavior: 'auto' });
          }

          nextCard.focus({ preventScroll: true });
        }
      }
      return;
    }

    // 1-Click single remote button navigation up across table/grid rows
    if (key === 'ArrowUp' || key === 'Up' || code === 38 || code === 19) {
      if (currentEl && cards) {
        if (currentIdx >= 2) {
          e.preventDefault();
          e.stopPropagation();
          const prevIdx = currentIdx - 2;
          const prevCard = cardAt(prevIdx);
          if (!prevCard) return;
          const scrollArea = document.querySelector<HTMLElement>('.tv-results-area');
          const curPage = Math.floor(currentIdx / 4);
          const prevPage = Math.floor(prevIdx / 4);

          if (scrollArea && prevPage !== curPage) {
            if (prevPage === 0) {
              scrollArea.scrollTo({ top: 0, behavior: 'auto' });
            } else {
              const pageStart = cardAt(prevPage * 4);
              if (pageStart) {
                const areaRect = scrollArea.getBoundingClientRect();
                const targetRect = pageStart.getBoundingClientRect();
                const scrollDelta = targetRect.top - (areaRect.top + 12);
                scrollArea.scrollBy({ top: scrollDelta, behavior: 'auto' });
              }
            }
          }

          prevCard.focus({ preventScroll: true });
        } else if (currentIdx >= 0 && currentIdx < 2) {
          // First row of cards: jump up to filter/view controls
          e.preventDefault();
          e.stopPropagation();
          const filterTarget = document.querySelector<HTMLElement>(
            '.tv-section-tab-btn.active, .tv-section-tab-btn, .tv-view-btn.active, .tv-view-btn'
          );
          if (filterTarget) {
            filterTarget.focus({ preventScroll: true });
            const scrollArea = document.querySelector('.tv-results-area');
            if (scrollArea) {
              scrollArea.scrollTo({ top: 0, behavior: 'auto' });
            }
          }
        }
      }
      return;
    }

    // 1-Click single remote button navigation right across columns (or long press to Settings)
    if (e.key === 'ArrowRight' || e.keyCode === 39) {
      if (currentEl && cards) {
        if (currentIdx !== -1 && currentIdx % 2 === 0 && currentIdx + 1 < cards.length) {
          e.preventDefault();
          e.stopPropagation();
          cardAt(currentIdx + 1)?.focus({ preventScroll: true });
        } else {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            startArrowHold('ArrowRight');
          }
        }
      }
      return;
    }

    // 1-Click single remote button navigation left across columns (or long press to Quality filter)
    if (e.key === 'ArrowLeft' || e.keyCode === 37) {
      if (currentEl && cards) {
        if (currentIdx !== -1 && currentIdx % 2 === 1) {
          e.preventDefault();
          e.stopPropagation();
          cardAt(currentIdx - 1)?.focus({ preventScroll: true });
        } else {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            startArrowHold('ArrowLeft');
          }
        }
      }
      return;
    }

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
      handledByKeyRef.current = true;
      setTimeout(() => {
        handledByKeyRef.current = false;
      }, 650);

      if (e.repeat) {
        if (!isLongPressRef.current && onLongPress) {
          isLongPressRef.current = true;
          onLongPress(item);
        }
        return;
      }
      if (!longPressTimerRef.current && onLongPress) {
        isLongPressRef.current = false;
        longPressTimerRef.current = setTimeout(() => {
          isLongPressRef.current = true;
          onLongPress(item);
        }, 550);
      }
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent) => {
    if (
      e.key === 'ArrowRight' ||
      e.keyCode === 39 ||
      e.key === 'ArrowLeft' ||
      e.keyCode === 37
    ) {
      clearArrowHold();
      arrowHoldTriggeredRef.current = false;
      return;
    }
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

      // Guard: discard stray keyup if keydown did not start on this card (e.g. after closing delete bar)
      if (!handledByKeyRef.current) {
        return;
      }

      if (longPressTimerRef.current) {
        clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }

      if (isLongPressRef.current) {
        isLongPressRef.current = false;
        setTimeout(() => {
          handledByKeyRef.current = false;
        }, 100);
        return;
      }

      setTimeout(() => {
        handledByKeyRef.current = false;
      }, 100);

      if (isSelectMode) {
        onToggleSelect?.(item);
      } else {
        onSelect(item);
      }
    }
  };

  const handleClick = () => {
    if (handledByKeyRef.current || isLongPressRef.current) {
      isLongPressRef.current = false;
      return;
    }
    if (isSelectMode) {
      onToggleSelect?.(item);
    } else {
      onSelect(item);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onLongPress?.(item);
  };

  return (
    <button
      ref={cardRef}
      type="button"
      id={`torrent-item-${item.id}`}
      className={`tv-card ${isSelectMode && isSelected ? 'selected' : ''}`}
      tabIndex={0}
      onClick={handleClick}
      onFocus={() => onFocusItem?.(item.id, index)}
      onBlur={clearArrowHold}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onContextMenu={handleContextMenu}
    >
      {isSelectMode && (
        <div className={`tv-card-checkbox ${isSelected ? 'checked' : ''}`}>
          {isSelected ? '✓' : ''}
        </div>
      )}

      <div className="tv-card-poster-wrap">
        {displaySrc || posterUrl ? (
          <img
            src={displaySrc || posterUrl}
            alt=""
            className="tv-card-poster"
            loading="eager"
            style={{ display: 'block' }}
            referrerPolicy="no-referrer"
            onError={handlePosterError}
          />
        ) : (
          <div className="tv-card-poster-placeholder">
            <span>🎬</span>
          </div>
        )}
      </div>

      <div className="tv-card-details">
        <div className="tv-card-top">
          <span className="tv-provider-tag">{item.providerName}</span>
          <h3 className="tv-card-title">{item.title}</h3>
          <p className="tv-card-subline">{formatSubline()}</p>
        </div>

        <div className="tv-card-tags">
          <span className={`tv-tech-tag res-${item.resolution !== 'unknown' ? item.resolution : 'na'}`}>
            {item.resolution !== 'unknown' ? item.resolution : 'N/A'}
          </span>
          {item.dynamicRange !== 'unknown' && (
            <span className="tv-tech-tag range">
              {formatDynamicRange(item.dynamicRange, item)}
            </span>
          )}
          <span className="tv-tech-tag size">{item.sizeLabel}</span>
          <span className="tv-card-tags-break" aria-hidden="true" />
          <span className="tv-tech-tag seeds">▲ {item.seeds ?? 0}</span>
          <span className="tv-tech-tag leeches">
            {`▼ ${item.leeches ?? 0}`}
          </span>
        </div>
      </div>
    </button>
  );
});
