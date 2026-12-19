import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DynamicRange, TorrentResult } from '../shared/types';
import { posterService, getCachedNativeImageSrc, preloadPosterImage, resolveNativeImageSrc, type MediaRatings } from '../services/poster-service';
import { TVStorage } from '../services/storage';
import { parseRemoteKey } from '../lib/tv-navigation';
import { fetchHtmlPage } from '../services/http-client';
import { resolveTorrentMagnet } from '../services/magnet-resolver';
import { extractDynamicRange, extractReleaseFilename, extractResolution, formatDynamicRange, hasExplicitSdr } from '../lib/metadata';
import { extractCountryFromText, formatCountries } from '../lib/countries';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';

interface TVActionModalProps {
  item: TorrentResult | null;
  torrserverUrl: string;
  isFavorite: boolean;
  onToggleFavorite: (item: TorrentResult) => void;
  onClose: () => void;
  onPlayTorrServer: (item: TorrentResult) => void;
  onOpenMagnet: (item: TorrentResult) => void;
  onCopyMagnet: (item: TorrentResult) => void;
  onOpenPage: (item: TorrentResult) => void;
}

export const TVActionModal: React.FC<TVActionModalProps> = ({
  item,
  torrserverUrl,
  isFavorite,
  onToggleFavorite,
  onClose,
  onPlayTorrServer,
  onOpenMagnet,
  onCopyMagnet,
  onOpenPage
}) => {
  const firstBtnRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const deviceMode = useDeviceLayoutMode();

  // Synchronously resolve poster & country from item or cache before first paint
  const initialPoster =
    item?.posterUrl ||
    (item ? posterService.getCachedPoster(item.title, item.year, item.pageUrl, item.alternativeTitles, item.contentType) : null);
  if (item && !item.posterUrl && initialPoster) {
    item.posterUrl = initialPoster;
  }

  const rawCountry =
    item?.country ||
    (item ? posterService.getCachedCountry(item.title, item.year, item.alternativeTitles) : null);
  const initialCountry = rawCountry ? formatCountries(rawCountry, 2) || null : null;
  if (item && initialCountry && item.country !== initialCountry) {
    item.country = initialCountry;
  }

  const initialRange = formatDynamicRange(
    item?.dynamicRange && item.dynamicRange !== 'unknown'
      ? item.dynamicRange
      : (item?.resolution === '2160p' && !hasExplicitSdr(item?.rawTitle) ? '' : 'sdr'),
    item
  );
  const mountedCountryRef = useRef(initialCountry);
  const mountedRangeRef = useRef(initialRange);
  const mountedResolutionRef = useRef(
    item?.resolution && item.resolution !== 'unknown' ? item.resolution : null
  );

  const [displayRange, setDisplayRange] = useState<string>(initialRange);
  const [displayResolution, setDisplayResolution] = useState<string | null>(
    item?.resolution && item.resolution !== 'unknown' ? item.resolution : null
  );

  const [posterUrl, setPosterUrl] = useState<string | null>(initialPoster || null);
  const [displaySrc, setDisplaySrc] = useState<string | null>(
    () => getCachedNativeImageSrc(initialPoster) || initialPoster || null
  );

  const initialRatings = item
    ? posterService.getCachedRatings(item.title, item.year, item.alternativeTitles)
    : null;
  const [ratings, setRatings] = useState<MediaRatings>(initialRatings || {});
  const [ratingsLoaded, setRatingsLoaded] = useState<boolean>(Boolean(initialRatings));

  useEffect(() => {
    if (!item) return;
    let cancelled = false;

    const cached = posterService.getCachedRatings(item.title, item.year, item.alternativeTitles);
    if (cached) {
      setRatings(cached);
      setRatingsLoaded(true);
    } else {
      setRatings({});
      setRatingsLoaded(false);
      posterService
        .resolveRatings(item.title, item.year, item.contentType, item.alternativeTitles)
        .then((res) => {
          if (!cancelled) {
            setRatings(res || {});
            setRatingsLoaded(true);
          }
        })
        .catch(() => {
          if (!cancelled) setRatingsLoaded(true);
        });
    }

    const needsMagnet = !item.magnetUrl || !item.magnetUrl.startsWith('magnet:?');

    // Stage 1 (200ms): Pre-warm magnet link quietly after initial open/navigation settles
    const magnetTimer = needsMagnet
      ? setTimeout(() => {
          if (cancelled) return;
          resolveTorrentMagnet(item)
            .then((magnet) => {
              if (cancelled || !magnet) return;
              const updates: Partial<TorrentResult> = { magnetUrl: magnet };
              if (item.country) updates.country = item.country;
              if (item.releaseFilename) updates.releaseFilename = item.releaseFilename;
              if (item.dynamicRange && item.dynamicRange !== 'unknown' && item.dynamicRange !== 'sdr') {
                updates.dynamicRange = item.dynamicRange;
                const formatted = formatDynamicRange(item.dynamicRange, item);
                if (formatted && formatted !== mountedRangeRef.current) {
                  mountedRangeRef.current = formatted;
                  setDisplayRange(formatted);
                }
              }
              TVStorage.updateItemMetadata(item.id, updates, item.title, item.year);
            })
            .catch(() => {});
        }, 200)
      : null;

    // Stage 2 (450ms): Defer non-essential poster, country, and release header inspection
    const bgTimer = setTimeout(() => {
      if (cancelled) return;

      // 1. Poster background check (only if completely missing)
      if (!item.posterUrl && !initialPoster) {
        posterService
          .resolvePoster(item.title, item.year, item.pageUrl, item.contentType, item.season, item.alternativeTitles)
          .then((url) => {
            if (!cancelled && url) {
              item.posterUrl = url;
              setPosterUrl(url);
              setDisplaySrc(getCachedNativeImageSrc(url) || url);
              TVStorage.updateItemMetadata(item.id, { posterUrl: url }, item.title, item.year);
              preloadPosterImage(url);
              resolveNativeImageSrc(url).catch(() => {});
            }
          })
          .catch(() => {});
      } else if (item.posterUrl) {
        // Silently ensure native cache is warm without swapping the already-visible poster <img>
        resolveNativeImageSrc(item.posterUrl).catch(() => {});
      }

      // 2. Country background resolve (silently saves to storage without shifting open UI)
      if (!item.country) {
        posterService
          .resolveCountry(item.title, item.year, item.contentType, item.alternativeTitles)
          .then((c) => {
            if (!cancelled && c) {
              const cleanC = formatCountries(c, 2);
              if (cleanC) {
                item.country = cleanC;
                TVStorage.updateItemMetadata(item.id, { country: cleanC }, item.title, item.year);
              }
            }
          })
          .catch(() => {});
      }

      // 3. Background release header / .torrent inspection (no synchronous Cheerio DOM parse)
      const inspectReleaseMetadata = async () => {
        let extractedReleaseName: string | null = item.releaseFilename || null;
        const updates: Partial<TorrentResult> = {};
        let changed = false;

        const hasConfirmedRange = Boolean(
          item.dynamicRange && item.dynamicRange !== 'unknown' && (item.dynamicRange !== 'sdr' || item.resolution !== '2160p')
        );
        const hasKnownResolution = Boolean(item.resolution && item.resolution !== 'unknown');

        // A. Ensure TorrentKino magnet via shared in-flight resolver if still missing
        if (item.providerId === 'torrentkino' && item.providerItemId && !item.magnetUrl) {
          try {
            const magnet = await resolveTorrentMagnet(item);
            if (magnet) {
              updates.magnetUrl = magnet;
              changed = true;
            }
          } catch (_) {}
        }

        // B. Lightweight topic page check only when magnet, country, or range metadata is missing
        if (item.pageUrl && (!item.magnetUrl || !item.country || (!extractedReleaseName && (!hasConfirmedRange || !hasKnownResolution)))) {
          try {
            const encoding = item.providerId === 'nnmclub' || item.providerId === 'megapeer' ? 'win1251' : 'utf8';
            const html = await fetchHtmlPage(item.pageUrl, { encoding, timeout: 1800 });
            if (cancelled) return;
            if (html) {
              const m = html.match(/magnet:\?[^"'\s<>]+/i);
              if (m && m[0] && (!item.magnetUrl || !item.magnetUrl.startsWith('magnet:?'))) {
                item.magnetUrl = m[0].replace(/&amp;/g, '&');
                updates.magnetUrl = item.magnetUrl;
                changed = true;
              }

              if (!item.country) {
                const parsedCountry = extractCountryFromText(html);
                if (parsedCountry) {
                  const cleanC = formatCountries(parsedCountry, 2);
                  if (cleanC) {
                    item.country = cleanC;
                    updates.country = cleanC;
                    changed = true;
                  }
                }
              }

              const pageFilename = extractReleaseFilename(html);
              if (pageFilename) {
                extractedReleaseName = pageFilename;
              }
            }
          } catch (_) {}
        }

        // C. If release filename or HDR still not confirmed, inspect .torrent header (first 4KB)
        if (!cancelled && !extractedReleaseName && item.torrentUrl && !hasConfirmedRange) {
          try {
            const torrentRes = await fetchHtmlPage(item.torrentUrl, {
              headers: { Range: 'bytes=0-4000' },
              timeout: 1800
            });
            if (cancelled) return;
            if (torrentRes) {
              const torrentFilename = extractReleaseFilename(torrentRes);
              if (torrentFilename) {
                extractedReleaseName = torrentFilename;
              }
            }
          } catch (_) {}
        }

        if (cancelled) return;

        // D. If we found a clean release filename (e.g. Major.Payne.1995.BDRip.1080p.HDR.mkv)
        if (extractedReleaseName) {
          if (item.magnetUrl && !item.magnetUrl.includes('&dn=')) {
            item.magnetUrl = `${item.magnetUrl}&dn=${encodeURIComponent(extractedReleaseName)}`;
            updates.magnetUrl = item.magnetUrl;
            changed = true;
          }

          if (item.releaseFilename !== extractedReleaseName) {
            item.releaseFilename = extractedReleaseName;
            updates.releaseFilename = extractedReleaseName;
            changed = true;
          }

          const fileRange = extractDynamicRange(extractedReleaseName);
          if (fileRange && fileRange !== 'unknown' && fileRange !== 'sdr') {
            item.dynamicRange = fileRange;
            updates.dynamicRange = fileRange;
            const formatted = formatDynamicRange(fileRange, item);
            if (formatted && formatted !== mountedRangeRef.current) {
              mountedRangeRef.current = formatted;
              setDisplayRange(formatted);
            }
            changed = true;
          }

          if (!item.resolution || item.resolution === 'unknown') {
            const fileRes = extractResolution(extractedReleaseName);
            if (fileRes && fileRes !== 'unknown') {
              item.resolution = fileRes;
              updates.resolution = fileRes;
              mountedResolutionRef.current = fileRes;
              setDisplayResolution(fileRes);
              changed = true;
            }
          }
        }

        if (changed) {
          TVStorage.updateItemMetadata(item.id, updates, item.title, item.year);
        }
      };

      inspectReleaseMetadata().catch(() => {});
    }, 450);

    return () => {
      cancelled = true;
      if (magnetTimer) clearTimeout(magnetTimer);
      clearTimeout(bgTimer);
    };
  }, [item]);

  const handlePosterError = () => {
    if (!posterUrl || !item) return;
    const currentFailed = posterUrl;
    posterService
      .resolveAlternativePoster(item.title, item.year, item.pageUrl, item.contentType, item.season, currentFailed, item.alternativeTitles)
      .then((altUrl) => {
        if (altUrl && altUrl !== currentFailed) {
          setPosterUrl(altUrl);
          setDisplaySrc(getCachedNativeImageSrc(altUrl) || altUrl);
          item.posterUrl = altUrl;
          TVStorage.updateItemMetadata(item.id, { posterUrl: altUrl }, item.title, item.year);
        } else {
          setPosterUrl(null);
          setDisplaySrc(null);
          item.posterUrl = undefined;
        }
      })
      .catch(() => {
        setPosterUrl(null);
        setDisplaySrc(null);
        item.posterUrl = undefined;
      });
  };

  useLayoutEffect(() => {
    if (!item) return;

    const ensureFocus = () => {
      const active = document.activeElement;
      if (!active || !boxRef.current?.contains(active)) {
        if (boxRef.current) {
          boxRef.current.scrollTop = 0;
        }
        firstBtnRef.current?.focus({ preventScroll: true });
      }
    };

    ensureFocus();

    const resumeTimers: ReturnType<typeof setTimeout>[] = [];
    const onWindowFocus = () => {
      ensureFocus();
      resumeTimers.push(setTimeout(ensureFocus, 80));
    };

    window.addEventListener('focus', onWindowFocus);
    return () => {
      resumeTimers.forEach(clearTimeout);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [item]);

  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el || !item) return;

    const fitTitle = () => {
      if (deviceMode !== 'tv') {
        el.style.removeProperty('font-size');
        el.style.removeProperty('white-space');
        el.style.removeProperty('overflow');
        el.style.removeProperty('text-overflow');
        return;
      }

      if (el.clientWidth <= 0) return;

      el.style.removeProperty('font-size');
      el.style.setProperty('white-space', 'nowrap', 'important');
      el.style.setProperty('overflow', 'hidden', 'important');
      el.style.setProperty('text-overflow', 'clip', 'important');

      let size = parseFloat(window.getComputedStyle(el).fontSize) || 21;
      const minSize = 8;
      while (el.scrollWidth > el.clientWidth && size > minSize) {
        size = Math.max(minSize, size - 0.5);
        el.style.setProperty('font-size', `${size}px`, 'important');
      }

      if (el.scrollWidth > el.clientWidth) {
        el.style.setProperty('text-overflow', 'ellipsis', 'important');
      }
    };

    fitTitle();
    const rafId = requestAnimationFrame(fitTitle);
    const tId = setTimeout(fitTitle, 60);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(tId);
    };
  }, [item?.id, item?.title, deviceMode]);

  useEffect(() => {
    if (!item) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const action = parseRemoteKey(e);
      if (action === 'BACK' || e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      const isUp = action === 'UP' || e.key === 'ArrowUp' || e.keyCode === 38;
      const isDown = action === 'DOWN' || e.key === 'ArrowDown' || e.keyCode === 40;
      const isEnter = action === 'ENTER' || e.key === 'Enter' || e.keyCode === 13;

      const root = boxRef.current;
      if (!root) return;
      const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('.tv-action-btn'));
      if (buttons.length === 0) return;

      const activeIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);

      if (isDown) {
        e.preventDefault();
        e.stopPropagation();
        if (activeIdx === -1 || activeIdx === buttons.length - 1) {
          root.scrollTop = 0;
          buttons[0].focus({ preventScroll: true });
        } else {
          buttons[activeIdx + 1].focus();
        }
      } else if (isUp) {
        e.preventDefault();
        e.stopPropagation();
        if (activeIdx === -1 || activeIdx === 0) {
          buttons[buttons.length - 1].focus();
        } else {
          const nextIdx = activeIdx - 1;
          if (nextIdx === 0) {
            root.scrollTop = 0;
            buttons[0].focus({ preventScroll: true });
          } else {
            buttons[nextIdx].focus();
          }
        }
      } else if (isEnter && activeIdx === -1) {
        e.preventDefault();
        e.stopPropagation();
        root.scrollTop = 0;
        buttons[0].focus({ preventScroll: true });
        buttons[0].click();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [item]);

  if (!item) return null;

  return (
    <div className="tv-modal-overlay" onClick={onClose}>
      <div ref={boxRef} className="tv-action-box" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="tv-mobile-close-btn tv-action-close-btn"
          aria-label="Закрыть"
          onClick={onClose}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
        <div className="tv-action-header">
          {displaySrc || posterUrl ? (
            <img
              src={displaySrc || posterUrl}
              alt=""
              className="tv-action-poster"
              loading="eager"
              decoding="sync"
              style={{ display: 'block' }}
              referrerPolicy="no-referrer"
              onError={handlePosterError}
            />
          ) : (
            <div className="tv-action-poster tv-card-poster-placeholder">
              <span>🎬</span>
            </div>
          )}
          <div className="tv-action-info">
            <span className="tv-badge tv-badge-provider">{item.providerName}</span>
            <h2 ref={titleRef} className="tv-action-title">{item.title}</h2>
            <div className="tv-action-ratings">
              {ratingsLoaded ? (
                (ratings.kpRating || ratings.imdbRating || (ratings.tmdbRating && parseFloat(ratings.tmdbRating) > 0)) ? (
                  <>
                    {ratings.kpRating && (
                      <div className="tv-rating-badge kp" title="Рейтинг Кинопоиск">
                        <span className="tv-rating-logo">КП</span>
                        <span className="tv-rating-val">{ratings.kpRating}</span>
                      </div>
                    )}
                    {ratings.imdbRating && (
                      <div className="tv-rating-badge imdb" title="Рейтинг IMDb">
                        <span className="tv-rating-logo">IMDb</span>
                        <span className="tv-rating-val">{ratings.imdbRating}</span>
                      </div>
                    )}
                    {ratings.tmdbRating && parseFloat(ratings.tmdbRating) > 0 && (
                      <div className="tv-rating-badge tmdb" title="Рейтинг TMDB">
                        <span className="tv-rating-logo">TMDB</span>
                        <span className="tv-rating-val">{ratings.tmdbRating}</span>
                      </div>
                    )}
                  </>
                ) : (
                  <span className="tv-action-rating-empty">Рейтинг не сформирован</span>
                )
              ) : (
                <span className="tv-action-rating-empty">Загрузка рейтинга...</span>
              )}
            </div>
            <div className="tv-action-meta">
              {deviceMode === 'mobile-portrait' ? (
                <>
                  {displayResolution && <span className="tv-meta-pill highlight">{displayResolution}</span>}
                  {displayRange && <span className="tv-meta-pill accent">{displayRange}</span>}
                  <span className="tv-meta-pill">{item.sizeLabel}</span>
                  <span className="tv-meta-line-break" aria-hidden="true" />
                  {item.year && <span className="tv-meta-pill">{item.year}</span>}
                  {mountedCountryRef.current && <span className="tv-meta-pill country">{mountedCountryRef.current}</span>}
                </>
              ) : (
                <>
                  {displayResolution && <span className="tv-meta-pill highlight">{displayResolution}</span>}
                  {displayRange && <span className="tv-meta-pill accent">{displayRange}</span>}
                  <span className="tv-meta-pill">{item.sizeLabel}</span>
                  {item.year && <span className="tv-meta-pill">{item.year}</span>}
                  {mountedCountryRef.current && <span className="tv-meta-pill country">{mountedCountryRef.current}</span>}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="tv-action-buttons">
          <button
            ref={firstBtnRef}
            className="tv-action-btn tv-action-btn-primary"
            onClick={() => onPlayTorrServer(item)}
            onFocus={() => {
              if (boxRef.current) boxRef.current.scrollTop = 0;
            }}
            tabIndex={0}
          >
            <span className="tv-btn-icon">
              <svg
                viewBox="0 0 24 24"
                width="30"
                height="30"
                fill="currentColor"
                style={{ display: 'block' }}
              >
                <path d="M6 3.5v17l14.5-8.5z" />
              </svg>
            </span>
            <div className="tv-btn-content">
              <strong>Смотреть онлайн (TorrServe)</strong>
              <small>Потоковое видео в плеере без загрузки</small>
            </div>
          </button>

          <button
            className="tv-action-btn"
            onClick={() => onOpenMagnet(item)}
            tabIndex={0}
          >
            <span className="tv-btn-icon">🧲</span>
            <div className="tv-btn-content">
              <strong>Открыть в торрент-клиенте</strong>
              <small>Скачать видео через Flud или другой клиент</small>
            </div>
          </button>

          <button
            className={`tv-action-btn ${isFavorite ? 'tv-action-btn-fav-active' : ''}`}
            onClick={() => onToggleFavorite(item)}
            tabIndex={0}
          >
            <span className="tv-btn-icon" style={{ color: isFavorite ? '#ef4444' : '#cbd5e1' }}>
              {isFavorite ? '❤️' : '🤍'}
            </span>
            <div className="tv-btn-content">
              <strong>{isFavorite ? 'Удалить из Избранного' : 'Добавить раздачу в Избранное'}</strong>
              <small>
                {isFavorite
                  ? 'Убрать эту раздачу из сохранённых'
                  : 'Сохранить для быстрого доступа в Избранном'}
              </small>
            </div>
          </button>

          <button
            className="tv-action-btn"
            onClick={() => onCopyMagnet(item)}
            tabIndex={0}
          >
            <span className="tv-btn-icon">📋</span>
            <div className="tv-btn-content">
              <strong>Скопировать Magnet-ссылку</strong>
              <small>Для вставки в другие плееры или отправки</small>
            </div>
          </button>

          {item.pageUrl && (
            <button
              className="tv-action-btn"
              onClick={() => onOpenPage(item)}
              tabIndex={0}
            >
              <span className="tv-btn-icon">🌐</span>
              <div className="tv-btn-content">
                <strong>Страница раздачи на трекере</strong>
                <small>Открыть страницу раздачи на {item.providerName}</small>
              </div>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
