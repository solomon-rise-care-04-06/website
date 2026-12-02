const gallery = document.querySelector('.basic-needs-photos');
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
if (gallery && !reduceMotion.matches) {
  const slides = [...gallery.querySelectorAll('figure')];
  if (slides.length === 2) {
    function show(index) {
      slides.forEach((slide, i) => {
        slide.classList.toggle('is-current', i === index);
        slide.setAttribute('aria-hidden', String(i !== index));
      });
    }
    show(0);
    gallery.classList.add('is-enhanced');
    // Run one short transition, then leave the result visible.
    setTimeout(() => show(1), 3000);
  }
}
