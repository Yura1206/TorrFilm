import React, { useRef } from 'react';

interface TVHistoryChipProps {
  query: string;
  index: number;
  total: number;
  onSelect: (query: string) => void;
  onLongPress: (query: string) => void;
  onNavigateRight: () => void;
  onNavigateLeft: () => void;
  onNavigateDown: () => void;
  onNavigateUp: () => void;
  onFocusChip: (el: HTMLElement) => void;
}

export const TVHistoryChip: React.FC<TVHistoryChipProps> = ({
  query,
  index,
  total,
  onSelect,
  onLongPress,
  onNavigateRight,
  onNavigateLeft,
  onNavigateDown,
  onNavigateUp,
  onFocusChip
}) => {
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const pressTimerRef = useRef<any>(null);
  const pressStartRef = useRef<number>(0);
  const isLongPressTriggeredRef = useRef(false);
  const isHoldingKeyRef = useRef(false);
  const lastTriggerTimeRef = useRef<number>(0);

  const safeSelect = () => {
    const now = Date.now();
    if (now - lastTriggerTimeRef.current < 600) {
      return;
    }
    lastTriggerTimeRef.current = now;
    onSelect(query);
  };

  const startLongPressTimer = () => {
    if (pressTimerRef.current) return;
    pressStartRef.current = Date.now();
    isLongPressTriggeredRef.current = false;
    isHoldingKeyRef.current = true;

    pressTimerRef.current = setTimeout(() => {
      isLongPressTriggeredRef.current = true;
      onLongPress(query);
    }, 350);
  };

  const cancelLongPressTimer = () => {
    if (pressTimerRef.current) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
    isHoldingKeyRef.current = false;
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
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

      if (isLongPressTriggeredRef.current) {
        return;
      }

      if (e.repeat) {
        if (!isLongPressTriggeredRef.current && pressStartRef.current > 0) {
          if (Date.now() - pressStartRef.current >= 300) {
            cancelLongPressTimer();
            isLongPressTriggeredRef.current = true;
            onLongPress(query);
            return;
          }
        }
        return;
      }

      startLongPressTimer();
      return;
    }

    if (e.key === 'ArrowRight' || e.keyCode === 39) {
      e.preventDefault();
      e.stopPropagation();
      onNavigateRight();
    } else if (e.key === 'ArrowLeft' || e.keyCode === 37) {
      e.preventDefault();
      e.stopPropagation();
      onNavigateLeft();
    } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
      e.preventDefault();
      e.stopPropagation();
      onNavigateDown();
    } else if (e.key === 'ArrowUp' || e.keyCode === 38) {
      e.preventDefault();
      e.stopPropagation();
      onNavigateUp();
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent) => {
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

      // Guard: If this chip NEVER received keydown (e.g. keyup arrived from delete button), DISCARD!
      if (pressStartRef.current === 0 || !isHoldingKeyRef.current) {
        cancelLongPressTimer();
        isLongPressTriggeredRef.current = false;
        return;
      }

      const wasLong = isLongPressTriggeredRef.current;
      cancelLongPressTimer();
      isLongPressTriggeredRef.current = false;
      pressStartRef.current = 0;

      if (wasLong) {
        return;
      }

      // Guard: Ignore clicks/keyups within 450ms of closing a delete modal
      if (Date.now() - ((window as any)._lastHistoryModalCloseTime || 0) < 450) {
        return;
      }

      safeSelect();
    }
  };

  const handleBlur = () => {
    cancelLongPressTimer();
    isLongPressTriggeredRef.current = false;
    pressStartRef.current = 0;
  };

  const handleClick = (e: React.MouseEvent) => {
    if (
      isLongPressTriggeredRef.current ||
      isHoldingKeyRef.current ||
      Date.now() - ((window as any)._lastHistoryModalCloseTime || 0) < 450
    ) {
      return;
    }
    safeSelect();
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onLongPress(query);
  };

  return (
    <button
      ref={chipRef}
      type="button"
      className="tv-history-chip"
      data-index={index}
      onClick={handleClick}
      onFocus={(e) => onFocusChip(e.currentTarget)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onContextMenu={handleContextMenu}
      tabIndex={0}
      title="Нажмите для поиска, удерживайте для удаления"
    >
      {query}
    </button>
  );
};
