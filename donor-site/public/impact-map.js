const overviewMaxZoom = 10;
const locationZoom = 13;
const shortDate = new Intl.DateTimeFormat('en-US', { dateStyle: 'short', timeZone: 'UTC' });
const normalizeSearch = value => value.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim();
const section = document.querySelector('[data-impact-map]');

if (section) {
  const locations = [...section.querySelectorAll('[data-map-location]')];
  const filter = section.querySelector('.impact-map-filter');
  const filterButtons = [...filter.querySelectorAll('[data-map-filter]')];
  const locationList = section.querySelector('#impact-location-list');
  const search = section.querySelector('[data-map-search]');
  const query = search.querySelector('input');
  const count = search.querySelector('[data-location-count]');
  const searchText = new Map(locations.map(item => [item, normalizeSearch(item.dataset.mapSearchText)]));
  const empty = section.querySelector('[data-location-empty]');
  const loadButton = section.querySelector('[data-map-load]');
  const status = section.querySelector('[data-map-status]');
  const mapElement = section.querySelector('#impact-map');
  const detailPanel = section.querySelector('#impact-location-details');
  const detailTitle = section.querySelector('#impact-location-details-title');
  const detailsById = new Map(Array.from(section.querySelectorAll('[data-map-detail]'),
    detail => [detail.dataset.mapDetail, detail]));
  const markers = new Map();
  let map;
  let layer;
  let mapLoading;
  let selectedLocation;
  let requestedLocation;
  let activeCategory = 'all';
  let hasSearchTerms = false;

  function selectLocation(item) {
    if (selectedLocation === item) return;
    const previous = markers.get(selectedLocation);
    previous?.setZIndexOffset(0);
    previous?.getElement()?.classList.remove('is-selected');
    selectedLocation?.querySelector('[data-map-result]')?.removeAttribute('aria-current');
    const previousDetails = detailsById.get(selectedLocation?.dataset.mapId);
    if (previousDetails) previousDetails.hidden = true;

    selectedLocation = item;
    const marker = markers.get(item);
    marker?.setZIndexOffset(10000);
    marker?.getElement()?.classList.add('is-selected');
    item?.querySelector('[data-map-result]')?.setAttribute('aria-current', 'true');
    const details = detailsById.get(item?.dataset.mapId);
    if (details) {
      detailTitle.textContent = item.dataset.category === 'businesses' ? 'Business details' : 'Project details';
      details.hidden = false;
    }
    if (detailPanel) detailPanel.hidden = !details;
  }

  function showOverview() {
    const bounds = window.L.latLngBounds();
    for (const [item, marker] of markers) {
      if (!item.hidden) bounds.extend(marker.getLatLng());
    }
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [24, 48], maxZoom: overviewMaxZoom, animate: false });
    }
  }

  function clearSelection() {
    selectLocation(undefined);
    if (map) showOverview();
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
    spreadOverlappingPins();
  }

  // Pins closer than PIN_GAP on screen overlap, so one can't be clicked or
  // tapped (WCAG 2.5.8, Lighthouse target-size). Fan each such group out
  // sideways around its centre. Runs again after every zoom, because which
  // pins overlap depends on the zoom level.
  const PIN_GAP = 34; // 30px pin + 4px gap
  function spreadOverlappingPins() {
    if (!map || !layer) return;
    const pins = [];
    for (const [item, marker] of markers) {
      if (item.hidden || !layer.hasLayer(marker)) continue;
      pins.push({ el: marker.getElement(), x: map.latLngToLayerPoint(marker.getLatLng()).x,
        y: map.latLngToLayerPoint(marker.getLatLng()).y });
    }
    pins.sort((a, b) => a.x - b.x);
    const seen = new Set();
    for (const pin of pins) {
      if (seen.has(pin)) continue;
      const group = [pin];
      seen.add(pin);
      for (let i = 0; i < group.length; i += 1) {
        for (const other of pins) {
          if (seen.has(other)) continue;
          if (Math.abs(other.x - group[i].x) < PIN_GAP && Math.abs(other.y - group[i].y) < 40) {
            group.push(other);
            seen.add(other);
          }
        }
      }
      group.sort((a, b) => a.x - b.x);
      const centre = group.reduce((sum, g) => sum + g.x, 0) / group.length;
      group.forEach((g, i) => {
        const target = centre + (i - (group.length - 1) / 2) * PIN_GAP;
        g.el.style.marginLeft = `${-15 + (group.length > 1 ? target - g.x : 0)}px`;
      });
    }
  }

  function filterLocations() {
    const terms = normalizeSearch(query.value).split(/\s+/).filter(Boolean);
    if (terms.length && !hasSearchTerms) activeCategory = 'all';
    hasSearchTerms = terms.length > 0;
    for (const button of filterButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.mapFilter === activeCategory));
    }
    let pinNumber = 0;
    let visibleCount = 0;
    for (const item of locations) {
      const categoryMatches = activeCategory === 'all' || item.dataset.category === activeCategory;
      item.hidden = !categoryMatches || !terms.every(term => searchText.get(item).includes(term));
      if (item.hidden) continue;
      visibleCount += 1;
      if (!item.dataset.mapPin) continue;
      const number = String(++pinNumber);
      item.dataset.mapPin = number;
      item.querySelector('.impact-map-number').textContent = `${number}.`;
    }
    if (requestedLocation?.hidden) requestedLocation = undefined;
    if (selectedLocation?.hidden) selectLocation(undefined);
    empty.textContent = hasSearchTerms ? 'No businesses or projects match your search.' : 'No businesses or projects in this category yet.';
    empty.hidden = visibleCount > 0;
    count.textContent = hasSearchTerms ? `${visibleCount} ${visibleCount === 1 ? 'result' : 'results'}` : '';
    locationList.scrollTop = 0;
    updateMap();
    if (map && !selectedLocation) showOverview();
  }

  function addMapViewControl(leaflet, satellite, streetMap) {
    const control = leaflet.control({ position: 'topright' });
    control.onAdd = () => {
      const select = document.createElement('select');
      select.className = 'srca-control impact-map-view';
      select.setAttribute('aria-label', 'Map view');
      select.append(new Option('Satellite', 'satellite'), new Option('Street map', 'street'));
      select.addEventListener('change', () => {
        if (select.value === 'satellite') {
          map.removeLayer(streetMap);
          satellite.addTo(map);
        } else {
          map.removeLayer(satellite);
          streetMap.addTo(map);
        }
      });
      select.addEventListener('keydown', event => event.stopPropagation());
      leaflet.DomEvent.disableClickPropagation(select);
      leaflet.DomEvent.disableScrollPropagation(select);
      return select;
    };
    control.addTo(map);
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
      const streetMap = leaflet.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        // The public pages send Referrer-Policy: no-referrer, and OSM's tile
        // servers block requests with no Referer ("Access blocked"). Send our
        // origin (no path) with these tile requests only, as OSM's policy asks.
        referrerPolicy: 'strict-origin-when-cross-origin',
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      });
      const satellite = leaflet.tileLayer('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg', {
        maxNativeZoom: 14,
        maxZoom: 19,
        attribution: '<a href="https://cloudless.eox.at/">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)',
      }).addTo(map);
      addMapViewControl(leaflet, satellite, streetMap);
      layer = leaflet.featureGroup().addTo(map);
      map.on('zoomend', spreadOverlappingPins);

      for (const item of locations) {
        const number = item.dataset.mapPin;
        if (!number) continue;
        const name = item.querySelector('[data-map-result-name]').textContent;
        const heading = document.createElement('h3');
        heading.textContent = name;
        const popup = document.createElement('div');
        popup.className = 'impact-map-popup';
        popup.append(heading);
        for (const detail of item.querySelectorAll('p:not([data-location-start])')) {
          popup.append(detail.cloneNode(true));
        }
        const footer = document.createElement('div');
        footer.className = 'impact-map-popup-footer';
        if (item.dataset.mapId) {
          const link = document.createElement('a');
          link.href = '#impact-location-details';
          link.textContent = item.dataset.category === 'businesses' ? 'View business details' : 'View project details';
          footer.append(link);
        }
        const startDate = item.querySelector('[data-location-start] time');
        if (startDate) {
          const date = startDate.cloneNode(false);
          date.title = `Started ${startDate.textContent}`;
          date.textContent = shortDate.format(new Date(startDate.dateTime));
          footer.append(date);
        }
        if (footer.hasChildNodes()) popup.append(footer);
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
        }).bindPopup(popup, {
          autoPanPaddingTopLeft: [16, 64],
          autoPanPaddingBottomRight: [16, 16],
        });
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
    const showDetails = Boolean(item.dataset.mapId);
    if (showDetails) selectLocation(item);
    const mapReady = item.dataset.mapPin && await loadMap();
    if (requestedLocation !== item) return;
    requestedLocation = undefined;
    if (mapReady) {
      const marker = markers.get(item);
      selectLocation(item);
      map.setView(marker.getLatLng(), Math.max(locationZoom, map.getZoom()), { animate: false });
      marker.openPopup();
    } else if (showDetails) {
      map?.closePopup();
    }
    if (showDetails) {
      detailPanel.focus();
    } else if (mapReady) {
      const { top, bottom } = mapElement.getBoundingClientRect();
      if (bottom <= 0 || top >= window.innerHeight) mapElement.scrollIntoView({ block: 'center' });
    }
  }

  for (const button of filterButtons) {
    button.addEventListener('click', () => {
      activeCategory = button.dataset.mapFilter;
      filterLocations();
    });
  }
  filter.hidden = false;
  search.hidden = false;
  query.addEventListener('input', filterLocations);
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      locationList.querySelector('li:not([hidden]) [data-map-result]')?.click();
    }
  });
  if (query.value) filterLocations();

  for (const item of locations) {
    const result = item.querySelector('[data-map-result]');
    if (!result) continue;
    result.disabled = false;
    result.addEventListener('click', () => void openResult(item));
  }

  if (section.querySelector('[data-map-ready]')) {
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
