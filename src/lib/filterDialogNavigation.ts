import type { KeyboardEvent } from 'react';

export function navigateFilterGrid(event: KeyboardEvent<HTMLDivElement>) {
  const grid = event.currentTarget;
  if (event.target === grid) return;
  const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>('button'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const action = event.keyCode === 19 ? 'ArrowUp' : event.keyCode === 20 ? 'ArrowDown'
    : event.keyCode === 21 ? 'ArrowLeft' : event.keyCode === 22 ? 'ArrowRight' : event.key;
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(action)) return;
  event.preventDefault();
  event.stopPropagation();
  const current = buttons[index];
  const rect = current.getBoundingClientRect();
  const candidates = buttons.filter((button) => {
    const r = button.getBoundingClientRect();
    if (action === 'ArrowUp') return r.top < rect.top - 2;
    if (action === 'ArrowDown') return r.top > rect.top + 2;
    if (Math.abs(r.top - rect.top) > 2) return false;
    return action === 'ArrowLeft' ? r.left < rect.left - 2 : r.left > rect.left + 2;
  });
  if (!candidates.length) {
    if (action === 'ArrowUp') grid.parentElement?.querySelector<HTMLButtonElement>('.tv-filter-close-btn')?.focus({ preventScroll: true });
    return;
  }
  const score = (button: HTMLButtonElement) => {
    const r = button.getBoundingClientRect();
    return action === 'ArrowUp' || action === 'ArrowDown'
      ? Math.abs(r.top - rect.top) * 1000 + Math.abs(r.left - rect.left)
      : Math.abs(r.left - rect.left);
  };
  const next = candidates.reduce((a, b) => score(a) <= score(b) ? a : b);
  next.focus({ preventScroll: true });
  const bounds = grid.getBoundingClientRect();
  const target = next.getBoundingClientRect();
  if (target.top < bounds.top) grid.scrollTop -= bounds.top - target.top + 6;
  if (target.bottom > bounds.bottom) grid.scrollTop += target.bottom - bounds.bottom + 6;
}
