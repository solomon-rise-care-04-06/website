const solomonIslandsBounds = [[-12.5, 155], [-5, 170.5]];
const section = document.querySelector('[data-impact-map]');

if (section) {
  const locations = [...section.querySelectorAll('[data-map-location]')];
  const filters = [...section.querySelectorAll('[data-map-filter]')];
  const empty = section.querySelector('[data-location-empty]');
  const loadButton = section.querySelector('[data-map-load]');
  const status = section.querySelector('[data-map-status]');
  const mapElement = section.querySelector('#impact-map');
  let map;
  let layer;
  const markers = new Map();

  function updateMap() {
    if (!layer) return;
    layer.clearLayers();
    for (const [item, marker] of markers) {
      if (!item.hidden) layer.addLayer(marker);
    }
  }

  function filterLocations(category) {
    for (const button of filters) {
      button.setAttribute('aria-pressed', String(button.dataset.mapFilter === category));
    }
    for (const item of locations) {
      item.hidden = category !== 'all' && item.dataset.category !== category;
    }
    empty.hidden = locations.some(item => !item.hidden);
    updateMap();
  }

  function loadAsset(element, configure) {
    return new Promise((resolve, reject) => {
      const asset = document.createElement(element);
      asset.addEventListener('load', resolve, { once: true });
      asset.addEventListener('error', () => {
        asset.remove();
        reject(new Error('Map asset could not load'));
      }, { once: true });
      configure(asset);
      document.head.append(asset);
    });
  }

  async function loadMap(moveFocus = false) {
    if (map || loadButton.disabled) return;
    const moveFocusOnSuccess = moveFocus && document.activeElement === loadButton;
    loadButton.disabled = true;
    status.hidden = false;
    status.textContent = 'Loading map…';

    try {
      await Promise.all([
        loadAsset('link', link => {
          link.rel = 'stylesheet';
          link.href = '/assets/leaflet/leaflet.css';
        }),
        loadAsset('script', script => { script.src = '/assets/leaflet/leaflet.js'; }),
      ]);
      const leaflet = window.L;
      mapElement.hidden = false;
      map = leaflet.map(mapElement, { scrollWheelZoom: false, attributionControl: true });
      map.fitBounds(solomonIslandsBounds, { padding: [16, 16], animate: false });
      leaflet.tileLayer('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg', {
        maxZoom: 14,
        attribution: '<a href="https://cloudless.eox.at/">EOxCloudless</a> by EOX IT Services GmbH (modified Copernicus Sentinel data 2016), <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
      }).addTo(map);
      layer = leaflet.featureGroup().addTo(map);

      for (const item of locations) {
        if (!item.hasAttribute('data-latitude')) continue;
        const name = item.querySelector('h3').textContent;
        const details = item.cloneNode(true);
        const popup = document.createElement('div');
        popup.append(...details.children);
        const marker = leaflet.marker([Number(item.dataset.latitude), Number(item.dataset.longitude)], {
          title: name,
          icon: leaflet.divIcon({
            className: 'impact-map-marker',
            iconSize: [22, 32],
            iconAnchor: [11, 32],
            popupAnchor: [0, -32],
          }),
        }).bindPopup(popup);
        marker.on('add', () => marker.getElement().setAttribute('aria-label', name));
        markers.set(item, marker);
      }
      updateMap();
      loadButton.hidden = true;
      status.hidden = true;
      if (moveFocusOnSuccess && document.activeElement === document.body) mapElement.focus();
    } catch {
      map?.remove();
      map = undefined;
      layer = undefined;
      markers.clear();
      mapElement.hidden = true;
      loadButton.disabled = false;
      status.textContent = 'The map could not load. The location list is still available.';
    }
  }

  section.querySelector('.impact-map-filters').hidden = false;
  for (const filter of filters) {
    filter.addEventListener('click', () => filterLocations(filter.dataset.mapFilter));
  }

  if (section.querySelector('[data-map-ready]')) {
    loadButton.hidden = false;
    loadButton.addEventListener('click', () => void loadMap(true));
    if ('IntersectionObserver' in window && !navigator.connection?.saveData) {
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        void loadMap();
      });
      observer.observe(loadButton);
    }
  }
}
