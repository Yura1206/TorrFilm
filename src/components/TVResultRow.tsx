import React, { useRef } from 'react';
import type { TorrentResult } from '../shared/types';
import { formatDynamicRange } from '../lib/metadata';

interface TVResultRowProps {
  item: TorrentResult;
  index?: number;
  onSelect: (item: TorrentResult) => void;
  onFocusItem?: (id: string, index?: number) => void;
  isSelectMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (item: TorrentResult) => void;
  onLongPress?: (item: TorrentResult) => void;
  onLongPressArrowRight?: (item: TorrentResult) => void;
  onLongPressArrowLeft?: (item: TorrentResult) => void;
}

const formatDate = (dateStr?: string): string => {
  if (!dateStr) return '';
  try {
    const d = new Date(dateStr);
    if (!isNaN(d.getTime())) {
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      return `${day}.${month}.${year}`;
    }
  } catch {}
  return dateStr.length > 10 ? dateStr.slice(0, 10) : dateStr;
};

const SUBTEXT_KEEP_PAREN_RE = /\b(Extended|Uncut|Theatrical|IMAX|3D|4K|UHD|HDR|HDR10|DV|WEB|WEB-DL|WEBRip|BD|BDRip|BDRemux|DVD|HDTV|Dub|MVO|DVO|AVO|Sub|Rus|Eng|Ukr|Orig|Original|Оригинал|Дубляж|Многоголосый|Двухголосый|Авторский|Любительский|Субтитры|LostFilm|HDRezka|RHS|Red Head Sound|Jaskier|TVShows|NewStudio|AlexFilm|Kubik|Кубик|Пифагор|Мосфильм|Невафильм|Яскъер|Кириллица|ColdFilm|BaibaKo|AniLibria|AniDUB|Полная|Расширенная|Режиссерская|Сезон|Серия|серии|из|сезон)\b/i;

function formatCleanListSubtext(rawTitle: string): string {
  if (!rawTitle) return '';
  let s = rawTitle.trim();

  // 1. Remove explicit "(от ...)", "[от ...]", "(by ...)", "[by ...]"
  s = s.replace(/[\(\[]\s*(?:от|by)\s+[^()\[\]]{2,60}[\)\]]/gi, '');

  // 2. Remove "R.G. <Group>" or "R.G <Group>"
  s = s.replace(/(?:\s*[|,]\s*|\s+)(?:от\s+)?R\.?G\.?\s+[A-Za-zА-Яа-яЁё0-9._-]{2,40}(?=\s*$|\s*[|\[(,])/gi, '');

  // 3. Remove "от <Releaser>" / "by <Releaser>" when appearing after tech tags/brackets (never inside Russian title itself)
  s = s.replace(/(?:\s*[|,]\s*|\s+)(?:от|by)\s+[A-Za-zА-Яа-яЁё0-9._-]{2,40}(?:\s+[A-Za-z0-9._-]{2,20})?(?=\s*$|\s*[|\[\](,])/gi, (m, offset, str) => {
    const prefix = str.slice(0, offset);
    if (/(\]|\)\s*|1080p|2160p|720p|WEB|BD|HDR|HEVC|AVC|Dub|MVO|\|)/i.test(prefix)) {
      return '';
    }
    return m;
  });

  // 4. Strip slash-separated English/Latin-only title segments before (, [, or |
  const splitMatch = s.match(/(\(|\[|\|)/);
  let head = splitMatch && splitMatch.index !== undefined ? s.slice(0, splitMatch.index) : s;
  const tail = splitMatch && splitMatch.index !== undefined ? s.slice(splitMatch.index) : '';
  if (head.includes('/')) {
    const parts = head.split('/').map((p) => p.trim()).filter(Boolean);
    const cyrParts = parts.filter((p) => /[А-Яа-яЁё]/.test(p));
    if (cyrParts.length > 0) {
      head = cyrParts.join(' / ') + (tail ? ' ' : '');
    }
  }
  s = head + tail;

  // 5. Strip director parentheticals (explicit "реж." or "(Name / Name)" before metadata "[...]")
  s = s.replace(/\(([^()]{2,120})\)/g, (full, inner: string, offset: number, str: string) => {
    const trimmed = inner.trim();
    if (/^(?:реж(?:исс[её]р)?[\.:\s])/i.test(trimmed)) return '';
    if (/\d/.test(trimmed)) return full;
    if (SUBTEXT_KEEP_PAREN_RE.test(trimmed)) return full;
    const after = str.slice(offset + full.length);
    if (after.includes('[')) return '';
    return full;
  });

  // 6. Remove trailing releaser brackets/tags like "[HEVC-CLUB]" or "| ExKinoRay" at the very end if not tech/dub
  const endBracket = s.match(/\s*\[([A-Za-z0-9._-]{3,35})\]\s*$/);
  if (endBracket && !SUBTEXT_KEEP_PAREN_RE.test(endBracket[1]) && !/\d{4}/.test(endBracket[1])) {
    s = s.slice(0, endBracket.index);
  }
  const endPipe = s.match(/\s*\|\s*([A-Za-z0-9._-]{3,35})\s*$/);
  if (endPipe && !SUBTEXT_KEEP_PAREN_RE.test(endPipe[1])) {
    s = s.slice(0, endPipe.index);
  }

  s = s.replace(/\s*[|,]\s*$/, '');
  return s.replace(/\s{2,}/g, ' ').trim();
}

export const TVResultRow: React.FC<TVResultRowProps> = React.memo(({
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
  const rowRef = useRef<HTMLButtonElement | null>(null);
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

  React.useEffect(() => {
    return () => {
      clearArrowHold();
    };
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const key = e.key;
    const code = e.keyCode;
    // 1-Click single remote button navigation down across list items
    if (key === 'ArrowDown' || key === 'Down' || code === 40 || code === 20) {
      e.preventDefault();
      e.stopPropagation();
      const currentEl = rowRef.current;
      if (currentEl) {
        const rows = currentEl.parentElement?.children;
        const currentIdx = index ?? (rows ? Array.prototype.indexOf.call(rows, currentEl) : -1);
        if (rows && currentIdx !== -1 && currentIdx + 1 < rows.length) {
          const nextIdx = currentIdx + 1;
          const nextRow = rows.item(nextIdx) as HTMLElement | null;
          if (!nextRow) return;
          const scrollArea = document.querySelector<HTMLElement>('.tv-results-area');

          const currentPage = Math.floor(currentIdx / 5);
          const nextPage = Math.floor(nextIdx / 5);

          if (scrollArea && nextPage !== currentPage) {
            const areaRect = scrollArea.getBoundingClientRect();
            const targetRect = nextRow.getBoundingClientRect();
            const padTop = parseFloat(getComputedStyle(scrollArea).paddingTop) || 8;
            const scrollDelta = targetRect.top - (areaRect.top + padTop);
            scrollArea.scrollBy({ top: scrollDelta, behavior: 'auto' });
          }

          nextRow.focus({ preventScroll: true });
        }
      }
      return;
    }

    // 1-Click single remote button navigation up across list items
    if (key === 'ArrowUp' || key === 'Up' || code === 38 || code === 19) {
      const currentEl = rowRef.current;
      if (currentEl) {
        const rows = currentEl.parentElement?.children;
        const currentIdx = index ?? (rows ? Array.prototype.indexOf.call(rows, currentEl) : -1);
        if (rows && currentIdx > 0) {
          e.preventDefault();
          e.stopPropagation();
          const prevIdx = currentIdx - 1;
          const prevRow = rows.item(prevIdx) as HTMLElement | null;
          if (!prevRow) return;
          const scrollArea = document.querySelector<HTMLElement>('.tv-results-area');

          const currentPage = Math.floor(currentIdx / 5);
          const prevPage = Math.floor(prevIdx / 5);

          if (scrollArea && prevPage !== currentPage) {
            if (prevPage === 0) {
              scrollArea.scrollTo({ top: 0, behavior: 'auto' });
            } else {
              const pageStartRow = rows.item(prevPage * 5) as HTMLElement | null;
              if (pageStartRow) {
                const areaRect = scrollArea.getBoundingClientRect();
                const targetRect = pageStartRow.getBoundingClientRect();
                const padTop = parseFloat(getComputedStyle(scrollArea).paddingTop) || 8;
            const scrollDelta = targetRect.top - (areaRect.top + padTop);
                scrollArea.scrollBy({ top: scrollDelta, behavior: 'auto' });
              }
            }
          }

          prevRow.focus({ preventScroll: true });
        } else if (currentIdx === 0) {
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
    if (e.key === 'ArrowRight' || e.keyCode === 39) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        startArrowHold('ArrowRight');
      }
      return;
    }
    if (e.key === 'ArrowLeft' || e.keyCode === 37) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        startArrowHold('ArrowLeft');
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

      // Guard: discard stray keyup if keydown did not start on this row (e.g. after closing delete bar)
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

  const displayTitle = (item.title || '').replace(/(\p{L})(\()/gu, '$1 $2');

  return (
    <button
      ref={rowRef}
      type="button"
      id={`torrent-item-${item.id}`}
      className={`tv-row-item ${isSelectMode && isSelected ? 'selected' : ''}`}
      tabIndex={0}
      onClick={handleClick}
      onFocus={() => onFocusItem?.(item.id, index)}
      onBlur={clearArrowHold}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onContextMenu={handleContextMenu}
    >
      {isSelectMode && (
        <div className={`tv-selection-checkbox ${isSelected ? 'checked' : ''}`}>
          {isSelected ? '✓' : ''}
        </div>
      )}

      {/* Badges Left */}
      <div className="tv-row-badges">
        <span className={`tv-provider-tag prov-${item.providerId}`}>
          {item.providerId === 'torrentkino' || (item.providerName && item.providerName.toLowerCase().includes('torrentkino'))
            ? 'TK'
            : item.providerName}
        </span>
        <span className={`tv-tech-tag res-${item.resolution !== 'unknown' ? item.resolution : 'na'}`}>
          {item.resolution !== 'unknown' ? item.resolution : 'N/A'}
        </span>
        {item.dynamicRange !== 'unknown' && (
          <span className="tv-tech-tag range">
            {formatDynamicRange(item.dynamicRange, item)}
          </span>
        )}
      </div>

      {/* Title & Info Center */}
      <div className="tv-row-main">
        <div className="tv-row-title-line">
          <span className="tv-row-title">{displayTitle}</span>
          {item.year && (
            <span className="tv-row-year">
              ({item.yearEnd && item.yearEnd !== item.year ? `${item.year}-${item.yearEnd}` : item.year})
            </span>
          )}
          {item.season && (
            <span className="tv-row-season">Сезон {item.season}</span>
          )}
        </div>
        <div className="tv-row-subtext">
          {formatCleanListSubtext(item.rawTitle)}
        </div>
      </div>

      {/* Metrics Right (Seeds, Size, Date) */}
      <div className="tv-row-metrics">
        <div className="tv-row-metric-size">{item.sizeLabel || '—'}</div>
        <div className="tv-row-metric-peers">
          <span className="tv-seeds">▲ {item.seeds ?? 0}</span>
          <span className="tv-leeches">
            {`▼ ${item.leeches ?? 0}`}
          </span>
        </div>
        <div className="tv-row-metric-date">{formatDate(item.publishedAt) || '—'}</div>
      </div>
    </button>
  );
});
