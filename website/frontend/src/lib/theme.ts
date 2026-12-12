export function reveal(event: MouseEvent, apply: () => void) {
  const root = document.documentElement;
  if (root.dataset.motion === 'reduced' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    apply();
    return;
  }
  if (!document.startViewTransition) {
    root.classList.add('theme-fade');
    apply();
    setTimeout(() => root.classList.remove('theme-fade'), 360);
    return;
  }
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const x = event.detail ? event.clientX : rect.left + rect.width / 2;
  const y = event.detail ? event.clientY : rect.top + rect.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  const transition = document.startViewTransition(apply);
  transition.ready.then(() => {
    root.animate({
      clipPath: [0, radius].map(r => `circle(${r}px at ${x}px ${y}px)`),
    }, { duration: 480, easing: 'cubic-bezier(.2,.75,.2,1)', pseudoElement: '::view-transition-new(root)' });
  }).catch(() => { /* a second selection can skip the first transition */ });
}
