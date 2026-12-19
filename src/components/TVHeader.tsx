import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AndroidBridge } from '../services/android-bridge';
import { warmupSearchConnections } from '../services/http-client';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';

interface TVHeaderProps {
  query: string;
  setQuery: (q: string) => void;
  onSearch: (customQuery?: string) => void;
  onVoiceClick: () => void;
  onOpenSettings: () => void;
  onSettingsArrowDown?: () => boolean;
  onToast?: (message: string, duration?: number) => void;
  onHideToast?: (onlyIfMessage?: string) => void;
  history: string[];
  searching: boolean;
}

const SEARCH_FOCUS_HINT = 'Для открытия клавиатуры нажмите на пульте кнопку «ОК»';

export const TVHeader: React.FC<TVHeaderProps> = ({
  query,
  setQuery,
  onSearch,
  onVoiceClick,
  onOpenSettings,
  onSettingsArrowDown,
  onToast,
  onHideToast,
  history,
  searching
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const deviceMode = useDeviceLayoutMode();
  const [isEditing, setIsEditing] = useState(false);
  const isEditingRef = useRef(false);
  const activatingEditRef = useRef(false);
  const activatingTimerRef = useRef<number | null>(null);
  const isTvDeferredInput = deviceMode === 'tv' && !isEditing;
  const queryRef = useRef(query);
  queryRef.current = query;
  const savedSelectionRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const actionModeTimerRef = useRef<any>(null);
  const longPressTimerRef = useRef<any>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const manualMenuOpenedRef = useRef<boolean>(false);

  const syncSelection = () => {
    const el = inputRef.current;
    if (!el) return;
    const len = el.value.length;
    savedSelectionRef.current = {
      start: el.selectionStart ?? len,
      end: el.selectionEnd ?? len
    };
  };

  const triggerNativeActionMode = useCallback((isManualTrigger = false) => {
    const el = inputRef.current;
    if (!el) return;
    const len = el.value.length;
    const rawStart = el.selectionStart ?? savedSelectionRef.current.start ?? len;
    const rawEnd = el.selectionEnd ?? savedSelectionRef.current.end ?? len;
    const start = Math.min(rawStart, rawEnd);
    const end = Math.max(rawStart, rawEnd);
    savedSelectionRef.current = { start, end };

    const selectedText = el.value.slice(start, end);
    if (!isManualTrigger && !selectedText) return;

    manualMenuOpenedRef.current = isManualTrigger;
    const boxEl = el.closest('.tv-search-box') as HTMLElement | null;
    const boxRect = (boxEl || el).getBoundingClientRect();
    const inputRect = el.getBoundingClientRect();
    AndroidBridge.showSearchActionMode({
      left: boxRect.left,
      top: boxRect.top,
      right: boxRect.right,
      bottom: Math.max(boxRect.bottom, inputRect.bottom) + 6,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      hasText: len > 0,
      selectedText,
      isAllSelected: len > 0 && selectedText.length === len
    });
  }, []);

  useEffect(() => {
    (window as any)._onSearchActionModeCut = () => {
      const el = inputRef.current;
      const currentVal = el ? el.value : queryRef.current;
      const { start: s0, end: e0 } = savedSelectionRef.current;
      const start = Math.min(s0, e0, currentVal.length);
      const end = Math.min(Math.max(s0, e0), currentVal.length);
      if (end <= start) return;

      const nextVal = currentVal.slice(0, start) + currentVal.slice(end);
      setQuery(nextVal);
      savedSelectionRef.current = { start, end: start };
      manualMenuOpenedRef.current = false;
      requestAnimationFrame(() => {
        const inp = inputRef.current;
        if (inp) {
          inp.focus({ preventScroll: true });
          try {
            inp.setSelectionRange(start, start);
          } catch {}
        }
      });
    };

    (window as any)._onSearchActionModePaste = (pastedText: string) => {
      if (typeof pastedText !== 'string') return;
      const el = inputRef.current;
      const currentVal = el ? el.value : queryRef.current;
      const hasFocusedSelection = el && document.activeElement === el && el.selectionStart !== null;
      const rawStart = hasFocusedSelection ? (el!.selectionStart ?? currentVal.length) : savedSelectionRef.current.start;
      const rawEnd = hasFocusedSelection ? (el!.selectionEnd ?? currentVal.length) : savedSelectionRef.current.end;
      const start = Math.min(rawStart, rawEnd, currentVal.length);
      const end = Math.min(Math.max(rawStart, rawEnd), currentVal.length);

      const nextVal = currentVal.slice(0, start) + pastedText + currentVal.slice(end);
      const caret = start + pastedText.length;
      setQuery(nextVal);
      savedSelectionRef.current = { start: caret, end: caret };
      manualMenuOpenedRef.current = false;
      requestAnimationFrame(() => {
        const inp = inputRef.current;
        if (inp) {
          inp.focus({ preventScroll: true });
          try {
            inp.setSelectionRange(caret, caret);
          } catch {}
        }
      });
    };

    (window as any)._onSearchActionModeSelectAll = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const len = el.value.length;
      try {
        el.setSelectionRange(0, len);
      } catch {
        el.select();
      }
      savedSelectionRef.current = { start: 0, end: len };
      if (len > 0) {
        setTimeout(() => triggerNativeActionMode(false), 40);
      }
    };

    return () => {
      if (actionModeTimerRef.current) clearTimeout(actionModeTimerRef.current);
      if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
      (window as any)._onSearchActionModeCut = null;
      (window as any)._onSearchActionModePaste = null;
      (window as any)._onSearchActionModeSelectAll = null;
    };
  }, [setQuery, triggerNativeActionMode]);

  const clearActionTimers = () => {
    if (actionModeTimerRef.current) {
      clearTimeout(actionModeTimerRef.current);
      actionModeTimerRef.current = null;
    }
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  };

  const scheduleSelectionToolbar = () => {
    syncSelection();
    if (actionModeTimerRef.current) {
      clearTimeout(actionModeTimerRef.current);
      actionModeTimerRef.current = null;
    }
    const { start, end } = savedSelectionRef.current;
    if (start !== end) {
      actionModeTimerRef.current = setTimeout(() => {
        triggerNativeActionMode(false);
      }, 130);
    } else if (!manualMenuOpenedRef.current) {
      AndroidBridge.hideSearchActionMode();
    }
  };

  const activateInputEditing = () => {
    const el = inputRef.current;
    if (!el) return;
    activatingEditRef.current = true;
    if (activatingTimerRef.current !== null) {
      window.clearTimeout(activatingTimerRef.current);
    }
    activatingTimerRef.current = window.setTimeout(() => {
      activatingEditRef.current = false;
      activatingTimerRef.current = null;
    }, 350);

    onHideToast?.(SEARCH_FOCUS_HINT);
    isEditingRef.current = true;
    el.readOnly = false;
    el.inputMode = 'search';
    setIsEditing(true);
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    const len = el.value.length;
    try {
      el.setSelectionRange(len, len);
    } catch {}
    requestAnimationFrame(() => {
      if (!isEditingRef.current) return;
      el.readOnly = false;
      el.inputMode = 'search';
      if (document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
      AndroidBridge.showSoftKeyboard();
    });
  };

  const submitSearch = () => {
    isEditingRef.current = false;
    setIsEditing(false);
    if (inputRef.current && deviceMode === 'tv') {
      inputRef.current.readOnly = true;
      inputRef.current.inputMode = 'none';
    }
    clearActionTimers();
    AndroidBridge.hideSearchActionMode();
    AndroidBridge.hideSoftKeyboard();
    inputRef.current?.blur();
    if (document.activeElement && (document.activeElement as HTMLElement).blur) {
      (document.activeElement as HTMLElement).blur();
    }
    if (query.trim()) {
      onSearch();
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (deviceMode === 'tv' && !isEditingRef.current) {
      if (
        e.key === 'Enter' ||
        e.key === 'Select' ||
        e.key === 'Ok' ||
        e.keyCode === 13 ||
        e.keyCode === 23 ||
        e.keyCode === 66
      ) {
        e.preventDefault();
        e.stopPropagation();
        activateInputEditing();
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'Left' || e.keyCode === 37 || e.keyCode === 21) {
        e.preventDefault();
        e.stopPropagation();
        document.querySelector<HTMLButtonElement>('.tv-voice-btn')?.focus({ preventScroll: true });
        return;
      }

      if (e.key === 'ArrowRight' || e.key === 'Right' || e.keyCode === 39 || e.keyCode === 22) {
        e.preventDefault();
        e.stopPropagation();
        const nextTarget =
          document.querySelector<HTMLButtonElement>('.tv-search-clear-btn') ||
          document.querySelector<HTMLButtonElement>('.tv-search-submit-btn:not([disabled])') ||
          document.querySelector<HTMLButtonElement>('.tv-settings-icon-btn');
        nextTarget?.focus({ preventScroll: true });
        return;
      }
    }

    if (
      e.key === 'Enter' ||
      e.key === 'Search' ||
      e.keyCode === 13 ||
      e.keyCode === 66
    ) {
      e.preventDefault();
      e.stopPropagation();
      submitSearch();
      return;
    }

    if (e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
      e.preventDefault();
      e.stopPropagation();
      isEditingRef.current = false;
      setIsEditing(false);
      if (deviceMode === 'tv') {
        e.currentTarget.readOnly = true;
        e.currentTarget.inputMode = 'none';
      }
      AndroidBridge.hideSoftKeyboard();
      e.currentTarget.blur();
      if ((window as any)._onAndroidBackPressed) {
        (window as any)._onAndroidBackPressed();
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.keyCode === 40) {
      const target = Array.from(document.querySelectorAll<HTMLElement>(
        '.tv-history-chip, #tv-first-filter-quality:not([disabled]), .tv-section-tab-btn.active, .tv-section-tab-btn, .tv-novelties-tab.is-active, .tv-novelties-tab, .tv-novelties-refresh-btn, .tv-novelty-card, .tv-row-item, .tv-card'
      )).find((el) => el.offsetParent !== null);
      if (target) {
        e.preventDefault();
        target.focus({ preventScroll: true });
      }
    }
  };

  const handleDownKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.keyCode === 40) {
      const target = Array.from(document.querySelectorAll<HTMLElement>(
        '.tv-history-chip, #tv-first-filter-quality:not([disabled]), .tv-section-tab-btn.active, .tv-section-tab-btn, .tv-novelties-tab.is-active, .tv-novelties-tab, .tv-novelties-refresh-btn, .tv-novelty-card, .tv-row-item, .tv-card'
      )).find((el) => el.offsetParent !== null);
      if (target) {
        e.preventDefault();
        target.focus({ preventScroll: true });
      }
    }
  };

  return (
    <header className="tv-header">
      <div className="tv-header-left">
        <div className="tv-logo">
          <span className="tv-logo-title">
            <span className="tv-logo-torr">Torr</span>
            <span className="tv-logo-film">Film</span>
          </span>
        </div>
      </div>

      <div className="tv-search-section">
        {/* Voice Search Button */}
        <button
          type="button"
          className="tv-voice-btn"
          id="tv-voice-search-btn"
          onClick={onVoiceClick}
          onKeyDown={handleDownKey}
          title="Голосовой поиск (назовите фильм)"
          tabIndex={0}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
            <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
            <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
          </svg>
        </button>

        {/* Search Input Box */}
        <form
          className="tv-search-box"
          action="#"
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            submitSearch();
          }}
        >
          <svg className="tv-search-icon" viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
            <path d="M15.5 14h-.79l-.28-.27A6.471 6.471 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>
          </svg>
          <input
            ref={inputRef}
            type="text"
            readOnly={isTvDeferredInput}
            inputMode={isTvDeferredInput ? 'none' : 'search'}
            enterKeyHint="search"
            className="tv-search-input"
            value={query}
            onFocus={(e) => {
              warmupSearchConnections();
              if (deviceMode === 'tv' && !isEditingRef.current) {
                e.currentTarget.readOnly = true;
                e.currentTarget.inputMode = 'none';
                AndroidBridge.hideSoftKeyboard();
                onToast?.(SEARCH_FOCUS_HINT, 3000);
              }
            }}
            onClick={() => {
              if (deviceMode === 'tv' && !isEditingRef.current) {
                activateInputEditing();
              }
            }}
            onChange={(e) => {
              manualMenuOpenedRef.current = false;
              setQuery(e.target.value);
              AndroidBridge.hideSearchActionMode();
            }}
            onKeyDown={(e) => {
              manualMenuOpenedRef.current = false;
              handleInputKeyDown(e);
            }}
            onKeyUp={scheduleSelectionToolbar}
            onSelect={scheduleSelectionToolbar}
            onMouseDown={(e) => {
              if (e.button === 0) {
                pressOriginRef.current = { x: e.clientX, y: e.clientY };
                if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = setTimeout(() => {
                  pressOriginRef.current = null;
                  syncSelection();
                  triggerNativeActionMode(true);
                }, 480);
              }
            }}
            onMouseMove={(e) => {
              if (pressOriginRef.current) {
                const dx = Math.abs(e.clientX - pressOriginRef.current.x);
                const dy = Math.abs(e.clientY - pressOriginRef.current.y);
                if (dx > 10 || dy > 10) {
                  if (longPressTimerRef.current) {
                    clearTimeout(longPressTimerRef.current);
                    longPressTimerRef.current = null;
                  }
                  pressOriginRef.current = null;
                }
              }
            }}
            onMouseUp={() => {
              if (longPressTimerRef.current) {
                clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = null;
              }
              pressOriginRef.current = null;
              scheduleSelectionToolbar();
            }}
            onMouseLeave={() => {
              if (longPressTimerRef.current) {
                clearTimeout(longPressTimerRef.current);
                longPressTimerRef.current = null;
              }
              pressOriginRef.current = null;
            }}
            onTouchEnd={scheduleSelectionToolbar}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              syncSelection();
              triggerNativeActionMode(true);
            }}
            onBlur={(e) => {
              if (activatingEditRef.current) return;
              isEditingRef.current = false;
              setIsEditing(false);
              if (deviceMode === 'tv') {
                e.currentTarget.readOnly = true;
                e.currentTarget.inputMode = 'none';
              }
              onHideToast?.(SEARCH_FOCUS_HINT);
              syncSelection();
              clearActionTimers();
              manualMenuOpenedRef.current = false;
              AndroidBridge.hideSearchActionMode();
              AndroidBridge.hideSoftKeyboard();
            }}
            placeholder={
              deviceMode === 'mobile-portrait'
                ? 'Фильм, сериал или шоу?'
                : deviceMode === 'mobile-landscape'
                  ? 'Введите название фильма, сериала или шоу!'
                  : 'Введите название фильма, сериала или шоу...'
            }
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="tv-search-clear-btn"
              onClick={() => {
                clearActionTimers();
                manualMenuOpenedRef.current = false;
                AndroidBridge.hideSearchActionMode();
                setQuery('');
                savedSelectionRef.current = { start: 0, end: 0 };
                inputRef.current?.focus({ preventScroll: true });
              }}
              tabIndex={0}
              title="Очистить"
            >
              ✕
            </button>
          )}
        </form>

        {/* Search Submit Button */}
        <button
          type="button"
          className="tv-search-submit-btn"
          onClick={() => submitSearch()}
          onKeyDown={handleDownKey}
          disabled={searching}
          tabIndex={0}
        >
          {searching ? 'Поиск...' : 'Найти'}
        </button>
      </div>

      <div className="tv-header-right">
        <button
          type="button"
          className="tv-settings-icon-btn"
          onClick={onOpenSettings}
          onKeyDown={(e) => {
            if ((e.key === 'ArrowDown' || e.keyCode === 40) && onSettingsArrowDown?.()) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            handleDownKey(e);
          }}
          title="Настройки"
          tabIndex={0}
        >
          <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" style={{ display: "block", margin: "auto" }}><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>
        </button>
      </div>
    </header>
  );
};
