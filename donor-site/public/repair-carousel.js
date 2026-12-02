const carousel = document.querySelector('.repair-carousel');
const controls = document.querySelector('.repair-carousel-controls');
if (carousel && controls) {
  function move(direction) {
    const total = carousel.querySelectorAll('figure').length;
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
    const button = event.target.closest('[data-repair-step]');
    if (button) move(Number(button.dataset.repairStep));
  });
  controls.hidden = false;
}
