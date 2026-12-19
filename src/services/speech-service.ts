export interface SpeechResultCallback {
  onReady?: () => void;
  onResult: (text: string) => void;
  onError: (error: string) => void;
  onEnd?: () => void;
}

export class SpeechService {
  private static recognitionInstance: any = null;

  static isSupported(): boolean {
    if (typeof window === 'undefined') return false;
    // Check if Android Native bridge is present
    if ((window as any).AndroidTVBridge?.startVoiceRecognition) return true;
    // Check Web Speech API (Chrome, Edge, WebView)
    const SpeechClass = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    return Boolean(SpeechClass);
  }

  static startListening(callbacks: SpeechResultCallback): void {
    // 1. Check Native Android Bridge
    if ((window as any).AndroidTVBridge?.startVoiceRecognition) {
      (window as any)._onAndroidVoiceReady = () => {
        callbacks.onReady?.();
      };
      (window as any)._onAndroidVoiceResult = (text: string) => {
        callbacks.onResult(text);
        callbacks.onEnd?.();
      };
      (window as any)._onAndroidVoiceError = (err: string) => {
        callbacks.onError(err);
        callbacks.onEnd?.();
      };
      try {
        (window as any).AndroidTVBridge.startVoiceRecognition();
        return;
      } catch (err: any) {
        callbacks.onError(err.message || 'Ошибка голосового сервиса Android');
        callbacks.onEnd?.();
        return;
      }
    }

    // 2. Web Speech API (Browser / Chrome / Edge / WebView fallback)
    const SpeechClass = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechClass) {
      callbacks.onError('Голосовой ввод не поддерживается в данном окружении.');
      callbacks.onEnd?.();
      return;
    }

    try {
      if (this.recognitionInstance) {
        try {
          this.recognitionInstance.abort();
        } catch {
          // Ignore
        }
      }

      const recognition = new SpeechClass();
      this.recognitionInstance = recognition;
      recognition.lang = 'ru-RU';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.continuous = false;

      recognition.onstart = () => {
        callbacks.onReady?.();
      };

      recognition.onresult = (event: any) => {
        if (event.results && event.results[0] && event.results[0][0]) {
          const transcript = event.results[0][0].transcript;
          if (transcript) {
            callbacks.onResult(transcript.trim());
          }
        }
      };

      recognition.onerror = (event: any) => {
        let msg = 'Ошибка распознавания речи';
        if (event.error === 'not-allowed') {
          msg = 'Доступ к микрофону запрещен. Разрешите микрофон в настройках.';
        } else if (event.error === 'no-speech') {
          msg = 'Речь не обнаружена. Попробуйте еще раз.';
        } else if (event.error === 'network') {
          msg = 'Ошибка сети голосового сервиса.';
        }
        callbacks.onError(msg);
      };

      recognition.onend = () => {
        callbacks.onEnd?.();
      };

      recognition.start();
    } catch (err: any) {
      callbacks.onError(err.message || 'Не удалось запустить микрофон');
      callbacks.onEnd?.();
    }
  }

  static stopListening(): void {
    delete (window as any)._onAndroidVoiceReady;
    delete (window as any)._onAndroidVoiceResult;
    delete (window as any)._onAndroidVoiceError;
    if ((window as any).AndroidTVBridge?.stopVoiceRecognition) {
      try {
        (window as any).AndroidTVBridge.stopVoiceRecognition();
      } catch {
        // Ignore
      }
    }
    if (this.recognitionInstance) {
      try {
        this.recognitionInstance.stop();
      } catch {
        // Ignore
      }
      this.recognitionInstance = null;
    }
  }
}
