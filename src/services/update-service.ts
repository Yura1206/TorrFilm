import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { AndroidBridge } from './android-bridge';
import { fetchViaGatewayCascade } from './http-client';

export interface AppUpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  changelog: string;
  downloadUrl: string;
  apkSizeLabel: string;
  isPrerelease: boolean;
  publishedAt: string;
}

const GITHUB_REPO_RELEASES_API = 'https://api.github.com/repos/Yura1206/TorrFilm/releases';

export function isNewerVersion(remoteTag: string, currentTag: string): boolean {
  const clean = (v: string) => v.trim().replace(/^v/i, '');
  const r = clean(remoteTag);
  const c = clean(currentTag);
  if (r === c) return false;

  const [rCore, rPre] = r.split('-');
  const [cCore, cPre] = c.split('-');

  const rParts = rCore.split('.').map((n) => parseInt(n, 10) || 0);
  const cParts = cCore.split('.').map((n) => parseInt(n, 10) || 0);

  const maxLen = Math.max(rParts.length, cParts.length);
  for (let i = 0; i < maxLen; i++) {
    const rPart = rParts[i] || 0;
    const cPart = cParts[i] || 0;
    if (rPart > cPart) return true;
    if (rPart < cPart) return false;
  }

  // If cores are identical (e.g. 1.0.6 vs 1.0.6-beta)
  if (cPre && !rPre) return true;
  if (rPre && cPre && rPre !== cPre) return true;

  return false;
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '5 МБ';
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} МБ`;
}

export function formatChangelog(body?: string): string {
  if (!body) return 'Общие улучшения производительности и стабильности работы.';
  // Strip release headers, redundant links or tags, normalize markdown bullet points
  return body
    .replace(/^#+\s+/gm, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_]{1,3}/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

export class UpdateService {
  /**
   * Checks GitHub Releases for a newer version of TorrFilm.
   * @param includePrereleases If true, checks pre-releases (beta channel).
   */
  static async checkForUpdates(includePrereleases = false): Promise<AppUpdateInfo> {
    const currentVersion = AndroidBridge.getAppVersion() || '1.0.5';

    let rawJson: string | null = null;

    // 1. Try direct fetch to GitHub API (without proxy)
    try {
      if (Capacitor.isNativePlatform()) {
        const res = await CapacitorHttp.request({
          url: GITHUB_REPO_RELEASES_API,
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github.v3+json',
            'User-Agent': 'TorrFilm-Android-TV'
          },
          connectTimeout: 4000,
          readTimeout: 4000
        });
        if (res.status === 200 && res.data) {
          rawJson = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
        }
      } else {
        const res = await fetch(GITHUB_REPO_RELEASES_API, {
          headers: {
            Accept: 'application/vnd.github.v3+json',
            'User-Agent': 'TorrFilm-Android-TV'
          },
          signal: AbortSignal.timeout(4000)
        });
        if (res.ok) {
          rawJson = await res.text();
        }
      }
    } catch {
      rawJson = null;
    }

    // 2. Fallback via Edge Gateway cascade (Cloudflare -> Supabase 1 -> Supabase 2) if direct access fails
    if (!rawJson) {
      try {
        rawJson = await fetchViaGatewayCascade(GITHUB_REPO_RELEASES_API, { timeout: 8000 });
      } catch (e) {
        rawJson = null;
      }
    }

    if (!rawJson) {
      return {
        hasUpdate: false,
        currentVersion,
        latestVersion: currentVersion,
        releaseName: '',
        changelog: '',
        downloadUrl: '',
        apkSizeLabel: '',
        isPrerelease: false,
        publishedAt: ''
      };
    }

    try {
      const releases = JSON.parse(rawJson);
      if (!Array.isArray(releases) || releases.length === 0) {
        return {
          hasUpdate: false,
          currentVersion,
          latestVersion: currentVersion,
          releaseName: '',
          changelog: '',
          downloadUrl: '',
          apkSizeLabel: '',
          isPrerelease: false,
          publishedAt: ''
        };
      }

      // Filter based on channel: if includePrereleases is false, skip draft & prerelease
      const candidates = releases.filter((rel: any) => {
        if (!rel || rel.draft) return false;
        if (!includePrereleases && rel.prerelease) return false;
        return true;
      });

      if (candidates.length === 0) {
        return {
          hasUpdate: false,
          currentVersion,
          latestVersion: currentVersion,
          releaseName: '',
          changelog: '',
          downloadUrl: '',
          apkSizeLabel: '',
          isPrerelease: false,
          publishedAt: ''
        };
      }

      // Latest eligible release
      const latestRel = candidates[0];
      const remoteTag = latestRel.tag_name || '';
      const hasUpdate = isNewerVersion(remoteTag, currentVersion);

      // Find APK download URL from release assets
      let apkAsset = (latestRel.assets || []).find((a: any) =>
        a.name?.toLowerCase().endsWith('.apk') || a.browser_download_url?.toLowerCase().endsWith('.apk')
      );

      let downloadUrl = apkAsset?.browser_download_url || '';
      if (!downloadUrl && remoteTag) {
        downloadUrl = `https://github.com/Yura1206/TorrFilm/releases/download/${remoteTag}/TorrFilm.apk`;
      }

      return {
        hasUpdate,
        currentVersion,
        latestVersion: remoteTag.replace(/^v/i, ''),
        releaseName: latestRel.name || `TorrFilm ${remoteTag}`,
        changelog: formatChangelog(latestRel.body),
        downloadUrl,
        apkSizeLabel: formatBytes(apkAsset?.size),
        isPrerelease: Boolean(latestRel.prerelease),
        publishedAt: latestRel.published_at || latestRel.created_at || ''
      };
    } catch {
      return {
        hasUpdate: false,
        currentVersion,
        latestVersion: currentVersion,
        releaseName: '',
        changelog: '',
        downloadUrl: '',
        apkSizeLabel: '',
        isPrerelease: false,
        publishedAt: ''
      };
    }
  }
}
