import React, { useEffect, useLayoutEffect, useRef } from 'react';

interface TVSearchSpinnerProps {
  query?: string;
  onCancel: () => void;
}

export const TVSearchSpinner: React.FC<TVSearchSpinnerProps> = ({ query, onCancel }) => {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelledRef = useRef(false);
  const handleCancel = () => {
    if (cancelledRef.current) return;
    cancelledRef.current = true;
    onCancel();
  };

  const focusCancelBtn = () => {
    const btn = cancelBtnRef.current || document.getElementById('tv-cancel-search-btn');
    if (btn instanceof HTMLElement) {
      btn.focus({ preventScroll: true });
    }
  };

  useLayoutEffect(() => {
    focusCancelBtn();
  }, []);

  useEffect(() => {
    focusCancelBtn();
    const timer1 = setTimeout(focusCancelBtn, 30);
    const timer2 = setTimeout(focusCancelBtn, 100);
    const timer3 = setTimeout(focusCancelBtn, 250);

    // Event-driven focus lock without continuous 100ms polling
    const handleFocusLost = () => {
      requestAnimationFrame(() => {
        const btn = cancelBtnRef.current || document.getElementById('tv-cancel-search-btn');
        if (btn && document.activeElement !== btn) {
          btn.focus({ preventScroll: true });
        }
      });
    };

    // Global listener while spinner is active: cancel IMMEDIATELY on any back or enter key
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' ||
        e.key === 'Backspace' ||
        e.key === 'Enter' ||
        e.key === 'NumpadEnter' ||
        e.key === 'Select' ||
        e.key === 'Ok' ||
        e.key === ' ' ||
        e.keyCode === 4 ||
        e.keyCode === 27 ||
        e.keyCode === 8 ||
        e.keyCode === 13 ||
        e.keyCode === 23 ||
        e.keyCode === 66 ||
        e.keyCode === 160
      ) {
        e.preventDefault();
        e.stopPropagation();
        handleCancel();
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown, { capture: true });
    window.addEventListener('focusout', handleFocusLost);
    window.addEventListener('blur', handleFocusLost);

    return () => {
      clearTimeout(timer1);
      clearTimeout(timer2);
      clearTimeout(timer3);
      window.removeEventListener('keydown', handleGlobalKeyDown, { capture: true });
      window.removeEventListener('focusout', handleFocusLost);
      window.removeEventListener('blur', handleFocusLost);
    };
  }, []);

  return (
    <div className="tv-search-spinner-box">
      <div className="tv-circular-spinner" />
      {query && <h2 className="tv-spinner-title">Поиск «{query}»...</h2>}
      <p className="tv-spinner-subtitle">Опрашиваем торрент-трекеры</p>

      <button
        ref={cancelBtnRef}
        id="tv-cancel-search-btn"
        type="button"
        className="tv-btn tv-search-cancel-btn"
        onClick={handleCancel}
        onMouseDown={(e) => {
          if (e.button === 0) {
            e.preventDefault();
            e.stopPropagation();
            handleCancel();
          }
        }}
        onTouchStart={(e) => {
          e.preventDefault();
          e.stopPropagation();
          handleCancel();
        }}
        onKeyDown={(e) => {
          if (
            e.key === 'Enter' ||
            e.key === 'NumpadEnter' ||
            e.key === 'Select' ||
            e.key === 'Ok' ||
            e.key === ' ' ||
            e.keyCode === 13 ||
            e.keyCode === 23 ||
            e.keyCode === 66 ||
            e.keyCode === 160 ||
            e.key === 'Escape' ||
            e.keyCode === 27 ||
            e.keyCode === 4
          ) {
            e.preventDefault();
            e.stopPropagation();
            handleCancel();
          } else if (
            e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight' ||
            e.keyCode === 37 ||
            e.keyCode === 38 ||
            e.keyCode === 39 ||
            e.keyCode === 40
          ) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        tabIndex={0}
      >
        Отменить поиск
      </button>
    </div>
  );
};
