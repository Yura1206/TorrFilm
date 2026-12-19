if (typeof globalThis === 'undefined') {
  (window as any).globalThis = window;
}
if (typeof global === 'undefined') {
  (window as any).global = window;
}

import { Buffer } from 'buffer';
(window as any).Buffer = Buffer;

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AndroidBridge } from './services/android-bridge';
import './styles.css';
import './styles-mobile.css';

// Apply device mode & 720p layout class synchronously before first paint to prevent initial jumps
try {
  const deviceMode = AndroidBridge.applyDeviceLayoutAttributes();
  if (deviceMode === 'tv' && AndroidBridge.is720pScreen()) {
    document.documentElement.classList.add('tv-mode-720p');
    if (document.body) {
      document.body.classList.add('tv-mode-720p');
    }
  }
} catch {}

// Enable lightweight graphics mode ONLY on legacy WebViews (e.g. Android 9 AOSP TV boxes without CSS aspect-ratio)
try {
  const supportsAspectRatio =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('aspect-ratio', '2 / 3');
  if (!supportsAspectRatio && document.body) {
    document.body.classList.add('tv-legacy-perf');
  }
} catch {}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: any) {
    console.error('RootErrorBoundary caught error:', error);
    requestAnimationFrame(() => requestAnimationFrame(() => AndroidBridge.notifyAppReady()));
  }

  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 32, color: '#e2e8f0', textAlign: 'center' }}>
          <h2 style={{ marginBottom: 16 }}>Произошла ошибка интерфейса</h2>
          <button
            type="button"
            autoFocus
            className="tv-btn tv-btn-primary"
            onClick={() => this.setState({ hasError: false })}
          >
            Вернуться на главную
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>
  </React.StrictMode>
);
