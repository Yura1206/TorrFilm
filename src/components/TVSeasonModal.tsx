import React, { useEffect, useRef } from 'react';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';
import { navigateFilterGrid } from '../lib/filterDialogNavigation';
import { CloseIcon } from './CloseIcon';

interface TVSeasonModalProps {
  isOpen: boolean;
  seasons: number[];
  selectedSeason: number | 'all';
  onSelectSeason: (season: number | 'all') => void;
  onClose: () => void;
}

export const TVSeasonModal: React.FC<TVSeasonModalProps> = ({
  isOpen,
  seasons,
  selectedSeason,
  onSelectSeason,
  onClose
}) => {
  const activeBtnRef = useRef<HTMLButtonElement>(null);
  const isMobileDevice = useDeviceLayoutMode() !== 'tv';

  useEffect(() => {
    if (isOpen) {
      if (!isMobileDevice) {
        setTimeout(() => {
          activeBtnRef.current?.focus();
        }, 60);
      }

      const handleModalKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      };

      window.addEventListener('keydown', handleModalKeyDown, true);
      return () => {
        window.removeEventListener('keydown', handleModalKeyDown, true);
      };
    }
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="tv-modal-overlay" onClick={onClose}>
      <div className="tv-year-dialog-box tv-season-dialog-box" style={{ '--filter-columns': Math.min(seasons.length + 1, seasons.length > 24 ? 6 : seasons.length > 12 ? 5 : 4) } as React.CSSProperties} onClick={(e) => e.stopPropagation()}>
        <div className="tv-year-dialog-header">
          <div className="tv-year-dialog-title">
            <span className="tv-year-icon">📺</span>
            <span className="tv-modal-title-gap" style={{ width: '12px' }} />
            <h2>Выберите сезон</h2>
          </div>
          <button
            className={isMobileDevice ? 'tv-icon-btn' : 'tv-filter-close-btn'}
            onClick={onClose}
            tabIndex={0}
            title="Закрыть"
            onKeyDown={(e) => {
              if (!isMobileDevice && (e.key === 'ArrowDown' || e.keyCode === 20 || e.keyCode === 40)) {
                e.preventDefault();
                activeBtnRef.current?.focus();
              }
            }}
          >
            {isMobileDevice ? '✕' : <CloseIcon />}
          </button>
        </div>

        <div className="tv-year-dialog-grid tv-season-dialog-grid" tabIndex={-1} onKeyDown={!isMobileDevice ? navigateFilterGrid : undefined}
          onFocus={(e) => { if (e.target === e.currentTarget && !isMobileDevice) activeBtnRef.current?.focus(); }}>
          <button
            ref={selectedSeason === 'all' ? activeBtnRef : undefined}
            className={`tv-year-dialog-pill ${selectedSeason === 'all' ? 'active' : ''}`}
            onClick={() => {
              onSelectSeason('all');
              onClose();
            }}
            tabIndex={0}
          >
            Все ({seasons.length})
          </button>

          {seasons.map((season) => {
            const isActive = selectedSeason === season;
            return (
              <button
                key={season}
                ref={isActive ? activeBtnRef : undefined}
                className={`tv-year-dialog-pill ${isActive ? 'active' : ''}`}
                onClick={() => {
                  onSelectSeason(season);
                  onClose();
                }}
                tabIndex={0}
              >
                {season} сезон
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
