const reducedMotion = window.matchMedia(
  '(prefers-reduced-motion: reduce)',
).matches;

if (!reducedMotion && 'IntersectionObserver' in window) {
  const revealObserver = new IntersectionObserver(
    (entries, observer) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      }
    },
    { threshold: 0.12, rootMargin: '0px 0px -32px 0px' },
  );

  for (const element of document.querySelectorAll('[data-reveal]')) {
    element.classList.add('will-reveal');
    revealObserver.observe(element);
  }
}
