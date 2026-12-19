import { Capacitor } from '@capacitor/core';
import type { TorrentResult } from '../shared/types';
import { fetchHtmlPage } from './http-client';

export type DeviceLayoutMode = 'tv' | 'mobile-landscape' | 'mobile-portrait';

export class AndroidBridge {
  static isAndroidNative(): boolean {
    return Capacitor.isNativePlatform();
  }

  static async copyToClipboard(text: string): Promise<boolean> {
    try {
      if ((window as any).AndroidTVBridge?.copyToClipboard) {
        (window as any).AndroidTVBridge.copyToClipboard(text);
        return true;
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      return true;
    } catch {
      return false;
    }
  }

  static async getClipboardText(): Promise<string> {
    try {
      if ((window as any).AndroidTVBridge?.getClipboard) {
        const text = (window as any).AndroidTVBridge.getClipboard();
        if (text) return text;
      }
      if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text) return text;
      }
    } catch {}
    return '';
  }

  static async openMagnet(magnetUrl: string): Promise<boolean> {
    try {
      if ((window as any).AndroidTVBridge?.openMagnet) {
        (window as any).AndroidTVBridge.openMagnet(magnetUrl);
        return true;
      }
      window.location.href = magnetUrl;
      return true;
    } catch {
      return false;
    }
  }

  static openYouTube(videoId: string): boolean {
    if (!videoId) return false;
    try {
      if ((window as any).AndroidTVBridge?.openYouTube) {
        (window as any).AndroidTVBridge.openYouTube(videoId);
        return true;
      }
      window.open(`https://www.youtube.com/watch?v=${videoId}`, '_blank');
      return true;
    } catch {
      window.location.href = `https://www.youtube.com/watch?v=${videoId}`;
      return false;
    }
  }

  static async playInTorrServer(
    torrserverUrl: string,
    torrent: TorrentResult,
    magnetUrl: string
  ): Promise<{ ok: boolean; streamUrl?: string; error?: string }> {
    try {
      const baseUrl = (torrserverUrl || 'http://localhost:8090').replace(/\/+$/, '');
      const isLocal = baseUrl.includes('localhost') || baseUrl.includes('127.0.0.1');

      // 1. On Android TV: launch TorrServe Matrix native buffering screen directly
      // When TorrServe Matrix app is installed, this launches its native buffer/player handler
      if ((window as any).AndroidTVBridge?.playInTorrServer) {
        const launched = (window as any).AndroidTVBridge.playInTorrServer(
          magnetUrl,
          torrent.title,
          torrent.posterUrl || ''
        );
        if (launched) {
          return { ok: true, streamUrl: '' };
        }
      }

      // 2. If native direct launch did not succeed (or headless TorrServer daemon):
      // ensure local TorrServer is running if configured locally
      if (isLocal) {
        let isOnline = await AndroidBridge.checkTorrServer(baseUrl);
        if (!isOnline && (window as any).AndroidTVBridge?.startTorrServer) {
          const started = (window as any).AndroidTVBridge.startTorrServer();
          if (started) {
            for (let i = 0; i < 4; i++) {
              await new Promise((r) => setTimeout(r, 400));
              isOnline = await AndroidBridge.checkTorrServer(baseUrl);
              if (isOnline) break;
            }
          }
        }
      }

      // 3. Stream directly via TorrServer HTTP stream without adding to DB/history
      // Calling /stream with &play streams purely in memory/RAM buffer without saving to database
      const streamUrl = `${baseUrl}/stream?link=${encodeURIComponent(magnetUrl)}&title=${encodeURIComponent(torrent.title)}&play`;

      // 4. Fallback: if TorrServe app UI is not installed (e.g. headless TorrServer daemon or PC preview)
      if ((window as any).AndroidTVBridge?.playVideo) {
        (window as any).AndroidTVBridge.playVideo(streamUrl, torrent.title);
      } else {
        // On PC preview: open in new tab
        window.open(streamUrl, '_blank');
      }

      return { ok: true, streamUrl };
    } catch (err: any) {
      return { ok: false, error: err.message || 'Не удалось подключиться к TorrServer' };
    }
  }

  static async checkTorrServer(torrserverUrl: string): Promise<boolean> {
    try {
      const baseUrl = (torrserverUrl || 'http://localhost:8090').replace(/\/+$/, '');
      const res = await fetchHtmlPage(`${baseUrl}/echo`, { timeout: 1000, skipWorkerFallback: true });
      return Boolean(res);
    } catch {
      return false;
    }
  }

  static exitApp(): void {
    if ((window as any).AndroidTVBridge?.exitApp) {
      (window as any).AndroidTVBridge.exitApp();
    }
  }

  static getLauncherBannerStyle(): 'standard' | 'custom' {
    try {
      if ((window as any).AndroidTVBridge?.getLauncherBannerStyle) {
        return (window as any).AndroidTVBridge.getLauncherBannerStyle() || 'standard';
      }
    } catch {}
    return 'standard';
  }

  static setLauncherBannerStyle(style: 'standard' | 'custom'): boolean {
    try {
      if ((window as any).AndroidTVBridge?.setLauncherBannerStyle) {
        return Boolean((window as any).AndroidTVBridge.setLauncherBannerStyle(style));
      }
    } catch {}
    return false;
  }

  static getDeviceInfo(): string {
    try {
      if ((window as any).AndroidTVBridge?.getDeviceInfo) {
        return (window as any).AndroidTVBridge.getDeviceInfo();
      }
    } catch {}
    const w = window.screen?.width || window.innerWidth;
    const h = window.screen?.height || window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    return `Экран: ${Math.round(w * dpr)}x${Math.round(h * dpr)}`;
  }

  static getDeviceLayoutMode(): 'tv' | 'mobile-landscape' | 'mobile-portrait' {
    try {
      const savedMode = localStorage.getItem('tv_ui_device_mode');
      if (savedMode === 'tv') return 'tv';
      if (savedMode === 'mobile') {
        return window.innerHeight > window.innerWidth ? 'mobile-portrait' : 'mobile-landscape';
      }
    } catch {}

    // Native Android bridge detection: true TVs ALWAYS stay in 'tv' mode
    try {
      const bridge = (window as any).AndroidTVBridge;
      if (bridge?.isTelevision && bridge.isTelevision()) {
        return 'tv';
      }
      if (bridge?.hasTouchScreen) {
        if (bridge.hasTouchScreen()) {
          return window.innerHeight > window.innerWidth ? 'mobile-portrait' : 'mobile-landscape';
        }
        return 'tv';
      }
    } catch {}

    // Browser / WebView fallback
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (h > w) {
      return 'mobile-portrait';
    }
    const isCoarsePointer =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      (navigator.maxTouchPoints > 0 && 'ontouchstart' in window);

    if (isCoarsePointer && (w <= 1400 || h <= 850)) {
      return 'mobile-landscape';
    }

    return 'tv';
  }

  static isMobileMode(): boolean {
    return this.getDeviceLayoutMode() !== 'tv';
  }

  static applyDeviceLayoutAttributes(): 'tv' | 'mobile-landscape' | 'mobile-portrait' {
    const mode = this.getDeviceLayoutMode();
    try {
      const root = document.documentElement;
      root.setAttribute('data-device', mode);
      const bridge = (window as any).AndroidTVBridge;
      const hasNativeTouch = Boolean(bridge?.hasTouchScreen && bridge.hasTouchScreen());
      const isTvHardware = Boolean(bridge?.isTelevision && bridge.isTelevision());
      const isCoarsePointer =
        typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const preferTouch =
        mode !== 'tv' && !isTvHardware && (hasNativeTouch || isCoarsePointer || !bridge);
      root.setAttribute('data-input', preferTouch ? 'touch' : 'dpad');

      if (mode !== 'tv') {
        root.classList.remove('tv-mode-720p');
        document.body?.classList.remove('tv-mode-720p');
      }
    } catch {}
    return mode;
  }

  static is720pScreen(): boolean {
    if (this.isMobileMode()) {
      return false;
    }
    // 1. Explicit user setting in settings / localStorage takes absolute priority!
    try {
      const saved = localStorage.getItem('tv_ui_scale_mode');
      if (saved === 'compact') return true;
      if (saved === 'standard') return false;
    } catch {}

    // 2. Native Android TV detection (screen mode, tuner, manufacturer)
    try {
      if ((window as any).AndroidTVBridge?.is720pOrCompact) {
        return Boolean((window as any).AndroidTVBridge.is720pOrCompact());
      }
    } catch {}

    // 3. Native display metrics fallback
    try {
      if ((window as any).AndroidTVBridge?.getDisplayHeight) {
        const h = (window as any).AndroidTVBridge.getDisplayHeight();
        const w = (window as any).AndroidTVBridge.getDisplayWidth?.() || 1920;
        if (h <= 768 || w <= 1366) return true;
      }
    } catch {}

    // 4. Web view screen metric fallback
    const dpr = window.devicePixelRatio || 1;
    const physW = Math.round((window.screen?.width || window.innerWidth) * dpr);
    const physH = Math.round((window.screen?.height || window.innerHeight) * dpr);
    if (physH <= 768 || physW <= 1366) {
      return true;
    }
    if (window.innerHeight <= 500 || window.innerWidth <= 1000) {
      return true;
    }
    return false;
  }

  static getAppVersion(): string {
    try {
      if ((window as any).AndroidTVBridge?.getAppVersion) {
        return (window as any).AndroidTVBridge.getAppVersion() || '1.0.8';
      }
    } catch {}
    return '1.0.8';
  }

  static canInstallUnknownApps(): boolean {
    try {
      if ((window as any).AndroidTVBridge?.canInstallUnknownApps) {
        return Boolean((window as any).AndroidTVBridge.canInstallUnknownApps());
      }
    } catch {}
    return true;
  }

  static openInstallUnknownAppsSettings(): void {
    try {
      if ((window as any).AndroidTVBridge?.openInstallUnknownAppsSettings) {
        (window as any).AndroidTVBridge.openInstallUnknownAppsSettings();
      }
    } catch {}
  }

  static downloadAndInstallApk(downloadUrl: string): void {
    if ((window as any).AndroidTVBridge?.downloadAndInstallApk) {
      (window as any).AndroidTVBridge.downloadAndInstallApk(downloadUrl);
    }
  }

  static hasDownloadedApk(): boolean {
    try {
      if ((window as any).AndroidTVBridge?.hasDownloadedApk) {
        return Boolean((window as any).AndroidTVBridge.hasDownloadedApk());
      }
    } catch {}
    return false;
  }

  static installDownloadedApk(): void {
    try {
      if ((window as any).AndroidTVBridge?.installDownloadedApk) {
        (window as any).AndroidTVBridge.installDownloadedApk();
      }
    } catch {}
  }

  static deleteDownloadedApk(): void {
    try {
      if ((window as any).AndroidTVBridge?.deleteDownloadedApk) {
        (window as any).AndroidTVBridge.deleteDownloadedApk();
      }
    } catch {}
  }

  static cancelAppUpdate(): void {
    if ((window as any).AndroidTVBridge?.cancelAppUpdate) {
      (window as any).AndroidTVBridge.cancelAppUpdate();
    }
  }

  static setUpdateListeners(callbacks: {
    onProgress?: (percent: number, currentBytes: number, totalBytes: number) => void;
    onComplete?: () => void;
    onError?: (error: string) => void;
    onCancelled?: () => void;
  }): () => void {
    (window as any)._onAppUpdateProgress = callbacks.onProgress;
    (window as any)._onAppUpdateComplete = callbacks.onComplete;
    (window as any)._onAppUpdateError = callbacks.onError;
    (window as any)._onAppUpdateCancelled = callbacks.onCancelled;

    return () => {
      (window as any)._onAppUpdateProgress = null;
      (window as any)._onAppUpdateComplete = null;
      (window as any)._onAppUpdateError = null;
      (window as any)._onAppUpdateCancelled = null;
    };
  }

  static notifyAppReady(): void {
    try {
      if ((window as any).AndroidTVBridge?.notifyAppReady) {
        (window as any).AndroidTVBridge.notifyAppReady();
      }
    } catch {}
  }

  static setSearchSpinnerActive(active: boolean): void {
    try {
      if ((window as any).AndroidTVBridge?.setSearchSpinnerActive) {
        (window as any).AndroidTVBridge.setSearchSpinnerActive(active);
      }
    } catch {}
  }

  static showSearchActionMode(params: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    viewportWidth: number;
    viewportHeight: number;
    hasText: boolean;
    selectedText: string;
    isAllSelected: boolean;
  }): boolean {
    try {
      if ((window as any).AndroidTVBridge?.showSearchActionMode) {
        return Boolean(
          (window as any).AndroidTVBridge.showSearchActionMode(
            Math.round(params.left),
            Math.round(params.top),
            Math.round(params.right),
            Math.round(params.bottom),
            Math.max(1, Math.round(params.viewportWidth)),
            Math.max(1, Math.round(params.viewportHeight)),
            params.hasText,
            params.selectedText,
            params.isAllSelected
          )
        );
      }
    } catch {}
    return false;
  }

  static hideSearchActionMode(): void {
    try {
      if ((window as any).AndroidTVBridge?.hideSearchActionMode) {
        (window as any).AndroidTVBridge.hideSearchActionMode();
      }
    } catch {}
  }

  static showSoftKeyboard(): void {
    try {
      if ((window as any).AndroidTVBridge?.showSoftKeyboard) {
        (window as any).AndroidTVBridge.showSoftKeyboard();
      }
    } catch {}
  }

  static hideSoftKeyboard(): void {
    try {
      if ((window as any).AndroidTVBridge?.hideSoftKeyboard) {
        (window as any).AndroidTVBridge.hideSoftKeyboard();
      }
    } catch {}
  }

  static openExternalUrl(url: string): boolean {
    if (!url) return false;
    try {
      if ((window as any).AndroidTVBridge?.openExternalUrl) {
        return Boolean((window as any).AndroidTVBridge.openExternalUrl(url));
      }
      window.open(url, '_blank');
      return true;
    } catch {
      return false;
    }
  }

  static clearRuTrackerDirectCookies(): void {
    try {
      if ((window as any).AndroidTVBridge?.clearRuTrackerCookies) {
        (window as any).AndroidTVBridge.clearRuTrackerCookies();
      }
    } catch {}
  }

  static openRuTrackerDirectAuth(): Promise<{
    ok: boolean;
    cookie?: string;
    userAgent?: string;
    username?: string;
    cancelled?: boolean;
    error?: string;
  }> {
    return new Promise((resolve) => {
      if ((window as any).AndroidTVBridge?.openRuTrackerAuthWebView) {
        (window as any)._onRuTrackerAuthResult = (result: any) => {
          (window as any)._onRuTrackerAuthResult = null;
          resolve(result || { ok: false, cancelled: true });
        };
        try {
          (window as any).AndroidTVBridge.openRuTrackerAuthWebView();
        } catch (err: any) {
          (window as any)._onRuTrackerAuthResult = null;
          resolve({ ok: false, error: err?.message || 'Не удалось открыть окно входа' });
        }
      } else {
        resolve({ ok: false, error: 'Прямой вход через WebView доступен только на Android TV' });
      }
    });
  }
}
