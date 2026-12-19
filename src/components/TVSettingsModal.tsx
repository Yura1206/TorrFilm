import React, { useEffect, useRef, useState } from 'react';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { AppSettings, NoveltiesCatalogSource, RuTrackerAuth } from '../shared/types';
import { TVRuTrackerAuthModal } from './TVRuTrackerAuthModal';
import { AndroidBridge } from '../services/android-bridge';
import { TVStorage } from '../services/storage';
import { parseRemoteKey } from '../lib/tv-navigation';
import { useDeviceLayoutMode } from '../lib/useTVResponsiveLayout';
import {
  fetchHtmlPage,
  testCloudflareWorker,
  testBackupGateway,
  testTertiaryGateway,
  DEFAULT_CLOUDFLARE_WORKER_URL,
  DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL,
  DEFAULT_BACKUP_WORKER_URL,
  DEFAULT_TERTIARY_WORKER_URL,
  APP_USER_AGENT
} from '../services/http-client';
import { posterService, resolveNativeImageSrc, toProxiedImageUrl } from '../services/poster-service';
import { noveltiesService } from '../services/novelties-service';
import { UpdateService, type AppUpdateInfo } from '../services/update-service';

interface TVSettingsModalProps {
  isOpen: boolean;
  settings: AppSettings;
  onSave: (settings: AppSettings) => void;
  onClose: () => void;
  onClearHistory: () => void;
  onClearWatchHistory: () => void;
  onToast?: (message: string, duration?: number) => void;
  onHideToast?: (onlyIfMessage?: string) => void;
  onTriggerUpdate?: (info: AppUpdateInfo) => void;
}

const SERVER_INPUT_HINT = 'Для открытия клавиатуры нажмите на пульте кнопку «ОК»';

interface BypassCheckItem {
  id: string;
  label: string;
  status: 'idle' | 'checking' | 'ok' | 'error';
  error?: string;
}

const CATALOG_OPTIONS: Array<{
  value: NoveltiesCatalogSource;
  shortLabel: string;
  label: string;
}> = [
  { value: 'tmdb', shortLabel: 'TMDB', label: 'TMDB (не работает в РФ и РБ)' },
  { value: 'torrentkino', shortLabel: 'TorrentKino', label: 'TorrentKino (работает везде)' },
  { value: 'filmru', shortLabel: 'Film.ru', label: 'Film.ru (работает везде)' }
];

const getBypassCheckItems = (
  isBypass: boolean,
  catalog: NoveltiesCatalogSource = 'torrentkino'
): BypassCheckItem[] => {
  const effectiveCatalog = isBypass && catalog === 'tmdb' ? 'torrentkino' : catalog;
  const catalogItem: BypassCheckItem =
    effectiveCatalog === 'filmru'
      ? { id: 'posters_filmru', label: 'Постеры и каталог: Film.ru', status: 'idle' }
      : effectiveCatalog === 'torrentkino'
        ? { id: 'posters_torrentkino', label: 'Постеры и каталог: TorrentKino', status: 'idle' }
        : { id: 'posters_tmdb', label: 'Постеры: TMDb', status: 'idle' };

  return [
    catalogItem,
    { id: 'gateway_primary', label: 'Основной шлюз: Cloudflare', status: 'idle' },
    { id: 'gateway_secondary', label: 'Запасной шлюз: Cloudflare', status: 'idle' },
    { id: 'gateway_backup', label: 'Резервный шлюз 1: Supabase', status: 'idle' },
    { id: 'gateway_tertiary', label: 'Резервный шлюз 2: Supabase 2', status: 'idle' },
    { id: 'trackers_all', label: 'Поиск раздач: RuTor, NNM, MegaPeer, TorrentKino, RuTracker', status: 'idle' }
  ];
};

export const TVSettingsModal: React.FC<TVSettingsModalProps> = ({
  isOpen,
  settings,
  onSave,
  onClose,
  onClearHistory,
  onClearWatchHistory,
  onToast,
  onHideToast,
  onTriggerUpdate
}) => {
  const [torrUrl, setTorrUrl] = useState(settings.torrserverUrl || 'http://localhost:8090');
  const [providers, setProviders] = useState(settings.providers);
  const [rutrackerAuth, setRutrackerAuth] = useState<RuTrackerAuth>(settings.rutrackerAuth || { authorized: false });
  const [showRtAuthModal, setShowRtAuthModal] = useState(false);
  const [torrStatus, setTorrStatus] = useState<'idle' | 'checking' | 'online' | 'offline'>('idle');
  const [uiScaleMode, setUiScaleMode] = useState<'auto' | 'compact' | 'standard'>(() => {
    const saved = localStorage.getItem('tv_ui_scale_mode') as any;
    if (saved === 'compact' || saved === 'standard') return saved;
    return settings.uiScaleMode || 'auto';
  });
  const [uiDeviceMode, setUiDeviceMode] = useState<'auto' | 'tv' | 'mobile'>(() => {
    const saved = localStorage.getItem('tv_ui_device_mode') as any;
    if (saved === 'tv' || saved === 'mobile') return saved;
    return settings.uiDeviceMode || 'auto';
  });
  const [deviceInfo, setDeviceInfo] = useState<string>('');
  const [bypassBlocking, setBypassBlocking] = useState<boolean>(settings.bypassBlocking !== false);
  const [ruCatalogSource, setRuCatalogSource] = useState<'torrentkino' | 'filmru'>(() => {
    return settings.ruCatalogSource || TVStorage.getRuCatalogSource();
  });
  const [noveltiesCatalog, setNoveltiesCatalog] = useState<NoveltiesCatalogSource>(() => {
    return TVStorage.getNoveltiesCatalogSource(settings);
  });
  const [catalogDropdownOpen, setCatalogDropdownOpen] = useState<boolean>(false);
  const [showNovelties, setShowNovelties] = useState<boolean>(settings.showNovelties !== false);
  const [noveltiesLayout, setNoveltiesLayout] = useState<'1x5' | '2x9'>(
    settings.noveltiesLayout === '2x9' ? '2x9' : '1x5'
  );
  const [bannerStyle, setBannerStyle] = useState<'standard' | 'custom'>(() => {
    if (AndroidBridge.isAndroidNative()) {
      return AndroidBridge.getLauncherBannerStyle();
    }
    return settings.launcherBannerStyle || 'standard';
  });
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [autoCheckUpdates, setAutoCheckUpdates] = useState<boolean>(
    settings.autoCheckUpdates !== false
  );
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [updateStatusText, setUpdateStatusText] = useState<string | null>(null);
  const appVersion = AndroidBridge.getAppVersion();
  const is720p = AndroidBridge.is720pScreen();
  const deviceMode = useDeviceLayoutMode();
  const isMobileDevice = deviceMode !== 'tv';
  const torrInputRef = useRef<HTMLInputElement>(null);
  const [isTorrUrlEditing, setIsTorrUrlEditing] = useState(false);
  const isTorrUrlEditingRef = useRef(false);
  const activatingTorrEditRef = useRef(false);
  const activatingTorrTimerRef = useRef<number | null>(null);
  const isTvDeferredTorrInput = deviceMode === 'tv' && !isTorrUrlEditing;

  const activateTorrUrlEditing = () => {
    const el = torrInputRef.current;
    if (!el) return;
    onHideToast?.(SERVER_INPUT_HINT);
    activatingTorrEditRef.current = true;
    if (activatingTorrTimerRef.current !== null) {
      window.clearTimeout(activatingTorrTimerRef.current);
    }
    activatingTorrTimerRef.current = window.setTimeout(() => {
      activatingTorrEditRef.current = false;
      activatingTorrTimerRef.current = null;
    }, 350);

    isTorrUrlEditingRef.current = true;
    el.readOnly = false;
    el.inputMode = 'url';
    setIsTorrUrlEditing(true);
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
    const len = el.value.length;
    try {
      el.setSelectionRange(len, len);
    } catch {}
    requestAnimationFrame(() => {
      if (!isTorrUrlEditingRef.current) return;
      el.readOnly = false;
      el.inputMode = 'url';
      if (document.activeElement !== el) {
        el.focus({ preventScroll: true });
      }
      AndroidBridge.showSoftKeyboard();
    });
  };

  const [isCheckingAll, setIsCheckingAll] = useState(false);
  const [bypassChecks, setBypassChecks] = useState<BypassCheckItem[]>(() =>
    getBypassCheckItems(
      settings.bypassBlocking !== false,
      TVStorage.getNoveltiesCatalogSource(settings)
    )
  );

  const wasOpenRef = useRef(false);
  const firstSettingBtnRef = useRef<HTMLButtonElement>(null);
  const checkBypassBtnRef = useRef<HTMLButtonElement>(null);
  const catalogSlotRef = useRef<HTMLDivElement>(null);
  const catalogTriggerRef = useRef<HTMLButtonElement>(null);
  const catalogMenuRef = useRef<HTMLDivElement>(null);

  // Dedicated Remote Back button & dropdown key/click trap
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const action = parseRemoteKey(e);
      if (action === 'BACK' || e.key === 'Escape' || e.keyCode === 27 || e.keyCode === 4) {
        if (showRtAuthModal) return;
        e.preventDefault();
        e.stopPropagation();
        if (catalogDropdownOpen) {
          setCatalogDropdownOpen(false);
          setTimeout(() => {
            catalogTriggerRef.current?.focus({ preventScroll: true });
          }, 0);
          return;
        }
        onClose();
        return;
      }

      if (catalogDropdownOpen && catalogMenuRef.current) {
        const isUp = action === 'UP' || e.key === 'ArrowUp' || e.keyCode === 38;
        const isDown = action === 'DOWN' || e.key === 'ArrowDown' || e.keyCode === 40;
        const isLeft = action === 'LEFT' || e.key === 'ArrowLeft' || e.keyCode === 37;
        const isRight = action === 'RIGHT' || e.key === 'ArrowRight' || e.keyCode === 39;

        if (isUp || isDown || isLeft || isRight) {
          e.preventDefault();
          e.stopPropagation();
          const options = Array.from(
            catalogMenuRef.current.querySelectorAll<HTMLButtonElement>('.tv-catalog-option:not(:disabled)')
          );
          if (options.length === 0) return;
          const idx = options.indexOf(document.activeElement as HTMLButtonElement);
          if (isDown) {
            const next = idx === -1 ? options[0] : options[(idx + 1) % options.length];
            next.focus({ preventScroll: true });
          } else if (isUp) {
            const prev = idx === -1 ? options[options.length - 1] : options[(idx - 1 + options.length) % options.length];
            prev.focus({ preventScroll: true });
          }
        }
      }
    };

    const handlePointerDownOutside = (e: MouseEvent) => {
      if (catalogDropdownOpen && catalogSlotRef.current && !catalogSlotRef.current.contains(e.target as Node)) {
        setCatalogDropdownOpen(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('mousedown', handlePointerDownOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('mousedown', handlePointerDownOutside);
    };
  }, [isOpen, onClose, catalogDropdownOpen, showRtAuthModal]);

  useEffect(() => {
    if (!isOpen || (!catalogDropdownOpen && !showRtAuthModal)) {
      delete (window as any)._onSettingsDropdownBack;
      return;
    }
    (window as any)._onSettingsDropdownBack = () => {
      if (showRtAuthModal) {
        setShowRtAuthModal(false);
        setTimeout(() => {
          document.getElementById('tv-rutracker-action-btn')?.focus({ preventScroll: true });
        }, 0);
        return true;
      }
      setCatalogDropdownOpen(false);
      setTimeout(() => {
        catalogTriggerRef.current?.focus({ preventScroll: true });
      }, 0);
      return true;
    };
    return () => {
      delete (window as any)._onSettingsDropdownBack;
    };
  }, [isOpen, catalogDropdownOpen, showRtAuthModal]);

  useEffect(() => {
    if (!catalogDropdownOpen || !catalogMenuRef.current) return;
    const menu = catalogMenuRef.current;
    const activeOpt =
      menu.querySelector<HTMLButtonElement>('.tv-catalog-option.active:not(:disabled)') ||
      menu.querySelector<HTMLButtonElement>('.tv-catalog-option:not(:disabled)');
    activeOpt?.focus({ preventScroll: true });
    menu.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }, [catalogDropdownOpen]);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      onHideToast?.(SERVER_INPUT_HINT);
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    isTorrUrlEditingRef.current = false;
    setIsTorrUrlEditing(false);
    setTorrUrl(settings.torrserverUrl || 'http://localhost:8090');
      setProviders(settings.providers);
      const latestAuth = settings.rutrackerAuth?.authorized ? settings.rutrackerAuth : TVStorage.getRuTrackerAuth();
      setRutrackerAuth(latestAuth || { authorized: false });
      setShowRtAuthModal(false);
      const savedScale = (localStorage.getItem('tv_ui_scale_mode') as any) || settings.uiScaleMode || 'auto';
      setUiScaleMode(savedScale);
      setDeviceInfo(AndroidBridge.getDeviceInfo());
      const isBypass = settings.bypassBlocking !== false;
      const currentRuSource = settings.ruCatalogSource || TVStorage.getRuCatalogSource();
      const currentCatalog = TVStorage.getNoveltiesCatalogSource(settings);
      setBypassBlocking(isBypass);
      setRuCatalogSource(currentRuSource);
      setNoveltiesCatalog(currentCatalog);
      setCatalogDropdownOpen(false);
      setShowNovelties(settings.showNovelties !== false);
      setNoveltiesLayout(settings.noveltiesLayout === '2x9' ? '2x9' : '1x5');
      setBannerStyle(
        AndroidBridge.isAndroidNative()
          ? AndroidBridge.getLauncherBannerStyle()
          : (settings.launcherBannerStyle || 'standard')
      );
      setStatusMsg(null);
      setAutoCheckUpdates(settings.autoCheckUpdates !== false);
      setIsCheckingUpdate(false);
      setUpdateStatusText(null);
      setIsCheckingAll(false);
      setBypassChecks(getBypassCheckItems(isBypass, currentCatalog));
      // Autofocus first settings button - NEVER autofocus an <input> on TV as that triggers soft keyboard!
      if (!isMobileDevice || document.documentElement.getAttribute('data-input') !== 'touch') {
        setTimeout(() => {
          firstSettingBtnRef.current?.focus();
        }, 50);
      }
  }, [isOpen, settings]);

  if (!isOpen) return null;

  const toggleProvider = (id: string) => {
    const updated = providers.map((p) => {
      if (p.id === id) {
        if (id === 'rutracker' && !rutrackerAuth?.authorized) {
          return p; // Disabled when unauthorized
        }
        return { ...p, enabled: !p.enabled };
      }
      return p;
    });
    setProviders(updated);
  };

  const handleTestTorrServer = async () => {
    setTorrStatus('checking');
    const ok = await AndroidBridge.checkTorrServer(torrUrl);
    setTorrStatus(ok ? 'online' : 'offline');
  };

  const handleCheckAllBypassMethods = async () => {
    if (isCheckingAll) return;
    setIsCheckingAll(true);

    const updateItemStatus = (id: string, status: 'idle' | 'checking' | 'ok' | 'error', error?: string) => {
      setBypassChecks((prev) =>
        prev.map((item) => (item.id === id ? { ...item, status, error } : item))
      );
    };

    const firstErrors: string[] = [];

    // Helper to run one test
    const runTest = async (
      id: string,
      label: string,
      testFn: () => Promise<void>
    ) => {
      updateItemStatus(id, 'checking');
      try {
        await testFn();
        updateItemStatus(id, 'ok');
      } catch (err: any) {
        const msg = err?.message || String(err) || 'Ошибка сети';
        updateItemStatus(id, 'error', msg);
        firstErrors.push(`${label}: ${msg}`);
      }
    };

    const effectiveCatalog = bypassBlocking && noveltiesCatalog === 'tmdb' ? ruCatalogSource : noveltiesCatalog;

    if (effectiveCatalog === 'filmru') {
      await runTest('posters_filmru', 'Постеры и каталог: Film.ru', async () => {
        const testUrl = 'https://www.film.ru/sites/default/files/styles/thumb_260x400/public/movies/posters/1613230-1436375.jpg';
        await fetchHtmlPage(testUrl, { skipWorkerFallback: true, timeout: 5000 });
      });
    } else if (effectiveCatalog === 'torrentkino') {
      await runTest('posters_torrentkino', 'Постеры и каталог: TorrentKino', async () => {
        const url = 'https://torrentkino.org/images/posters/kopy-novobrantsy-2010.webp';
        await fetchHtmlPage(url, { skipWorkerFallback: true, timeout: 5000 });
      });
    } else {
      await runTest('posters_tmdb', 'Постеры: TMDb', async () => {
        const tmdbOriginalUrl = 'https://image.tmdb.org/t/p/w342/tPIbd7JZVxSWNjcJQYEvPu3qo5z.jpg';
        await fetchHtmlPage(tmdbOriginalUrl, { skipWorkerFallback: true, timeout: 5000 });
      });
    }

    // 3. Gateway 1: Cloudflare Custom Domain (Primary)
    await runTest('gateway_primary', 'Основной шлюз: Cloudflare', async () => {
      const workerUrl = settings.cloudflareWorkerUrl?.trim() || DEFAULT_CLOUDFLARE_WORKER_URL;
      const isOnline = await testCloudflareWorker(workerUrl);
      if (!isOnline) {
        throw new Error('Основной шлюз Cloudflare не отвечает');
      }
    });

    // 3.5. Gateway 2: Cloudflare Workers.dev (Secondary CF)
    await runTest('gateway_secondary', 'Запасной шлюз: Cloudflare', async () => {
      const isOnline = await testCloudflareWorker(DEFAULT_SECONDARY_CLOUDFLARE_WORKER_URL);
      if (!isOnline) {
        throw new Error('Запасной шлюз Cloudflare не отвечает');
      }
    });

    // 4. Gateway 2: Supabase #1 (Backup)
    await runTest('gateway_backup', 'Резервный шлюз 1: Supabase', async () => {
      const isOnline = await testBackupGateway((settings as any).backupWorkerUrl);
      if (!isOnline) {
        throw new Error('Резервный шлюз 1 Supabase не отвечает');
      }
    });

    // 5. Gateway 3: Supabase #2 (Tertiary)
    await runTest('gateway_tertiary', 'Резервный шлюз 2: Supabase 2', async () => {
      const isOnline = await testTertiaryGateway();
      if (!isOnline) {
        throw new Error('Резервный шлюз 2 Supabase не отвечает');
      }
    });

    // 6. Trackers query via bypass pipeline (RuTor, NNMClub, MegaPeer, TorrentKino, RuTracker)
    await runTest('trackers_all', 'Поиск раздач: RuTor, NNM, MegaPeer, TorrentKino, RuTracker', async () => {
      // 1. Check trackers HTML search
      const res = await fetchHtmlPage('https://rutor.info/search/0/0/300/0/2026');
      if (!res.includes('torrent') && !res.includes('table')) {
        throw new Error('Трекеры не вернули результаты');
      }

      // 2. Check TorrentKino API search
      try {
        const kinoRes = await fetchHtmlPage('https://torrentkino.org/api/search?q=test', {
          headers: { 'Accept': 'application/json' }
        });
        if (!kinoRes.includes('results')) {
          throw new Error('TorrentKino не вернул результаты');
        }
      } catch (err: any) {
        throw new Error(`TorrentKino: ${err.message || 'ошибка ответа'}`);
      }

      // 3. Check RuTracker reachability
      try {
        const rtRes = await fetchHtmlPage('https://rutracker.org/forum/index.php', {
          encoding: 'win1251',
          timeout: 5000
        });
        if (!/rutracker|форум/i.test(rtRes)) {
          throw new Error('RuTracker не вернул ожидаемую страницу');
        }
      } catch (err: any) {
        throw new Error(`RuTracker: ${err.message || 'ошибка ответа'}`);
      }
    });

    setIsCheckingAll(false);

    // If any test failed, trigger 2-second toast notification
    if (firstErrors.length > 0) {
      const errorSummary = `Не сработало (${firstErrors.length}): ${firstErrors[0]}`;
      onToast?.(errorSummary, 2000);
    } else {
      onToast?.('Все методы обхода блокировок работают отлично', 2000);
    }

    setTimeout(() => {
      checkBypassBtnRef.current?.focus();
    }, 50);
  };

  const handleBypassBlockingChange = (enabled: boolean) => {
    setBypassBlocking(enabled);
    const nextCatalog: NoveltiesCatalogSource = enabled ? ruCatalogSource : 'tmdb';
    setNoveltiesCatalog(nextCatalog);
    setBypassChecks(getBypassCheckItems(enabled, nextCatalog));
  };

  const handleRuTrackerLogin = () => {
    setShowRtAuthModal(true);
  };

  const handleRuTrackerLogout = () => {
    const cleared: RuTrackerAuth = { authorized: false };
    const updatedProviders = providers.map((p) => (p.id === 'rutracker' ? { ...p, authorized: false, enabled: false } : p));
    setRutrackerAuth(cleared);
    setProviders(updatedProviders);
    AndroidBridge.clearRuTrackerDirectCookies();
    TVStorage.clearRuTrackerAuth();
    onSave({ ...TVStorage.getSettings(), rutrackerAuth: cleared, providers: updatedProviders });
    onToast?.('Вы вышли из аккаунта RuTracker', 2000);
    setTimeout(() => {
      document.getElementById('tv-rutracker-action-btn')?.focus({ preventScroll: true });
    }, 0);
  };

  const handleNoveltiesCatalogSelect = (catalog: NoveltiesCatalogSource) => {
    if (bypassBlocking && catalog === 'tmdb') return;
    setNoveltiesCatalog(catalog);
    if (catalog === 'torrentkino' || catalog === 'filmru') {
      setRuCatalogSource(catalog);
    }
    setBypassChecks(getBypassCheckItems(bypassBlocking, catalog));
    setCatalogDropdownOpen(false);
    setTimeout(() => {
      catalogTriggerRef.current?.focus({ preventScroll: true });
    }, 0);
  };

  const handleBannerStyleChange = (style: 'standard' | 'custom') => {
    setBannerStyle(style);
  };

  const handleUiDeviceModeChange = (mode: 'auto' | 'tv' | 'mobile') => {
    setUiDeviceMode(mode);
    if (mode === 'auto') {
      localStorage.removeItem('tv_ui_device_mode');
    } else {
      localStorage.setItem('tv_ui_device_mode', mode);
    }
    AndroidBridge.applyDeviceLayoutAttributes();
    window.dispatchEvent(new Event('tv-device-mode-changed'));
  };

  const handleUiScaleModeChange = (mode: 'auto' | 'compact' | 'standard') => {
    setUiScaleMode(mode);
    if (mode === 'auto') {
      localStorage.removeItem('tv_ui_scale_mode');
    } else {
      localStorage.setItem('tv_ui_scale_mode', mode);
    }
    const is720p = AndroidBridge.is720pScreen();
    if (is720p) {
      document.body.classList.add('tv-mode-720p');
      document.documentElement.classList.add('tv-mode-720p');
    } else {
      document.body.classList.remove('tv-mode-720p');
      document.documentElement.classList.remove('tv-mode-720p');
    }
  };

  const handleCheckUpdate = async () => {
    if (isCheckingUpdate) return;
    setIsCheckingUpdate(true);
    setUpdateStatusText('Проверка обновлений на GitHub...');
    try {
      const info = await UpdateService.checkForUpdates(false);
      if (info.hasUpdate) {
        setUpdateStatusText(`Найдена новая версия: v${info.latestVersion}`);
        // Keep settings modal open underneath update modal
        onTriggerUpdate?.(info);
      } else {
        setUpdateStatusText(`У вас установлена актуальная версия (v${appVersion})`);
        onToast?.(`У вас актуальная версия TorrFilm (v${appVersion})`, 2500);
      }
    } catch {
      setUpdateStatusText('Ошибка при проверке обновлений');
      onToast?.('Не удалось проверить наличие обновлений', 2500);
    } finally {
      setIsCheckingUpdate(false);
    }
  };

  const focusAndReveal = (id: string) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.focus({ preventScroll: true });
    const box = el.closest('.tv-settings-box') as HTMLElement | null;
    if (box) {
      const boxRect = box.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const margin = 28;
      if (elRect.top < boxRect.top + margin) {
        box.scrollTop -= (boxRect.top + margin - elRect.top);
      } else if (elRect.bottom > boxRect.bottom - margin) {
        box.scrollTop += (elRect.bottom - (boxRect.bottom - margin));
      }
    } else {
      el.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  };

  const handleSaveAndClose = () => {
    const currentNative = AndroidBridge.getLauncherBannerStyle();
    const styleChanged = bannerStyle !== currentNative;

    const effectiveCatalog: NoveltiesCatalogSource =
      bypassBlocking && noveltiesCatalog === 'tmdb' ? ruCatalogSource : noveltiesCatalog;

    const isRtAuth = Boolean(rutrackerAuth?.authorized && rutrackerAuth?.cookie);
    const syncedProviders = providers.map((p) =>
      p.id === 'rutracker' ? { ...p, requiresAuth: true, authorized: isRtAuth } : p
    );

    const updatedSettings: AppSettings = {
      ...settings,
      torrserverUrl: torrUrl.trim() || 'http://localhost:8090',
      providers: syncedProviders,
      rutrackerAuth,
      theme: 'dark',
      bypassBlocking,
      ruCatalogSource,
      noveltiesCatalog: effectiveCatalog,
      showNovelties,
      noveltiesLayout,
      launcherBannerStyle: bannerStyle,
      uiScaleMode,
      uiDeviceMode,
      autoCheckUpdates,
      updateChannel: 'stable'
    };
    TVStorage.saveSettings(updatedSettings);
    onSave(updatedSettings);
    onClose();

    if (styleChanged && AndroidBridge.isAndroidNative()) {
      setTimeout(() => {
        const ok = AndroidBridge.setLauncherBannerStyle(bannerStyle);
        if (ok) {
          onToast?.(
            bannerStyle === 'custom'
              ? 'Включен адаптивный вид оформления'
              : 'Включен стандартный вид оформления',
            2000
          );
        }
      }, 250);
    }
  };

  return (
    <div className="tv-modal-overlay" onClick={onClose}>
      <div className="tv-settings-box" onClick={(e) => e.stopPropagation()}>
        {/* Device Interface Mode Section */}
        <div className="tv-settings-section tv-settings-section-device-mode">
          <h3>Режим интерфейса (ТВ / Смартфон)</h3>
          <p className="tv-settings-desc">
            «Авто» — включает интерфейс ТВ на телевизорах и адаптивный режим на телефонах и планшетах.
          </p>
          <div className="tv-filter-pills tv-settings-theme-pills">
            <button
              id="tv-device-mode-auto-btn"
              ref={firstSettingBtnRef}
              type="button"
              className={`tv-pill ${uiDeviceMode === 'auto' ? 'active' : ''}`}
              onClick={() => handleUiDeviceModeChange('auto')}
              tabIndex={0}
            >
              Авто
            </button>
            <button
              type="button"
              className={`tv-pill ${uiDeviceMode === 'tv' ? 'active' : ''}`}
              onClick={() => handleUiDeviceModeChange('tv')}
              tabIndex={0}
            >
              ТВ
            </button>
            <button
              type="button"
              className={`tv-pill ${uiDeviceMode === 'mobile' ? 'active' : ''}`}
              onClick={() => handleUiDeviceModeChange('mobile')}
              tabIndex={0}
            >
              Смартфон/Планшет
            </button>
          </div>
        </div>

        {/* UI Scale Mode Section (TV only) */}
        {!isMobileDevice && (
        <div className="tv-settings-section">
          <h3>Масштаб интерфейса (ТВ / Приставка)</h3>
          <p className="tv-settings-desc">
            «Компактный» — оптимизирован для 720p и встроенного Android TV.
            <br />
            «Стандартный» — оригинальный масштаб для ТВ-приставок (1080p/4K).
          </p>
          <div className="tv-filter-pills tv-settings-theme-pills">
            <button
              type="button"
              className={`tv-pill ${uiScaleMode === 'compact' ? 'active' : ''}`}
              onClick={() => handleUiScaleModeChange('compact')}
              tabIndex={0}
            >
              Компактный
            </button>
            <button
              type="button"
              className={`tv-pill ${uiScaleMode === 'standard' ? 'active' : ''}`}
              onClick={() => handleUiScaleModeChange('standard')}
              tabIndex={0}
            >
              Стандартный
            </button>
            <button
              type="button"
              className={`tv-pill ${uiScaleMode === 'auto' ? 'active' : ''}`}
              onClick={() => handleUiScaleModeChange('auto')}
              tabIndex={0}
            >
              Авто
            </button>
          </div>
        </div>
        )}

        {/* Launcher Banner Style Section (TV only) */}
        {!isMobileDevice && (
        <div className="tv-settings-section">
          <h3>Вид приложения на домашнем экране ТВ</h3>
          <p className="tv-settings-desc">
            «Стандартный» — баннер со вшитыми логотипом и текстом для официального Google TV.
            <br />
            «Адаптивный» — отдельные фон и иконка для кастомных лаунчеров.
          </p>
          <div className="tv-filter-pills tv-settings-theme-pills">
            <button
              id="tv-banner-style-standard-btn"
              className={`tv-pill ${bannerStyle === 'standard' ? 'active' : ''}`}
              onClick={() => handleBannerStyleChange('standard')}
              tabIndex={0}
            >
              Стандартный
            </button>
            <button
              className={`tv-pill ${bannerStyle === 'custom' ? 'active' : ''}`}
              onClick={() => handleBannerStyleChange('custom')}
              tabIndex={0}
            >
              Адаптивный
            </button>
          </div>
        </div>
        )}

        {/* Novelties Section */}
        <div className="tv-settings-section">
          <h3>Раздел с новинками</h3>
          <p className="tv-settings-desc">
            Отображает подборку новинок фильмов и сериалов при запуске приложения. При отключении скрывает постеры и снижает нагрузку на ТВ и интернет.
          </p>
          <div className="tv-novelties-controls-grid">
            <button
              id="tv-novelties-enabled-btn"
              type="button"
              className={`tv-pill ${showNovelties ? 'active' : ''}`}
              onClick={() => setShowNovelties(true)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.keyCode === 38) {
                  e.preventDefault();
                  e.stopPropagation();
                  focusAndReveal(isMobileDevice ? 'tv-device-mode-auto-btn' : 'tv-banner-style-standard-btn');
                } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (showNovelties) {
                    const layoutBtn = document.getElementById('tv-novelties-layout-1x5');
                    focusAndReveal(layoutBtn ? 'tv-novelties-layout-1x5' : 'tv-novelties-catalog-trigger');
                  } else {
                    focusAndReveal('tv-torrserver-test-btn');
                  }
                }
              }}
              tabIndex={0}
            >
              Включен
            </button>
            <button
              id="tv-novelties-disabled-btn"
              type="button"
              className={`tv-pill ${!showNovelties ? 'active' : ''}`}
              onClick={() => {
                setShowNovelties(false);
                setCatalogDropdownOpen(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp' || e.keyCode === 38) {
                  e.preventDefault();
                  e.stopPropagation();
                  focusAndReveal(isMobileDevice ? 'tv-device-mode-auto-btn' : 'tv-banner-style-standard-btn');
                } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
                  e.preventDefault();
                  e.stopPropagation();
                  if (showNovelties) {
                    focusAndReveal('tv-novelties-catalog-trigger');
                  } else {
                    focusAndReveal('tv-torrserver-test-btn');
                  }
                } else if ((e.key === 'ArrowRight' || e.keyCode === 39) && showNovelties) {
                  e.preventDefault();
                  e.stopPropagation();
                  const layoutBtn = document.getElementById('tv-novelties-layout-1x5');
                  (layoutBtn || catalogTriggerRef.current)?.focus({ preventScroll: true });
                }
              }}
              tabIndex={0}
            >
              Отключен
            </button>

            {showNovelties && (
              <>
                {!isMobileDevice && (
                <div className="tv-novelties-layout-slot">
                  <div className="tv-novelties-layout-subpills">
                    <button
                      id="tv-novelties-layout-1x5"
                      type="button"
                      className={`tv-pill tv-novelties-layout-pill ${noveltiesLayout === '1x5' ? 'active' : ''}`}
                      onClick={() => setNoveltiesLayout('1x5')}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowUp' || e.keyCode === 38) {
                          e.preventDefault();
                          e.stopPropagation();
                          focusAndReveal('tv-novelties-enabled-btn');
                        }
                      }}
                      tabIndex={0}
                    >
                      1x5
                    </button>
                    <button
                      id="tv-novelties-layout-2x9"
                      type="button"
                      className={`tv-pill tv-novelties-layout-pill ${noveltiesLayout === '2x9' ? 'active' : ''}`}
                      onClick={() => setNoveltiesLayout('2x9')}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowUp' || e.keyCode === 38) {
                          e.preventDefault();
                          e.stopPropagation();
                          focusAndReveal('tv-novelties-enabled-btn');
                        } else if (e.key === 'ArrowRight' || e.keyCode === 39) {
                          e.preventDefault();
                          e.stopPropagation();
                          catalogTriggerRef.current?.focus({ preventScroll: true });
                        }
                      }}
                      tabIndex={0}
                    >
                      2x9
                    </button>
                  </div>
                </div>
                )}

                <div ref={catalogSlotRef} className="tv-novelties-catalog-slot">
                  <button
                    ref={catalogTriggerRef}
                    id="tv-novelties-catalog-trigger"
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={catalogDropdownOpen}
                    className={`tv-pill tv-catalog-select-btn ${catalogDropdownOpen ? 'open' : ''}`}
                    onClick={() => setCatalogDropdownOpen((prev) => !prev)}
                    onKeyDown={(e) => {
                      if (catalogDropdownOpen) return;
                      if (e.key === 'ArrowUp' || e.keyCode === 38) {
                        e.preventDefault();
                        e.stopPropagation();
                        focusAndReveal('tv-novelties-disabled-btn');
                      } else if ((e.key === 'ArrowLeft' || e.keyCode === 37) && showNovelties) {
                        e.preventDefault();
                        e.stopPropagation();
                        const layout2x9 = document.getElementById('tv-novelties-layout-2x9');
                        (layout2x9 || document.getElementById('tv-novelties-disabled-btn'))?.focus({ preventScroll: true });
                      } else if (e.key === 'ArrowDown' || e.keyCode === 40) {
                        e.preventDefault();
                        e.stopPropagation();
                        focusAndReveal('tv-torrserver-test-btn');
                      }
                    }}
                    tabIndex={0}
                  >
                    <span className="tv-catalog-select-text">
                      {CATALOG_OPTIONS.find((opt) => opt.value === (bypassBlocking && noveltiesCatalog === 'tmdb' ? ruCatalogSource : noveltiesCatalog))?.shortLabel || 'TorrentKino'}
                    </span>
                    <span className="tv-catalog-select-arrow">{catalogDropdownOpen ? '▲' : '▾'}</span>
                  </button>

                  {catalogDropdownOpen && (
                    <div ref={catalogMenuRef} className="tv-catalog-dropdown-menu" role="listbox">
                      {CATALOG_OPTIONS.map((option) => {
                        const effective = bypassBlocking && noveltiesCatalog === 'tmdb' ? ruCatalogSource : noveltiesCatalog;
                        const isSelected = effective === option.value;
                        const isDisabled = bypassBlocking && option.value === 'tmdb';
                        return (
                          <button
                            key={option.value}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            aria-disabled={isDisabled}
                            disabled={isDisabled}
                            className={`tv-catalog-option ${isSelected ? 'active' : ''} ${isDisabled ? 'is-disabled' : ''}`}
                            onClick={() => handleNoveltiesCatalogSelect(option.value)}
                            tabIndex={isDisabled ? -1 : 0}
                          >
                            <span className="tv-catalog-option-check">{isSelected ? '✓' : ''}</span>
                            <span className="tv-catalog-option-label">{option.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* 2. TorrServer Section */}
        <div className="tv-settings-section">
          <h3>Сервер потокового вещания (TorrServer)</h3>
          <p className="tv-settings-desc">
            Используется для мгновенного просмотра видео в плеере без загрузки.
          </p>
          <div className="tv-input-row">
            <input
              ref={torrInputRef}
              type="text"
              readOnly={isTvDeferredTorrInput}
              inputMode={isTvDeferredTorrInput ? 'none' : 'url'}
              className="tv-settings-input"
              value={torrUrl}
              onChange={(e) => setTorrUrl(e.target.value)}
              onFocus={(e) => {
                if (deviceMode === 'tv' && !isTorrUrlEditingRef.current) {
                  e.currentTarget.readOnly = true;
                  e.currentTarget.inputMode = 'none';
                  AndroidBridge.hideSoftKeyboard();
                  onToast?.(SERVER_INPUT_HINT, 3000);
                }
              }}
              onClick={() => {
                if (deviceMode === 'tv' && !isTorrUrlEditingRef.current) {
                  activateTorrUrlEditing();
                }
              }}
              onKeyDown={(e) => {
                if (deviceMode === 'tv' && !isTorrUrlEditingRef.current) {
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
                    activateTorrUrlEditing();
                    return;
                  }
                  if (e.key === 'ArrowRight' || e.key === 'Right' || e.keyCode === 39 || e.keyCode === 22) {
                    e.preventDefault();
                    e.stopPropagation();
                    document.getElementById('tv-torrserver-test-btn')?.focus({ preventScroll: true });
                    return;
                  }
                } else if (
                  deviceMode === 'tv' &&
                  isTorrUrlEditingRef.current &&
                  (e.key === 'Enter' || e.keyCode === 13 || e.keyCode === 66)
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  isTorrUrlEditingRef.current = false;
                  setIsTorrUrlEditing(false);
                  e.currentTarget.readOnly = true;
                  e.currentTarget.inputMode = 'none';
                  AndroidBridge.hideSoftKeyboard();
                }
              }}
              onBlur={(e) => {
                if (activatingTorrEditRef.current) return;
                onHideToast?.(SERVER_INPUT_HINT);
                isTorrUrlEditingRef.current = false;
                setIsTorrUrlEditing(false);
                if (deviceMode === 'tv') {
                  e.currentTarget.readOnly = true;
                  e.currentTarget.inputMode = 'none';
                }
                AndroidBridge.hideSoftKeyboard();
              }}
              placeholder="http://localhost:8090"
              tabIndex={0}
            />
            <button
              id="tv-torrserver-test-btn"
              type="button"
              className="tv-btn tv-btn-secondary"
              onClick={handleTestTorrServer}
              tabIndex={0}
            >
              Проверить связь
            </button>
          </div>
          <div style={{ marginTop: '14px' }}>
            {torrStatus === 'checking' && <span className="tv-status-badge">Проверка связи...</span>}
            {torrStatus === 'online' && <span className="tv-status-badge online">✓ Сервер доступен</span>}
            {torrStatus === 'offline' && <span className="tv-status-badge offline">✗ Сервер не отвечает (проверьте IP или запущен ли TorrServer)</span>}
            {statusMsg && <div className="tv-status-badge online" style={{ marginTop: '8px' }}>{statusMsg}</div>}
          </div>
        </div>

        {/* 3. Active Trackers Section */}
        <div className="tv-settings-section">
          <h3>Активные трекеры в поиске</h3>
          <p className="tv-settings-desc">
            Открытые трекеры и RuTracker (для поиска на RuTracker требуется авторизация).
          </p>
          <div className="tv-providers-grid">
            {providers.map((p) => {
              const isRuTracker = p.id === 'rutracker';
              const isRtAuthorized = Boolean(rutrackerAuth?.authorized);
              const isUnauthorizedRt = isRuTracker && !isRtAuthorized;

              let checkSymbol = '—';
              if (isUnauthorizedRt) {
                checkSymbol = '✗';
              } else if (p.enabled) {
                checkSymbol = '✓';
              }

              return (
                <React.Fragment key={p.id}>
                  <button
                    type="button"
                    className={`tv-provider-toggle ${p.enabled ? 'active' : ''} ${isUnauthorizedRt ? 'unauthorized' : ''}`}
                    onClick={() => toggleProvider(p.id)}
                    tabIndex={isUnauthorizedRt ? -1 : 0}
                    disabled={isUnauthorizedRt}
                    title={isUnauthorizedRt ? 'Требуется авторизация в RuTracker' : undefined}
                  >
                    <span className={`tv-toggle-check ${isUnauthorizedRt ? 'unauthorized' : ''}`}>{checkSymbol}</span>
                    <span className="tv-toggle-name">{p.name}</span>
                  </button>
                  {isRuTracker && (
                    <div className="tv-rt-auth-capsule">
                      <div className="tv-rt-auth-label" aria-hidden="true">
                        <span
                          className={`tv-rt-auth-dot ${rutrackerAuth?.authorized ? 'ok' : 'pending'}`}
                        />
                        <span className="tv-rt-auth-label-text">Авторизация</span>
                      </div>
                      <button
                        id="tv-rutracker-action-btn"
                        type="button"
                        className={`tv-rt-auth-action ${rutrackerAuth?.authorized ? 'ok' : 'login'}`}
                        onClick={rutrackerAuth?.authorized ? handleRuTrackerLogout : handleRuTrackerLogin}
                        tabIndex={0}
                      >
                        {rutrackerAuth?.authorized ? 'Выйти' : 'Войти'}
                      </button>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </div>
        </div>

        {/* 4. Anti-Blocking Section */}
        <div className="tv-settings-section tv-settings-section-antiblock">
          <h3>Обход блокировок в РФ</h3>
          <div className="tv-filter-pills tv-settings-theme-pills">
            <button
              className={`tv-pill ${bypassBlocking ? 'active' : ''}`}
              onClick={() => handleBypassBlockingChange(true)}
              tabIndex={0}
            >
              Включен
            </button>
            <button
              className={`tv-pill ${!bypassBlocking ? 'active' : ''}`}
              onClick={() => handleBypassBlockingChange(false)}
              tabIndex={0}
            >
              Отключен
            </button>
          </div>

          {/* Expanded check list when bypassBlocking is enabled */}
          {bypassBlocking && (
            <div style={{ marginTop: '16px', background: 'rgba(255, 255, 255, 0.03)', padding: '16px 20px', borderRadius: '12px', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
                {bypassChecks.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: '15px',
                      color: item.status === 'error' ? '#ff6b6b' : item.status === 'ok' ? '#51cf66' : '#c5d1de'
                    }}
                  >
                    <span>{item.label}</span>
                    <span style={{ fontSize: '17px', fontWeight: 'bold' }}>
                      {item.status === 'idle' && <span style={{ color: 'rgba(255, 255, 255, 0.3)' }}>⚪</span>}
                      {item.status === 'checking' && <span style={{ color: '#ffd43b' }}>⏳</span>}
                      {item.status === 'ok' && <span style={{ color: '#51cf66' }}>✓</span>}
                      {item.status === 'error' && <span style={{ color: '#ff6b6b' }}>✗</span>}
                    </span>
                  </div>
                ))}
              </div>

              <button
                ref={checkBypassBtnRef}
                type="button"
                className="tv-btn tv-btn-secondary tv-check-bypass-btn"
                onClick={handleCheckAllBypassMethods}
                tabIndex={0}
                style={{
                  height: '46px',
                  padding: '0 24px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: isCheckingAll ? 0.7 : 1
                }}
              >
                {isCheckingAll ? 'Проверка вариантов обхода...' : 'Проверить варианты обхода'}
              </button>
            </div>
          )}
        </div>

        {/* 5. App Updates Section */}
        <div className="tv-settings-section tv-settings-section-antiblock">
          <h3 style={{ marginBottom: is720p ? '14px' : '18px' }}>Обновление приложения</h3>

          <div className="tv-settings-update-row" style={{
            display: 'flex',
            flexDirection: 'row',
            alignItems: 'center',
            flexWrap: 'nowrap'
          }}>
            <div className="tv-filter-pills tv-settings-theme-pills">
              <button
                type="button"
                className={`tv-pill ${autoCheckUpdates ? 'active' : ''}`}
                onClick={() => setAutoCheckUpdates(true)}
                tabIndex={0}
              >
                При запуске
              </button>
              <button
                type="button"
                className={`tv-pill ${!autoCheckUpdates ? 'active' : ''}`}
                onClick={() => setAutoCheckUpdates(false)}
                tabIndex={0}
              >
                Вручную
              </button>
            </div>

            {/* Physical spacer between "Вручную" and "Проверить обновление" */}
            <div style={{ width: is720p ? '16px' : '24px', height: '10px', flexShrink: 0 }} />

            <button
              id="tv-check-update-btn"
              type="button"
              className="tv-btn tv-btn-primary"
              onClick={handleCheckUpdate}
              tabIndex={0}
              style={{
                height: is720p ? '40px' : '48px',
                padding: is720p ? '0 18px' : '0 24px',
                fontSize: is720p ? '13px' : '15px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                whiteSpace: 'nowrap',
                borderRadius: is720p ? '10px' : '12px',
                opacity: isCheckingUpdate ? 0.7 : 1,
                flexShrink: 0
              }}
            >
              {isCheckingUpdate ? '⏳ Проверка...' : '🔄 Проверить обновление'}
            </button>
          </div>
        </div>

        {/* 6. Search & Watch History */}
        <div className="tv-settings-section">
          <h3>История</h3>
          <p className="tv-settings-desc">
            Очищает сохранённый список предыдущих поисковых запросов или историю просмотров.
          </p>
          <div className="tv-settings-buttons-row">
            <button
              type="button"
              className="tv-btn tv-btn-warning tv-settings-history-btn"
              onClick={() => onClearHistory()}
              tabIndex={0}
              style={{
                width: '360px',
                minWidth: '360px',
                height: '52px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                whiteSpace: 'nowrap',
                boxSizing: 'border-box'
              }}
            >
              Очистить историю поиска
            </button>
            <div className="tv-settings-col-gap" aria-hidden="true" />
            <button
              type="button"
              className="tv-btn tv-btn-danger tv-settings-history-btn"
              onClick={() => onClearWatchHistory()}
              tabIndex={0}
              style={{
                width: '360px',
                minWidth: '360px',
                height: '52px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                whiteSpace: 'nowrap',
                boxSizing: 'border-box'
              }}
            >
              Очистить историю просмотров
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="tv-settings-footer">
          <div className="tv-settings-footer-main">
            <button className="tv-btn tv-btn-primary" onClick={handleSaveAndClose} tabIndex={0}>
              Сохранить и закрыть
            </button>
            <div className="tv-settings-btn-gap" aria-hidden="true" />
            <button className="tv-btn tv-btn-secondary" onClick={onClose} tabIndex={0}>
              Отмена
            </button>
          </div>
          <div className="tv-settings-col-gap" aria-hidden="true" />
          <div className="tv-settings-github-row">
            <button
              type="button"
              className="tv-btn tv-btn-github"
              onClick={() => AndroidBridge.openExternalUrl('https://github.com/Yura1206/TorrFilm')}
              tabIndex={0}
            >
              TorrFilm на GitHub
            </button>
          </div>
        </div>
      </div>

      {showRtAuthModal && (
        <TVRuTrackerAuthModal
          onSuccess={(authData) => {
            const updatedProviders = providers.map((p) =>
              p.id === 'rutracker' ? { ...p, enabled: true, authorized: true } : p
            );
            setRutrackerAuth(authData);
            setProviders(updatedProviders);
            TVStorage.setRuTrackerAuth(authData);
            onSave({ ...TVStorage.getSettings(), rutrackerAuth: authData, providers: updatedProviders });
            setShowRtAuthModal(false);
            onToast?.('Вход в RuTracker выполнен ✓', 2200);
            setTimeout(() => {
              document.getElementById('tv-rutracker-action-btn')?.focus({ preventScroll: true });
            }, 40);
          }}
          onClose={() => {
            setShowRtAuthModal(false);
            setTimeout(() => {
              document.getElementById('tv-rutracker-action-btn')?.focus({ preventScroll: true });
            }, 40);
          }}
        />
      )}
    </div>
  );
};
