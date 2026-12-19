import React, { useEffect, useRef, useState } from 'react';
import type { AppUpdateInfo } from '../services/update-service';
import { AndroidBridge } from '../services/android-bridge';
import { parseRemoteKey } from '../lib/tv-navigation';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';

interface TVUpdateModalProps {
  isOpen: boolean;
  updateInfo: AppUpdateInfo | null;
  onClose: () => void;
  onToast?: (message: string) => void;
}

export const TVUpdateModal: React.FC<TVUpdateModalProps> = ({
  isOpen,
  updateInfo,
  onClose,
  onToast
}) => {
  const [downloading, setDownloading] = useState(false);
  const [progressPercent, setProgressPercent] = useState(0);
  const [, setDownloadedBytes] = useState(0);
  const [, setTotalBytes] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [installComplete, setInstallComplete] = useState(false);
  const [changelogFocused, setChangelogFocused] = useState(false);
  const [scrollRatio, setScrollRatio] = useState(0);
  const [thumbHeightRatio, setThumbHeightRatio] = useState(0.3);
  const [isScrollable, setIsScrollable] = useState(false);
  const is720p = AndroidBridge.is720pScreen();
  const deviceMode = useDeviceLayoutMode();

  const boxRef = useRef<HTMLDivElement>(null);
  const changelogRef = useRef<HTMLDivElement>(null);
  const primaryBtnRef = useRef<HTMLButtonElement>(null);
  const secondaryBtnRef = useRef<HTMLButtonElement>(null);

  const updateScrollMetrics = () => {
    const el = changelogRef.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight } = el;
    const maxScroll = scrollHeight - clientHeight;
    setIsScrollable(maxScroll > 6);
    if (maxScroll > 0) {
      setScrollRatio(Math.min(1, Math.max(0, scrollTop / maxScroll)));
      setThumbHeightRatio(Math.min(1, Math.max(0.18, clientHeight / scrollHeight)));
    } else {
      setScrollRatio(0);
      setThumbHeightRatio(1);
    }
  };

  // Monitor scroll height / size changes
  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      updateScrollMetrics();
    }, 80);
    return () => clearTimeout(timer);
  }, [isOpen, updateInfo]);

  // Focus lock and keydown trap for Android TV remote
  useEffect(() => {
    if (!isOpen) {
      AndroidBridge.deleteDownloadedApk();
      setDownloading(false);
      setProgressPercent(0);
      setErrorMessage(null);
      setInstallComplete(false);
      setChangelogFocused(false);
      setScrollRatio(0);
      setIsScrollable(false);
      return;
    }

    if (AndroidBridge.hasDownloadedApk()) {
      setInstallComplete(true);
    }

    // Set initial focus to Changelog block so user can immediately scroll and read
    const focusChangelog = () => {
      if (changelogRef.current) {
        changelogRef.current.focus({ preventScroll: true });
        updateScrollMetrics();
      }
    };

    const focusTimer1 = setTimeout(focusChangelog, 40);
    const focusTimer2 = setTimeout(focusChangelog, 120);
    const focusTimer3 = setTimeout(focusChangelog, 250);

    const handleKeyDown = (e: KeyboardEvent) => {
      // Trap ALL key events while modal is open - do NOT let background receive any input!
      e.stopPropagation();
      if ((e as any).stopImmediatePropagation) {
        (e as any).stopImmediatePropagation();
      }

      const action = parseRemoteKey(e);

      // Back / Escape
      if (action === 'BACK' || e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
        e.preventDefault();
        handleCancel();
        return;
      }

      const isUp = action === 'UP' || e.key === 'ArrowUp' || e.keyCode === 38;
      const isDown = action === 'DOWN' || e.key === 'ArrowDown' || e.keyCode === 40;
      const isLeft = action === 'LEFT' || e.key === 'ArrowLeft' || e.keyCode === 37;
      const isRight = action === 'RIGHT' || e.key === 'ArrowRight' || e.keyCode === 39;
      const isEnter = action === 'ENTER' || e.key === 'Enter' || e.keyCode === 13;

      const activeEl = document.activeElement;
      const isChangelogActive = activeEl === changelogRef.current;
      const isPrimaryActive = activeEl === primaryBtnRef.current;
      const isSecondaryActive = activeEl === secondaryBtnRef.current;

      // When focused on changelog: scroll with UP / DOWN
      if (isChangelogActive) {
        if (isUp) {
          e.preventDefault();
          changelogRef.current?.scrollBy({ top: -80, behavior: 'smooth' });
          setTimeout(updateScrollMetrics, 60);
          return;
        }
        if (isDown) {
          e.preventDefault();
          const cl = changelogRef.current;
          if (cl) {
            const isNearBottom = cl.scrollTop + cl.clientHeight >= cl.scrollHeight - 15;
            if (isNearBottom) {
              primaryBtnRef.current?.focus();
            } else {
              cl.scrollBy({ top: 80, behavior: 'smooth' });
              setTimeout(updateScrollMetrics, 60);
            }
          }
          return;
        }
        if (isEnter || isLeft || isRight) {
          e.preventDefault();
          primaryBtnRef.current?.focus();
          return;
        }
        return;
      }

      // When focused on buttons
      if (isPrimaryActive) {
        if (isRight) {
          e.preventDefault();
          secondaryBtnRef.current?.focus();
          return;
        }
        if (isUp) {
          e.preventDefault();
          changelogRef.current?.focus();
          return;
        }
        if (isEnter) {
          e.preventDefault();
          primaryBtnRef.current?.click();
          return;
        }
      }

      if (isSecondaryActive) {
        if (isLeft) {
          e.preventDefault();
          primaryBtnRef.current?.focus();
          return;
        }
        if (isUp) {
          e.preventDefault();
          changelogRef.current?.focus();
          return;
        }
        if (isEnter) {
          e.preventDefault();
          secondaryBtnRef.current?.click();
          return;
        }
      }

      // Fallback: if focus somehow escaped the modal, restore it to changelog or primary button
      if (!isChangelogActive && !isPrimaryActive && !isSecondaryActive) {
        e.preventDefault();
        changelogRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);

    const cleanup = AndroidBridge.setUpdateListeners({
      onProgress: (percent, current, total) => {
        setDownloading(true);
        setProgressPercent(percent);
        setDownloadedBytes(current);
        setTotalBytes(total);
      },
      onComplete: () => {
        setDownloading(false);
        setProgressPercent(100);
        setInstallComplete(true);
        onToast?.('Загрузка завершена! Запуск установщика...');
      },
      onError: (err) => {
        setDownloading(false);
        setErrorMessage(err || 'Ошибка загрузки обновления');
        onToast?.('Ошибка загрузки обновления');
      },
      onCancelled: () => {
        setDownloading(false);
        setProgressPercent(0);
        onToast?.('Загрузка отменена');
      }
    });

    return () => {
      clearTimeout(focusTimer1);
      clearTimeout(focusTimer2);
      clearTimeout(focusTimer3);
      window.removeEventListener('keydown', handleKeyDown, true);
      cleanup();
    };
  }, [isOpen]);

  if (!isOpen || !updateInfo) return null;

  const handleStartUpdate = () => {
    setErrorMessage(null);
    setInstallComplete(false);
    setProgressPercent(0);

    if (!AndroidBridge.canInstallUnknownApps()) {
      onToast?.('Предоставьте разрешение на установку приложений');
      AndroidBridge.openInstallUnknownAppsSettings();
    }

    setDownloading(true);
    AndroidBridge.downloadAndInstallApk(updateInfo.downloadUrl);

    setTimeout(() => {
      secondaryBtnRef.current?.focus();
    }, 100);
  };

  const handleOpenInstaller = () => {
    if (!AndroidBridge.canInstallUnknownApps()) {
      onToast?.('Предоставьте разрешение на установку приложений');
      AndroidBridge.openInstallUnknownAppsSettings();
      return;
    }
    AndroidBridge.installDownloadedApk();
  };

  const handleCancel = () => {
    if (downloading) {
      AndroidBridge.cancelAppUpdate();
      setDownloading(false);
    }
    AndroidBridge.deleteDownloadedApk();
    onClose();
    setTimeout(() => {
      document.getElementById('tv-check-update-btn')?.focus();
    }, 60);
  };

  return (
    <div className="tv-modal-overlay">
      <div
        ref={boxRef}
        className="tv-settings-box tv-update-modal-box"
        style={{
          width: '92%',
          maxWidth: deviceMode === 'mobile-portrait' ? '420px' : (is720p ? '680px' : '920px'),
          maxHeight: deviceMode === 'mobile-portrait' ? '92vh' : (is720p ? '86vh' : '90vh'),
          padding: deviceMode === 'mobile-portrait' ? '20px 16px' : (is720p ? '20px 28px' : '32px 48px'),
          borderRadius: deviceMode === 'mobile-portrait' ? '20px' : (is720p ? '18px' : '24px'),
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
          background: 'var(--bg-card, #121214)',
          border: '2px solid var(--border-color, #27272a)',
          boxShadow: '0 25px 60px rgba(0, 0, 0, 0.95)',
          overflowY: deviceMode === 'mobile-portrait' ? 'auto' : 'visible'
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {/* Software Update SVG Icon */}
          <div
            style={{
              width: deviceMode === 'mobile-portrait' ? '50px' : (is720p ? '52px' : '72px'),
              height: deviceMode === 'mobile-portrait' ? '50px' : (is720p ? '52px' : '72px'),
              borderRadius: deviceMode === 'mobile-portrait' ? '14px' : (is720p ? '16px' : '22px'),
              background: 'linear-gradient(135deg, #1d4ed8 0%, #2563eb 50%, #3b82f6 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: is720p ? '0 6px 20px rgba(37, 99, 235, 0.45)' : '0 8px 30px rgba(37, 99, 235, 0.45)',
              border: '1px solid rgba(255, 255, 255, 0.25)',
              flexShrink: 0
            }}
          >
            <svg
              width={deviceMode === 'mobile-portrait' ? '24' : (is720p ? '28' : '38')}
              height={deviceMode === 'mobile-portrait' ? '24' : (is720p ? '28' : '38')}
              viewBox="0 0 24 24"
              fill="none"
              stroke="#ffffff"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </div>

          {/* Physical spacer */}
          <div style={{ width: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '20px' : '32px'), flexShrink: 0 }} />

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
              <h2 style={{ margin: 0, fontSize: deviceMode === 'mobile-portrait' ? '18px' : (is720p ? '21px' : '28px'), fontWeight: 700, color: '#f8fafc', letterSpacing: '0.2px' }}>
                Доступно обновление
              </h2>
              {updateInfo.isPrerelease && (
                <span
                  style={{
                    fontSize: deviceMode === 'mobile-portrait' ? '10px' : (is720p ? '10.5px' : '12px'),
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    padding: deviceMode === 'mobile-portrait' ? '3px 8px' : (is720p ? '4px 10px' : '6px 14px'),
                    borderRadius: '8px',
                    background: 'rgba(245, 158, 11, 0.16)',
                    color: '#fbbf24',
                    border: '1px solid rgba(245, 158, 11, 0.5)',
                    letterSpacing: '0.5px'
                  }}
                >
                  Бета-тест
                </span>
              )}
            </div>

            {/* Physical spacer */}
            <div style={{ height: deviceMode === 'mobile-portrait' ? '6px' : (is720p ? '10px' : '18px') }} />

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                fontSize: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '13px' : '15.5px'),
                color: '#94a3b8',
                flexWrap: 'wrap',
                gap: deviceMode === 'mobile-portrait' ? '6px' : '0px'
              }}
            >
              <span
                style={{
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.12)',
                  padding: deviceMode === 'mobile-portrait' ? '3px 8px' : (is720p ? '4px 12px' : '6px 16px'),
                  borderRadius: deviceMode === 'mobile-portrait' ? '6px' : (is720p ? '8px' : '10px'),
                  color: '#cbd5e1'
                }}
              >
                Текущая: <b>v{updateInfo.currentVersion}</b>
              </span>

              {/* Physical spacer & SVG arrow */}
              {deviceMode !== 'mobile-portrait' && <div style={{ width: is720p ? '10px' : '16px', flexShrink: 0 }} />}
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: deviceMode === 'mobile-portrait' ? '18px' : (is720p ? '24px' : '32px'),
                  height: deviceMode === 'mobile-portrait' ? '18px' : (is720p ? '24px' : '32px'),
                  flexShrink: 0
                }}
              >
                <svg
                  width={deviceMode === 'mobile-portrait' ? '14' : (is720p ? '18' : '24')}
                  height={deviceMode === 'mobile-portrait' ? '14' : (is720p ? '18' : '24')}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#60a5fa"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="4" y1="12" x2="20" y2="12" />
                  <polyline points="13 5 20 12 13 19" />
                </svg>
              </div>
              {deviceMode !== 'mobile-portrait' && <div style={{ width: is720p ? '10px' : '16px', flexShrink: 0 }} />}

              <span
                style={{
                  background: 'rgba(59, 130, 246, 0.16)',
                  border: '1px solid rgba(59, 130, 246, 0.4)',
                  padding: deviceMode === 'mobile-portrait' ? '3px 8px' : (is720p ? '4px 12px' : '6px 16px'),
                  borderRadius: deviceMode === 'mobile-portrait' ? '6px' : (is720p ? '8px' : '10px'),
                  color: '#60a5fa',
                  fontWeight: 600
                }}
              >
                Новая: <b>v{updateInfo.latestVersion}</b>
              </span>

              {updateInfo.apkSizeLabel && (
                <>
                  {deviceMode !== 'mobile-portrait' && <div style={{ width: is720p ? '10px' : '16px', flexShrink: 0 }} />}
                  <span
                    style={{
                      background: 'rgba(255, 255, 255, 0.08)',
                      border: '1px solid rgba(255, 255, 255, 0.14)',
                      padding: deviceMode === 'mobile-portrait' ? '3px 8px' : (is720p ? '4px 12px' : '6px 16px'),
                      borderRadius: deviceMode === 'mobile-portrait' ? '6px' : (is720p ? '8px' : '10px'),
                      color: '#e2e8f0',
                      fontWeight: 500
                    }}
                  >
                    {updateInfo.apkSizeLabel}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Physical spacer */}
        <div style={{ height: is720p ? '14px' : '22px', flexShrink: 0 }} />

        {/* Changelog Section */}
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: is720p ? '14px' : '17px', fontWeight: 600, color: '#f1f5f9' }}>
            Что нового в этой версии:
          </div>

          {/* Physical spacer - equal distance above and below label */}
          <div style={{ height: is720p ? '10px' : '22px', flexShrink: 0 }} />

          <div style={{ position: 'relative', width: '100%' }}>
            <div
              ref={changelogRef}
              tabIndex={0}
              onScroll={updateScrollMetrics}
              onFocus={() => {
                setChangelogFocused(true);
                updateScrollMetrics();
              }}
              onBlur={() => setChangelogFocused(false)}
              style={{
                minHeight: is720p ? '100px' : '160px',
                maxHeight: is720p ? '150px' : '230px',
                overflowY: 'auto',
                background: 'var(--bg-surface, #18181b)',
                border: changelogFocused
                  ? '2px solid #3b82f6'
                  : '1px solid rgba(255, 255, 255, 0.12)',
                boxShadow: changelogFocused ? '0 0 0 4px rgba(59, 130, 246, 0.35)' : 'none',
                borderRadius: is720p ? '14px' : '18px',
                padding: is720p ? '14px 20px' : '26px 36px',
                paddingRight: is720p ? '22px' : '28px',
                fontSize: is720p ? '13px' : '15.5px',
                lineHeight: is720p ? '1.5' : '1.8',
                color: '#f4f4f5',
                whiteSpace: 'pre-line',
                outline: 'none',
                transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
                scrollbarWidth: 'none',
                msOverflowStyle: 'none'
              }}
            >
              {updateInfo.changelog || 'Улучшение производительности и стабильности работы приложения.'}
            </div>

            {/* Browser-like vertical scrollbar track & thumb */}
            {isScrollable && (
              <div
                style={{
                  position: 'absolute',
                  right: '8px',
                  top: '12px',
                  bottom: '12px',
                  width: '6px',
                  borderRadius: '6px',
                  background: 'rgba(255, 255, 255, 0.07)',
                  pointerEvents: 'none',
                  zIndex: 10
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    top: `calc(${scrollRatio} * (100% - ${Math.round(thumbHeightRatio * 100)}%))`,
                    height: `${Math.round(thumbHeightRatio * 100)}%`,
                    minHeight: '28px',
                    width: '100%',
                    borderRadius: '6px',
                    background: changelogFocused ? '#3b82f6' : 'rgba(96, 165, 250, 0.75)',
                    boxShadow: changelogFocused ? '0 0 10px rgba(59, 130, 246, 0.9)' : 'none',
                    transition: 'background 0.15s ease'
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {/* Download Progress Bar & Status */}
        {downloading && (
          <>
            <div style={{ height: is720p ? '14px' : '24px' }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: is720p ? '8px' : '12px' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: is720p ? '13px' : '15px',
                  color: '#cbd5e1'
                }}
              >
                <span>Загрузка обновления...</span>
                <span style={{ fontWeight: 'bold', color: '#60a5fa' }}>{progressPercent}%</span>
              </div>
              <div
                style={{
                  width: '100%',
                  height: is720p ? '8px' : '12px',
                  background: 'rgba(255, 255, 255, 0.1)',
                  borderRadius: '6px',
                  overflow: 'hidden',
                  position: 'relative'
                }}
              >
                <div
                  style={{
                    height: '100%',
                    width: `${progressPercent}%`,
                    background: 'linear-gradient(90deg, #2563eb, #60a5fa)',
                    borderRadius: '6px',
                    transition: 'width 0.15s ease'
                  }}
                />
              </div>
            </div>
          </>
        )}

        {/* Error Notification */}
        {errorMessage && (
          <>
            <div style={{ height: is720p ? '12px' : '18px' }} />
            <div
              style={{
                padding: is720p ? '10px 16px' : '14px 20px',
                borderRadius: '12px',
                background: 'rgba(239, 68, 68, 0.15)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                color: '#fca5a5',
                fontSize: is720p ? '12.5px' : '14px'
              }}
            >
              {errorMessage}
            </div>
          </>
        )}

        {/* Physical spacer */}
        <div style={{ height: is720p ? '14px' : '24px', flexShrink: 0 }} />

        {/* Action Buttons */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: deviceMode === 'mobile-portrait' ? 'stretch' : 'flex-end',
            flexDirection: deviceMode === 'mobile-portrait' ? 'column' : 'row',
            gap: deviceMode === 'mobile-portrait' ? '10px' : '0px'
          }}
        >
          {downloading ? (
            <button
              ref={secondaryBtnRef}
              type="button"
              className="tv-btn tv-btn-secondary"
              onClick={handleCancel}
              tabIndex={0}
              style={{
                height: deviceMode === 'mobile-portrait' ? '46px' : (is720p ? '42px' : '56px'),
                width: deviceMode === 'mobile-portrait' ? '100%' : 'auto',
                minWidth: deviceMode === 'mobile-portrait' ? '0' : (is720p ? '140px' : '190px'),
                fontSize: deviceMode === 'mobile-portrait' ? '15px' : (is720p ? '14px' : '17px'),
                borderRadius: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '12px' : '16px')
              }}
            >
              Отмена загрузки
            </button>
          ) : installComplete ? (
            <>
              <button
                ref={primaryBtnRef}
                type="button"
                className="tv-btn tv-btn-primary"
                onClick={handleOpenInstaller}
                tabIndex={0}
                style={{
                  height: deviceMode === 'mobile-portrait' ? '46px' : (is720p ? '42px' : '56px'),
                  width: deviceMode === 'mobile-portrait' ? '100%' : 'auto',
                  minWidth: deviceMode === 'mobile-portrait' ? '0' : (is720p ? '170px' : '230px'),
                  fontSize: deviceMode === 'mobile-portrait' ? '15px' : (is720p ? '14px' : '17px'),
                  borderRadius: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '12px' : '16px')
                }}
              >
                Установить обновление
              </button>
              {deviceMode !== 'mobile-portrait' && <div style={{ width: is720p ? '14px' : '24px', flexShrink: 0 }} />}
              <button
                ref={secondaryBtnRef}
                type="button"
                className="tv-btn tv-btn-secondary"
                onClick={handleCancel}
                tabIndex={0}
                style={{
                  height: deviceMode === 'mobile-portrait' ? '46px' : (is720p ? '42px' : '56px'),
                  width: deviceMode === 'mobile-portrait' ? '100%' : 'auto',
                  minWidth: deviceMode === 'mobile-portrait' ? '0' : (is720p ? '110px' : '160px'),
                  fontSize: deviceMode === 'mobile-portrait' ? '15px' : (is720p ? '14px' : '17px'),
                  borderRadius: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '12px' : '16px')
                }}
              >
                Закрыть
              </button>
            </>
          ) : (
            <>
              <button
                ref={primaryBtnRef}
                type="button"
                className="tv-btn tv-btn-primary"
                onClick={handleStartUpdate}
                tabIndex={0}
                style={{
                  height: deviceMode === 'mobile-portrait' ? '46px' : (is720p ? '42px' : '56px'),
                  width: deviceMode === 'mobile-portrait' ? '100%' : 'auto',
                  minWidth: deviceMode === 'mobile-portrait' ? '0' : (is720p ? '170px' : '230px'),
                  fontSize: deviceMode === 'mobile-portrait' ? '15px' : (is720p ? '14px' : '17px'),
                  fontWeight: 600,
                  borderRadius: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '12px' : '16px')
                }}
              >
                Обновить сейчас
              </button>
              {deviceMode !== 'mobile-portrait' && <div style={{ width: is720p ? '14px' : '26px', flexShrink: 0 }} />}
              <button
                ref={secondaryBtnRef}
                type="button"
                className="tv-btn tv-btn-secondary"
                onClick={handleCancel}
                tabIndex={0}
                style={{
                  height: deviceMode === 'mobile-portrait' ? '46px' : (is720p ? '42px' : '56px'),
                  width: deviceMode === 'mobile-portrait' ? '100%' : 'auto',
                  minWidth: deviceMode === 'mobile-portrait' ? '0' : (is720p ? '110px' : '160px'),
                  fontSize: deviceMode === 'mobile-portrait' ? '15px' : (is720p ? '14px' : '17px'),
                  borderRadius: deviceMode === 'mobile-portrait' ? '12px' : (is720p ? '12px' : '16px')
                }}
              >
                Позже
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
