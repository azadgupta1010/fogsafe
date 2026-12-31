// Map engine for the main page: MapLibre GL (WebGL) with free OpenFreeMap vector tiles.
// Three looks: dark (default, with 3D buildings), satellite, terrain (topo + hillshade + 3D relief).
// No API key and no billing needed.
(function () {
  'use strict';

  const MODE_KEY = 'mapMode';
  const MODES = ['dark', 'satellite', 'terrain'];

  const FONT = ['Noto Sans Regular'];
  const FONT_BOLD = ['Noto Sans Bold'];
  const NAME = ['coalesce', ['get', 'name:en'], ['get', 'name']];
  const cls = (list) => ['in', ['get', 'class'], ['literal', list]];
  const w = (a, b, c, d) => ['interpolate', ['exponential', 1.4], ['zoom'], a, b, c, d];

  function buildStyle() {
    return {
      version: 8,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      sources: {
        ofm: {
          type: 'vector',
          url: 'https://tiles.openfreemap.org/planet',
          attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>'
        },
        sat: {
          type: 'raster', tileSize: 256, maxzoom: 17,
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
          attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics'
        },
        topo: {
          type: 'raster', tileSize: 256, maxzoom: 17,
          tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}'],
          attribution: 'Map &copy; Esri'
        },
        dem: {
          type: 'raster-dem', tileSize: 256, maxzoom: 14, encoding: 'terrarium',
          tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
          attribution: 'Elevation: Mapzen, AWS Terrain Tiles'
        }
      },
      layers: [
        // ---- dark vector base (ids start with "v-") ----
        { id: 'v-bg', type: 'background', paint: { 'background-color': '#071a20' } },
        { id: 'v-landcover', type: 'fill', source: 'ofm', 'source-layer': 'landcover', filter: cls(['wood', 'grass', 'forest']), paint: { 'fill-color': '#0a2a28', 'fill-opacity': 0.9 } },
        { id: 'v-landuse', type: 'fill', source: 'ofm', 'source-layer': 'landuse', filter: cls(['residential', 'suburb', 'neighbourhood']), paint: { 'fill-color': '#0a2027' } },
        { id: 'v-landuse2', type: 'fill', source: 'ofm', 'source-layer': 'landuse', filter: cls(['commercial', 'retail', 'industrial', 'hospital', 'school', 'university', 'stadium', 'pitch']), paint: { 'fill-color': '#0d2830' } },
        { id: 'v-park', type: 'fill', source: 'ofm', 'source-layer': 'park', paint: { 'fill-color': '#0c3030', 'fill-opacity': 0.85 } },
        { id: 'v-aeroway', type: 'fill', source: 'ofm', 'source-layer': 'aeroway', minzoom: 10, paint: { 'fill-color': '#0d2830' } },
        { id: 'v-water', type: 'fill', source: 'ofm', 'source-layer': 'water', paint: { 'fill-color': '#03101a' } },
        { id: 'v-waterway', type: 'line', source: 'ofm', 'source-layer': 'waterway', paint: { 'line-color': '#03101a', 'line-width': w(8, 0.5, 16, 3) } },
        { id: 'v-building', type: 'fill', source: 'ofm', 'source-layer': 'building', minzoom: 13, maxzoom: 15, paint: { 'fill-color': '#10303a', 'fill-opacity': 0.9 } },
        { id: 'v-boundary', type: 'line', source: 'ofm', 'source-layer': 'boundary', filter: ['<=', ['get', 'admin_level'], 4], paint: { 'line-color': '#2b5560', 'line-width': 1, 'line-dasharray': [3, 2], 'line-opacity': 0.7 } },
        { id: 'v-rail', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 11, filter: cls(['rail']), paint: { 'line-color': '#24424b', 'line-width': 1, 'line-dasharray': [3, 3] } },
        { id: 'v-path', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 15, filter: cls(['path', 'pedestrian']), paint: { 'line-color': '#1d3f48', 'line-width': 1, 'line-dasharray': [2, 2] } },
        // road casings first, then fills, so crossings stay clean
        { id: 'v-road-minor-c', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 12, filter: cls(['minor', 'service', 'track']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#04141a', 'line-width': w(12, 0.8, 18, 14) } },
        { id: 'v-road-sec-c', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 9, filter: cls(['secondary', 'tertiary']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#04141a', 'line-width': w(9, 1.2, 18, 20) } },
        { id: 'v-road-pri-c', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 6, filter: cls(['primary', 'trunk']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#04141a', 'line-width': w(6, 1.4, 18, 24) } },
        { id: 'v-road-mot-c', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 5, filter: cls(['motorway']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#04141a', 'line-width': w(5, 1.4, 18, 26) } },
        { id: 'v-road-minor', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 12, filter: cls(['minor', 'service', 'track']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#25505b', 'line-width': w(12, 0.4, 18, 10) } },
        { id: 'v-road-sec', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 9, filter: cls(['secondary', 'tertiary']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2f7280', 'line-width': w(9, 0.6, 18, 16) } },
        { id: 'v-road-pri', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 6, filter: cls(['primary', 'trunk']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#3f9bab', 'line-width': w(6, 0.8, 18, 19) } },
        { id: 'v-road-mot', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 5, filter: cls(['motorway']), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2ed3e2', 'line-width': w(5, 0.8, 18, 21) } },
        {
          id: 'v-building-3d', type: 'fill-extrusion', source: 'ofm', 'source-layer': 'building', minzoom: 15,
          paint: {
            'fill-extrusion-color': '#17414c',
            'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
            'fill-extrusion-opacity': 0.88
          }
        },

        // ---- satellite (ids start with "s-") ----
        { id: 's-sat', type: 'raster', source: 'sat', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } },
        { id: 's-roads', type: 'line', source: 'ofm', 'source-layer': 'transportation', minzoom: 8, filter: cls(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor']), layout: { visibility: 'none', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-opacity': 0.28, 'line-width': w(8, 0.4, 18, 8) } },

        // ---- terrain (ids start with "t-") ----
        { id: 't-topo', type: 'raster', source: 'topo', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 150 } },
        { id: 't-hill', type: 'hillshade', source: 'dem', layout: { visibility: 'none' }, paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#001418', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#0a2a30' } },

        // ---- labels, shown in dark and satellite (ids start with "l-") ----
        { id: 'l-road', type: 'symbol', source: 'ofm', 'source-layer': 'transportation_name', minzoom: 13, layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': FONT, 'text-size': w(13, 10, 18, 13), 'text-letter-spacing': 0.04 }, paint: { 'text-color': '#cfe9ed', 'text-halo-color': '#04141a', 'text-halo-width': 1.6 } },
        { id: 'l-water', type: 'symbol', source: 'ofm', 'source-layer': 'water_name', layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': 12, 'text-letter-spacing': 0.1 }, paint: { 'text-color': '#5aa7bd', 'text-halo-color': '#03101a', 'text-halo-width': 1.4 } },
        { id: 'l-place-sub', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 12, filter: cls(['suburb', 'neighbourhood', 'quarter']), layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': w(12, 10, 17, 13), 'text-transform': 'uppercase', 'text-letter-spacing': 0.08, 'text-max-width': 8 }, paint: { 'text-color': '#8fb4ba', 'text-halo-color': '#04141a', 'text-halo-width': 1.5 } },
        { id: 'l-place-town', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 8, maxzoom: 14.5, filter: cls(['town', 'village', 'hamlet']), layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': w(8, 11, 16, 15), 'text-max-width': 8 }, paint: { 'text-color': '#cfe9ed', 'text-halo-color': '#04141a', 'text-halo-width': 1.6 } },
        { id: 'l-place-city', type: 'symbol', source: 'ofm', 'source-layer': 'place', minzoom: 3, maxzoom: 14.5, filter: cls(['city', 'state', 'province']), layout: { 'text-field': NAME, 'text-font': FONT_BOLD, 'text-size': w(3, 11, 12, 20), 'text-max-width': 8 }, paint: { 'text-color': '#ffffff', 'text-halo-color': '#04141a', 'text-halo-width': 1.8 } },
        { id: 'l-poi', type: 'symbol', source: 'ofm', 'source-layer': 'poi', minzoom: 16, filter: ['<=', ['get', 'rank'], 12], layout: { 'text-field': NAME, 'text-font': FONT, 'text-size': 11, 'text-max-width': 7, 'text-anchor': 'top', 'text-offset': [0, 0.4] }, paint: { 'text-color': '#9fc6cc', 'text-halo-color': '#04141a', 'text-halo-width': 1.4 } }
      ]
    };
  }

  // Which layer groups are visible per mode
  const VISIBLE = {
    dark: { v: true, l: true, s: false, t: false },
    satellite: { v: false, l: true, s: true, t: false },
    terrain: { v: false, l: false, s: false, t: true }
  };

  function getMode() {
    const m = localStorage.getItem(MODE_KEY);
    return MODES.indexOf(m) >= 0 ? m : 'dark';
  }

  function setMode(map, mode) {
    if (MODES.indexOf(mode) < 0) mode = 'dark';
    localStorage.setItem(MODE_KEY, mode);
    const vis = VISIBLE[mode];
    map.getStyle().layers.forEach((layer) => {
      const group = layer.id.charAt(0); // v, s, t or l
      if (!VISIBLE[mode].hasOwnProperty(group)) return;
      map.setLayoutProperty(layer.id, 'visibility', vis[group] ? 'visible' : 'none');
    });
    // Real 3D relief only in terrain mode
    try {
      if (mode === 'terrain') map.setTerrain({ source: 'dem', exaggeration: 1.4 });
      else map.setTerrain(null);
    } catch (e) { /* terrain is optional */ }
    // Satellite looks better with the sky-blue-free dark background behind it
    map.getContainer().dataset.mode = mode;
    return mode;
  }

  function create(container, opts) {
    const map = new maplibregl.Map({
      container,
      style: buildStyle(),
      center: opts.center,
      zoom: opts.zoom || 15,
      pitch: 0,
      maxPitch: 75,
      attributionControl: false,
      fadeDuration: 150,
      dragRotate: true,
      pitchWithRotate: true,
      renderWorldCopies: false
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
    // start collapsed (just the small info icon)
    const attrib = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
    if (attrib) {
      attrib.classList.remove('maplibregl-compact-show');
      attrib.removeAttribute('open');
      const btn = attrib.querySelector('.maplibregl-ctrl-attrib-button');
      if (btn) btn.addEventListener('click', () => attrib.classList.toggle('attrib-open'));
    }
    map.once('load', () => setMode(map, getMode()));
    return map;
  }

  window.SRMap = { create, setMode, getMode, MODES };
})();
