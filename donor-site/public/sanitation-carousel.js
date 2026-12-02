const carousel = document.querySelector('.wash-carousel');
const controls = document.querySelector('.wash-carousel-controls');
if (carousel && controls) {
  function move(direction) {
    const total = carousel.querySelectorAll('img').length;
    const current = Math.round(carousel.scrollLeft / carousel.clientWidth);
    const next = (current + direction + total) % total;
    carousel.scrollTo({ left: next * carousel.clientWidth, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  carousel.addEventListener('keydown', event => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    move(direction);
  });
  controls.addEventListener('click', event => {
    const button = event.target.closest('[data-wash-step]');
    if (button) move(Number(button.dataset.washStep));
  });
  controls.hidden = false;
}
