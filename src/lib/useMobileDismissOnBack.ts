import { useEffect, useRef } from 'react';

const dismissHandlers: Array<() => void> = [];
let nextEntry = 0;

export function dismissMobilePopupOnBack(): boolean {
  const dismiss = dismissHandlers[dismissHandlers.length - 1];
  if (!dismiss) return false;
  dismiss();
  return true;
}

// Keep a history entry while a mobile popup is open so browser gestures also work.
export function useMobileDismissOnBack(open: boolean, onDismiss: () => void) {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const entry = ++nextEntry;
    const dismiss = () => dismissRef.current();
    dismissHandlers.push(dismiss);
    window.history.pushState({ ...window.history.state, torrfilmPopup: entry }, '');

    const onPopState = () => {
      if (window.history.state?.torrfilmPopup !== entry) dismiss();
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      const index = dismissHandlers.indexOf(dismiss);
      if (index !== -1) dismissHandlers.splice(index, 1);
      if (window.history.state?.torrfilmPopup === entry) window.history.back();
    };
  }, [open]);
}
