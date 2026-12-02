const gallery = document.querySelector('.wash-photo-collection');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
if (gallery && !reducedMotion.matches) {
  const photos = [...gallery.querySelectorAll('img')];
  if (photos.length > 1) {
    function show(index) {
      photos.forEach((photo, i) => {
        photo.classList.toggle('is-current', i === index);
        photo.setAttribute('aria-hidden', String(i !== index));
      });
    }
    show(0);
    gallery.classList.add('is-slideshow');
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      // One short sequence leaves the last photo visible without ongoing motion.
      photos.slice(1).forEach((_, i) => setTimeout(() => show(i + 1), (i + 1) * 950));
    }, { threshold: 0.3 });
    observer.observe(gallery);
  }
}
