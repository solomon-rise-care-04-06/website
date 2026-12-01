const siteNavigation = document.querySelector('.site-nav');
const navigationLinks = Array.from(document.querySelectorAll('.site-nav a, .site-contact'));
const focusMenu = siteNavigation.querySelector('.focus-nav');

function updateCurrentSection() {
  const { hash, pathname } = window.location;
  const currentPath = pathname.endsWith('/') ? pathname.slice(0, -1) || '/' : pathname;
  const currentLink = navigationLinks.find(link => link.pathname === currentPath && link.hash === hash)
    ?? navigationLinks.find(link => link.pathname === currentPath && !link.hash)
    ?? navigationLinks.find(link => currentPath.startsWith(`${link.pathname}/`));

  for (const link of navigationLinks) {
    if (link === currentLink) {
      link.setAttribute('aria-current', link.hash || link.pathname !== currentPath ? 'location' : 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

document.addEventListener('click', event => {
  if (focusMenu.open && !focusMenu.contains(event.target)) focusMenu.open = false;
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && focusMenu.open) {
    focusMenu.open = false;
    focusMenu.querySelector('summary').focus();
  }
});

window.addEventListener('pageshow', () => { focusMenu.open = false; });
window.addEventListener('hashchange', updateCurrentSection);
updateCurrentSection();
