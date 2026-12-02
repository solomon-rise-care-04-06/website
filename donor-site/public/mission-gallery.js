const track = document.querySelector('.mission-gallery-track');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
if (track && !reducedMotion.matches) {
  const photos = [...track.querySelectorAll('img')];
  if (photos.length > 1) {
    let index = 0;
    function show(i) {
      photos.forEach((photo, position) => {
        photo.classList.toggle('is-current', position === i);
        photo.setAttribute('aria-hidden', String(position !== i));
      });
    }
    show(0);
    track.classList.add('is-auto-gallery');
    // Show each image long enough to take in, then leave the final image visible.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      const timer = setInterval(() => {
        index += 1;
        show(index);
        if (index === photos.length - 1) clearInterval(timer);
      }, 6000);
      reducedMotion.addEventListener('change', event => {
        if (event.matches) { clearInterval(timer); track.classList.remove('is-auto-gallery'); photos.forEach(photo => photo.removeAttribute('aria-hidden')); }
      }, { once: true });
    }, { threshold: 0.15 });
    observer.observe(track);
  }
}
