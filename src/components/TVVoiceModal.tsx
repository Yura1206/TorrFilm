import React, { useEffect, useRef } from 'react';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';

interface TVVoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  isReady: boolean;
  recognizedText?: string | null;
  error?: string | null;
}

export const TVVoiceModal: React.FC<TVVoiceModalProps> = ({
  isOpen,
  onClose,
  isReady,
  recognizedText,
  error
}) => {
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const deviceMode = useDeviceLayoutMode();
  const isMobile = deviceMode !== 'tv';

  useEffect(() => {
    if (isOpen && !isMobile) {
      setTimeout(() => {
        cancelBtnRef.current?.focus();
      }, 100);
    }
  }, [isOpen, isMobile]);

  if (!isOpen) return null;

  const isError = Boolean(error);
  const isRecognized = Boolean(recognizedText);
  const isListening = isReady && !isError && !isRecognized;
  const isPreparing = !isReady && !isError && !isRecognized;

  let circleClass = 'tv-voice-icon-circle';
  if (isError) {
    circleClass += ' error';
  } else if (isRecognized) {
    circleClass += ' success';
  } else if (isListening) {
    circleClass += ' listening pulsing';
  } else {
    circleClass += ' preparing';
  }

  return (
    <div className="tv-modal-overlay" onClick={onClose}>
      <div className="tv-voice-box" onClick={(e) => e.stopPropagation()}>
        <div className={circleClass}>
          {isRecognized ? (
            <svg viewBox="0 0 24 24" width="48" height="48" fill="currentColor">
              <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
            </svg>
          ) : isError ? (
            <svg viewBox="0 0 24 24" width="48" height="48" fill="currentColor">
              <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="48" height="48" fill="currentColor">
              <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
              <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
            </svg>
          )}
        </div>

        <h2 className="tv-voice-title">
          {isError
            ? 'Не удалось распознать'
            : isRecognized
            ? 'Распознано!'
            : isListening
            ? 'Микрофон активирован'
            : 'Активация микрофона...'}
        </h2>

        {/* Informative Status Badge */}
        {isPreparing && (
          <div className="tv-voice-badge waiting">
            <span className="tv-voice-badge-icon">⏳</span>
            <span>Дождитесь звукового сигнала...</span>
          </div>
        )}
        {isListening && (
          <div className="tv-voice-badge listening">
            <span className="tv-voice-badge-icon">🎙</span>
            <span>Говорите в микрофон!</span>
          </div>
        )}
        {isRecognized && (
          <div className="tv-voice-badge success">
            <span className="tv-voice-badge-icon">✓</span>
            <span>«{recognizedText}»</span>
          </div>
        )}
        {isError && (
          <div className="tv-voice-badge error">
            <span className="tv-voice-badge-icon">✕</span>
            <span>{error}</span>
          </div>
        )}

        {isRecognized && (
          <p className="tv-voice-subtext">Загружаем результаты поиска...</p>
        )}
        {isError && (
          <p className="tv-voice-subtext">Нажмите «Назад» или повторите попытку</p>
        )}

        <button
          ref={cancelBtnRef}
          className="tv-btn tv-btn-secondary"
          onClick={onClose}
          tabIndex={0}
          style={{ marginTop: '20px' }}
        >
          {isMobile ? 'Отмена' : 'Отмена (кнопка Назад)'}
        </button>
      </div>
    </div>
  );
};
