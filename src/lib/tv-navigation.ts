/**
 * TV Spatial Navigation and Remote Control Key Handler
 */

export type KeyAction = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'ENTER' | 'BACK' | 'OTHER';

export function parseRemoteKey(event: KeyboardEvent): KeyAction {
  switch (event.key) {
    case 'ArrowUp':
    case 'Up':
      return 'UP';
    case 'ArrowDown':
    case 'Down':
      return 'DOWN';
    case 'ArrowLeft':
    case 'Left':
      return 'LEFT';
    case 'ArrowRight':
    case 'Right':
      return 'RIGHT';
    case 'Enter':
    case 'Select':
    case 'Ok':
      return 'ENTER';
    case 'Escape':
    case 'Backspace':
    case 'BrowserBack':
    case 'GoBack':
      return 'BACK';
    default:
      if (event.keyCode === 38) return 'UP';
      if (event.keyCode === 40) return 'DOWN';
      if (event.keyCode === 37) return 'LEFT';
      if (event.keyCode === 39) return 'RIGHT';
      if (event.keyCode === 13) return 'ENTER';
      if (event.keyCode === 27 || event.keyCode === 8 || event.keyCode === 4) return 'BACK';
      return 'OTHER';
  }
}

export function focusElement(element: HTMLElement | null): void {
  if (!element) return;
  element.focus();
  element.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
}

export function getFocusableElements(container: HTMLElement = document.body): HTMLElement[] {
  const selector = 'button:not([disabled]), input:not([disabled]), [tabindex="0"]:not([disabled])';
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).filter((el) => {
    return el.offsetParent !== null && window.getComputedStyle(el).display !== 'none';
  });
}
