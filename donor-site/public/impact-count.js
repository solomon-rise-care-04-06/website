// Animate results already rendered by the server.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
if (!reduceMotion.matches && 'IntersectionObserver' in window) {
  const formatter = new Intl.NumberFormat('en-US');

  function animateNumber(number) {
    const finalText = number.textContent.trim();
    const value = Number(finalText.replaceAll(',', ''));
    if (!Number.isFinite(value) || value <= 0) return;

    // Expose the final number to assistive technology without announcing each
    // frame. A visually hidden copy, not aria-label: aria-label isn't allowed
    // on a <dd> (axe aria-prohibited-attr).
    const spoken = document.createElement('span');
    spoken.className = 'impact-count-sr';
    spoken.textContent = finalText;
    const animated = document.createElement('span');
    animated.setAttribute('aria-hidden', 'true');
    animated.textContent = '0';
    number.replaceChildren(spoken, animated);
    const start = performance.now();
    const duration = 1350;
    function count(now) {
      const progress = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      animated.textContent = formatter.format(Math.round(value * eased));
      if (progress < 1) requestAnimationFrame(count);
    }
    requestAnimationFrame(count);
  }

  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting || entry.intersectionRatio < 0.5) continue;
      observer.unobserve(entry.target);
      animateNumber(entry.target);
    }
  }, { threshold: 0.5 });

  document.querySelectorAll('.pillar-metrics dd').forEach(number => observer.observe(number));
}
