import React from 'react';
import type { DynamicRange, Resolution, SortField } from '../shared/types';
import { AndroidBridge } from '../services/android-bridge';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';
import { useMobileDismissOnBack } from '../lib/useMobileDismissOnBack';

interface TVFiltersProps {
  selectedResolution: Resolution | 'all';
  setSelectedResolution: (res: Resolution | 'all') => void;
  selectedRange: DynamicRange | 'all';
  setSelectedRange: (range: DynamicRange | 'all') => void;
  availableYears: number[];
  selectedYear: number | 'all';
  onOpenYearModal: () => void;
  availableSeasons?: number[];
  selectedSeason: number | 'all';
  isSeriesActive?: boolean;
  onOpenSeasonModal: () => void;
  sortField: SortField;
  setSortField: (sort: SortField) => void;
  sortDirection: 'asc' | 'desc';
  setSortDirection: (dir: 'asc' | 'desc') => void;
  viewMode: 'grid' | 'list';
  setViewMode: (mode: 'grid' | 'list') => void;
  activeTab: 'found' | 'history' | 'favorites';
  setActiveTab: (tab: 'found' | 'history' | 'favorites') => void;
  foundCount: number;
  historyCount: number;
  favoritesCount: number;
  disabledTorrentFilters?: boolean;
  onFilterArrowDown?: () => boolean;
}

export const TVFilters: React.FC<TVFiltersProps> = ({
  selectedResolution,
  setSelectedResolution,
  selectedRange,
  setSelectedRange,
  availableYears,
  selectedYear,
  onOpenYearModal,
  availableSeasons = [],
  selectedSeason,
  isSeriesActive = false,
  onOpenSeasonModal,
  sortField,
  setSortField,
  sortDirection,
  setSortDirection,
  viewMode,
  setViewMode,
  activeTab,
  setActiveTab,
  foundCount,
  historyCount,
  favoritesCount,
  disabledTorrentFilters = false,
  onFilterArrowDown
}) => {
  const row1Ref = React.useRef<HTMLDivElement | null>(null);
  const row2Ref = React.useRef<HTMLDivElement | null>(null);
  const fullHdBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const sectionNavRef = React.useRef<HTMLDivElement | null>(null);
  const deviceMode = useDeviceLayoutMode();
  const [mobileMenu, setMobileMenu] = React.useState<'quality' | 'range' | 'sort' | null>(null);
  useMobileDismissOnBack(deviceMode === 'mobile-portrait' && mobileMenu !== null, () => setMobileMenu(null));

  React.useLayoutEffect(() => {
    if (deviceMode !== 'tv') return;
    let rafId = 0;
    const syncSectionNavWidth = () => {
      const fhd = fullHdBtnRef.current;
      const nav = sectionNavRef.current;
      if (!fhd || !nav) return;
      const fhdRight = fhd.getBoundingClientRect().right;
      const navLeft = nav.getBoundingClientRect().left;
      const targetWidth = Math.round(fhdRight - navLeft);
      if (targetWidth >= 140) {
        nav.style.setProperty('width', `${targetWidth}px`, 'important');
      }
    };
    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncSectionNavWidth);
    };
    scheduleSync();
    window.addEventListener('resize', scheduleSync);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleSync);
    };
  }, [deviceMode]);

  const handleSortClick = (field: SortField) => {
    if (disabledTorrentFilters) return;
    if (sortField === field) {
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      setSortDirection('desc');
    }
  };

  const handleRow1KeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.keyCode === 38) {
      e.preventDefault();
      const historyChip = document.querySelector<HTMLElement>('.tv-history-chip');
      if (historyChip) {
        historyChip.focus({ preventScroll: true });
      } else {
        const topTarget = document.querySelector<HTMLElement>('.tv-search-input, .tv-voice-btn');
        topTarget?.focus({ preventScroll: true });
      }
    } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
      e.preventDefault();
      if (onFilterArrowDown?.()) {
        e.stopPropagation();
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.closest('.tv-quality-filter-group')) {
        const target = row2Ref.current?.querySelector<HTMLElement>('.tv-section-tab-btn.active, .tv-section-tab-btn');
        target?.focus({ preventScroll: true });
      } else if (activeEl?.closest('.tv-range-filter-group')) {
        const target = row2Ref.current?.querySelector<HTMLElement>('.tv-sort-pills .tv-pill.active, .tv-sort-pills .tv-pill');
        target?.focus({ preventScroll: true });
      } else if (activeEl?.closest('.tv-year-filter-group, .tv-season-filter-group')) {
        const target = row2Ref.current?.querySelector<HTMLElement>('.tv-view-btn.active, .tv-view-btn');
        target?.focus({ preventScroll: true });
      } else {
        const row2Active = document.querySelector<HTMLElement>(
          '.tv-section-tab-btn.active, .tv-sort-pills .tv-pill.active, .tv-section-tab-btn'
        );
        row2Active?.focus({ preventScroll: true });
      }
    } else if (e.key === 'ArrowRight' || e.keyCode === 39) {
      if (!row1Ref.current) return;
      const focusable = Array.from(row1Ref.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
      const idx = focusable.indexOf(document.activeElement as HTMLElement);
      if (idx !== -1 && idx < focusable.length - 1) {
        e.preventDefault();
        focusable[idx + 1].focus({ preventScroll: true });
      }
    } else if (e.key === 'ArrowLeft' || e.keyCode === 37) {
      if (!row1Ref.current) return;
      const focusable = Array.from(row1Ref.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
      const idx = focusable.indexOf(document.activeElement as HTMLElement);
      if (idx > 0) {
        e.preventDefault();
        focusable[idx - 1].focus({ preventScroll: true });
      }
    }
  };

  const handleRow2KeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.keyCode === 40) {
      if (onFilterArrowDown?.()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const firstResult = Array.from(document.querySelectorAll<HTMLElement>(
        '.tv-novelties-tab.is-active, .tv-novelties-tab, .tv-novelties-refresh-btn, .tv-row-item, .tv-card, .tv-novelty-card'
      )).find((el) => el.offsetParent !== null);
      if (firstResult) {
        e.preventDefault();
        firstResult.focus({ preventScroll: true });
      } else {
        e.preventDefault();
      }
    } else if (e.key === 'ArrowUp' || e.keyCode === 38) {
      e.preventDefault();
      if (disabledTorrentFilters) {
        const historyChip = document.querySelector<HTMLElement>('.tv-history-chip');
        if (historyChip) {
          historyChip.focus({ preventScroll: true });
        } else {
          const topTarget = document.querySelector<HTMLElement>('.tv-search-input, .tv-voice-btn');
          topTarget?.focus({ preventScroll: true });
        }
      } else {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.closest('.tv-sections-filter-group')) {
          const target = row1Ref.current?.querySelector<HTMLElement>('.tv-quality-filter-group .tv-pill.active, #tv-first-filter-quality');
          target?.focus({ preventScroll: true });
        } else if (activeEl?.closest('.tv-sort-filter-group')) {
          const target = row1Ref.current?.querySelector<HTMLElement>('.tv-range-filter-group .tv-pill.active, .tv-range-filter-group .tv-pill');
          target?.focus({ preventScroll: true });
        } else if (activeEl?.closest('.tv-view-mode-group')) {
          const seasonBtn = row1Ref.current?.querySelector<HTMLElement>('#tv-filter-btn-season:not([disabled])');
          const yearBtn = row1Ref.current?.querySelector<HTMLElement>('#tv-filter-btn-year');
          (seasonBtn || yearBtn)?.focus({ preventScroll: true });
        } else {
          const row1Active = document.querySelector<HTMLElement>(
            '.tv-filter-row:first-child .tv-pill.active, #tv-first-filter-quality'
          );
          if (row1Active) {
            row1Active.focus({ preventScroll: true });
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
      }
    } else if (e.key === 'ArrowRight' || e.keyCode === 39) {
      if (!row2Ref.current) return;
      const focusable = Array.from(row2Ref.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
      const idx = focusable.indexOf(document.activeElement as HTMLElement);
      if (idx !== -1 && idx < focusable.length - 1) {
        e.preventDefault();
        focusable[idx + 1].focus({ preventScroll: true });
      }
    } else if (e.key === 'ArrowLeft' || e.keyCode === 37) {
      if (!row2Ref.current) return;
      const focusable = Array.from(row2Ref.current.querySelectorAll<HTMLElement>('button:not([disabled])'));
      const idx = focusable.indexOf(document.activeElement as HTMLElement);
      if (idx > 0) {
        e.preventDefault();
        focusable[idx - 1].focus({ preventScroll: true });
      }
    }
  };

  const btnTabIndex = disabledTorrentFilters ? -1 : 0;
  const isYearActive = !disabledTorrentFilters && Boolean(availableYears && availableYears.length > 1);
  const isSeriesActiveCondition = !disabledTorrentFilters && isSeriesActive;

  if (deviceMode === 'mobile-portrait') {
    const qualityLabels: Record<string, string> = {
      all: 'Любое',
      '2160p': '4K',
      '1080p': 'Full HD',
      '720p': 'HD',
      sd: 'SD'
    };
    const rangeLabels: Record<string, string> = {
      all: 'Все',
      sdr: 'SDR',
      hdr: 'DV / HDR'
    };
    const sortLabels: Record<string, string> = {
      relevance: activeTab === 'history' ? 'Время' : 'Совп.',
      seeds: 'Сиды',
      size: 'Размер',
      published: 'Дата'
    };
    const arrow = sortDirection === 'asc' ? '↑' : '↓';

    return (
      <div className="tv-filters-container tv-mobile-filters-container">
        <div className="tv-mobile-filters-row1">
          <div className="tv-mobile-filter-col">
            <span className="tv-mobile-filter-top-label">Качество</span>
            <button
              type="button"
              id="tv-first-filter-quality"
              className={`tv-pill tv-mobile-drop-pill ${selectedResolution !== 'all' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setMobileMenu('quality')}
              disabled={disabledTorrentFilters}
            >
              <span>{qualityLabels[selectedResolution] || 'Любое'}</span>
              <span className="tv-year-btn-arrow">▾</span>
            </button>
          </div>

          <div className="tv-mobile-filter-col">
            <span className="tv-mobile-filter-top-label">Диапазон</span>
            <button
              type="button"
              className={`tv-pill tv-mobile-drop-pill ${selectedRange !== 'all' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setMobileMenu('range')}
              disabled={disabledTorrentFilters}
            >
              <span>{rangeLabels[selectedRange] || 'Все'}</span>
              <span className="tv-year-btn-arrow">▾</span>
            </button>
          </div>

          <div className="tv-mobile-filter-col">
            <span className="tv-mobile-filter-top-label">Год</span>
            <button
              type="button"
              id="tv-filter-btn-year"
              className={`tv-pill tv-mobile-drop-pill ${selectedYear !== 'all' ? 'active' : ''}`}
              onClick={() => isYearActive && !disabledTorrentFilters && onOpenYearModal()}
              disabled={!isYearActive || disabledTorrentFilters}
            >
              <span>
                {disabledTorrentFilters || !isYearActive ? (!disabledTorrentFilters && availableYears.length === 1 ? availableYears[0] : '—') : selectedYear === 'all' ? 'Все' : selectedYear}
              </span>
              {!disabledTorrentFilters && isYearActive && <span className="tv-year-btn-arrow">▾</span>}
            </button>
          </div>

          <div className="tv-mobile-filter-col">
            <span className="tv-mobile-filter-top-label">Сезон</span>
            <button
              type="button"
              id="tv-filter-btn-season"
              className={`tv-pill tv-mobile-drop-pill ${selectedSeason !== 'all' ? 'active' : ''}`}
              onClick={() => isSeriesActiveCondition && onOpenSeasonModal()}
              disabled={!isSeriesActiveCondition}
            >
              <span>{!isSeriesActiveCondition ? '—' : selectedSeason === 'all' ? 'Все' : selectedSeason}</span>
              {isSeriesActiveCondition && <span className="tv-year-btn-arrow">▾</span>}
            </button>
          </div>

          <div className="tv-mobile-filter-col">
            <span className="tv-mobile-filter-top-label">Сортировка</span>
            <button
              type="button"
              className={`tv-pill tv-mobile-drop-pill ${sortField !== 'relevance' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setMobileMenu('sort')}
              disabled={disabledTorrentFilters}
            >
              <span>{sortLabels[sortField] || 'Совп.'} {arrow}</span>
              <span className="tv-year-btn-arrow">▾</span>
            </button>
          </div>
        </div>

        <div className="tv-mobile-filters-row2">
          <div className="tv-section-nav-group tv-mobile-sections-group">
            <button
              type="button"
              className={`tv-section-tab-btn ${activeTab === 'found' ? 'active' : ''}`}
              onClick={() => setActiveTab('found')}
              title="Найденные раздачи / Новинки"
            >
              <svg className="tv-section-icon" viewBox="0 0 24 24" width="16" height="16" fill="none">
                <circle cx="10.5" cy="10.5" r="6.8" fill="#38bdf8" fillOpacity="0.22" stroke="#7dd3fc" strokeWidth="1.8" />
                <path d="M15.6 15.6l4.9 4.9" stroke="#bae6fd" strokeWidth="2.2" strokeLinecap="round" />
                <path d="M7.8 10.6l1.8 1.8 3.6-3.7" stroke="#34d399" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="tv-section-count">{foundCount}</span>
            </button>

            <button
              type="button"
              className={`tv-section-tab-btn ${activeTab === 'history' ? 'active' : ''}`}
              onClick={() => setActiveTab('history')}
              title="Просмотренные раздачи"
            >
              <svg className="tv-section-icon eye" viewBox="0 0 24 24" width="16" height="16" fill="none">
                <path d="M2.2 12s3.6-6.5 9.8-6.5 9.8 6.5 9.8 6.5-3.6 6.5-9.8 6.5S2.2 12 2.2 12z" fill="#818cf8" fillOpacity="0.22" stroke="#c4b5fd" strokeWidth="1.75" strokeLinejoin="round" />
                <circle cx="12" cy="12" r="3.4" fill="#38bdf8" />
                <circle cx="12" cy="12" r="1.4" fill="#0f172a" />
                <circle cx="13" cy="11" r="0.7" fill="#ffffff" />
              </svg>
              <span className="tv-section-count">{historyCount}</span>
            </button>

            <button
              type="button"
              className={`tv-section-tab-btn ${activeTab === 'favorites' ? 'active' : ''}`}
              onClick={() => setActiveTab('favorites')}
              title="Избранные раздачи"
            >
              <svg className="tv-section-icon heart" viewBox="0 0 24 24" width="16" height="16" fill="none">
                <path d="M12 20.6s-7.6-4.7-9.3-9.3C1.5 8 3.6 4.7 7 4.4c2-.2 3.8.9 5 2.5 1.2-1.6 3-2.7 5-2.5 3.4.3 5.5 3.6 4.3 6.9-1.7 4.6-9.3 9.3-9.3 9.3z" fill="#f43f5e" fillOpacity="0.88" stroke="#fda4af" strokeWidth="1.4" strokeLinejoin="round" />
                <path d="M6.2 7.8c.5-.9 1.4-1.4 2.4-1.4" stroke="#ffe4e6" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <span className="tv-section-count">{favoritesCount}</span>
            </button>
          </div>

          <div className={`tv-view-mode-group tv-mobile-view-group ${disabledTorrentFilters ? 'is-disabled' : ''}`}>
            <button
              type="button"
              className={`tv-view-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setViewMode('list')}
              disabled={disabledTorrentFilters}
              title="Список"
            >
              <svg className="tv-view-svg-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h16v2H4v-2z"/>
              </svg>
            </button>
            <button
              type="button"
              className={`tv-view-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setViewMode('grid')}
              disabled={disabledTorrentFilters}
              title="Таблица"
            >
              <svg className="tv-view-svg-icon" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                <path d="M3 3v8h8V3H3zm2 2h4v4H5V5zm8-2v8h8V3h-8zm2 2h4v4h-4V5zM3 13v8h8v-8H3zm2 2h4v4H5v-4zm8-2v8h8v-8h-8zm2 2h4v4h-4v-4z"/>
              </svg>
            </button>
          </div>
        </div>

        {mobileMenu && (
          <div className="tv-modal-overlay" onClick={() => setMobileMenu(null)}>
            <div className="tv-year-dialog-box tv-mobile-dropdown-box" onClick={(e) => e.stopPropagation()}>
              <div className="tv-year-dialog-header">
                <span className="tv-year-dialog-title">
                  {mobileMenu === 'quality' ? 'Качество видео' : mobileMenu === 'range' ? 'Диапазон (HDR / SDR)' : 'Сортировка'}
                </span>
                <button type="button" className="tv-mobile-close-btn" aria-label="Закрыть" onClick={() => setMobileMenu(null)}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
                </button>
              </div>
              <div className="tv-mobile-dropdown-list">
                {mobileMenu === 'quality' && (['all', '2160p', '1080p', '720p', 'sd'] as const).map((res) => (
                  <button
                    key={res}
                    type="button"
                    className={`tv-year-dialog-pill tv-mobile-dropdown-item ${selectedResolution === res ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedResolution(res);
                      setMobileMenu(null);
                    }}
                  >
                    {res === 'all' ? 'Любое качество' : qualityLabels[res]}
                  </button>
                ))}
                {mobileMenu === 'range' && (['all', 'sdr', 'hdr'] as const).map((rng) => (
                  <button
                    key={rng}
                    type="button"
                    className={`tv-year-dialog-pill tv-mobile-dropdown-item ${selectedRange === rng ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedRange(rng);
                      setMobileMenu(null);
                    }}
                  >
                    {rng === 'all' ? 'Все форматы' : rng === 'sdr' ? 'SDR' : 'Dolby Vision / HDR'}
                  </button>
                ))}
                {mobileMenu === 'sort' && ([
                  { id: 'relevance' as SortField, label: activeTab === 'history' ? 'По времени' : 'Совпадение' },
                  { id: 'seeds' as SortField, label: 'Сиды' },
                  { id: 'size' as SortField, label: 'Размер' },
                  { id: 'published' as SortField, label: 'Дата' }
                ]).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`tv-year-dialog-pill tv-mobile-dropdown-item ${sortField === opt.id ? 'active' : ''}`}
                    onClick={() => {
                      handleSortClick(opt.id);
                      setMobileMenu(null);
                    }}
                  >
                    <span>{opt.label}</span>
                    {sortField === opt.id && <span>{sortDirection === 'asc' ? ' ↑' : ' ↓'}</span>}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="tv-filters-container">
      <div className="tv-filters-wrapper">
        {/* Row 1: Quality, Dynamic Range, Year Filter, Season Filter with equal spaces */}
        <div
          ref={row1Ref}
          className={`tv-filter-row tv-filter-row-1 ${disabledTorrentFilters ? 'is-disabled' : ''}`}
          onKeyDown={handleRow1KeyDown}
        >
          {/* Quality Column */}
          <div className={`tv-filter-inline-group tv-quality-filter-group ${disabledTorrentFilters ? 'is-disabled' : ''}`}>
            <span className="tv-filter-label">Качество:</span>
            <div className="tv-filter-pills">
              <button
                type="button"
                id="tv-first-filter-quality"
                className={`tv-pill ${selectedResolution === 'all' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedResolution('all')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                Любое
              </button>
              <button
                type="button"
                className={`tv-pill ${selectedResolution === '2160p' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedResolution('2160p')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                4K
              </button>
              <button
                ref={fullHdBtnRef}
                type="button"
                className={`tv-pill ${selectedResolution === '1080p' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedResolution('1080p')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                Full HD
              </button>
              <button
                type="button"
                className={`tv-pill ${selectedResolution === '720p' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedResolution('720p')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                HD
              </button>
              <button
                type="button"
                className={`tv-pill ${selectedResolution === 'sd' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedResolution('sd')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                SD
              </button>
            </div>
          </div>

          {/* Dynamic Range Column */}
          <div className={`tv-filter-inline-group tv-range-filter-group ${disabledTorrentFilters ? 'is-disabled' : ''}`}>
            <span className="tv-filter-label">Диапазон:</span>
            <div className="tv-filter-pills">
              <button
                type="button"
                className={`tv-pill ${selectedRange === 'all' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedRange('all')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                Все
              </button>
              <button
                type="button"
                className={`tv-pill ${selectedRange === 'sdr' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedRange('sdr')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                SDR
              </button>
              <button
                type="button"
                className={`tv-pill ${selectedRange === 'hdr' ? 'active' : ''}`}
                onClick={() => !disabledTorrentFilters && setSelectedRange('hdr')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                Dolby Vision / HDR
              </button>
            </div>
          </div>

          {/* Year Filter Column */}
          <div className={`tv-filter-inline-group tv-year-filter-group ${(!isYearActive || disabledTorrentFilters) ? 'is-disabled' : ''}`}>
            <span className="tv-filter-label">Год:</span>
            <button
              type="button"
              id="tv-filter-btn-year"
              className={`tv-pill tv-year-btn ${selectedYear !== 'all' ? 'active' : ''} ${(!isYearActive || disabledTorrentFilters) ? 'disabled' : ''}`}
              onClick={() => isYearActive && !disabledTorrentFilters && onOpenYearModal()}
              tabIndex={isYearActive && !disabledTorrentFilters ? btnTabIndex : -1}
              disabled={!isYearActive || disabledTorrentFilters}
              title={
                disabledTorrentFilters || !isYearActive
                  ? !disabledTorrentFilters && availableYears.length === 1
                    ? `Год выпуска: ${availableYears[0]}`
                    : 'Фильтрация по годам недоступна'
                  : 'Нажмите для выбора года'
              }
            >
              <span className="tv-year-btn-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none">
                  <rect x="3" y="4.5" width="18" height="16.5" rx="3" fill="#38bdf8" fillOpacity="0.18" stroke="#7dd3fc" strokeWidth="1.7" />
                  <path d="M3 9.5C3 7 3 5.75 4 5.1c1-.6 2.3-.6 4.9-.6h6.2c2.6 0 3.9 0 4.9.6 1 .65 1 1.9 1 4.4H3z" fill="#38bdf8" />
                  <path d="M8 2.5v3.5M16 2.5v3.5" stroke="#e0f2fe" strokeWidth="2" strokeLinecap="round" />
                  <circle cx="8" cy="13.5" r="1.15" fill="#bae6fd" />
                  <circle cx="12" cy="13.5" r="1.15" fill="#bae6fd" />
                  <circle cx="16" cy="13.5" r="1.15" fill="#bae6fd" />
                  <circle cx="8" cy="17.2" r="1.15" fill="#38bdf8" />
                  <circle cx="12" cy="17.2" r="1.15" fill="#38bdf8" />
                </svg>
              </span>
              <span className="tv-year-btn-text">
                {disabledTorrentFilters || !isYearActive
                  ? !disabledTorrentFilters && availableYears.length === 1
                    ? availableYears[0]
                    : '—'
                  : selectedYear === 'all'
                  ? 'Все'
                  : selectedYear}
              </span>
              {!disabledTorrentFilters && isYearActive && <span className="tv-year-btn-arrow">▾</span>}
            </button>
          </div>

          {/* Season Filter Column (Moved to Row 1 right end) */}
          <div className={`tv-filter-inline-group tv-season-filter-group ${!isSeriesActiveCondition ? 'is-disabled' : ''}`}>
            <span className="tv-filter-label">Сезон:</span>
            <button
              type="button"
              id="tv-filter-btn-season"
              className={`tv-pill tv-year-btn tv-season-btn ${selectedSeason !== 'all' ? 'active' : ''} ${!isSeriesActiveCondition ? 'disabled' : ''}`}
              onClick={() => isSeriesActiveCondition && onOpenSeasonModal()}
              tabIndex={isSeriesActiveCondition ? btnTabIndex : -1}
              disabled={!isSeriesActiveCondition}
              title={isSeriesActiveCondition ? 'Нажмите для выбора сезона' : 'Доступно только при поиске сериалов'}
            >
              <span className="tv-year-btn-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none">
                  <rect x="2.5" y="6.5" width="19" height="13.5" rx="3" fill="#818cf8" fillOpacity="0.22" stroke="#a5b4fc" strokeWidth="1.7" />
                  <path d="M16 3l-4 3.5L8 3" stroke="#7dd3fc" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M10.2 10.3l4.8 3-4.8 3v-6z" fill="#38bdf8" />
                </svg>
              </span>
              <span className="tv-year-btn-text">
                {!isSeriesActiveCondition
                  ? '—'
                  : selectedSeason === 'all'
                  ? 'Все'
                  : typeof selectedSeason === 'number' && selectedSeason >= 10
                  ? `${selectedSeason} с.`
                  : `${selectedSeason} сезон`}
              </span>
              {isSeriesActiveCondition && <span className="tv-year-btn-arrow">▾</span>}
            </button>
          </div>
        </div>

        {/* Row 2: Sections Navigation, Sorting, View Mode */}
        <div ref={row2Ref} className="tv-filter-row mt-3 tv-filter-row-2" onKeyDown={handleRow2KeyDown}>
          {/* Sections Column */}
          <div className="tv-filter-inline-group tv-sections-filter-group">
            <span className="tv-filter-label">Разделы:</span>
            <div ref={sectionNavRef} className="tv-section-nav-group">
              <button
                type="button"
                className={`tv-section-tab-btn ${activeTab === 'found' ? 'active' : ''}`}
                onClick={() => setActiveTab('found')}
                title="Найденные раздачи / Новинки"
                tabIndex={0}
              >
                <svg className="tv-section-icon" viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <circle cx="10.5" cy="10.5" r="6.8" fill="#38bdf8" fillOpacity="0.22" stroke="#7dd3fc" strokeWidth="1.8" />
                  <path d="M15.6 15.6l4.9 4.9" stroke="#bae6fd" strokeWidth="2.2" strokeLinecap="round" />
                  <path d="M7.8 10.6l1.8 1.8 3.6-3.7" stroke="#34d399" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="tv-section-count">{foundCount}</span>
              </button>

              <button
                type="button"
                className={`tv-section-tab-btn ${activeTab === 'history' ? 'active' : ''}`}
                onClick={() => setActiveTab('history')}
                title="Просмотренные раздачи"
                tabIndex={0}
              >
                <svg className="tv-section-icon eye" viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <path d="M2.2 12s3.6-6.5 9.8-6.5 9.8 6.5 9.8 6.5-3.6 6.5-9.8 6.5S2.2 12 2.2 12z" fill="#818cf8" fillOpacity="0.22" stroke="#c4b5fd" strokeWidth="1.75" strokeLinejoin="round" />
                  <circle cx="12" cy="12" r="3.4" fill="#38bdf8" />
                  <circle cx="12" cy="12" r="1.4" fill="#0f172a" />
                  <circle cx="13" cy="11" r="0.7" fill="#ffffff" />
                </svg>
                <span className="tv-section-count">{historyCount}</span>
              </button>

              <button
                type="button"
                className={`tv-section-tab-btn ${activeTab === 'favorites' ? 'active' : ''}`}
                onClick={() => setActiveTab('favorites')}
                title="Избранные раздачи"
                tabIndex={0}
              >
                <svg className="tv-section-icon heart" viewBox="0 0 24 24" width="18" height="18" fill="none">
                  <path d="M12 20.6s-7.6-4.7-9.3-9.3C1.5 8 3.6 4.7 7 4.4c2-.2 3.8.9 5 2.5 1.2-1.6 3-2.7 5-2.5 3.4.3 5.5 3.6 4.3 6.9-1.7 4.6-9.3 9.3-9.3 9.3z" fill="#f43f5e" fillOpacity="0.88" stroke="#fda4af" strokeWidth="1.4" strokeLinejoin="round" />
                  <path d="M6.2 7.8c.5-.9 1.4-1.4 2.4-1.4" stroke="#ffe4e6" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
                <span className="tv-section-count">{favoritesCount}</span>
              </button>
            </div>
          </div>

          {/* Sort Controls - strictly aligned under Range! */}
          <div className={`tv-filter-inline-group tv-sort-filter-group ${disabledTorrentFilters ? 'is-disabled' : ''}`}>
            <span className="tv-filter-label">Сортировка:</span>
            <div className="tv-sort-pills">
              <button
                type="button"
                className={`tv-pill ${sortField === 'relevance' ? 'active' : ''}`}
                onClick={() => handleSortClick('relevance')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                <span>{activeTab === 'history' ? 'По времени' : 'Совпадение'}</span>
                {sortField === 'relevance' && (
                  <span className="tv-sort-arrow">{sortDirection === 'asc' ? '↑' : '↓'}</span>
                )}
              </button>
              <button
                type="button"
                className={`tv-pill ${sortField === 'seeds' ? 'active' : ''}`}
                onClick={() => handleSortClick('seeds')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                <span>Сиды</span>
                {sortField === 'seeds' && (
                  <span className="tv-sort-arrow">{sortDirection === 'asc' ? '↑' : '↓'}</span>
                )}
              </button>
              <button
                type="button"
                className={`tv-pill ${sortField === 'size' ? 'active' : ''}`}
                onClick={() => handleSortClick('size')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                <span>Размер</span>
                {sortField === 'size' && (
                  <span className="tv-sort-arrow">{sortDirection === 'asc' ? '↑' : '↓'}</span>
                )}
              </button>
              <button
                type="button"
                className={`tv-pill ${sortField === 'published' ? 'active' : ''}`}
                onClick={() => handleSortClick('published')}
                tabIndex={btnTabIndex}
                disabled={disabledTorrentFilters}
              >
                <span>Дата</span>
                {sortField === 'published' && (
                  <span className="tv-sort-arrow">{sortDirection === 'asc' ? '↑' : '↓'}</span>
                )}
              </button>
            </div>
          </div>

          {/* View Mode Switcher - strictly aligned under Season at the right edge! */}
          <div className={`tv-view-mode-group ${disabledTorrentFilters ? 'is-disabled' : ''}`}>
            <button
              type="button"
              className={`tv-view-btn ${viewMode === 'list' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setViewMode('list')}
              title="Отображение в виде списка"
              aria-label="Отображение в виде списка"
              tabIndex={btnTabIndex}
              disabled={disabledTorrentFilters}
            >
              <svg className="tv-view-svg-icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                <path d="M4 6h16v2H4V6zm0 5h16v2H4v-2zm0 5h16v2H4v-2z"/>
              </svg>
            </button>
            <button
              type="button"
              className={`tv-view-btn ${viewMode === 'grid' ? 'active' : ''}`}
              onClick={() => !disabledTorrentFilters && setViewMode('grid')}
              title="Отображение в виде таблицы (карточки)"
              aria-label="Отображение в виде таблицы"
              tabIndex={btnTabIndex}
              disabled={disabledTorrentFilters}
            >
              <svg className="tv-view-svg-icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                <path d="M3 3v8h8V3H3zm2 2h4v4H5V5zm8-2v8h8V3h-8zm2 2h4v4h-4V5zM3 13v8h8v-8H3zm2 2h4v4H5v-4zm8-2v8h8v-8h-8zm2 2h4v4h-4v-4z"/>
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
