// Animate existing dated results on page load; the animation does not fetch data.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
if (!reduceMotion.matches) {
  const formatter = new Intl.NumberFormat('en-US');
  document.querySelectorAll('.pillar-results .impact-metrics dd').forEach(number => {
    const finalText = number.textContent.trim();
    const value = Number(finalText.replaceAll(',', ''));
    if (!Number.isFinite(value) || value <= 0) return;

    // Expose the final number to assistive technology without announcing each frame.
    number.setAttribute('aria-label', finalText);
    const animated = document.createElement('span');
    animated.setAttribute('aria-hidden', 'true');
    animated.textContent = '0';
    number.replaceChildren(animated);
    const start = performance.now();
    const duration = 1350;
    function count(now) {
      const progress = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - progress, 3);
      animated.textContent = formatter.format(Math.round(value * eased));
      if (progress < 1) requestAnimationFrame(count);
    }
    requestAnimationFrame(count);
  });
}
