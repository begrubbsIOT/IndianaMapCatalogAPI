/* IndianaMap Data Catalog Viewer – fixed
   - Hub Search API v1 (POST https://www.indianamap.org/api/search/v1)
   - Fallback: ArcGIS Online search (org-scoped)
   - Downloads: Hub Download API v1 (items/{itemId}/{format}?layers={layerId})
*/

const CONFIG = {
  hubBase: 'https://www.indianamap.org',
  hubSearch: 'https://www.indianamap.org/api/search/v1',
  hubDownload: 'https://www.indianamap.org/api/download/v1',
  agolSearch: 'https://www.arcgis.com/sharing/rest/search',
  orgId: 'fAJUAyCk5qmGxuxo', // IndianaMap orgId
  pageSize: 24
};

// --- UI wiring ---
const form = document.getElementById('searchForm');
const grid = document.getElementById('grid');
const countEl = document.getElementById('count');
const prevBtn = document.getElementById('prev');
const nextBtn = document.getElementById('next');
const pageLabel = document.getElementById('pageLabel');

const drawer = document.getElementById('drawer');
const closeDrawer = document.getElementById('closeDrawer');
const drawerTitle = document.getElementById('drawerTitle');
const meta = document.getElementById('meta');
const apiPanel = document.getElementById('apiPanel'); // Developer API panel container
const showRestToggle = document.getElementById('show-rest');

let state = { page: 1, query: '', type: '', category: '', downloadable: true, total: 0, items: [] };

// Map simple ISO/collection labels to expected category paths.
// If your org uses custom paths, update these strings (keep the /Categories/ prefix).
const CATEGORY_PATHS = {
  'Transportation': '/Categories/Transportation',
  'Boundaries': '/Categories/Boundaries',
  'Imagery, Basemaps, Earth Cover': '/Categories/Imagery, Basemaps, Earth Cover',
  'Geoscientific Info': '/Categories/Geoscientific Info',
  'Inland Waters': '/Categories/Inland Waters',
  'Planning, Cadastre': '/Categories/Planning, Cadastre',
  'Society': '/Categories/Society'
};

// Handle global REST toggle (show/hide REST URLs on cards)
showRestToggle?.addEventListener('change', (e) => {
  document.body.classList.toggle('show-rest', e.target.checked);
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  state.query = document.getElementById('q').value.trim();
  state.type = document.getElementById('type').value;
  state.category = document.getElementById('category').value;
  state.page = 1;
  searchAndRender();
});

prevBtn.addEventListener('click', () => {
  if (state.page > 1) {
    state.page--;
    searchAndRender();
  }
});
nextBtn.addEventListener('click', () => {
  const maxPage = Math.ceil(state.total / CONFIG.pageSize);
  if (state.page < maxPage) {
    state.page++;
    searchAndRender();
  }
});

closeDrawer.addEventListener('click', () => (drawer.hidden = true));

// Initial load
searchAndRender();

// --- Search orchestration ---
async function searchAndRender() {
  grid.innerHTML = skeletons(CONFIG.pageSize);
  pageLabel.textContent = `Page ${state.page}`;
  try {
    const res = await hubSearch(state);
    render(res.items, res.total);
  } catch (err) {
    console.warn('Hub search failed, using AGOL fallback:', err);
    try {
      const res = await agolSearch(state);
      render(res.items, res.total);
    } catch (err2) {
      console.error('AGOL search also failed:', err2);
      countEl.textContent = 'Search failed. Please try again.';
      grid.innerHTML = '';
    }
  }
}

// Hub Search API v1 (POST) — fixed schema
async function hubSearch({ query, type, category, downloadable, page }) {
  const start = (page - 1) * CONFIG.pageSize + 1;

  // IMPORTANT: use "data" for collection (Hub v1 facet)
  const filter = {
    collection: ['data'],
    access: ['public']
  };

  // Optional facets (wrap in try/catch if needed)
  if (downloadable) filter.downloadable = [true];
  if (type) filter.type = [type];
  if (category) {
    const path = CATEGORY_PATHS[category] || category;
    filter.categories = [path];
  }

  // Keep body minimal & valid (drop "agg")
  const body = {
    q: query || '',
    limit: CONFIG.pageSize,
    start,
    sort: 'modified', // Hub usually sorts on field name; default desc
    filter
  };

  const resp = await fetch(CONFIG.hubSearch, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  if (!resp.ok) {
    // If the API rejects the facet combo, try a minimal fallback once
    // (no downloadable/category facets)
    console.warn('Hub search non-OK, retrying minimal:', resp.status);
    const minimalBody = {
      q: query || '',
      limit: CONFIG.pageSize,
      start,
      sort: 'modified',
      filter: { collection: ['data'], access: ['public'] }
    };
    const retry = await fetch(CONFIG.hubSearch, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(minimalBody)
    });
    if (!retry.ok) throw new Error(`Hub search HTTP ${retry.status}`);
    const jsonRetry = await retry.json();
    const itemsRetry = (jsonRetry?.data || []).map(toCommonItemFromHub);
    const totalRetry = jsonRetry?.meta?.stats?.count ?? itemsRetry.length;
    return { items: itemsRetry, total: totalRetry };
  }

  const json = await resp.json();
  const items = (json?.data || []).map(toCommonItemFromHub);
  const total = json?.meta?.stats?.count ?? items.length;
  return { items, total };
}

// Fallback: ArcGIS Online sharing search (org scoped) — safer q composition
async function agolSearch({ query, type, category, page }) {
  const start = (page - 1) * CONFIG.pageSize + 1;

  // Build the q string in plain text; URLSearchParams will encode it
  let q = `orgid:${CONFIG.orgId}`;
  if (query) q += ` AND ${query}`; // free text
  if (type) q += ` AND (type:"${type}")`;

  const params = new URLSearchParams({
    f: 'json',
    q,
    sortField: 'modified',
    sortOrder: 'desc',
    num: String(CONFIG.pageSize),
    start: String(start)
  });

  // Pass full category path to AGOL search if selected (JSON array allowed)
  if (category) {
    const path = CATEGORY_PATHS[category] || category;
    params.append('categories', JSON.stringify([path]));
  }

  const url = `${CONFIG.agolSearch}?${params.toString()}`;
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`AGOL search HTTP ${resp.status}`);

  const json = await resp.json();
  const items = (json?.results || []).map(toCommonItemFromAgol);
  const total = json?.total ?? items.length;
  return { items, total };
}

// --- Normalizers ---
function toCommonItemFromHub(rec) {
  const id = rec?.id ?? rec?.attributes?.id;
  const title = rec?.attributes?.title ?? rec?.name ?? 'Untitled dataset';
  const type = rec?.attributes?.type ?? 'Dataset';
  const owner = rec?.attributes?.owner ?? rec?.attributes?.publisher ?? 'Unknown';
  const tags = rec?.attributes?.tags ?? [];
  const updated = rec?.attributes?.modified;
  const itemLink = rec?.links?.item?.href ?? rec?.links?.self?.href;
  const serviceUrl = rec?.attributes?.hub?.content?.url ?? rec?.attributes?.url ?? null;

  return { id, title, type, owner, tags, updated, itemLink, serviceUrl, source: 'hub' };
}

function toCommonItemFromAgol(r) {
  return {
    id: r.id,
    title: r.title,
    type: r.type,
    owner: r.owner,
    tags: r.tags ?? [],
    updated: r.modified,
    itemLink: `https://www.arcgis.com/home/item.html?id=${r.id}`,
    serviceUrl: r.url ?? null,
    source: 'agol'
  };
}

// --- Rendering ---
function render(items, total) {
  state.total = total;
  countEl.textContent = `${total} result${total === 1 ? '' : 's'} found`;
  prevBtn.disabled = state.page <= 1;
  nextBtn.disabled = state.page >= Math.ceil(total / CONFIG.pageSize);

  grid.innerHTML = items.map(cardHTML).join('');

  // Wire up actions
  items.forEach((item) => {
    const previewBtn = document.getElementById(`preview-${item.id}`);
    previewBtn?.addEventListener('click', () => previewItem(item));

    const dlGeoJsonBtn = document.getElementById(`dl-geojson-${item.id}`);
    dlGeoJsonBtn?.addEventListener('click', () => downloadViaHub(item, 'geojson'));

    const dlCsvBtn = document.getElementById(`dl-csv-${item.id}`);
    dlCsvBtn?.addEventListener('click', () => downloadViaHub(item, 'csv'));

    const openViewerBtn = document.getElementById(`viewer-${item.id}`);
    openViewerBtn?.addEventListener('click', () => openViewer(item));

    const copyRestBtn = document.getElementById(`copy-rest-${item.id}`);
    copyRestBtn?.addEventListener('click', () => {
      if (item.serviceUrl) {
        navigator.clipboard.writeText(item.serviceUrl);
        alert('REST URL copied to clipboard!');
      }
    });
  });
}

function skeletons(n) {
  return Array.from({ length: n }, () =>
    `<div class="card" aria-busy="true">
      <div class="card-header">
        <span class="card-type">Loading…</span>
        <h3>Fetching catalog record…</h3>
      </div>
      <div class="owner">—</div>
      <div class="tags"></div>
      <div class="actions">
        <button class="btn" disabled>Preview</button>
        <button class="btn" disabled>GeoJSON</button>
        <button class="btn" disabled>CSV</button>
      </div>
    </div>`
  ).join('');
}

function cardHTML(item) {
  const tagChips = (item.tags || []).slice(0, 6).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join('');
  const updated = item.updated ? new Date(item.updated).toLocaleDateString() : '—';
  const typeChip = `<span class="card-type">${escapeHtml(item.type || 'Dataset')}</span>`;
  const previewDisabled = item.serviceUrl ? '' : 'disabled';

  return `<article class="card" data-id="${item.id}">
    <div class="card-header">
      ${typeChip}
      <h3 title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h3>
    </div>
    <div class="owner">Owner: ${escapeHtml(item.owner || '—')}</div>
    <div class="updated">Updated: ${updated}</div>
    <div class="tags">${tagChips}</div>

    <!-- REST URL block (visible when header toggle is ON) -->
    <div class="rest-url">
      <strong>REST URL:</strong><br>${item.serviceUrl ? escapeHtml(item.serviceUrl) : '—'}
    </div>
    <button class="btn" id="copy-rest-${item.id}">Copy REST URL</button>

    <div class="actions">
      <button id="preview-${item.id}" class="btn primary" ${previewDisabled}>Preview on Map</button>
      <button id="dl-geojson-${item.id}" class="btn good">Download GeoJSON</button>
      <button id="dl-csv-${item.id}" class="btn">Download CSV</button>
      <a class="btn warn" href="${item.itemLink}" target="_blank" rel="noopener">Item Details</a>
      <button id="viewer-${item.id}" class="btn">Open IndianaMap Viewer</button>
    </div>
  </article>`;
}

// --- Preview ---
let mapInstance, geoLayer;

async function previewItem(item) {
  drawer.hidden = false;
  drawerTitle.textContent = item.title;
  meta.innerHTML = `
    <p><strong>Type:</strong> ${escapeHtml(item.type || '—')}</p>
    <p><strong>Owner:</strong> ${escapeHtml(item.owner || '—')}</p>
    <p><strong>Service URL:</strong> ${item.serviceUrl ? `<a href="${escapeHtml(item.serviceUrl)}" target="_blank" rel="noopener">${escapeHtml(item.serviceUrl)}</a>` : '—'}</p>
  `;

if (!item.serviceUrl) {
    apiPanel.innerHTML = '';
    
    // Do NOT overwrite the map container itself.
    const mapEl = document.getElementById('map');
    mapEl.innerHTML = `
        <div class="map-error">
            No service URL available for preview.
        </div>
    `;

    return;
}

  const layerId = await resolveLayerId(item);
  if (layerId == null) {
    document.getElementById('map').textContent = 'No accessible layers found for preview.';
    apiPanel.innerHTML = '';
    return;
  }

  // Build Developer API panel content
  const root = item.serviceUrl.replace(/\/$/, '');
  const queryGeoJSON = `${root}/${layerId}/query?where=1=1&outFields=*&f=geojson&outSR=4326&resultRecordCount=500`;
  const queryPJSON = `${root}/${layerId}/query?where=1=1&outFields=*&f=pjson&outSR=4326&resultRecordCount=500`;
  apiPanel.innerHTML = `
    <p><strong>Service JSON:</strong> <a href="${root}?f=json" target="_blank" rel="noopener">${root}?f=json</a></p>
    <p><strong>Query (GeoJSON):</strong> <a href="${queryGeoJSON}" target="_blank" rel="noopener">${queryGeoJSON}</a></p>
    <p><strong>Query (pjson):</strong> <a href="${queryPJSON}" target="_blank" rel="noopener">${queryPJSON}</a></p>
    <p><strong>cURL:</strong><br><code>curl "${queryGeoJSON}"</code></p>
    <p><strong>JavaScript:</strong><br><code>fetch("${queryGeoJSON}").then(r => r.json()).then(console.log);</code></p>
    <p><strong>Python:</strong><br><code>import requests\nprint(requests.get("${queryPJSON}").json())</code></p>
  `;

  // initialize/reuse map
if (!mapInstance) {
  mapInstance = L.map('map', { zoomControl: true });

  // Indiana current imagery (ArcGIS ImageServer)
  L.esri.imageMapLayer({
    url: "https://di-ingov.img.arcgis.com/arcgis/rest/services/DynamicWebMercator/Indiana_Current_Imagery/ImageServer",
    attribution: "IndianaMap Imagery © State of Indiana"
  }).addTo(mapInstance);
}

  // Fetch a sample GeoJSON
  const resp = await fetch(queryGeoJSON);
  if (!resp.ok) {
    document.getElementById('map').textContent = `Query failed (HTTP ${resp.status}).`;
    return;
  }
  const geojson = await resp.json();

  if (geoLayer) { geoLayer.remove(); geoLayer = null; }

  geoLayer = L.geoJSON(geojson, {
    style: () => ({ color: '#3b82f6', weight: 2 }),
    pointToLayer: (p, latlng) => L.circleMarker(latlng, { radius: 5, color: '#3b82f6', fillColor: '#60a5fa', fillOpacity: 0.8 })
  }).addTo(mapInstance);

  try {
    mapInstance.fitBounds(geoLayer.getBounds(), { padding: [12, 12] });
  } catch {
    mapInstance.setView([39.778, -86.162], 7); // Indiana fallback
  }
}

// Discover first layer id for a service-backed item
async function resolveLayerId(item) {
  if (!item.serviceUrl) return null;
  const url = `${item.serviceUrl.replace(/\/$/, '')}?f=json`;
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const info = await resp.json();
  const layer = (info.layers && info.layers[0]) || (info.tables && info.tables[0]);
  return layer?.id ?? null;
}

// --- Downloads via Hub Download API v1 ---
async function downloadViaHub(item, format) {
  const layerId = await resolveLayerId(item);
  if (layerId == null) {
    alert('No accessible layers available for download.');
    return;
  }
  // e.g., https://www.indianamap.org/api/download/v1/items/{itemId}/geojson?layers={layerId}
  const url = `${CONFIG.hubDownload}/items/${item.id}/${format}?layers=${layerId}`;
  window.open(url, '_blank');
}

// --- Open IndianaMap Viewer with the service URL (best-effort deep link)
function openViewer(item) {
  if (!item.serviceUrl) {
    window.open(item.itemLink, '_blank');
    return;
  }
  const url = `https://viewer.indianamap.org/?page=map&views=Add-Data&url=${encodeURIComponent(item.serviceUrl)}`;
  window.open(url, '_blank');
}

// --- utils ---
function escapeHtml(s) {
  return String(s || '').replace(/[&<>\"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}