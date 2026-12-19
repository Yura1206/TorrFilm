import { useEffect, useLayoutEffect, useState } from 'react';
import { AndroidBridge, type DeviceLayoutMode } from '../services/android-bridge';

export function useDeviceLayoutMode(): DeviceLayoutMode {
  const [mode, setMode] = useState<DeviceLayoutMode>(() => AndroidBridge.getDeviceLayoutMode());
  useEffect(() => {
    const sync = () => setMode(AndroidBridge.getDeviceLayoutMode());
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    window.addEventListener('tv-device-mode-changed', sync);
    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      window.removeEventListener('tv-device-mode-changed', sync);
    };
  }, []);
  return mode;
}

/**
 * Android TV Adaptive Screen Layout Hook
 * 
 * Automatically detects screen resolution, viewport geometry, devicePixelRatio,
 * and container dimensions to calculate optimal CSS custom properties:
 * - --tv-card-height: Exactly 2 rows of search cards (4 cards per page) fit with 0px peek from Row 3
 * - --tv-card-poster-height & --tv-card-poster-width: Proportional 2:3 theatrical poster
 * - --tv-grid-row-gap: Optimal breathing gap between card rows
 * - --tv-list-row-height: Exactly 5 rows of search results in list view with 0px peek from Row 6
 * - --tv-list-row-gap: Optimal breathing gap between list rows
 * - --tv-pill-height, --tv-pill-padding, --tv-filter-gap: Balanced 31px filter buttons
 */
export function useTVResponsiveLayout(containerRef: React.RefObject<HTMLElement | null>, layoutKey?: string) {
  useLayoutEffect(() => {
    let lastDeviceMode = AndroidBridge.getDeviceLayoutMode();
    let lastIsLandscape = window.innerWidth > window.innerHeight;
    let rotateTimer: any = null;

    const startRotationMask = () => {
      document.documentElement.classList.add('is-rotating');
      if (rotateTimer) clearTimeout(rotateTimer);
      rotateTimer = setTimeout(() => {
        rotateTimer = null;
        document.documentElement.classList.remove('is-rotating');
      }, 240);
    };

    const updateLayout = () => {
      const deviceMode = AndroidBridge.applyDeviceLayoutAttributes();
      const nowIsLandscape = window.innerWidth > window.innerHeight;
      if (
        (deviceMode !== lastDeviceMode && (deviceMode.startsWith('mobile') || lastDeviceMode.startsWith('mobile'))) ||
        (deviceMode.startsWith('mobile') && nowIsLandscape !== lastIsLandscape)
      ) {
        startRotationMask();
      }
      lastDeviceMode = deviceMode;
      lastIsLandscape = nowIsLandscape;
      const rootStyle = document.documentElement.style;
      const setVar = (name: string, val: string) => {
        if (rootStyle.getPropertyValue(name) !== val) {
          rootStyle.setProperty(name, val);
        }
      };
      const windowH = window.innerHeight;
      const windowW = window.innerWidth;

      if (deviceMode === 'mobile-landscape') {
        // Scale full TV layout cleanly into mobile/tablet landscape viewport without cropping
        const scale = Math.min(1, Math.min(windowW / 1240, windowH / 680));
        const virtualW = Math.round(windowW / scale);
        const virtualH = Math.round(windowH / scale);
        rootStyle.setProperty('--mobile-land-scale', String(scale));
        rootStyle.setProperty('--mobile-land-w', `${virtualW}px`);
        rootStyle.setProperty('--mobile-land-h', `${virtualH}px`);

        // Compute internal card/list sizes using virtual dimensions so TV proportions hold
        const effectiveH = Math.max(300, virtualH - 158);
        const padTop = 12;
        const padBottom = 14;
        const innerH = Math.max(200, effectiveH - padTop - padBottom);
        const gridRowGap = effectiveH > 700 ? 24 : 18;
        const computedCardHeight = Math.max(140, Math.min(Math.floor((innerH - gridRowGap - 4) / 2), 400));
        const cardPaddingV = computedCardHeight < 190 ? 10 : (computedCardHeight < 220 ? 12 : 16);
        const posterH = computedCardHeight - (cardPaddingV * 2);
        const posterW = Math.round(posterH * (130 / 192));
        const listRowGap = effectiveH > 700 ? 14 : 10;
        const computedListRowHeight = Math.max(54, Math.min(Math.ceil((innerH - 4 * listRowGap) / 5), 120));

        rootStyle.setProperty('--tv-card-height', `${computedCardHeight}px`);
        rootStyle.setProperty('--tv-card-poster-height', `${posterH}px`);
        rootStyle.setProperty('--tv-card-poster-width', `${posterW}px`);
        rootStyle.setProperty('--tv-grid-row-gap', `${gridRowGap}px`);
        rootStyle.setProperty('--tv-list-row-height', `${computedListRowHeight}px`);
        rootStyle.setProperty('--tv-list-row-gap', `${listRowGap}px`);
        rootStyle.setProperty('--tv-pill-padding', '0 13px');
        rootStyle.setProperty('--tv-pill-height', '34px');
        rootStyle.setProperty('--tv-pill-font', '13.5px');
        rootStyle.setProperty('--tv-filter-gap', '9px');
        rootStyle.setProperty('--tv-col-quality-width', '370px');
        rootStyle.setProperty('--tv-filter-col-gap', '22px');
        rootStyle.removeProperty('--tv-novelty-1x5-card-w');
        return;
      }

      rootStyle.removeProperty('--mobile-land-scale');
      rootStyle.removeProperty('--mobile-land-w');
      rootStyle.removeProperty('--mobile-land-h');

      if (deviceMode === 'mobile-portrait') {
        rootStyle.setProperty('--tv-pill-padding', '0 12px');
        rootStyle.setProperty('--tv-pill-height', '34px');
        rootStyle.setProperty('--tv-pill-font', '13px');
        rootStyle.setProperty('--tv-filter-gap', '8px');

        const areaH = containerRef.current ? containerRef.current.clientHeight : 0;
        const effectivePortH = areaH > 200 ? areaH : Math.max(360, windowH - 220);
        const portRowGap = 14;
        const maxCardH = Math.max(170, Math.floor((effectivePortH - 68 - portRowGap) / 2));
        const maxPosterH = Math.max(120, maxCardH - 44);
        const maxCardW = Math.max(115, Math.min(200, Math.floor(maxPosterH * (2 / 3)) + 10));
        rootStyle.setProperty('--mobile-port-novelty-card-w', `${maxCardW}px`);
        rootStyle.setProperty('--mobile-port-novelty-row-gap', `${portRowGap}px`);
        rootStyle.removeProperty('--tv-novelty-1x5-card-w');
        return;
      }

      rootStyle.removeProperty('--mobile-port-novelty-card-w');
      rootStyle.removeProperty('--mobile-port-novelty-row-gap');

      // Restore 720p class on TV if returning from mobile orientation/mode
      if (AndroidBridge.is720pScreen()) {
        document.documentElement.classList.add('tv-mode-720p');
        document.body?.classList.add('tv-mode-720p');
      }

      const container = containerRef.current;

      // 1. Calculate Results Area Height & Effective Padding
      const measuredH = container ? container.clientHeight : 0;
      // Toolbar (~98px) + header (~60px) is ~158px
      const effectiveH = measuredH > 100 ? measuredH : Math.max(300, windowH - 158);

      const isCompactTV = windowW <= 1050 || windowH <= 768 || effectiveH <= 500;

      const padTop = isCompactTV ? 8 : (windowW <= 1350 ? 12 : 12);
      const padBottom = isCompactTV ? 8 : (windowW <= 1350 ? 12 : 16);
      const innerH = Math.max(200, effectiveH - padTop - padBottom);
      const safetyBuffer = 4;

      // --- A. Grid View Calculations (2 Rows of Cards = 4 Cards per Page) ---
      const gridRowGap = effectiveH > 700 ? 28 : (isCompactTV ? 14 : 20);
      const availableForCards = innerH - gridRowGap - safetyBuffer;
      const computedCardHeight = Math.max(140, Math.min(Math.floor(availableForCards / 2), 440));

      // Poster 2:3 theatrical aspect ratio
      const cardPaddingV = computedCardHeight < 190 ? 10 : (computedCardHeight < 220 ? 12 : 16);
      const posterH = computedCardHeight - (cardPaddingV * 2);
      const posterW = Math.round(posterH * (130 / 192));

      // --- B. List View Calculations ---
      // Exactly 5 rows to fit on screen with 0px peek of row 6
      const targetRows = 5;
      const listRowGap = isCompactTV
        ? 8
        : (effectiveH <= 450 ? 8 : (effectiveH <= 520 ? 10 : (effectiveH > 700 ? 16 : 14)));
      const totalGaps = (targetRows - 1) * listRowGap;
      // To ensure Row 6 never peeks, 5 rows must fill or slightly exceed the inner height:
      const computedListRowHeight = Math.max(54, Math.min(Math.ceil((innerH - totalGaps) / targetRows), 130));

      // --- C. Filter Toolbar Sizing & Spacing ---
      // Button height: 31px (increased by 10% from 28px).
      // Balanced column widths for pixel-perfect vertical alignment between Row 1 and Row 2.
      let filterGap = '8px';
      let pillPadding = '0 12px';
      let pillHeight = '31px';
      let pillFontSize = '13px';
      let colQualityWidth = '365px';
      let colGap = '24px';

      if (windowW <= 1050 || (windowW <= 1350 && windowH <= 768)) {
        // Compact 720p Android TV / Sony Bravia
        filterGap = '5px';
        pillPadding = '0 9px';
        pillHeight = '27px';
        pillFontSize = '11.5px';
        colQualityWidth = '290px';
        colGap = '14px';
      } else if (windowW <= 1800) {
        // Standard Android TV (user's METZ TV, 1080p Full HD)
        filterGap = '8px';
        pillPadding = '0 12px';
        pillHeight = '31px';
        pillFontSize = '13px';
        colQualityWidth = '365px';
        colGap = '24px';
      } else {
        // 4K UHD
        filterGap = '12px';
        pillPadding = '0 16px';
        pillHeight = '35px';
        pillFontSize = '14.5px';
        colQualityWidth = '430px';
        colGap = '36px';
      }

      const isCompactMode = isCompactTV || document.documentElement.classList.contains('tv-mode-720p');
      const noveltyChromeH = isCompactMode ? 114 : 138;
      const maxNoveltyPosterH = Math.max(130, effectiveH - noveltyChromeH);
      const maxNoveltyCardW = Math.floor(maxNoveltyPosterH * (2 / 3));

      // --- D. Set CSS variables on root document ---
      setVar('--tv-novelty-1x5-card-w', `${maxNoveltyCardW}px`);
      setVar('--tv-card-height', `${computedCardHeight}px`);
      setVar('--tv-card-poster-height', `${posterH}px`);
      setVar('--tv-card-poster-width', `${posterW}px`);
      setVar('--tv-grid-row-gap', `${gridRowGap}px`);
      setVar('--tv-list-row-height', `${computedListRowHeight}px`);
      setVar('--tv-list-row-gap', `${listRowGap}px`);
      setVar('--tv-pill-padding', pillPadding);
      setVar('--tv-pill-height', pillHeight);
      setVar('--tv-pill-font', pillFontSize);
      setVar('--tv-filter-gap', filterGap);
      setVar('--tv-col-quality-width', colQualityWidth);
      setVar('--tv-filter-col-gap', colGap);
    };

    updateLayout();

    let rafId = 0;
    const scheduleUpdate = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        updateLayout();
      });
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        scheduleUpdate();
      });
      resizeObserver.observe(containerRef.current);
    }
    const handleOrientation = () => {
      if (AndroidBridge.getDeviceLayoutMode().startsWith('mobile')) {
        startRotationMask();
      }
      scheduleUpdate();
    };

    window.addEventListener('resize', scheduleUpdate);
    window.addEventListener('orientationchange', handleOrientation);
    window.addEventListener('tv-device-mode-changed', scheduleUpdate);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (rotateTimer) clearTimeout(rotateTimer);
      document.documentElement.classList.remove('is-rotating');
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('orientationchange', handleOrientation);
      window.removeEventListener('tv-device-mode-changed', scheduleUpdate);
    };
  }, [containerRef, layoutKey]);
}
