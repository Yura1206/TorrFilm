import React, { useEffect, useRef, useState } from 'react';
import { callGatewayRuTrackerAuth } from '../services/http-client';
import { parseRemoteKey } from '../lib/tv-navigation';
import type { RuTrackerAuth } from '../shared/types';

interface TVRuTrackerAuthModalProps {
  onSuccess: (auth: RuTrackerAuth) => void;
  onClose: () => void;
}

const RUTRACKER_SAVED_CREDS_KEY = 'torrent_navigator_tv_rutracker_creds';

interface SavedRuTrackerCreds {
  username: string;
  password: string;
  remember: boolean;
}

function loadSavedCreds(): SavedRuTrackerCreds {
  try {
    const raw = localStorage.getItem(RUTRACKER_SAVED_CREDS_KEY);
    if (!raw) return { username: '', password: '', remember: true };
    const parsed = JSON.parse(raw);
    return {
      username: typeof parsed?.username === 'string' ? parsed.username : '',
      password: typeof parsed?.password === 'string' ? parsed.password : '',
      remember: parsed?.remember !== false
    };
  } catch {
    return { username: '', password: '', remember: true };
  }
}

export const TVRuTrackerAuthModal: React.FC<TVRuTrackerAuthModalProps> = ({ onSuccess, onClose }) => {
  const initialCreds = loadSavedCreds();
  const [username, setUsername] = useState(initialCreds.username);
  const [password, setPassword] = useState(initialCreds.password);
  const [rememberCreds, setRememberCreds] = useState<boolean>(initialCreds.remember);
  const [showPassword, setShowPassword] = useState(false);
  const [capCode, setCapCode] = useState('');
  const [capSid, setCapSid] = useState<string | undefined>();
  const [capFieldName, setCapFieldName] = useState<string | undefined>();
  const [captchaImage, setCaptchaImage] = useState<string | undefined>();
  const [sessionCookies, setSessionCookies] = useState<string | undefined>();
  const [sessionUa, setSessionUa] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [error, setError] = useState('');

  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const capInputRef = useRef<HTMLInputElement>(null);
  const loginBtnRef = useRef<HTMLButtonElement>(null);

  const loadInitialSession = async () => {
    setInitializing(true);
    setError('');
    try {
      const res = await callGatewayRuTrackerAuth({ step: 'init' });
      if (res.cookies) setSessionCookies(res.cookies);
      if (res.userAgent) setSessionUa(res.userAgent);
      if (res.status === 'captcha_required') {
        setCapSid(res.capSid);
        setCapFieldName(res.capFieldName);
        setCaptchaImage(res.captchaImageBase64);
      } else if (res.status === 'error') {
        setError(res.message || 'Не удалось подключиться к шлюзу авторизации');
      }
    } catch {
      setError('Ошибка соединения со шлюзом авторизации');
    } finally {
      setInitializing(false);
    }
  };

  useEffect(() => {
    loadInitialSession();
    setTimeout(() => {
      usernameRef.current?.focus();
    }, 60);

    const onKeyDown = (e: KeyboardEvent) => {
      const action = parseRemoteKey(e);
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (action === 'BACK' || e.key === 'Escape' || e.key === 'GoBack' || e.key === 'Backspace') {
        if (e.key === 'Backspace' && (tag === 'input' || tag === 'textarea')) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const handleSubmit = async () => {
    if (loading || initializing) return;
    if (!username.trim() || !password) {
      setError('Введите логин и пароль от RuTracker');
      return;
    }
    if (captchaImage && !capCode.trim()) {
      setError('Введите код с картинки');
      capInputRef.current?.focus();
      return;
    }

    setLoading(true);
    setError('');
    try {
      const res = await callGatewayRuTrackerAuth({
        step: 'login',
        username: username.trim(),
        password,
        capSid,
        capCode: capCode.trim(),
        capFieldName,
        cookies: sessionCookies,
        userAgent: sessionUa
      });

      if (res.cookies) setSessionCookies(res.cookies);
      if (res.userAgent) setSessionUa(res.userAgent);

      if (res.status === 'ok' && res.cookies) {
        try {
          if (rememberCreds) {
            localStorage.setItem(
              RUTRACKER_SAVED_CREDS_KEY,
              JSON.stringify({
                username: username.trim(),
                password,
                remember: true
              })
            );
          } else {
            localStorage.removeItem(RUTRACKER_SAVED_CREDS_KEY);
          }
        } catch {}
        onSuccess({
          authorized: true,
          cookie: res.cookies,
          userAgent: res.userAgent,
          authMode: 'GATEWAY',
          username: res.username || username.trim(),
          updatedAt: new Date().toISOString()
        });
        return;
      }

      if (res.status === 'captcha_required') {
        setCapSid(res.capSid);
        setCapFieldName(res.capFieldName);
        setCaptchaImage(res.captchaImageBase64);
        setCapCode('');
        setError(res.errorMessage || 'Подтвердите ввод, указав код с картинки');
        setTimeout(() => capInputRef.current?.focus(), 60);
        return;
      }

      setError(res.message || 'Неверный логин или пароль');
    } catch {
      setError('Ошибка связи со шлюзом при входе');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="tv-modal-overlay"
      style={{ zIndex: 1200 }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="tv-settings-box"
        style={{ maxWidth: '680px', width: '94%', padding: '32px 40px' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '24px' }}>
          <div style={{ marginRight: '16px' }}>
            <h2 style={{ margin: 0, fontSize: '24px', color: '#fff' }}>Вход в RuTracker</h2>
            <p className="tv-settings-desc" style={{ margin: '8px 0 0 0', fontSize: '15px' }}>
              Авторизация нужна для поиска раздач на RuTracker
            </p>
          </div>
          <button
            type="button"
            className="tv-btn tv-btn-secondary"
            style={{ padding: '10px 16px', borderRadius: '10px', flexShrink: 0, fontSize: '16px' }}
            onClick={onClose}
            tabIndex={0}
            aria-label="Закрыть"
          >
            ✕
          </button>
        </div>

        <div>
          <div style={{ marginBottom: '22px' }}>
            <label style={{ display: 'block', fontSize: '16px', fontWeight: 600, color: '#cbd5e1', marginBottom: '8px' }}>
              Логин (никнейм на RuTracker)
            </label>
            <input
              ref={usernameRef}
              type="text"
              enterKeyHint="next"
              className="tv-settings-input"
              style={{ maxWidth: '100%', width: '100%', marginRight: 0, boxSizing: 'border-box', fontSize: '19px', padding: '16px 20px' }}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Введите логин..."
              autoComplete="username"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.keyCode === 13 || (e.key === 'Tab' && !e.shiftKey)) {
                  e.preventDefault();
                  e.stopPropagation();
                  passwordRef.current?.focus();
                }
              }}
            />
          </div>

          <div style={{ marginBottom: '22px' }}>
            <label style={{ display: 'block', fontSize: '16px', fontWeight: 600, color: '#cbd5e1', marginBottom: '8px' }}>
              Пароль
            </label>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <input
                ref={passwordRef}
                type={showPassword ? 'text' : 'password'}
                enterKeyHint="next"
                className="tv-settings-input"
                style={{ maxWidth: '100%', flex: '1 1 auto', width: '100%', marginRight: '12px', boxSizing: 'border-box', fontSize: '19px', padding: '16px 20px' }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Введите пароль..."
                autoComplete="current-password"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.keyCode === 13 || (e.key === 'Tab' && !e.shiftKey)) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (captchaImage) {
                      capInputRef.current?.focus();
                    } else {
                      loginBtnRef.current?.focus();
                    }
                  }
                }}
              />
              <button
                type="button"
                className="tv-btn tv-btn-secondary"
                style={{
                  flex: '0 0 auto',
                  width: '58px',
                  height: '58px',
                  padding: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '12px',
                  fontSize: '22px',
                  border: '2px solid var(--border-color)'
                }}
                onClick={() => setShowPassword((prev) => !prev)}
                tabIndex={0}
                aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                title={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
              >
                {showPassword ? '🙈' : '👁'}
              </button>
            </div>
          </div>

          <div style={{ marginBottom: '22px' }}>
            <button
              type="button"
              role="checkbox"
              aria-checked={rememberCreds}
              className="tv-btn tv-btn-secondary"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '10px 16px',
                borderRadius: '10px',
                fontSize: '16px',
                fontWeight: 600,
                background: 'rgba(255, 255, 255, 0.05)',
                border: '2px solid rgba(255, 255, 255, 0.14)',
                color: '#e2e8f0'
              }}
              onClick={() => setRememberCreds((prev) => !prev)}
              tabIndex={0}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '22px',
                  height: '22px',
                  borderRadius: '6px',
                  marginRight: '12px',
                  fontSize: '14px',
                  fontWeight: 800,
                  background: rememberCreds ? '#2563eb' : 'rgba(15, 23, 42, 0.7)',
                  border: rememberCreds ? '2px solid #60a5fa' : '2px solid #64748b',
                  color: '#fff',
                  flexShrink: 0
                }}
              >
                {rememberCreds ? '✓' : ''}
              </span>
              <span>Сохранить логин и пароль</span>
            </button>
          </div>

          {captchaImage && (
            <div style={{ background: 'rgba(255,255,255,0.04)', padding: '14px', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)', marginBottom: '22px' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                <img
                  src={captchaImage}
                  alt="Капча RuTracker"
                  style={{ height: '58px', borderRadius: '6px', background: '#fff', objectFit: 'contain', marginRight: '12px' }}
                />
                <button
                  type="button"
                  className="tv-btn tv-btn-secondary"
                  style={{ padding: '12px 18px', fontSize: '15px' }}
                  onClick={loadInitialSession}
                  disabled={initializing || loading}
                  tabIndex={0}
                >
                  Обновить капчу
                </button>
              </div>
              <input
                ref={capInputRef}
                type="text"
                enterKeyHint="next"
                className="tv-settings-input"
                style={{ maxWidth: '100%', width: '100%', marginRight: 0, boxSizing: 'border-box', fontSize: '19px', padding: '16px 20px' }}
                value={capCode}
                onChange={(e) => setCapCode(e.target.value)}
                placeholder="Код с картинки..."
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.keyCode === 13 || (e.key === 'Tab' && !e.shiftKey)) {
                    e.preventDefault();
                    e.stopPropagation();
                    loginBtnRef.current?.focus();
                  }
                }}
              />
            </div>
          )}

          {error && (
            <div style={{ color: '#ff6b6b', fontSize: '15px', background: 'rgba(255,107,107,0.1)', padding: '12px 14px', borderRadius: '10px', marginBottom: '22px' }}>
              {error}
            </div>
          )}

          <div style={{ display: 'flex', marginTop: '8px', justifyContent: 'flex-end', alignItems: 'center' }}>
            <button
              ref={loginBtnRef}
              type="button"
              className="tv-btn tv-btn-primary"
              style={{ marginRight: '18px', padding: '14px 28px', fontSize: '17px' }}
              onClick={handleSubmit}
              disabled={loading || initializing}
              tabIndex={0}
            >
              {initializing ? 'Подготовка...' : loading ? 'Вход...' : 'Войти'}
            </button>
            <button
              type="button"
              className="tv-btn tv-btn-secondary"
              style={{ padding: '14px 26px', fontSize: '17px' }}
              onClick={onClose}
              tabIndex={0}
            >
              Отмена
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
