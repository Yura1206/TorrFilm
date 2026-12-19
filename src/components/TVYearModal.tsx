import React, { useEffect, useRef } from 'react';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';
import { navigateFilterGrid } from '../lib/filterDialogNavigation';
import { CloseIcon } from './CloseIcon';

interface TVYearModalProps {
  isOpen: boolean;
  years: number[];
  selectedYear: number | 'all';
  onSelectYear: (year: number | 'all') => void;
  onClose: () => void;
}

export const TVYearModal: React.FC<TVYearModalProps> = ({
  isOpen,
  years,
  selectedYear,
  onSelectYear,
  onClose
}) => {
  const activeBtnRef = useRef<HTMLButtonElement>(null);
  const deviceMode = useDeviceLayoutMode();
  const isMobileDevice = deviceMode !== 'tv';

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
      <div className="tv-year-dialog-box" style={{ '--filter-columns': Math.min(years.length + 1, years.length > 24 ? 6 : years.length > 12 ? 5 : 4) } as React.CSSProperties} onClick={(e) => e.stopPropagation()}>
        <div className="tv-year-dialog-header">
          <div className="tv-year-dialog-title">
            <span className="tv-year-icon">📅</span>
            <span className="tv-modal-title-gap" style={{ width: '12px' }} />
            <h2>Выберите год выпуска</h2>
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

        <div className="tv-year-dialog-grid" tabIndex={-1} onKeyDown={!isMobileDevice ? navigateFilterGrid : undefined}
          onFocus={(e) => { if (e.target === e.currentTarget && !isMobileDevice) activeBtnRef.current?.focus(); }}>
          <button
            ref={selectedYear === 'all' ? activeBtnRef : undefined}
            className={`tv-year-dialog-pill ${selectedYear === 'all' ? 'active' : ''}`}
            onClick={() => {
              onSelectYear('all');
              onClose();
            }}
            tabIndex={0}
          >
            {isMobileDevice ? `Все (${years.length})` : `Все годы (${years.length})`}
          </button>

          {[...years].sort((a, b) => a - b).map((year) => {
            const isActive = selectedYear === year;
            return (
              <button
                key={year}
                ref={isActive ? activeBtnRef : undefined}
                className={`tv-year-dialog-pill ${isActive ? 'active' : ''}`}
                onClick={() => {
                  onSelectYear(year);
                  onClose();
                }}
                tabIndex={0}
              >
                {year}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
