const track = document.querySelector('.mission-gallery-track');
const controls = document.querySelector('.mission-gallery-controls');
const dots = [...controls.querySelectorAll('[data-photo-index]')];

function currentPhoto() {
  return Math.round(track.scrollLeft / track.clientWidth);
}

function updateDots() {
  const index = currentPhoto();
  dots.forEach((dot, position) => {
    if (position === index) dot.setAttribute('aria-current', 'true');
    else dot.removeAttribute('aria-current');
  });
}

function showPhoto(index) {
  const position = (index + dots.length) % dots.length;
  track.scrollTo({ left: position * track.clientWidth });
  updateDots();
}

controls.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { photoIndex, photoStep } = button.dataset;
  showPhoto(photoIndex === undefined ? currentPhoto() + Number(photoStep) : Number(photoIndex));
});

track.addEventListener('scroll', updateDots, { passive: true });
track.addEventListener('keydown', event => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!step) return;
  event.preventDefault();
  showPhoto(currentPhoto() + step);
});

updateDots();
controls.hidden = false;
