const solomonIslandsBounds = [[-12.5, 155], [-5, 170.5]];
const locationZoom = 13;
const section = document.querySelector('[data-impact-map]');

if (section) {
  const locations = [...section.querySelectorAll('[data-map-location]')];
  const filter = section.querySelector('.impact-map-filter');
  const filterButtons = [...filter.querySelectorAll('[data-map-filter]')];
  const locationList = section.querySelector('#impact-location-list');
  const empty = section.querySelector('[data-location-empty]');
  const loadButton = section.querySelector('[data-map-load]');
  const status = section.querySelector('[data-map-status]');
  const mapElement = section.querySelector('#impact-map');
  const markers = new Map();
  let map;
  let layer;
  let mapLoading;
  let selectedLocation;
  let requestedLocation;

  function selectLocation(item) {
    if (selectedLocation === item) return;
    const previous = markers.get(selectedLocation);
    previous?.setZIndexOffset(0);
    previous?.getElement()?.classList.remove('is-selected');
    selectedLocation?.querySelector('[data-map-result]')?.removeAttribute('aria-current');

    selectedLocation = item;
    const marker = markers.get(item);
    marker?.setZIndexOffset(10000);
    marker?.getElement()?.classList.add('is-selected');
    item?.querySelector('[data-map-result]')?.setAttribute('aria-current', 'true');
  }

  function showOverview() {
    const bounds = window.L.latLngBounds(solomonIslandsBounds);
    for (const [item, marker] of markers) {
      if (!item.hidden) bounds.extend(marker.getLatLng());
    }
    map.fitBounds(bounds, { padding: [24, 24], animate: false });
  }

  function clearSelection() {
    selectLocation(undefined);
    showOverview();
  }

  function updateMap() {
    if (!layer) return;
    for (const [item, marker] of markers) {
      if (item.hidden) {
        layer.removeLayer(marker);
        continue;
      }
      if (!layer.hasLayer(marker)) layer.addLayer(marker);
      const icon = marker.getElement();
      const number = item.dataset.mapPin;
      icon.querySelector('.impact-map-pin-number').textContent = number;
      icon.setAttribute('aria-label', `${number}. ${marker.options.title}`);
    }
  }

  function filterLocations(category) {
    for (const button of filterButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.mapFilter === category));
    }
    let pinNumber = 0;
    for (const item of locations) {
      item.hidden = category !== 'all' && item.dataset.category !== category;
      if (item.hidden || !item.dataset.mapPin) continue;
      const number = String(++pinNumber);
      item.dataset.mapPin = number;
      item.querySelector('.impact-map-number').textContent = `${number}.`;
    }
    if (requestedLocation?.hidden) requestedLocation = undefined;
    const selectionHidden = selectedLocation?.hidden;
    empty.hidden = locations.some(item => !item.hidden);
    locationList.scrollTop = 0;
    updateMap();
    if (selectionHidden) clearSelection();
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

  async function initializeMap() {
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
      leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      }).addTo(map);
      layer = leaflet.featureGroup().addTo(map);

      for (const item of locations) {
        const number = item.dataset.mapPin;
        if (!number) continue;
        const name = item.querySelector('[data-map-result-name]').textContent;
        const heading = document.createElement('h3');
        heading.textContent = name;
        const popup = document.createElement('div');
        popup.append(heading);
        for (const detail of item.querySelectorAll('p')) {
          popup.append(detail.cloneNode(true));
        }
        const pinNumber = document.createElement('span');
        pinNumber.className = 'impact-map-pin-number';
        pinNumber.setAttribute('aria-hidden', 'true');
        pinNumber.textContent = number;
        const marker = leaflet.marker([Number(item.dataset.latitude), Number(item.dataset.longitude)], {
          title: name,
          icon: leaflet.divIcon({
            className: 'impact-map-marker',
            html: pinNumber,
            iconSize: [30, 40],
            iconAnchor: [15, 40],
            popupAnchor: [0, -40],
          }),
        }).bindPopup(popup, { autoPan: false });
        marker.on('popupopen', () => selectLocation(item));
        marker.on('popupclose', () => {
          // Opening another pin closes this one first.
          window.requestAnimationFrame(() => {
            if (selectedLocation === item && !marker.isPopupOpen()) clearSelection();
          });
        });
        markers.set(item, marker);
      }
      showOverview();
      updateMap();
      loadButton.hidden = true;
      status.hidden = true;
      return true;
    } catch {
      map?.remove();
      map = undefined;
      layer = undefined;
      markers.clear();
      mapElement.hidden = true;
      loadButton.disabled = false;
      status.textContent = 'The map could not load. The location list is still available.';
      return false;
    }
  }

  async function loadMap() {
    if (mapLoading) return mapLoading;
    if (map) return true;
    mapLoading = initializeMap();
    try {
      return await mapLoading;
    } finally {
      mapLoading = undefined;
    }
  }

  async function openResult(item) {
    requestedLocation = item;
    if (!await loadMap() || requestedLocation !== item) return;
    requestedLocation = undefined;
    const marker = markers.get(item);
    selectLocation(item);
    map.setView(marker.getLatLng(), Math.max(locationZoom, map.getZoom()), { animate: false });
    marker.openPopup();
    const { top, bottom } = mapElement.getBoundingClientRect();
    if (bottom <= 0 || top >= window.innerHeight) mapElement.scrollIntoView({ block: 'center' });
  }

  for (const button of filterButtons) {
    button.addEventListener('click', () => filterLocations(button.dataset.mapFilter));
  }
  filter.hidden = false;

  if (section.querySelector('[data-map-ready]')) {
    for (const item of locations) {
      const result = item.querySelector('[data-map-result]');
      if (!result) continue;
      result.disabled = false;
      result.addEventListener('click', () => void openResult(item));
    }

    loadButton.hidden = false;
    loadButton.addEventListener('click', async () => {
      const moveFocus = document.activeElement === loadButton;
      if (await loadMap() && moveFocus && document.activeElement === document.body) mapElement.focus();
    });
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
