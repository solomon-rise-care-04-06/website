const navigationLinks = Array.from(document.querySelectorAll('.site-nav a'));

function updateCurrentSection() {
  const { pathname, hash } = window.location;
  const currentLink = navigationLinks.find(link => link.pathname === pathname && link.hash === hash)
    ?? navigationLinks.find(link => link.pathname === pathname && !link.hash);

  for (const link of navigationLinks) {
    if (link === currentLink) {
      link.setAttribute('aria-current', link.hash ? 'location' : 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

window.addEventListener('hashchange', updateCurrentSection);
updateCurrentSection();
