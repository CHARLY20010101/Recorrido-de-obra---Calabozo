// Recorrido de Obra: mapa del eje, progresiva en vivo, avisos y observaciones.
import { Eje, latLonAUtm, utmALatLon, fmtProg, parseProg, fmtLado, fmtLadoProg } from './geo.js';
import { kv, obsDB, uid } from './store.js';
import { api, leerEnlace, irAGoogle, leerRegreso, ErrorServidor } from './api.js';
import { leerExif, reducir } from './fotos.js';
import { iconoElemento, iconoPunto, iconoUsuario, miniTipo, svgPunto, SITUACION, SEGUIMIENTO, distintivo } from './iconos.js';
import { leerSecciones, seccionEn, svgSeccion } from './seccion.js';
import { abrirCamara, componer, ESTILO_BASE } from './camara.js';
import { abrirVisor, medidas, miniatura, nombreCorto } from './laminas.js';
import { svgTransversal, tipoSeccion, cotaEn, nombreFuente, colorFuente, ajustarCuneta, datosPlataforma } from './transversal.js';

const VERSION_APP = '5.5.0';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RAD = Math.PI / 180;
const EN_VIA_M = 1000; // más lejos del eje que esto, la app pasa a modo consulta (mira +)

const AJUSTES_BASE = {
  nombre: '', voz: true, vibrar: true, pantalla: true,
  cada: 100, distAviso: 50, fueraEje: 40, tipos: null, // null = todos
  fotoLogo: true, fotoMapa: true, fotoBrujula: true, // qué se imprime en las fotos
  girarMapa: true, // al seguirte en la vía, el mapa gira para que lo de adelante quede arriba
  estiloFoto: null, // opacidades del sello (null = ESTILO_BASE)
};
const CATEGORIAS = ['Calidad', 'Seguridad', 'Avance', 'Medio ambiente', 'Topografía', 'Otro'];
const ESTADOS_OBS = ['ABIERTA', 'EN PROCESO', 'LEVANTADA', 'ANULADA'];
// Etapa de cada observación (v5.5): al hacer la propuesta de diseño o al ejecutarla en obra. Las dos se guardan y se
// filtran en el mapa, en la lista y en la ficha; las registradas antes de la v5.5 son de la propuesta
const ETAPAS = { PROPUESTA: { nombre: 'Realización de la propuesta', corto: 'Propuesta', letra: '!' }, EJECUCION: { nombre: 'Ejecución de la propuesta', corto: 'Ejecución', letra: 'E' } };
const etapaDe = (o) => (String(o.etapa).toUpperCase() === 'EJECUCION' ? 'EJECUCION' : 'PROPUESTA');
const etqEtapa = (o) => `<span class="etq etapa-${etapaDe(o).toLowerCase()}">${ETAPAS[etapaDe(o)].corto}</span>`;
const enEtapa = (o) => !S.etapaVer || etapaDe(o) === S.etapaVer;
// colores según la función (agua en azules, seguridad en naranja y amarillo, tierra en ocre…), como TIPOS_BASE de Codigo.gs
const TIPOS_BASE = {
  ALC: ['Alcantarilla', '#2962ff'], BAD: ['Badén', '#00bcd4'], PTE: ['Puente / pontón', '#e53935'],
  CUN: ['Cuneta', '#29b6f6'], BAR: ['Barrera de seguridad', '#ff6d00'], DME: ['DME', '#c68a3c'],
  AGU: ['Fuente de agua', '#0d47a1'], PAT: ['Patio de máquinas', '#8e24aa'], MCA: ['MCA', '#78909c'],
  MUR: ['Muro', '#a1887f'], SEN: ['Señalización', '#ffd600'], OTR: ['Otro', '#616161'],
};

const S = {
  proyectos: [], actual: null, datos: null, eje: null, tipos: {}, elementos: [], puntos: [], secciones: [],
  laminas: [], lamCache: {}, lamURL: {}, lamSel: null, lamFirma: '', elemPend: [],
  secJuegos: [], secCache: {}, secFirma: '', transURL: null, curvas: [], actividades: [], zonas: [],
  ajustes: { ...AJUSTES_BASE }, obs: [],
  pos: null, u: null, watch: null, pausado: false, gpsError: '', enVia: false, seguir: true, sim: null, wake: null,
  hist: [], dir: 1, ultTramo: null, avisados: new Set(), fueraCont: 0, avisoFuera: false,
  audioListo: false, encuadrar: false, mkYo: null, circPrec: null,
  etapaVer: '', // etapa de las observaciones que se muestran ('' = las dos)
};
// Progresivas: el eje mide en continuo (S.u.prog, e.ini… son medidas del eje); en pantalla va la progresiva vigente,
// con la ecuación del empalme del replanteo si la hay; las hojas guardan la del expediente, única en toda la vía
const fmtKm = (m, dec = 0) => fmtProg(m == null || !S.eje ? m : S.eje.mostrar(m), dec);
const fmtKmUbic = (ini, fin) => fmtKm(ini) + (fin != null ? ' – ' + fmtKm(fin) : '');
const leerKm = (txt) => { const v = parseProg(txt); return v == null || !S.eje ? v : S.eje.medida(v); };
const deRef = (v) => (v == null || !S.eje ? v : S.eje.deExp(v)); // progresiva del expediente → medida del eje
const aRef = (m) => (m == null || !S.eje ? m : Math.round(S.eje.aExp(m) * 100) / 100);
const mObs = (o) => deRef(o.prog); // las observaciones guardan la progresiva del expediente (no se tocan las ya hechas)
const proyActual = () => S.proyectos.find((p) => p.id === S.actual);
// conexión con el servidor del proyecto, con la sesión de quien usa el teléfono
const A = () => api(proyActual(), S.sesion);
const ROL_NOMBRE = { campo: 'Campo', tecnico: 'Técnico', total: 'Acceso total', admin: 'Administrador' };
const NIVEL = { campo: 0, tecnico: 1, total: 2, admin: 3 };
const puede = (rol) => !proyActual()?.url || (NIVEL[S.sesion?.rol] ?? -1) >= NIVEL[rol];
const autorizado = () => !proyActual()?.url || S.sesion?.estado === 'AUTORIZADO';

// ================= mapa =================
const mapa = L.map('mapa', { zoomControl: false, attributionControl: true }).setView([-5.1, -78.9], 12);
// el marco del mapa recibe la mira y los controles de Leaflet: así no giran cuando el mapa gira (ver actualizarGiro)
const marco = $('#mapa-marco');
marco.classList.add('leaflet-container');
marco.appendChild($('#mira'));
// si la barra de arriba crece o se achica, el mapa recalcula su centro sin moverse del punto que mirabas
if (window.ResizeObserver) new ResizeObserver(() => mapa.invalidateSize({ animate: false })).observe(mapa.getContainer());
const capasBase = {
  'Satélite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, maxNativeZoom: 18, crossOrigin: 'anonymous', attribution: 'Imágenes © Esri, Maxar, Earthstar Geographics',
  }),
  'Calles': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, crossOrigin: 'anonymous', attribution: '© OpenStreetMap',
  }),
};
capasBase['Satélite'].addTo(mapa);
const G = {
  eje: L.layerGroup().addTo(mapa), km: L.layerGroup().addTo(mapa), cien: L.layerGroup(),
  elem: L.layerGroup().addTo(mapa), bm: L.layerGroup(), obs: L.layerGroup().addTo(mapa), yo: L.layerGroup().addTo(mapa),
};
G.marca = L.layerGroup().addTo(mapa); // punto de la ficha de progresiva abierta
G.curvas = L.layerGroup(); // PC, PI y PT de las curvas (de cerca)
// lo del expediente (su eje y la ubicación original de lo que se reubicó, cambió o eliminó): capa de referencia; el
// eje va en su propio panel para que quede debajo del vigente
mapa.createPane('ejeExp').style.zIndex = 390;
G.exp = L.layerGroup().addTo(mapa);
// zonas de trabajo (voladura de roca, tipos de suelo…), debajo de los elementos
mapa.createPane('zonas').style.zIndex = 380;
G.zonas = L.layerGroup().addTo(mapa);
// propuesta de diseño de la supervisión (paquete de secciones PROP-… con su propio eje): solo para comparar, debajo
// del eje vigente
mapa.createPane('ejeProp').style.zIndex = 395;
mapa.createPane('rotProp').style.zIndex = 590; // sus rótulos, debajo de los íconos de los elementos (600)
G.prop = L.layerGroup().addTo(mapa);
const capas = L.control.layers(capasBase, {
  'Elementos de obra': G.elem, 'Expediente (eje y ubicaciones originales)': G.exp, 'Propuesta de la supervisión (km 5-10)': G.prop, 'Zonas de trabajo': G.zonas,
  'Observaciones': G.obs, 'Puntos de control (BM)': G.bm, 'Marcas cada 100 m': G.cien, 'Curvas (PC, PI, PT)': G.curvas,
}, { position: 'topright' }).addTo(mapa);
// botón «?» con la leyenda de colores y distintivos, debajo del de capas
const BotonLeyenda = L.Control.extend({
  onAdd() {
    const b = L.DomUtil.create('button', 'leaflet-bar btn-leyenda');
    b.type = 'button'; b.title = 'Leyenda'; b.setAttribute('aria-label', 'Leyenda'); b.textContent = '?';
    L.DomEvent.disableClickPropagation(b);
    b.onclick = leyenda;
    return b;
  },
});
new BotonLeyenda({ position: 'topright' }).addTo(mapa);
L.control.zoom({ position: 'topleft' }).addTo(mapa);
L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(mapa);
marco.appendChild(mapa.getContainer().querySelector('.leaflet-control-container'));
let cienAuto = true;
mapa.on('overlayremove', (e) => { if (e.layer === G.cien) cienAuto = false; });
const zoomClases = () => {
  mapa.getContainer().classList.toggle('lejos', mapa.getZoom() < 14);
  mapa.getContainer().classList.toggle('cerca', mapa.getZoom() >= 16);
  mapa.getContainer().classList.toggle('muycerca', mapa.getZoom() >= 17);
  mapa.getContainer().classList.toggle('detalle', mapa.getZoom() >= 18);
};
mapa.on('zoomend', zoomClases);
zoomClases();
mapa.on('zoomend', () => {
  if (!cienAuto) return;
  if (mapa.getZoom() >= 16) G.cien.addTo(mapa); else G.cien.remove();
});
mapa.on('dragstart', () => { if (S.enVia) setSeguir(false); });
mapa.on('moveend', () => { if (!S.enVia) mostrarCentro(); });

// Ventanas de los elementos, puntos y observaciones con un ancho mínimo: si no, Leaflet las ajusta al texto
// y con códigos cortos (ALC36-01) los botones quedaban apretados y partidos
const POPUP = { minWidth: 260, maxWidth: 300, autoPanPadding: [16, 16] };
// En el celular un cuadro largo (situación, nota, observaciones, botones) era más alto que el mapa: se cortaba abajo
// y no se podía bajar. Su alto máximo es ahora el del mapa (menos la flecha y los márgenes) y lo que sobra se
// desplaza dentro del cuadro. Leaflet 1.9.4 lee maxHeight en _updateLayout, cada vez que el cuadro se abre o cambia.
const layoutPopup = L.Popup.prototype._updateLayout;
L.Popup.prototype._updateLayout = function () {
  if (this._map) this.options.maxHeight = Math.max(160, this._map.getSize().y - 90);
  return layoutPopup.call(this);
};

function dibujarProyecto() {
  Object.values(G).forEach((g) => g !== G.yo && g.clearLayers());
  if (!S.eje) return;
  const ll = S.ejeLL;
  // el eje del expediente, solo de referencia (se apaga en el control de capas): a rayas, debajo del vigente
  if (S.ejeRef) {
    const llE = S.ejeRef.latlngs();
    L.polyline(llE, { pane: 'ejeExp', color: '#fff', weight: 5, opacity: .7, interactive: false }).addTo(G.exp);
    L.polyline(llE, { pane: 'ejeExp', color: '#8e24aa', weight: 2.5, opacity: 1, dashArray: '8 6', interactive: false }).addTo(G.exp);
  }
  L.polyline(ll, { color: '#000', weight: 7, opacity: .55, interactive: false }).addTo(G.eje);
  L.polyline(ll, { color: '#ffd54f', weight: 4, opacity: 1, interactive: false }).addTo(G.eje);
  // franja invisible de 30 px sobre el eje: la línea de 4 px casi no se acierta con el dedo
  L.polyline(ll, { color: '#000', weight: 30, opacity: 0, className: 'toque-eje' }).addTo(G.eje)
    .on('click', (e) => fichaProgresiva(ubicarLatLon(e.latlng.lat, e.latlng.lng).prog));
  // ecuación de progresiva en el empalme del replanteo con el expediente
  for (const q of S.eje.ecuaciones) {
    L.marker(S.eje.puntoLatLon(q.m), { icon: L.divIcon({ className: '', html: `<div class="etq-ecuacion">Ecuación ${fmtProg(q.atras, 2)} = ${fmtProg(q.adelante, 2)}</div>`, iconSize: null, iconAnchor: [-8, 22] }), interactive: false }).addTo(G.km);
  }
  for (const { m, valor: p } of S.eje.rotulos(100)) {
    const pt = S.eje.puntoLatLon(m);
    if (p % 1000 === 0) {
      const menor = (p / 1000) % 5 ? 'km-menor' : '';
      // iconSize null: el recuadro toma el ancho del texto (con el tamaño fijo de Leaflet quedaba solo en la «K»)
      L.marker(pt, { icon: L.divIcon({ className: menor, html: `<div class="etq-km">Km ${p / 1000}</div>`, iconSize: null, iconAnchor: [-6, 10] }), interactive: false }).addTo(G.km);
      L.circleMarker(pt, { radius: 5, color: '#fff', weight: 2, fillColor: '#0f2a3d', fillOpacity: 1, interactive: false, className: menor }).addTo(G.km);
    } else {
      L.circleMarker(pt, { radius: 3, color: '#000', weight: 1, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(G.cien);
      L.marker(pt, { icon: L.divIcon({ className: '', html: `<div class="etq-100">${fmtProg(p)}</div>`, iconSize: null, iconAnchor: [-6, 7] }), interactive: false }).addTo(G.cien);
    }
  }
  // Elementos vigentes, con su distintivo de situación y de seguimiento. Lo que ya no está como en el expediente
  // (eliminado, o en su ubicación original si se reubicó) va en la capa «Expediente», en gris y con su distintivo.
  for (const e of S.elementos) {
    const sit = situacion(e), seg = seguimientoDe(e), anulado = sit === 'ANULADO';
    const color = colorTipo(e.tipo), off = offLado(e.lado);
    const tramo = e.fin != null && Math.abs(e.fin - e.ini) > 1;
    const capa = anulado ? G.exp : G.elem;
    // tramos: línea de color a lo largo del eje; el icono va en el punto medio
    if (tramo) L.polyline(S.eje.tramoLatLon(e.ini, e.fin, off), anulado ? { color: '#9e9e9e', weight: 5, opacity: .6, dashArray: '6 8' } : { color, weight: 6, opacity: .9 })
      .bindPopup(() => popupElemento(e), POPUP).addTo(capa);
    // obra de arte del diseño: en su cruce sobre el eje de la propuesta (ver obraDe)
    const p = tramo ? (e.ini + e.fin) / 2 : e.ini, obra = obraDe(e);
    e.capa = L.marker(obra ? utmALatLon(obra.E, obra.N, S.eje.zona, S.eje.sur) : S.eje.puntoLatLon(p, off), {
      icon: iconoElemento(e.tipo, anulado ? '#9e9e9e' : color, anulado ? 'exp' : e.pendiente ? 'pendiente' : '', sit, anulado ? null : seg),
      title: `${e.codigo} · ${e.desc} · ${SITUACION[sit].nombre}${anulado ? '' : ' · Seguimiento: ' + SEGUIMIENTO[seg].nombre}`, riseOnHover: true, zIndexOffset: anulado ? -500 : 0,
    }).bindPopup(() => popupElemento(e), POPUP).addTo(capa);
    // reubicado: su ubicación del expediente (en gris, con el tipo que tenía) y una línea hasta donde está ahora
    if (movido(e)) {
      // sobre el eje del expediente si está cargado (el replanteo lo pudo correr); si no, en su progresiva del expediente
      const offE = offLado(e.ladoExp), tramoE = e.finExp != null && Math.abs(e.finExp - e.iniExp) > 1;
      const ejeE = S.ejeRef || S.eje, enE = S.ejeRef ? (v) => v : deRef;
      const pE = ejeE.puntoLatLon(enE(tramoE ? (e.iniExp + e.finExp) / 2 : e.iniExp), offE);
      if (tramoE) L.polyline(ejeE.tramoLatLon(enE(e.iniExp), enE(e.finExp), offE), { color: '#fff', weight: 4, opacity: .9, dashArray: '6 6', interactive: false }).addTo(G.exp);
      L.polyline([pE, e.capa.getLatLng()], { color: '#fff', weight: 5, opacity: .7, interactive: false }).addTo(G.exp);
      L.polyline([pE, e.capa.getLatLng()], { color: SITUACION.REUBICADO.color, weight: 2, opacity: .95, dashArray: '4 4', interactive: false }).addTo(G.exp);
      L.marker(pE, { icon: iconoElemento(e.tipoExp || e.tipo, '#9e9e9e', 'exp', sit), title: `${e.codigo}: ubicación del expediente`, zIndexOffset: -600 })
        .bindPopup(() => popupElemento(e, true), POPUP).addTo(G.exp);
    }
  }
  dibujarZonas();
  for (const p of S.puntos) {
    p.capa = L.marker([p.lat, p.lon], { icon: iconoPunto(p.tipo, p.estado, p.codigo), title: p.codigo })
      .bindPopup(() => popupPunto(p), POPUP).addTo(G.bm);
  }
  dibujarObs();
  dibujarPropuesta();
  S.capasCurva = new Map(); // G.curvas quedó vacío arriba
  if (mapa.hasLayer(G.curvas)) dibujarCurvas();
}

// ---- puntos de control (red geodésica y BM) ----
const RUMBOS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const rumbo = (dE, dN) => { const a = (Math.atan2(dE, dN) * 180 / Math.PI + 360) % 360; return `${RUMBOS[Math.round(a / 45) % 8]} (${Math.round(a)}°)`; };
const NOMBRE_TIPO_PUNTO = { GEODESICO: 'Geodésico', BM: 'BM', PC: 'Punto de control', OTRO: 'Punto' };

function leerPuntos(datos) {
  const filas = datos.puntos?.length ? datos.puntos
    : (datos.bm || []).map((b) => ({ CODIGO: b.CODIGO, TIPO: 'BM', E: b.E, N: b.N, ESTADO: 'VIGENTE' })); // proyectos sin hoja PUNTOS
  return filas.filter((r) => r.CODIGO && r.E !== '' && r.N !== '' && !isNaN(+r.E)).map((r) => {
    const E = +r.E, N = +r.N, u = S.eje ? S.eje.ubicar(E, N) : null;
    const [lat, lon] = utmALatLon(E, N, S.eje?.zona || 17, S.eje ? S.eje.sur : true);
    return {
      codigo: String(r.CODIGO), anterior: r.CODIGO_ANTERIOR || '', tipo: String(r.TIPO || 'BM').toUpperCase(), orden: r.ORDEN || '',
      E, N, cota: r.COTA === '' || r.COTA == null ? null : +r.COTA, estado: String(r.ESTADO || 'VIGENTE').toUpperCase(),
      fuente: r.FUENTE || '', fecha: r.FECHA || '', obs: r.OBS || '', documento: r.DOCUMENTO || '', lat, lon, prog: u?.prog ?? null, off: u?.off ?? null,
    };
  }).sort((a, b) => (a.prog ?? 0) - (b.prog ?? 0));
}

// Distancia y rumbo desde tu posición (si hay GPS reciente)
function desdeMi(E, N) {
  if (!S.pos || Date.now() - S.pos.t > 30000 || S.pos.simulada) return null;
  const [e0, n0] = latLonAUtm(S.pos.lat, S.pos.lon, S.eje.zona, S.eje.sur);
  const d = Math.hypot(E - e0, N - n0);
  return { d, txt: `${d < 1000 ? Math.round(d) + ' m' : (d / 1000).toFixed(2) + ' km'} al ${rumbo(E - e0, N - n0)}` };
}

const etqEstadoPunto = (e) => `<span class="etq ${e === 'VIGENTE' ? 'ok' : e === 'OBSERVADO' ? 'mal' : ''}">${esc(e)}</span>`;

function popupPunto(p) {
  const d = document.createElement('div'), mi = desdeMi(p.E, p.N);
  d.innerHTML = `<h3><span class="ico-punto">${svgPunto(p.tipo, p.estado, 18)}</span> ${esc(p.codigo)}</h3>${esc(NOMBRE_TIPO_PUNTO[p.tipo] || p.tipo)}${p.orden ? ` · ${esc(p.orden)}` : ''} ${etqEstadoPunto(p.estado)}
    ${p.obs ? `<p class="ayuda">${esc(p.obs)}</p>` : ''}${p.anterior ? `<div class="ayuda">También: ${esc(p.anterior)}</div>` : ''}
    <div style="font-variant-numeric:tabular-nums;margin-top:4px">E ${p.E.toFixed(3)} · N ${p.N.toFixed(3)}${p.cota != null ? `<br>Cota ${p.cota.toFixed(3)} m` : ''}</div>
    ${p.prog != null ? `<div>Km ${fmtKm(p.prog)} · ${fmtLadoProg(p.off)} del eje</div>` : ''}
    ${mi ? `<div><b>Estás a ${mi.txt}</b></div>` : ''}
    ${p.documento ? `<div class="ayuda">Según: <b>${esc(p.documento)}</b></div>` : ''}
    <div class="fila" style="margin-top:6px"><button class="btn crece" data-a="copiar">Copiar coordenadas</button>${p.prog != null ? '<button class="btn crece" data-a="ficha">Ficha Km</button>' : ''}</div>
    ${proyActual()?.url ? '<div class="fila" style="margin-top:6px"><button class="btn crece" data-a="hist">🕘 Historial</button></div>' : ''}`;
  d.querySelector('[data-a="hist"]')?.addEventListener('click', () => { mapa.closePopup(); verHistorialDatos('PUNTOS', p.codigo, p.codigo); });
  d.querySelector('[data-a="copiar"]').onclick = async () => {
    const t = `${p.codigo}\tE ${p.E.toFixed(4)}\tN ${p.N.toFixed(4)}${p.cota != null ? `\tZ ${p.cota.toFixed(4)}` : ''}`;
    try { await navigator.clipboard.writeText(t); mostrarAviso('Coordenadas copiadas', 'info'); } catch { mostrarAviso(t, 'info'); }
  };
  d.querySelector('[data-a="ficha"]')?.addEventListener('click', () => { mapa.closePopup(); fichaProgresiva(p.prog); });
  return d;
}

function pantallaPuntos() {
  let filtro = '';
  const c = hoja('Puntos de control', `
    <input id="pc-txt" type="search" placeholder="Buscar código (nuevo o anterior)">
    <div class="chips" id="pc-f" style="margin:10px 0"><button class="sel" data-f="">Todos</button><button data-f="GEODESICO">Geodésicos</button><button data-f="BM">BM</button><button data-f="OBSERVADO">Observados</button></div>
    <div id="pc-lista"></div>`);
  const pintar = () => {
    const q = c.querySelector('#pc-txt').value.trim().toLowerCase();
    const lst = S.puntos.filter((p) => (!filtro || p.tipo === filtro || p.estado === filtro) && (!q || (p.codigo + ' ' + p.anterior).toLowerCase().includes(q)));
    c.querySelector('#pc-lista').innerHTML = lst.map((p) => {
      const mi = desdeMi(p.E, p.N);
      return `<button class="item" data-c="${esc(p.codigo)}">
        <span class="ico-punto">${svgPunto(p.tipo, p.estado, 22)}</span>
        <span><span class="t">${esc(p.codigo)}</span>${p.anterior ? ` <span class="s">(${esc(p.anterior)})</span>` : ''}<br>
        <span class="s">${p.cota != null ? `Cota ${p.cota.toFixed(3)} · ` : ''}${p.prog != null ? `Km ${fmtKm(p.prog)} ${fmtLadoProg(p.off)}` : ''}</span>${mi ? `<br><span class="s"><b>${mi.txt}</b></span>` : ''}</span>
        <span class="der">${etqEstadoPunto(p.estado)}</span></button>`;
    }).join('') || '<p class="ayuda">No hay puntos con ese filtro.</p>';
    c.querySelectorAll('.item').forEach((b) => b.onclick = () => {
      const p = S.puntos.find((x) => x.codigo === b.dataset.c);
      cerrarHoja(); setSeguir(false); G.bm.addTo(mapa);
      mapa.setView([p.lat, p.lon], 17);
      setTimeout(() => p.capa?.openPopup(), 300);
    });
  };
  c.querySelector('#pc-txt').oninput = pintar;
  c.querySelectorAll('#pc-f button').forEach((b) => b.onclick = () => { filtro = b.dataset.f; c.querySelectorAll('#pc-f button').forEach((x) => x.classList.toggle('sel', x === b)); pintar(); });
  pintar();
}

// ---- curvas horizontales (hoja CURVAS, de los arcos del eje del plano clave) ----
function leerCurvas(datos) {
  const n = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
  return (datos.curvas || []).map((r) => {
    const c = {
      n: n(r.N), pc: n(r.PROG_PC), pi: n(r.PROG_PI), pt: n(r.PROG_PT), izq: String(r.SENTIDO || '').toUpperCase().startsWith('I'),
      R: n(r.R), delta: n(r.DELTA), T: n(r.T), Lc: n(r.LC), E: n(r.E), cuerda: n(r.CUERDA), M: n(r.M), tAntes: n(r.TANGENTE_ANTES),
      piE: n(r.PI_E), piN: n(r.PI_N), pcE: n(r.PC_E), pcN: n(r.PC_N), ptE: n(r.PT_E), ptN: n(r.PT_N), obs: r.OBS || '', documento: r.DOCUMENTO || '',
    };
    // con replanteo, la hoja trae la progresiva vigente (puede repetirse en la ecuación): el PC se ubica por sus
    // coordenadas y el PI y el PT a la misma distancia que en la hoja
    if (S.eje?.conReplanteo && c.pc != null && c.pcE != null) {
      const m = S.eje.ubicar(c.pcE, c.pcN, S.eje.medida(c.pc)).prog, d = m - c.pc;
      c.pc = m; c.pi = c.pi == null ? null : c.pi + d; c.pt = c.pt == null ? null : c.pt + d;
    }
    return c;
  }).filter((c) => c.pc != null && c.pt != null && c.R).sort((a, b) => a.pc - b.pc);
}
const curvaDe = (prog) => S.curvas.find((c) => prog >= c.pc - 0.5 && prog <= c.pt + 0.5) || null;
const fmtGrados = (g) => { const t = Math.round(g * 3600); return `${Math.floor(t / 3600)}°${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}'${String(t % 60).padStart(2, '0')}"`; };
const m2 = (v) => (v == null ? '—' : v.toFixed(2) + ' m');

function tablaCurva(c) {
  return `<table class="tabla">
    <tr><td>PC (inicio de curva)</td><td>Km ${fmtKm(c.pc, 2)}</td></tr>
    <tr><td>PI (cruce de tangentes)</td><td>Km ${fmtKm(c.pi, 2)}</td></tr>
    <tr><td>PT (fin de curva)</td><td>Km ${fmtKm(c.pt, 2)}</td></tr>
    <tr><td>Radio (R)</td><td>${m2(c.R)}</td></tr>
    <tr><td>Deflexión (Δ)</td><td>${fmtGrados(c.delta)} ${c.izq ? 'izq.' : 'der.'}</td></tr>
    <tr><td>Tangente (T)</td><td>${m2(c.T)}</td></tr>
    <tr><td>Longitud de curva (Lc)</td><td>${m2(c.Lc)}</td></tr>
    <tr><td>Externa (E)</td><td>${m2(c.E)}</td></tr>
    <tr><td>Cuerda (C)</td><td>${m2(c.cuerda)}</td></tr>
    <tr><td>Flecha (M)</td><td>${m2(c.M)}</td></tr>
    <tr><td>Tangente antes de la curva</td><td>${m2(c.tAntes)}</td></tr>
    ${c.piE != null ? `<tr><td>Coordenadas del PI</td><td>E ${c.piE.toFixed(3)}<br>N ${c.piN.toFixed(3)}</td></tr>` : ''}
  </table>${c.obs ? `<p class="ayuda">${esc(c.obs)}.</p>` : ''}${c.documento ? `<p class="ayuda">Según: <b>${esc(c.documento)}</b></p>` : ''}`;
}

// En el mapa, de cerca: las tangentes a rayas hasta el PI y las marcas del PC y el PT. Solo las curvas cercanas a la
// vista, para no cargar el teléfono con las 546 de la obra. Cada curva se dibuja una vez y se quita cuando queda lejos:
// antes se borraban y redibujaban todas en cada movimiento del mapa (cada segundo al seguirte con el GPS, o cuando el
// mapa se corría para mostrar el cuadro), y el cuadro de un PI se cerraba apenas se abría.
let curvasAuto = true;
mapa.on('overlayremove', (e) => { if (e.layer === G.curvas) curvasAuto = false; });
mapa.on('zoomend', () => { if (!curvasAuto) return; if (mapa.getZoom() >= 16) G.curvas.addTo(mapa); else G.curvas.remove(); });
mapa.on('moveend zoomend overlayadd', () => { if (mapa.hasLayer(G.curvas)) dibujarCurvas(); });
S.capasCurva = new Map(); // N de la curva → su grupo de capas en el mapa

function popupCurva(c) {
  const d = document.createElement('div');
  d.innerHTML = `<h3>Curva ${c.n} · a la ${c.izq ? 'izquierda' : 'derecha'}</h3>${tablaCurva(c)}
    <div class="fila"><button class="btn crece" data-a="ficha">Ficha en el PC</button>${proyActual()?.url ? '<button class="btn crece" data-a="hist">🕘 Historial</button>' : ''}</div>`;
  d.querySelector('[data-a="ficha"]').onclick = () => { mapa.closePopup(); fichaProgresiva(c.pc + Math.min(1, c.Lc / 2)); };
  d.querySelector('[data-a="hist"]')?.addEventListener('click', () => { mapa.closePopup(); verHistorialDatos('CURVAS', c.n, `curva ${c.n}`); });
  return d;
}

function capaCurva(c) {
  const g = L.layerGroup(), [pi, pc, pt] = c.ll;
  L.polyline([pc, pi, pt], { color: '#fff', weight: 1.5, opacity: .9, dashArray: '5 5', interactive: false }).addTo(g);
  for (const [p, t] of [[pc, 'PC'], [pt, 'PT']]) {
    // el PC y el PT también abren el cuadro de la curva
    L.circleMarker(p, { radius: 6, color: '#111', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindPopup(() => popupCurva(c), POPUP).addTo(g);
    L.marker(p, { icon: L.divIcon({ className: '', html: `<div class="etq-curva">${t}-${c.n}</div>`, iconSize: null, iconAnchor: [-8, 8] }), interactive: false }).addTo(g);
  }
  L.marker(pi, { icon: L.divIcon({ className: 'mk-pi-cont', html: `<div class="mk-pi"></div><div class="etq-pi">PI-${c.n} · R ${Math.round(c.R)}</div>`, iconSize: [28, 28], iconAnchor: [14, 14], popupAnchor: [0, -10] }) })
    .bindPopup(() => popupCurva(c), POPUP).addTo(g);
  return g;
}

function dibujarCurvas() {
  if (!S.eje || !S.curvas.length || mapa.getZoom() < 15) { G.curvas.clearLayers(); S.capasCurva.clear(); return; }
  const vista = mapa.getBounds().pad(0.5), lejos = mapa.getBounds().pad(1.5);
  const ll = (E, N) => utmALatLon(E, N, S.eje.zona, S.eje.sur);
  for (const c of S.curvas) {
    if (c.piE == null) continue;
    c.ll ||= [ll(c.piE, c.piN), ll(c.pcE, c.pcN), ll(c.ptE, c.ptN)];
    const g = S.capasCurva.get(c.n);
    if (!g && c.ll.some((p) => vista.contains(p))) {
      const nueva = capaCurva(c);
      S.capasCurva.set(c.n, nueva); G.curvas.addLayer(nueva);
    } else if (g && !c.ll.some((p) => lejos.contains(p)) && !g.getLayers().some((x) => x.isPopupOpen?.())) {
      G.curvas.removeLayer(g); S.capasCurva.delete(c.n);
    }
  }
}

// ---- ficha de progresiva: sección transversal, sección típica, curva, elementos, puntos y observaciones ----
// Sin la hoja CURVAS: curvatura aproximada por el círculo que pasa por tres puntos del eje (±20 m)
function curvaEn(prog) {
  const a = S.eje.punto(Math.max(prog - 20, S.eje.inicio)), b = S.eje.punto(prog), c = S.eje.punto(Math.min(prog + 20, S.eje.fin));
  const cruz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(cruz) < 1e-6) return { recta: true };
  const R = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]) * Math.hypot(a[0] - c[0], a[1] - c[1]) / (2 * Math.abs(cruz));
  return R > 400 ? { recta: true, R } : { R, lado: cruz > 0 ? 'LI' : 'LD' }; // giro antihorario = curva a la izquierda
}

function fichaProgresiva(prog) {
  if (!S.eje || prog == null) return;
  prog = Math.min(Math.max(prog, S.eje.inicio), S.eje.fin);
  const [E, N] = S.eje.punto(prog), pt = utmALatLon(E, N, S.eje.zona, S.eje.sur);
  G.marca.clearLayers();
  L.circleMarker(pt, { radius: 11, color: '#ffb300', weight: 4, fill: false, interactive: false }).addTo(G.marca);
  const sec = seccionEn(S.secciones, prog), cv = curvaDe(prog);
  // la curva exacta de la hoja CURVAS (o la aproximada si no está cargada): sentido y radio para el sobreancho
  const curva = S.curvas.length ? (cv ? { R: cv.R, lado: cv.izq ? 'LI' : 'LD' } : { recta: true }) : curvaEn(prog);
  const antes = S.curvas.filter((c) => c.pt < prog).at(-1), despues = S.curvas.find((c) => c.pc > prog);
  const elems = S.elementos.map((e) => {
    const a = Math.min(e.ini, e.fin ?? e.ini), b = Math.max(e.ini, e.fin ?? e.ini);
    return { e, d: prog < a ? a - prog : prog > b ? b - prog : 0 };
  }).filter((x) => Math.abs(x.d) <= 150).sort((x, y) => Math.abs(x.d) - Math.abs(y.d));
  const ptos = S.puntos.map((p) => ({ p, d: Math.hypot(p.E - E, p.N - N) })).sort((x, y) => x.d - y.d).slice(0, 3);
  const obsCerca = S.obs.filter((o) => o.estado !== 'ANULADA' && Math.abs(mObs(o) - prog) <= 200);
  const obs = obsCerca.filter(enEtapa).sort((x, y) => Math.abs(mObs(x) - prog) - Math.abs(mObs(y) - prog));
  const mi = desdeMi(E, N);
  const total = sec ? sec.capas.reduce((s, c) => s + c.cm, 0) : 0;

  // en el tramo del replanteo, la progresiva del expediente que corresponde (la de sus planos y secciones)
  const pExp = S.eje.aExp(prog), conExp = Math.abs(pExp - S.eje.mostrar(prog)) > 0.5;
  const c = hoja(`Km ${fmtKm(prog)}`, `
    <div class="ficha-cab"><span class="ayuda">E ${E.toFixed(1)} · N ${N.toFixed(1)}${conExp ? `<br>Expediente: Km ${fmtProg(pExp)}` : ''}${mi ? `<br><b>Estás a ${mi.txt}</b>` : ''}</span>
      <span class="pasos"><button data-p="-100">◀ 100</button><button data-p="-20">◀ 20</button><button data-p="20">20 ▶</button><button data-p="100">100 ▶</button></span></div>

    <h3 class="ficha-t">Sección transversal</h3>
    <div id="fk-desliz"><div class="desliz-cab"><span>◀ atrás</span><b id="fk-desliz-km">Km ${fmtKm(prog)}</b><span>adelante ▶</span></div>
      <input type="range" class="trans-desliz" id="fk-desliz-r" min="${Math.max(S.eje.inicio, prog - 300)}" max="${Math.min(S.eje.fin, prog + 300)}" step="5" value="${prog}"
        aria-label="Mover el corte a lo largo del eje"></div>
    <div id="fk-trans"></div>

    <h3 class="ficha-t ficha-t-ayuda">Sección típica y paquete estructural<button class="btn-ayuda" id="fk-tipos" aria-label="¿Qué sección típica corresponde?">?</button></h3>
    <div id="fk-lam"></div>
    ${sec ? `<table class="tabla">
        <tr><td>Calzada</td><td>${(2 * sec.carril).toFixed(2)} m (2 × ${sec.carril.toFixed(2)})</td></tr>
        <tr><td>Bermas</td><td>2 × ${sec.berma.toFixed(2)} m</td></tr>
        <tr><td>Plataforma</td><td>${(2 * (sec.carril + sec.berma)).toFixed(2)} m</td></tr>
        <tr><td>Bombeo</td><td>${sec.bombeo} %</td></tr>
        ${sec.cunetaAncho ? `<tr><td>Cuneta</td><td>${sec.cunetaAncho.toFixed(2)} × ${(sec.cunetaProf || 0).toFixed(2)} m</td></tr>` : ''}
        ${sec.capas.map((k) => `<tr><td>${esc(k.nombre)}</td><td>${String(k.cm).replace('.', ',')} cm</td></tr>`).join('')}
        <tr class="total"><td>Espesor total del paquete</td><td>${String(Math.round(total * 10) / 10).replace('.', ',')} cm</td></tr>
        ${sec.taludCorte ? `<tr><td>Talud de corte</td><td style="white-space:normal">${esc(sec.taludCorte)}</td></tr>` : ''}
        ${sec.taludRelleno ? `<tr><td>Talud de relleno</td><td style="white-space:normal">${esc(sec.taludRelleno)}</td></tr>` : ''}
      </table>
      ${sec.obs ? `<p class="ayuda">${esc(sec.obs)}</p>` : ''}
      <p class="ayuda">${esc(sec.nombre)}${sec.fuente ? ` · Fuente: ${esc(sec.fuente)}` : ''}.</p>`
      : '<p class="ayuda">El proyecto aún no tiene cargada la sección típica (hoja SECCION_TIPICA).</p>'}

    <h3 class="ficha-t">Curva horizontal</h3>
    ${cv ? `<div class="aviso-linea">Curva <b>${cv.n}</b> hacia la <b>${cv.izq ? 'izquierda' : 'derecha'}</b> · R = <b>${m2(cv.R)}</b>. El sobreancho va al lado interno (<b>${cv.izq ? 'LI' : 'LD'}</b>).</div>
        ${tablaCurva(cv)}`
      : S.curvas.length ? `<p>Tramo en tangente (recta).</p><table class="tabla">
          ${antes ? `<tr><td>Curva anterior: ${antes.n} (R ${Math.round(antes.R)} m)</td><td>PT a ${Math.round(prog - antes.pt)} m atrás</td></tr>` : ''}
          ${despues ? `<tr><td>Siguiente: curva ${despues.n} (R ${Math.round(despues.R)} m, ${despues.izq ? 'izq.' : 'der.'})</td><td>PC a ${Math.round(despues.pc - prog)} m</td></tr>` : ''}
        </table>`
      : curva.recta ? '<p>Tramo en recta (o curva muy amplia).</p>'
        : `<div class="aviso-linea">Curva hacia la <b>${curva.lado === 'LI' ? 'izquierda' : 'derecha'}</b> · radio ≈ <b>${Math.round(curva.R)} m</b> (aproximado: falta cargar la hoja CURVAS).
           El sobreancho va al lado interno (<b>${curva.lado}</b>).</div>`}

    <h3 class="ficha-t">Elementos de obra (±150 m)</h3>
    ${elems.map(({ e, d }) => `<button class="item ${e.estado === 'ANULADO' ? 'anulado' : ''}" data-e="${S.elementos.indexOf(e)}">${miniTipo(e.tipo, e.estado === 'ANULADO' ? '#9e9e9e' : colorTipo(e.tipo))}
      <span><span class="t">${esc(e.codigo)}</span> ${situacion(e) !== 'SIN CAMBIO' ? distintivo(SITUACION[situacion(e)], 'linea') : ''}${situacion(e) !== 'ANULADO' && seguimientoDe(e) !== 'PENDIENTE' ? distintivo(SEGUIMIENTO[seguimientoDe(e)], 'seg linea') : ''}<br><span class="s">${esc(e.desc)}</span></span>
      <span class="der">${d === 0 ? 'aquí' : `${Math.abs(Math.round(d))} m ${d > 0 ? 'adelante' : 'atrás'}`}<br><span class="s">${e.lado || ''}</span></span></button>`).join('') || '<p class="ayuda">Ninguno en este tramo.</p>'}

    <h3 class="ficha-t">Zonas de trabajo en esta progresiva</h3>
    ${zonasEn(prog).map((z) => `<button class="item" data-z="${S.zonas.indexOf(z)}"><span class="ley-zona" style="border-color:${colorZona(z.tipo)};background:${colorZona(z.tipo)}55"></span>
      <span><span class="t">${esc(z.id)} · ${esc(nombreZona(z.tipo))}</span><br><span class="s">${esc(z.desc || '')}${z.desc ? ' · ' : ''}${esc(textoLadoZona(z))}</span></span>
      <span class="der"><span class="s">${esc(z.estado)}</span></span></button>`).join('') || '<p class="ayuda">Ninguna.</p>'}

    <h3 class="ficha-t">Puntos de control más cercanos</h3>
    ${ptos.map(({ p, d }) => `<button class="item" data-c="${esc(p.codigo)}"><span class="ico-punto">${svgPunto(p.tipo, p.estado, 22)}</span>
      <span><span class="t">${esc(p.codigo)}</span>${p.anterior ? ` <span class="s">(${esc(p.anterior)})</span>` : ''}<br>
      <span class="s">${p.cota != null ? `Cota ${p.cota.toFixed(3)} m · ` : ''}a ${Math.round(d)} m de este punto</span></span>
      <span class="der">${etqEstadoPunto(p.estado)}</span></button>`).join('') || '<p class="ayuda">El proyecto no tiene puntos de control cargados.</p>'}

    <h3 class="ficha-t">Observaciones (±200 m)</h3>
    ${obsCerca.length ? chipsEtapa(obsCerca) : ''}
    ${obs.map((o) => `<button class="item" data-o="${esc(o.id)}"><span><span class="t">${esc(o.categoria)} · Km ${fmtKm(mObs(o))}</span> ${etqEtapa(o)}<br>
      <span class="s">${esc((o.texto || '').slice(0, 70))}</span></span><span class="der"><span class="etq ${o.estado === 'LEVANTADA' ? 'ok' : 'mal'}">${esc(o.estado)}</span></span></button>`).join('') || `<p class="ayuda">${obsCerca.length ? 'Ninguna de esta etapa en este tramo.' : 'Ninguna en este tramo.'}</p>`}

    <div class="botones"><button class="btn" id="fk-mapa">Ver en el mapa</button><button class="btn primario" id="fk-obs">＋ Observación aquí</button></div>
    ${puede('tecnico') ? '<div class="botones"><button class="btn" id="fk-elem">＋ Elemento aquí</button><button class="btn" id="fk-zona">＋ Zona aquí</button></div>' : ''}`);

  c.querySelectorAll('[data-p]').forEach((b) => b.onclick = () => {
    const p = prog + +b.dataset.p;
    if (!S.enVia || !S.seguir) mapa.panTo(S.eje.puntoLatLon(Math.min(Math.max(p, S.eje.inicio), S.eje.fin)));
    fichaProgresiva(p);
  });
  c.querySelectorAll('[data-e]').forEach((b) => b.onclick = () => {
    const e = S.elementos[+b.dataset.e];
    cerrarHoja(); setSeguir(false); mapa.setView(e.capa.getLatLng(), 17); setTimeout(() => e.capa?.openPopup(), 300);
  });
  c.querySelectorAll('[data-c]').forEach((b) => b.onclick = () => {
    const p = S.puntos.find((x) => x.codigo === b.dataset.c);
    cerrarHoja(); setSeguir(false); G.bm.addTo(mapa); mapa.setView([p.lat, p.lon], 17); setTimeout(() => p.capa?.openPopup(), 300);
  });
  c.querySelectorAll('[data-o]').forEach((b) => b.onclick = () => abrirObs(b.dataset.o));
  alElegirEtapa(c, () => { const y = c.scrollTop; fichaProgresiva(prog); c.scrollTop = y; });
  c.querySelector('#fk-mapa').onclick = () => { cerrarHoja(); setSeguir(false); mapa.setView(pt, Math.max(mapa.getZoom(), 17)); };
  c.querySelector('#fk-obs').onclick = () => abrirObs(null, { prog, off: 0, fuente: 'Ficha de progresiva' });
  c.querySelector('#fk-elem')?.addEventListener('click', () => editarElemento(null, { prog }));
  c.querySelector('#fk-zona')?.addEventListener('click', () => editarZona(null, { prog }));
  c.querySelectorAll('[data-z]').forEach((b) => b.onclick = () => irAZona(S.zonas[+b.dataset.z]));
  c.querySelector('#fk-tipos').onclick = ayudaTipos;
  S.fichaProg = { prog, curva, sec, tipo: null };
  // deslizador: mueve el corte a lo largo del eje (±300 m) y la marca del mapa, sin rehacer toda la ficha
  const r = c.querySelector('#fk-desliz-r');
  let pendiente = false;
  r.oninput = () => {
    if (pendiente) return;
    pendiente = true;
    requestAnimationFrame(() => {
      pendiente = false;
      const m = +r.value;
      S.fichaProg.prog = m;
      c.querySelector('#fk-desliz-km').textContent = `Km ${fmtKm(m)}`;
      G.marca.clearLayers();
      L.circleMarker(S.eje.puntoLatLon(m), { radius: 11, color: '#ffb300', weight: 4, fill: false, interactive: false }).addTo(G.marca);
      pintarTransversal();
    });
  };
  // al soltarlo, la ficha completa de esa progresiva (elementos, curva, zonas…)
  r.onchange = () => { if (Math.abs(+r.value - prog) >= 1) fichaProgresiva(+r.value); };
  pintarTransversal();
  pintarLaminaFicha();
}

// ---- secciones transversales por tramo (expediente, línea base, replanteo…) ----
// Igual que las láminas: el servidor manda la lista y cada paquete se descarga una vez y queda en el teléfono.
function leerJuegosSecc(datos) {
  return (datos.secciones || []).filter((j) => j.clave).map((j) => ({
    // la hoja guarda las fuentes conocidas; la propuesta de la supervisión se reconoce por su clave (PROP-…)
    clave: String(j.clave), fuente: /^PROP-/i.test(String(j.clave)) ? 'PROPUESTA' : j.fuente || 'OTRO', descripcion: j.descripcion || '', documento: j.documento || '',
    ini: +j.progIni || 0, fin: +j.progFin || 0, n: +j.n || 0, actualizado: j.actualizado || '', paquete: j.paquete,
  }));
}

// lo que se guarda en el teléfono de cada paquete; la propuesta trae además su eje, curvas, rasante (PIV) y obras de arte
// (v: 2 = guardado con esos datos; una propuesta que bajó una app anterior a la 5.5 se vuelve a descargar)
const delPaquete = (j, q) => ({ v: 2, actualizado: j.actualizado, secciones: q.secciones, eje: q.eje, curvas: q.curvas, perfil: q.perfil, obras: q.obras });
let secCola = Promise.resolve();
const colaSecciones = () => { secCola = secCola.then(prepararSecciones).catch(() => {}); };
async function prepararSecciones() {
  const p = proyActual();
  if (!p) return;
  const id = p.id, lista = S.secJuegos;
  const guardadas = (await kv.get('secc:' + id)) || {};
  let cambio = false;
  // proyecto de archivo: los paquetes vienen dentro del archivo
  for (const j of lista) if (j.paquete && guardadas[j.clave]?.actualizado !== j.actualizado) { guardadas[j.clave] = delPaquete(j, j.paquete); cambio = true; }
  for (const k of Object.keys(guardadas)) if (!lista.some((j) => j.clave === k)) { delete guardadas[k]; cambio = true; }
  if (cambio) await kv.set('secc:' + id, guardadas);
  if (S.actual !== id) return;
  S.secCache = guardadas;
  conPropuesta();
  refrescarFichaSecciones();
  if (!p.url || !navigator.onLine || !autorizado()) return;
  for (const j of lista) {
    if (guardadas[j.clave]?.actualizado === j.actualizado && (j.fuente !== 'PROPUESTA' || guardadas[j.clave].v === 2)) continue;
    try {
      const r = await A().llamar('secciones', { clave: j.clave });
      if (S.actual !== id) return;
      const paq = JSON.parse(r.datos);
      guardadas[j.clave] = delPaquete(j, paq);
      await kv.set('secc:' + id, guardadas);
      S.secCache = guardadas;
      if (j.fuente === 'PROPUESTA') conPropuesta();
      refrescarFichaSecciones();
    } catch (e) { if (!(await manejarAcceso(e))) refrescarFichaSecciones('No se pudieron descargar las secciones: ' + e.message); return; }
  }
}

// Sección más cercana de cada fuente (a menos de 15 m); la del expediente va primero. Las del expediente van con
// sus progresivas (se buscan con la progresiva del expediente de ese punto); las demás, con la progresiva vigente.
// m = medida del eje de la sección encontrada
function seccionesEn(prog) {
  const mejor = {};
  for (const j of S.secJuegos) {
    if (j.fuente === 'PROPUESTA') continue; // va con su propio eje: ver propuestaEn
    const g = S.secCache[j.clave], delExp = j.fuente === 'EXPEDIENTE';
    const pj = delExp ? S.eje.aExp(prog) : S.eje.mostrar(prog);
    if (!g || pj < j.ini - 20 || pj > j.fin + 20) continue;
    const a = g.secciones;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].p < pj) lo = m + 1; else hi = m; }
    for (const s of [a[lo - 1], a[lo]]) {
      if (!s || Math.abs(s.p - pj) > 15) continue;
      if (!mejor[j.fuente] || Math.abs(s.p - pj) < Math.abs(mejor[j.fuente].s.p - pj)) {
        mejor[j.fuente] = { fuente: j.fuente, juego: j, s, m: delExp ? S.eje.deExp(s.p) : S.eje.medida(s.p, prog > S.eje.medida(s.p) + 30) };
      }
    }
  }
  // primero la del replanteo (donde lo hay manda: es el diseño vigente) y luego la del expediente; las demás fuentes
  // (línea base, control) se comparan por su terreno. Con la del replanteo no se superpone el terreno del expediente:
  // es otro eje, su sección no cae en la misma línea.
  const orden = { REPLANTEO: 0, EXPEDIENTE: 1 };
  const r = Object.values(mejor).sort((x, y) => (orden[x.fuente] ?? 2) - (orden[y.fuente] ?? 2));
  return r[0]?.fuente === 'REPLANTEO' ? r.filter((x) => x.fuente !== 'EXPEDIENTE') : r;
}

// ---- propuesta de diseño de la supervisión (paquetes PROP-…): su propio eje, sus progresivas y sus secciones ----
// Es otro trazo y no cambia nada de lo vigente (eje, progresivas, elementos): se dibuja aparte y, en la ficha, cada
// punto del eje vigente se proyecta sobre el eje propuesto para mostrar su sección más cercana.
const COLOR_PROP = '#ef6c00';
const ejesProp = new Map();
function ejeProp(j) {
  const g = S.secCache[j.clave];
  if (!S.eje || !g?.eje?.length || !g.secciones?.length) return null;
  const k = j.clave + '|' + j.actualizado;
  if (!ejesProp.has(k)) ejesProp.set(k, new Eje(g.eje, S.eje.zona, S.eje.sur));
  return ejesProp.get(k);
}
// al llegar la propuesta: sus obras de arte fijan dónde cruzan las del mapa (ver obraDe), así que se redibujan
const conPropuesta = () => (S.elementos.some(obraDe) ? dibujarProyecto() : dibujarPropuesta());
const juegosProp = () => S.secJuegos.filter((j) => j.fuente === 'PROPUESTA' && ejeProp(j));

function dibujarPropuesta() {
  G.prop.clearLayers();
  for (const j of juegosProp()) {
    const ej = ejeProp(j), ll = ej.latlngs();
    L.polyline(ll, { pane: 'ejeProp', color: '#fff', weight: 6, opacity: .75, interactive: false }).addTo(G.prop);
    L.polyline(ll, { pane: 'ejeProp', color: COLOR_PROP, weight: 3, opacity: 1, dashArray: '10 7', interactive: false }).addTo(G.prop);
    // franja para tocarla con el dedo: abre la ficha de esa progresiva con la sección de la propuesta
    L.polyline(ll, { pane: 'ejeProp', color: '#000', weight: 24, opacity: 0 }).addTo(G.prop)
      .on('click', (e) => { S.vistaSec = 'prop'; fichaProgresiva(ubicarLatLon(e.latlng.lat, e.latlng.lng).prog); });
    for (const { m, valor } of ej.rotulos(500)) {
      L.marker(ej.puntoLatLon(m), { icon: L.divIcon({ className: 'prop-km', html: `<div class="etq-prop">P ${fmtProg(valor)}</div>`, iconSize: null, iconAnchor: [-6, -6] }), interactive: false }).addTo(G.prop);
    }
    const { curvas = [], obras = [] } = S.secCache[j.clave];
    // curvas: rótulo en el centro del arco, solo de cerca; en rojo las de velocidad señalizada menor a 30 km/h
    for (const k of curvas) {
      L.marker(ej.puntoLatLon((k.pc + k.pt) / 2), { pane: 'rotProp', icon: L.divIcon({ className: 'prop-curva', html: `<div class="etq-prop-curva${k.v < 30 ? ' lenta' : ''}">${esc(k.n)} R${+k.R.toFixed(1)}${k.v < 30 ? ` · ${k.v} km/h` : ''}</div>`, iconSize: null, iconAnchor: [-4, 22] }), interactive: false }).addTo(G.prop);
    }
    // obras de arte del diseño: el punto del cruce y su código; al tocarlo, sus datos
    for (const o of obras) {
      const pt = utmALatLon(o.E, o.N, S.eje.zona, S.eje.sur), abrir = () => popupObra(o);
      L.circleMarker(pt, { pane: 'ejeProp', radius: 5, color: '#fff', weight: 2, fillColor: COLOR_PROP, fillOpacity: 1 }).bindPopup(abrir, POPUP).addTo(G.prop);
      L.marker(pt, { pane: 'rotProp', icon: L.divIcon({ className: 'prop-obra', html: `<div class="etq-prop-obra">${esc(o.q)}</div>`, iconSize: null, iconAnchor: [-18, 8] }), title: `${o.q} · ${o.desc}` }).bindPopup(abrir, POPUP).addTo(G.prop);
    }
  }
}

// Obra de arte del diseño que corresponde a un elemento de la app: el cruce está sobre el eje propuesto, no sobre el
// vigente. Solo si el elemento ya se reubicó frente a ese cruce (a menos de 15 m)
function obraDe(e) {
  if (!S.eje || e.estado === 'ANULADO') return null;
  for (const j of S.secJuegos) {
    const o = j.fuente === 'PROPUESTA' && S.secCache[j.clave]?.obras?.find((x) => x.elem === e.codigo);
    if (o) return Math.abs(S.eje.ubicar(o.E, o.N, e.ini).prog - e.ini) <= 15 ? o : null;
  }
  return null;
}

// Datos de una obra de arte del diseño: cauce, rasante y altura entre los dos
const alturaObra = (o) => {
  const h = o.rasante - o.cauce;
  if (o.cond === 'En corte') return { txt: `La rasante va en corte, ${Math.abs(h).toFixed(2)} m ${h < 0 ? 'bajo' : 'sobre'} el cauce`, mal: false };
  return { txt: `${h.toFixed(2)} m (mínima ${o.hmin.toFixed(2)} m)${o.cond === 'Cumple' ? '' : ' · <b>le falta altura</b>'}`, mal: o.cond !== 'Cumple' };
};
function popupObra(o) {
  const d = document.createElement('div'), a = alturaObra(o), e = S.elementos.find((x) => x.codigo === o.elem);
  const v = S.eje.ubicar(o.E, o.N, S.eje.medida(o.p));
  d.innerHTML = `<h3>${esc(o.q)} · ${esc(o.desc)}</h3><b>Km ${fmtProg(o.p, 2)}</b> de la propuesta<br><span class="ayuda">frente al Km ${fmtKm(v.prog)} del replanteo vigente</span>
    <table class="tabla" style="margin-top:6px"><tr><td>Cauce</td><td>${o.cauce.toFixed(2)}</td></tr><tr><td>Rasante</td><td>${o.rasante.toFixed(2)}</td></tr>
    <tr><td>Del cauce a la rasante</td><td style="white-space:normal${a.mal ? ';color:var(--mal)' : ''}">${a.txt}</td></tr>${e ? `<tr><td>En la app</td><td>${esc(e.codigo)}</td></tr>` : ''}</table>
    <div class="fila" style="margin-top:8px"><button class="btn primario crece" data-a="obs">＋ Observación</button><button class="btn crece" data-a="ficha">Ficha Km</button></div>`;
  d.querySelector('[data-a="obs"]').onclick = () => { mapa.closePopup(); abrirObs(null, { elemento: e?.codigo || '', prog: v.prog, off: v.off, fuente: 'Obra de la propuesta' }); };
  d.querySelector('[data-a="ficha"]').onclick = () => { mapa.closePopup(); S.vistaSec = 'prop'; fichaProgresiva(v.prog); };
  return d;
}

// Sección de la propuesta frente a la medida «prog» del eje vigente: el punto del eje vigente se proyecta sobre el eje
// propuesto (cerca de la misma progresiva, para no saltar a otra curva) y se toma su sección más cercana (≤ 15 m)
function propuestaEn(prog) {
  if (!S.eje) return null;
  const [E, N] = S.eje.punto(prog);
  let mejor = null;
  for (const j of juegosProp()) {
    const ej = ejeProp(j), u = ej.ubicar(E, N, S.eje.mostrar(prog));
    // más allá de los extremos de la propuesta la proyección cae siempre en la punta: ahí ya no hay propuesta
    if (u.dist > 40 || (u.dist > 1 && (u.prog <= ej.inicio + 0.01 || u.prog >= ej.fin - 0.01))) continue;
    const a = S.secCache[j.clave].secciones;
    let lo = 0, hi = a.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].p < u.prog) lo = m + 1; else hi = m; }
    for (const i of [lo - 1, lo]) {
      const s = a[i];
      if (!s || Math.abs(s.p - u.prog) > 15) continue;
      if (!mejor || Math.abs(s.p - u.prog) < Math.abs(mejor.s.p - mejor.sp)) mejor = { juego: j, ej, s, i, secs: a, sp: u.prog };
    }
  }
  return mejor;
}

// Perfil longitudinal corto (±150 m) con el terreno y las rasantes; escala vertical exagerada para que se lea
// marcas = [{ x, t, color }]: verticales rotuladas (PIV, obras de arte)
function svgPerfil(series, centro, ancho = 300, marcas = []) {
  const x0 = centro - ancho / 2, x1 = centro + ancho / 2;
  const ss = series.map((s) => ({ ...s, pts: s.pts.filter(([x, z]) => z != null && x >= x0 && x <= x1).sort((a, b) => a[0] - b[0]) })).filter((s) => s.pts.length > 1);
  const zs = ss.flatMap((s) => s.pts.map((q) => q[1]));
  if (!zs.length) return '';
  const W = 600, H = 220, ml = 40, mr = 10, mt = 10, mb = 22;
  let z0 = Math.min(...zs), z1 = Math.max(...zs);
  const paso = [1, 2, 5, 10, 20, 50].find((k) => (z1 - z0) / k <= 6) || 100;
  z0 = Math.floor(z0 / paso) * paso; z1 = Math.ceil(z1 / paso) * paso;
  if (z1 - z0 < 2 * paso) z1 = z0 + 2 * paso;
  const X = (x) => (ml + ((x - x0) / (x1 - x0)) * (W - ml - mr)).toFixed(1), Y = (z) => (mt + ((z1 - z) / (z1 - z0)) * (H - mt - mb)).toFixed(1);
  const o = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" font-family="Arial, Helvetica, sans-serif" font-size="11"><rect width="100%" height="100%" fill="#fff"/>`];
  for (let z = z0; z <= z1 + 1e-6; z += paso) o.push(`<line x1="${ml}" x2="${W - mr}" y1="${Y(z)}" y2="${Y(z)}" stroke="#e3e7eb"/><text x="${ml - 4}" y="${(+Y(z) + 4).toFixed(1)}" text-anchor="end" fill="#555">${z.toFixed(0)}</text>`);
  for (let x = Math.ceil(x0 / 50) * 50; x <= x1; x += 50) o.push(`<line x1="${X(x)}" x2="${X(x)}" y1="${mt}" y2="${H - mb}" stroke="#e3e7eb"/><text x="${X(x)}" y="${H - 6}" text-anchor="middle" fill="#555">${fmtProg(x)}</text>`);
  o.push(`<line x1="${X(centro)}" x2="${X(centro)}" y1="${mt}" y2="${H - mb}" stroke="#ffb300" stroke-width="2"/>`);
  marcas.filter((m) => m.x > x0 && m.x < x1).forEach((m, k) => o.push(`<line x1="${X(m.x)}" x2="${X(m.x)}" y1="${mt}" y2="${H - mb}" stroke="${m.color}" stroke-dasharray="3 3"/>`,
    `<text x="${(+X(m.x) + 3).toFixed(1)}" y="${mt + 12 + (k % 3) * 12}" fill="${m.color}" font-weight="700" stroke="#fff" stroke-width="3" paint-order="stroke">${esc(m.t)}</text>`));
  for (const s of ss) o.push(`<polyline fill="none" stroke="${s.color}" stroke-width="${s.grosor || 2}"${s.raya ? ` stroke-dasharray="${s.raya}"` : ''} stroke-linejoin="round" points="${s.pts.map(([x, z]) => `${X(x)},${Y(z)}`).join(' ')}"/>`);
  o.push('</svg>');
  return o.join('');
}

// Rasantes del replanteo llevadas a las progresivas de la propuesta: cada sección del replanteo se proyecta sobre el eje
// propuesto (cerca de su progresiva, para no saltar a otra curva). pv0 y pv1: progresivas vigentes
function rasanteReplanteo(ej, pv0, pv1) {
  const pts = [];
  for (const jr of S.secJuegos.filter((x) => x.fuente === 'REPLANTEO')) {
    for (const q of S.secCache[jr.clave]?.secciones || []) {
      if (q.rs == null || q.p < pv0 || q.p > pv1) continue;
      const [E, N] = S.eje.punto(S.eje.medida(q.p)), u = ej.ubicar(E, N, q.p);
      if (u.dist <= 40 && u.prog > ej.inicio && u.prog < ej.fin) pts.push([u.prog, q.rs]);
    }
  }
  return pts.sort((a, b) => a[0] - b[0]);
}

// Perfil longitudinal completo de la propuesta, para el visor: terreno y rasante en su eje, la rasante del replanteo,
// los PIV con sus pendientes, las obras de arte, las curvas horizontales y las cotas cada 100 m. Vertical × 10
function svgPerfilCompleto(j) {
  const g = S.secCache[j.clave], ej = ejeProp(j), K = 10, secs = g.secciones.filter((q) => q.rs != null);
  const { curvas = [], obras = [], perfil: piv = [] } = g;
  const p0 = Math.floor(secs[0].p / 100) * 100, p1 = Math.ceil(secs.at(-1).p / 100) * 100;
  const rep = rasanteReplanteo(ej, p0 - 100, p1 + 250);
  const zs = secs.flatMap((q) => [q.rs, q.ct ?? q.rs]).concat(rep.map((q) => q[1]), piv.map((q) => q.z));
  const z0 = Math.floor(Math.min(...zs) / 5) * 5 - 5, z1 = Math.ceil(Math.max(...zs) / 5) * 5 + 15;
  const ml = 90, mt = 20, banda = 190, W = p1 - p0 + ml + 40, H = (z1 - z0) * K + mt + banda;
  const X = (p) => +(p - p0 + ml).toFixed(1), Y = (z) => +((z1 - z) * K + mt).toFixed(1), yb = Y(z0);
  const txt = (x, y, t, { c = '#1a1a1a', a = 'middle', s = 20, b = 400, giro = 0 } = {}) => `<text x="${x}" y="${(+y).toFixed(1)}" font-size="${s}" fill="${c}" text-anchor="${a}" font-weight="${b}" stroke="#fff" stroke-width="4" paint-order="stroke"${giro ? ` transform="rotate(${giro} ${x} ${(+y).toFixed(1)})"` : ''}>${t}</text>`;
  const linea = (pts, c, w, raya = '') => `<polyline fill="none" stroke="${c}" stroke-width="${w}" vector-effect="non-scaling-stroke"${raya ? ` stroke-dasharray="${raya}"` : ''} points="${pts.map(([p, z]) => `${X(p)},${Y(z)}`).join(' ')}"/>`;
  const cota = (p, k) => {
    const i = Math.max(secs.findIndex((q) => q.p >= p), 0), b = secs[i], a = secs[Math.max(i - 1, 0)];
    return b.p === a.p ? b[k] : a[k] + ((b[k] - a[k]) * (p - a.p)) / (b.p - a.p);
  };
  const o = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H.toFixed(0)}" width="${W}" height="${H.toFixed(0)}" font-family="Arial, Helvetica, sans-serif"><rect width="100%" height="100%" fill="#fff"/>`];
  for (let z = z0; z <= z1; z += 5) {
    o.push(`<line x1="${ml}" x2="${W - 40}" y1="${Y(z)}" y2="${Y(z)}" stroke="${z % 10 ? '#eceff1' : '#cfd8dc'}" stroke-width="1"/>`);
    if (z % 10 === 0) for (let p = p0; p < p1; p += 500) o.push(txt(X(p) - 6, Y(z) + 7, z.toFixed(0), { a: 'end', c: '#607d8b', s: 18 }));
  }
  for (let p = p0; p <= p1; p += 100) {
    o.push(`<line x1="${X(p)}" x2="${X(p)}" y1="${mt}" y2="${yb + 96}" stroke="#cfd8dc" stroke-width="1"/>`, txt(X(p), yb + 28, fmtProg(p), { b: 700 }));
    // la progresiva se repite cada 20 m de altura: así se ve también al acercarse a un tramo
    for (let z = Math.ceil(z0 / 20) * 20 + 10; z < z1; z += 20) if (p % 500) o.push(txt(X(p), Y(z) - 4, fmtProg(p), { c: '#90a4ae', s: 15 }));
    if (p < secs[0].p - 1 || p > secs.at(-1).p) continue;
    o.push(txt(X(p), yb + 58, cota(p, 'rs').toFixed(2), { c: COLOR_PROP }));
    const ct = cota(p, 'ct');
    if (Number.isFinite(ct)) o.push(txt(X(p), yb + 86, ct.toFixed(2), { c: '#c0471c' }));
  }
  o.push(txt(4, yb + 58, 'Rasante', { a: 'start', c: COLOR_PROP, s: 14, b: 700 }), txt(4, yb + 86, 'Terreno', { a: 'start', c: '#c0471c', s: 14, b: 700 }), txt(4, yb + 142, 'Curvas', { a: 'start', s: 14, b: 700 }));
  // curvas: hacia arriba las de la izquierda y hacia abajo las de la derecha, como la banda de alineamiento de los planos
  for (const k of curvas) {
    const y = yb + 138, d = k.izq ? -16 : 16, c = k.v < 30 ? '#c62828' : '#37474f';
    o.push(`<polyline fill="none" stroke="${c}" stroke-width="3" points="${X(k.pc - k.ls)},${y} ${X(k.pc)},${y + d} ${X(k.pt)},${y + d} ${X(k.pt + k.ls)},${y}"/>`,
      txt(X((k.pc + k.pt) / 2), y + (k.izq ? -20 : 32), `${esc(k.n)} R${Math.round(k.R)}`, { s: 13, c }));
  }
  o.push(linea(secs.filter((q) => q.ct != null).map((q) => [q.p, q.ct]), '#c0471c', 1.5, '6 3'));
  if (rep.length > 1) o.push(linea(rep, colorFuente('REPLANTEO'), 1.8, '8 4'));
  o.push(linea(secs.map((q) => [q.p, q.rs]), COLOR_PROP, 2.5));
  for (const q of obras) {
    const c = alturaObra(q).mal ? '#c62828' : '#2962ff', desde = Math.min(Math.max(Y(q.cauce), Y(q.rasante)) + 330, yb - 10);
    o.push(`<line x1="${X(q.p)}" x2="${X(q.p)}" y1="${Y(q.rasante)}" y2="${yb}" stroke="${c}" stroke-width="1.2" stroke-dasharray="4 4"/><circle cx="${X(q.p)}" cy="${Y(q.cauce)}" r="6" fill="${c}" stroke="#fff" stroke-width="2"/>`,
      txt(X(q.p) - 5, desde, `${esc(q.q)} · ${fmtProg(q.p, 2)} · ${esc(q.desc.replace(/^Alcantarilla (TMC )?/, ''))}`, { s: 15, b: 700, c, a: 'start', giro: -90 }));
  }
  let alto = false;
  piv.forEach((q, i) => {
    // convexa: rótulo arriba; cóncava: abajo; si el PIV anterior está pegado, más lejos para que no se encimen
    const conv = q.g2 < q.g1, y = Y(q.z);
    alto = !alto && i > 0 && q.p - piv[i - 1].p < 95 && conv === piv[i - 1].g2 < piv[i - 1].g1;
    const dy = (conv ? -58 : 62) + (alto ? (conv ? -52 : 40) : 0);
    o.push(`<circle cx="${X(q.p)}" cy="${y}" r="5" fill="#fff" stroke="#1565c0" stroke-width="2"/><line x1="${X(q.p)}" x2="${X(q.p)}" y1="${y + (conv ? -6 : 6)}" y2="${(y + dy * 0.6).toFixed(1)}" stroke="#1565c0" stroke-width="1"/>`,
      txt(X(q.p), y + dy, fmtProg(q.p, 2), { s: 14, c: '#1565c0', b: 700 }), txt(X(q.p), y + dy + 16, `${q.z.toFixed(2)}${q.L ? ` · L ${q.L}` : ''}`, { s: 14, c: '#1565c0' }));
    const sig = piv[i + 1];
    if (sig && sig.p - q.p > 45) o.push(txt(X((q.p + sig.p) / 2), Y((q.z + sig.z) / 2) - 10, `${q.g2 > 0 ? '+' : '−'}${Math.abs(q.g2).toFixed(2)} %`, { s: 16, b: 700, c: '#1565c0', giro: +(-Math.atan((q.g2 / 100) * K) * 180 / Math.PI).toFixed(1) }));
  });
  o.push('</svg>');
  const enfoques = {};
  for (let p = p0; p < p1; p += 500) {
    // cada tramo de 500 m, encuadrado en sus cotas (la banda de cotas y curvas se ve bajando o en «Todo el perfil»)
    const zt = secs.filter((q) => q.p >= p - 20 && q.p <= p + 520).flatMap((q) => [q.rs, q.ct ?? q.rs]);
    if (zt.length) enfoques[fmtProg(p)] = [X(p) - 45, Y(Math.max(...zt) + 9), 590, (Math.max(...zt) - Math.min(...zt) + 20) * K];
  }
  return { svg: o.join(''), enfoques };
}
function verPerfilCompleto(j, p = null) {
  try {
    const { svg, enfoques } = svgPerfilCompleto(j), ej = ejeProp(j);
    const k = p == null ? '' : fmtProg(Math.floor(Math.min(Math.max(p, ej.inicio), ej.fin - 1) / 500) * 500);
    abrirVisor({ titulo: 'Perfil longitudinal · propuesta', svg, enfoques, inicial: enfoques[k] ? k : '', textoTodo: 'Todo el perfil',
      nota: 'Naranja: rasante de la propuesta · marrón: terreno · verde: rasante del replanteo · azul: PIV y obras de arte (en rojo, la obra a la que le falta altura y la curva de 25 km/h). Vertical × 10.' });
  } catch (e) { mostrarAviso('No se pudo abrir el perfil: ' + e.message); }
}

// Ficha: la sección de la propuesta, su perfil (±150 m) y la comparación con el replanteo vigente en ese punto
function pintarPropuesta(c, prop, selector) {
  const { s, juego, ej, secs, i } = prop;
  const [Ep, Np] = ej.punto(s.p), v = S.eje.ubicar(Ep, Np, S.fichaProg.prog);
  const tipo = tipoSeccion(s), titulo = `Propuesta Km ${fmtProg(s.p, 2)}`;
  const dib = { fuente: 'PROPUESTA', juego, s, m: v.prog };
  const svg = svgTransversal(dib, [], { titulo }), mini = svgTransversal(dib, [], { recorte: true, titulo });
  if (S.transURL) URL.revokeObjectURL(S.transURL);
  S.transURL = URL.createObjectURL(new Blob([mini], { type: 'image/svg+xml' }));
  // la sección del replanteo frente a ese punto, para comparar cotas
  const r = seccionesEn(v.prog).find((x) => x.fuente === 'REPLANTEO');
  const rsR = r?.s.rs ?? null, ctR = r ? r.s.ct ?? cotaEn(r.s.tn, 0) : null;
  // pendiente de la rasante entre las secciones vecinas (≈ ±10 m)
  const a = secs[Math.max(i - 2, 0)], b = secs[Math.min(i + 2, secs.length - 1)];
  const pl = b.p - a.p > 1 && a.rs != null && b.rs != null ? ((b.rs - a.rs) / (b.p - a.p)) * 100 : null;
  const ct = s.ct ?? cotaEn(s.tn, 0), cr = s.cr ?? cotaEn(s.sr, 0), h = ct != null && cr != null ? ct - cr : null;
  const pf = datosPlataforma(s);
  const sg = (x, d = 2) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`;
  // perfil: terreno y rasante de la propuesta, y la rasante del replanteo llevada a las progresivas de la propuesta
  const cerca = secs.filter((q) => Math.abs(q.p - s.p) <= 160);
  const pv = S.eje.mostrar(v.prog), repPts = rasanteReplanteo(ej, pv - 200, pv + 200).filter((q) => Math.abs(q[0] - s.p) <= 160);
  // curva horizontal (con sus espirales), curva vertical y obra de arte de la propuesta en esta progresiva
  const { curvas = [], perfil: piv = [], obras = [] } = S.secCache[juego.clave];
  const kh = curvas.find((k) => s.p >= k.pc - k.ls && s.p <= k.pt + k.ls), kv2 = piv.find((q) => q.L && Math.abs(q.p - s.p) <= q.L / 2);
  const oa = obras.map((o) => ({ o, d: o.p - s.p })).filter((x) => Math.abs(x.d) <= 60).sort((x, y) => Math.abs(x.d) - Math.abs(y.d))[0];
  const marcas = [...piv.map((q) => ({ x: q.p, t: `PIV ${fmtProg(q.p)}`, color: '#1565c0' })), ...obras.map((o) => ({ x: o.p, t: o.q, color: '#2962ff' }))].sort((x, y) => x.x - y.x);
  const perfil = svgPerfil([
    { pts: cerca.map((q) => [q.p, q.ct]), color: '#c0471c', raya: '5 3', grosor: 1.5 },
    { pts: repPts, color: colorFuente('REPLANTEO'), raya: '7 4', grosor: 1.8 },
    { pts: cerca.map((q) => [q.p, q.rs]), color: COLOR_PROP, grosor: 2.5 },
  ], s.p, 300, marcas);
  c.innerHTML = `${selector}
    <button class="lam-ver trans-ver"><span class="trans-img"><img src="${S.transURL}" alt="Sección de la propuesta Km ${fmtProg(s.p, 2)}"></span>
      <span class="lam-pie"><span>Propuesta Km ${fmtProg(s.p)} · frente al Km ${fmtKm(v.prog)} vigente</span><b>⤢ Ampliar</b></span></button>
    <div class="trans-ley"><span><i class="raya" style="border-color:#c0471c"></i>Terreno</span><span><i class="linea" style="border-color:#c800c8"></i>Cuneta y talud</span>
      <span><i class="paquete"></i>Paquete</span><span><i class="h-corte"></i>Corte</span><span><i class="h-relleno"></i>Relleno</span>${s.esc ? '<span><i class="raya" style="border-color:#5d4037"></i>Escalones</span>' : ''}</div>
    <p class="aviso-sec">${esc(juego.descripcion || 'Propuesta de diseño de la supervisión (DG-2018)')}. El replanteo del contratista sigue como eje vigente, para comparar en campo.</p>
    <table class="tabla">
      <tr><td>Eje propuesto</td><td>${v.dist < 0.5 ? 'Sobre el eje vigente' : `${v.dist.toFixed(1)} m a la ${v.off < 0 ? 'izquierda (LI)' : 'derecha (LD)'} del eje vigente`}<br><span class="s">Km ${fmtProg(s.p, 2)} de la propuesta = Km ${fmtKm(v.prog, 2)} vigente</span></td></tr>
      ${oa ? `<tr><td>Obra de arte ${esc(oa.o.q)}</td><td style="white-space:normal">${esc(oa.o.desc)}<br><span class="s">${Math.abs(oa.d) < 1 ? 'aquí' : `a ${Math.abs(Math.round(oa.d))} m ${oa.d > 0 ? 'adelante' : 'atrás'}`} · cauce ${oa.o.cauce.toFixed(2)} · rasante ${oa.o.rasante.toFixed(2)}<br>${alturaObra(oa.o).txt}</span></td></tr>` : ''}
      ${curvas.length ? `<tr><td>Curva horizontal</td><td>${kh ? `${esc(kh.n)} a la ${kh.izq ? 'izquierda' : 'derecha'} · R ${m2(kh.R)}${kh.v < 30 ? ` · <b>${kh.v} km/h</b>` : ''}<br><span class="s">peralte ${(+kh.e).toFixed(1)} % · sobreancho ${m2(kh.sa)}${kh.ls ? ` · espiral ${m2(kh.ls)}` : ''}<br>PC ${fmtProg(kh.pc, 2)} · PT ${fmtProg(kh.pt, 2)}</span>` : 'En tangente'}</td></tr>` : ''}
      ${piv.length ? `<tr><td>Curva vertical</td><td>${kv2 ? `${kv2.g2 < kv2.g1 ? 'Convexa' : 'Cóncava'} · L ${m2(kv2.L)}<br><span class="s">PIV ${fmtProg(kv2.p, 2)} · cota ${kv2.z.toFixed(3)}<br>de ${sg(kv2.g1)} % a ${sg(kv2.g2)} %</span>` : 'Pendiente uniforme'}</td></tr>` : ''}
      <tr><td>Tipo de sección</td><td>${tipo === 'a nivel' ? 'A nivel' : tipo.charAt(0).toUpperCase() + tipo.slice(1)}</td></tr>
      ${pf ? `<tr><td>Plataforma (carpeta)</td><td>${pf.ancho.toFixed(2)} m<br><span class="s">LI ${Math.abs(pf.xL).toFixed(2)} · LD ${pf.xR.toFixed(2)} m</span></td></tr>
      <tr><td>Pendiente transversal</td><td>LI ${pf.pL == null ? '—' : sg(pf.pL, 1) + ' %'} · LD ${pf.pR == null ? '—' : sg(pf.pR, 1) + ' %'}<br><span class="s">− baja hacia el borde</span></td></tr>` : ''}
      <tr><td>Rasante en el eje</td><td>${fmtCota(s.rs)}${rsR != null ? `<br><span class="s">replanteo ${fmtCota(rsR)} · propuesta − replanteo ${sg(s.rs - rsR)} m</span>` : ''}</td></tr>
      <tr><td>Pendiente de la rasante</td><td>${pl == null ? '—' : sg(pl) + ' %'}<br><span class="s">+ sube en el sentido de la progresiva</span></td></tr>
      <tr><td>Cota del terreno en el eje (CT)</td><td>${fmtCota(ct)}${ctR != null ? `<br><span class="s">en el eje vigente: ${fmtCota(ctR)}</span>` : ''}</td></tr>
      <tr><td>Cota de subrasante en el eje (CR)</td><td>${fmtCota(cr)}</td></tr>
      ${h != null ? `<tr><td>En el eje, hasta la subrasante</td><td>${h >= 0 ? 'corte' : 'relleno'} ${Math.abs(h).toFixed(2)} m</td></tr>` : ''}
      <tr><td>Área de corte (AC)</td><td>${(s.ac || 0).toFixed(2)} m²${r ? `<br><span class="s">replanteo: ${(r.s.ac || 0).toFixed(2)} m²</span>` : ''}</td></tr>
      <tr><td>Área de relleno (AR)</td><td>${(s.ar || 0).toFixed(2)} m²${r ? `<br><span class="s">replanteo: ${(r.s.ar || 0).toFixed(2)} m²</span>` : ''}</td></tr>
    </table>
    ${perfil ? `<h4 class="perfil-t">Perfil longitudinal de la propuesta (±150 m)</h4><div class="perfil-prop">${perfil}</div>
    <div class="trans-ley"><span><i class="raya" style="border-color:#c0471c"></i>Terreno (eje propuesto)</span><span><i class="linea" style="border-color:${COLOR_PROP};border-top-width:2.5px"></i>Rasante propuesta</span>${repPts.length ? `<span><i class="raya" style="border-color:${colorFuente('REPLANTEO')}"></i>Rasante del replanteo</span>` : ''}</div>
    <p class="ayuda">Escala vertical exagerada. La línea amarilla es esta progresiva.</p>
    <button class="btn" id="fk-perfil" style="width:100%;margin-bottom:8px">📈 Ver el perfil completo</button>` : ''}
    <p class="ayuda">Fuente: ${esc(juego.documento || juego.descripcion || 'Propuesta de la supervisión')}.</p>`;
  c.querySelector('#fk-perfil')?.addEventListener('click', () => verPerfilCompleto(juego, s.p));
  c.querySelector('.trans-ver').onclick = () => {
    try { abrirVisor({ titulo: `Propuesta · Km ${fmtProg(s.p)}`, svg, enfoques: {}, inicial: '', textoTodo: 'Sección completa' }); }
    catch (e) { mostrarAviso('No se pudo abrir la sección: ' + e.message); }
  };
}

// Lámina de sección típica que corresponde al tipo de sección (corte, relleno o media ladera)
function laminaParaTipo(tipo) {
  const re = tipo === 'corte' ? /corte/i : tipo === 'relleno' ? /relleno/i : /ladera/i;
  return S.laminas.find((l) => l.tipo === 'SECCION_TIPICA' && re.test(l.titulo))?.clave || null;
}

// «?» de la sección típica: los tres tipos y cuándo se asigna cada uno (es la regla de tipoSeccion)
function ayudaTipos() {
  const fila = (tipo, titulo, texto) => { const k = laminaParaTipo(tipo); return `<div class="tipo-ayuda"><b>${k ? esc(k) + ' · ' : ''}${titulo}</b><br>${texto}</div>`; };
  dialogo('¿Qué sección típica corresponde?', `
    <p>La app la elige sola en cada progresiva, con las áreas de corte (AC) y de relleno (AR) de su sección transversal:</p>
    ${fila('corte', 'En corte', 'La vía va excavada en el terreno: casi todo es corte (el relleno es menos del 15 % del área).')}
    ${fila('relleno', 'En relleno', 'La vía va sobre terraplén: casi todo es relleno (más del 85 % del área).')}
    ${fila('media ladera', 'A media ladera', 'Una parte de la plataforma en corte y otra en relleno (el relleno está entre el 15 % y el 85 %). También se usa cuando la vía va casi a nivel del terreno.')}`);
}

// Recuadro sobre la pantalla con un botón «Entendido»
function dialogo(titulo, html) {
  document.querySelector('#dialogo')?.remove();
  const d = document.createElement('div');
  d.id = 'dialogo'; d.className = 'dialogo'; d.setAttribute('role', 'dialog');
  d.innerHTML = `<div class="dialogo-caja"><h3>${esc(titulo)}</h3>${html}<button class="btn primario" style="width:100%;margin-top:12px">Entendido</button></div>`;
  d.onclick = (e) => { if (e.target === d || e.target.closest('button')) d.remove(); };
  document.body.appendChild(d);
}

// Al llegar las secciones con la ficha abierta: se dibujan y se elige la lámina típica que corresponde
function refrescarFichaSecciones(error = '') {
  if (!$('#fk-trans') || !S.fichaProg) return;
  const antes = S.fichaProg.tipo;
  pintarTransversal(error);
  if (S.fichaProg.tipo !== antes) pintarLaminaFicha();
}

const fmtCota = (z) => (z == null ? '—' : z.toFixed(2));
// Elementos de obra que tocan la sección: los tramos que pasan por la progresiva (cunetas, barreras, muros…) y los
// puntuales a menos de 15 m (alcantarillas, badenes, puentes…); d > 0 = adelante en el sentido de la progresiva
function elementosEnSeccion(p) {
  return S.elementos.filter((e) => e.estado !== 'ANULADO').map((e) => {
    const a = Math.min(e.ini, e.fin ?? e.ini), b = Math.max(e.ini, e.fin ?? e.ini), tramo = e.fin != null && b - a > 1;
    return { tipo: e.tipo, codigo: e.codigo, desc: descSinLado(e.desc), lado: e.lado, tramo, d: p < a ? a - p : p > b ? b - p : 0, color: colorTipo(e.tipo) };
  }).filter((x) => (x.tramo ? x.d === 0 : Math.abs(x.d) <= 15)).sort((x, y) => Math.abs(x.d) - Math.abs(y.d));
}

function pintarTransversal(error = '') {
  const c = $('#fk-trans');
  if (!c || !S.fichaProg) return;
  const { prog } = S.fichaProg;
  // donde hay propuesta de la supervisión, dos botones: la sección vigente o la de la propuesta
  const prop = propuestaEn(prog);
  const selector = prop ? `<div class="chips vista-sec"><button data-vista="" class="${S.vistaSec === 'prop' ? '' : 'sel'}">Replanteo vigente</button>
    <button data-vista="prop" class="${S.vistaSec === 'prop' ? 'sel' : ''}"><i class="punto-color" style="background:${COLOR_PROP}"></i>Propuesta</button></div>` : '';
  const enlazar = () => c.querySelectorAll('[data-vista]').forEach((b) => b.onclick = () => { S.vistaSec = b.dataset.vista; refrescarFichaSecciones(); });
  if (prop && S.vistaSec === 'prop') { pintarPropuesta(c, prop, selector); enlazar(); return; }
  const cerca = seccionesEn(prog);
  if (!cerca.length) {
    const cubre = S.secJuegos.some((j) => j.fuente !== 'PROPUESTA' && prog >= j.ini - 20 && prog <= j.fin + 20);
    c.innerHTML = selector + `<p class="ayuda">${error ? esc(error) : !S.secJuegos.length ? 'El proyecto aún no tiene secciones transversales cargadas.'
      : cubre ? (navigator.onLine ? 'Descargando las secciones de este tramo…' : 'Las secciones de este tramo se descargarán cuando haya internet.')
        : 'No hay secciones cargadas para este tramo.'}</p>`;
    enlazar();
    return;
  }
  const pri = cerca[0], otras = cerca.slice(1), s = pri.s;
  const tipo = tipoSeccion(s);
  // la lámina típica la elige la sección (corte, relleno o media ladera); no se cambia a mano
  if (S.fichaProg.tipo !== tipo) { S.fichaProg.tipo = tipo; S.lamSel = laminaParaTipo(tipo) || S.lamSel; }
  // en la ficha, la zona de la obra; en el visor, todo el ancho levantado; con los elementos de obra y las zonas de
  // trabajo de esa progresiva
  const elementos = elementosEnSeccion(pri.m).concat(zonasEn(pri.m).flatMap((z) => (z.lado === 'AMBOS' ? ['LI', 'LD'] : [z.lado]).map((lado) => ({
    tipo: 'ZONA', codigo: z.id, desc: nombreZona(z.tipo), lado, tramo: true, d: 0, color: colorZona(z.tipo),
  }))));
  // título: la progresiva vigente; si es una sección del expediente en el tramo del replanteo, también la suya
  const kmSec = fmtKm(pri.m, 2), otraKm = Math.abs(S.eje.mostrar(pri.m) - s.p) > 0.5 ? fmtProg(s.p, 2) : '';
  const titulo = otraKm ? `Km ${kmSec} (exp. ${otraKm})` : '';
  // la cuneta del expediente, como en la sección típica: pegada a la carpeta (el plano de secciones la dejó al pie
  // del paquete); el corte se recalcula y el del plano se muestra al lado
  const tip = S.fichaProg.sec;
  const sv = pri.fuente === 'EXPEDIENTE' ? ajustarCuneta(s, { ancho: tip?.cunetaAncho || 0.75, prof: tip?.cunetaProf || 0.30 }) : s;
  const dib = { ...pri, s: sv };
  const svg = svgTransversal(dib, otras, { elementos, titulo }), mini = svgTransversal(dib, otras, { recorte: true, elementos, titulo });
  if (S.transURL) URL.revokeObjectURL(S.transURL);
  S.transURL = URL.createObjectURL(new Blob([mini], { type: 'image/svg+xml' }));
  const ct = s.ct ?? cotaEn(s.tn, 0), cr = s.cr ?? cotaEn(s.sr, 0), h = ct != null && cr != null ? ct - cr : null;
  // plataforma (de la carpeta de la sección): anchos, rasante y pendiente transversal de cada lado
  const pf = datosPlataforma(sv);
  const pend = (v) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} %`);
  // en el tramo del replanteo sin sección propia (su corredor quedó sobre un eje anterior) se ve la del expediente
  const pv = S.eje.mostrar(prog);
  const rep = S.secJuegos.filter((j) => j.fuente === 'REPLANTEO');
  const sinRep = pri.fuente !== 'REPLANTEO' && rep.length && pv >= Math.min(...rep.map((j) => j.ini)) - 20 && pv <= Math.max(...rep.map((j) => j.fin)) + 20;
  const filaOtra = (o) => {
    const z = cotaEn(o.s.tn, 0), d = z != null && ct != null ? z - ct : null;
    return `<tr><td><span class="punto-color" style="background:${colorFuente(o.fuente)}"></span>Terreno ${esc(nombreFuente(o.fuente))} en el eje</td>
      <td>${fmtCota(z)}${d != null ? ` <span class="s">(${d >= 0 ? '+' : ''}${d.toFixed(2)} m)</span>` : ''}</td></tr>
      ${o.s.ac != null ? `<tr><td>AC / AR ${esc(nombreFuente(o.fuente))}</td><td>${o.s.ac.toFixed(2)} / ${(o.s.ar || 0).toFixed(2)} m²</td></tr>` : ''}`;
  };
  c.innerHTML = `${selector}
    <button class="lam-ver trans-ver"><span class="trans-img"><img src="${S.transURL}" alt="Sección transversal Km ${kmSec}"></span>
      <span class="lam-pie"><span>Km ${fmtKm(pri.m)}${otraKm ? ` (expediente ${fmtProg(s.p)})` : ''} · ${esc(nombreFuente(pri.fuente))}${Math.abs(pri.m - prog) > 0.5 ? ` (la más cercana a ${fmtKm(prog)})` : ''}</span><b>⤢ Ampliar</b></span></button>
    <div class="trans-ley"><span><i class="raya" style="border-color:#c0471c"></i>Terreno</span><span><i class="linea" style="border-color:#c800c8"></i>Cuneta y talud</span>
      <span><i class="paquete"></i>Paquete</span><span><i class="h-corte"></i>Corte</span><span><i class="h-relleno"></i>Relleno</span>${otras.map((o) => `<span><i class="raya" style="border-color:${colorFuente(o.fuente)}"></i>${esc(nombreFuente(o.fuente))}</span>`).join('')}</div>
    ${sinRep ? '<p class="aviso-sec">El replanteo del contratista no trae una sección válida en esta progresiva (falta en su base o su corredor quedó sobre un eje anterior): se muestra la del expediente, solo de referencia.</p>' : ''}
    ${s.obs ? `<p class="aviso-sec">⚠ ${esc(s.obs)}.</p>` : ''}
    <table class="tabla">
      <tr><td>Tipo de sección</td><td>${tipo === 'a nivel' ? 'A nivel' : tipo.charAt(0).toUpperCase() + tipo.slice(1)}</td></tr>
      ${pf ? `<tr><td>Plataforma (carpeta)</td><td>${pf.ancho.toFixed(2)} m<br><span class="s">LI ${Math.abs(pf.xL).toFixed(2)} · LD ${pf.xR.toFixed(2)} m</span></td></tr>
      <tr><td>Rasante en el eje</td><td>${fmtCota(pf.z0)}</td></tr>
      <tr><td>Rasante en los bordes</td><td>LI ${fmtCota(pf.zL)} · LD ${fmtCota(pf.zR)}</td></tr>
      <tr><td>Pendiente transversal</td><td>LI ${pend(pf.pL)} · LD ${pend(pf.pR)}<br><span class="s">− baja hacia el borde</span></td></tr>` : ''}
      <tr><td>Área de corte (AC)</td><td>${(sv.ac || 0).toFixed(2)} m²${sv.acPlano != null ? `<br><span class="s">plano: ${(sv.acPlano || 0).toFixed(2)} m²</span>` : ''}</td></tr>
      ${sv.cunetas?.length ? `<tr><td>Cuneta (sección típica)</td><td>${sv.cunetas.map((x) => x.lado).join(' y ')} · pegada a la carpeta</td></tr>` : ''}
      <tr><td>Área de relleno (AR)</td><td>${(s.ar || 0).toFixed(2)} m²</td></tr>
      <tr><td>Cota del terreno en el eje (CT)</td><td>${fmtCota(ct)}</td></tr>
      <tr><td>Cota de subrasante en el eje (CR)</td><td>${fmtCota(cr)}</td></tr>
      ${h != null ? `<tr><td>En el eje, hasta la subrasante</td><td>${h >= 0 ? 'corte' : 'relleno'} ${Math.abs(h).toFixed(2)} m</td></tr>` : ''}
      ${otras.map(filaOtra).join('')}
    </table>
    <p class="ayuda">Fuente: ${esc(pri.juego.documento || pri.juego.descripcion || nombreFuente(pri.fuente))}.</p>`;
  c.querySelector('.trans-ver').onclick = () => {
    try { abrirVisor({ titulo: `Sección Km ${fmtKm(pri.m)} · ${nombreFuente(pri.fuente)}`, svg, enfoques: {}, inicial: '', textoTodo: 'Sección completa' }); }
    catch (e) { mostrarAviso('No se pudo abrir la sección: ' + e.message); }
  };
  enlazar();
}

// Volúmenes de corte y relleno por tramo de 5 km según las secciones cargadas (áreas medias), por fuente
function pantallaVolumenes() {
  const porFuente = {};
  for (const j of S.secJuegos) {
    const g = S.secCache[j.clave];
    if (g) (porFuente[j.fuente] ||= []).push(...g.secciones);
  }
  const faltan = S.secJuegos.filter((j) => !S.secCache[j.clave]).length;
  const tablas = Object.entries(porFuente).map(([fuente, secs]) => {
    secs.sort((a, b) => a.p - b.p);
    const tramos = {}; let tc = 0, tr = 0;
    for (let i = 0; i + 1 < secs.length; i++) {
      const a = secs[i], b = secs[i + 1], d = b.p - a.p;
      if (d <= 0 || d > 200) continue; // salto entre paquetes o sin secciones: no se inventa volumen
      const k = Math.floor(a.p / 5000), t = (tramos[k] ||= [0, 0]);
      const c = ((a.ac || 0) + (b.ac || 0)) / 2 * d, r = ((a.ar || 0) + (b.ar || 0)) / 2 * d;
      t[0] += c; t[1] += r; tc += c; tr += r;
    }
    const n = (v) => Math.round(v).toLocaleString('es-PE');
    return `<h3 class="ficha-t"><span class="punto-color" style="background:${colorFuente(fuente)}"></span>${esc(nombreFuente(fuente))} · ${secs.length} secciones</h3>
      <table class="tabla vol"><tr><th>Tramo</th><th>Corte m³</th><th>Relleno m³</th></tr>
      ${Object.entries(tramos).sort((x, y) => x[0] - y[0]).map(([k, [c, r]]) => `<tr><td>${k * 5}+000 – ${k * 5 + 5}+000</td><td>${n(c)}</td><td>${n(r)}</td></tr>`).join('')}
      <tr class="total"><td>Total</td><td>${n(tc)}</td><td>${n(tr)}</td></tr></table>`;
  }).join('');
  hoja('Volúmenes por tramo', `${tablas || '<p class="ayuda">Aún no hay secciones descargadas.</p>'}
    ${faltan ? `<p class="aviso-linea">Faltan descargar ${faltan} paquete(s) de secciones: los totales están incompletos.</p>` : ''}
    <p class="ayuda">Volúmenes por áreas medias entre secciones consecutivas, con las áreas de corte (AC) y relleno (AR) de cada fuente.
      Sirven para comparar fuentes y tramos; no reemplazan el metrado de pago, que se sustenta con protocolos y levantamientos aprobados.</p>`);
}

// ---- láminas de planos (SVG del expediente) ----
// El servidor manda solo la lista; cada lámina se descarga aparte, una vez, y queda en el teléfono.
function leerLaminas(datos) {
  return (datos.laminas || []).filter((l) => l.clave).map((l) => {
    let enfoques = {};
    try { enfoques = typeof l.enfoques === 'string' ? JSON.parse(l.enfoques || '{}') : l.enfoques || {}; } catch { /* sin enfoques */ }
    const num = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
    return { clave: String(l.clave), titulo: String(l.titulo || l.clave), tipo: l.tipo || 'OTRO', ini: num(l.progIni), fin: num(l.progFin),
      enfoques, fuente: l.fuente || '', actualizado: l.actualizado || '', svg: l.svg };
  });
}
const laminasEn = (prog, tipo) => S.laminas.filter((l) => (!tipo || l.tipo === tipo) && (l.ini == null || prog >= l.ini) && (l.fin == null || prog <= l.fin));

let lamCola = Promise.resolve();
const colaLaminas = () => { lamCola = lamCola.then(prepararLaminas).catch(() => {}); };
async function prepararLaminas() {
  const p = proyActual();
  if (!p) return;
  const id = p.id, lista = S.laminas;
  const guardadas = (await kv.get('laminas:' + id)) || {};
  let cambio = false;
  // proyecto de archivo: las láminas vienen dentro del archivo
  for (const l of lista) if (l.svg && guardadas[l.clave]?.actualizado !== l.actualizado) { guardadas[l.clave] = { actualizado: l.actualizado, svg: l.svg, ...medidas(l.svg) }; cambio = true; }
  for (const k of Object.keys(guardadas)) if (!lista.some((l) => l.clave === k)) { delete guardadas[k]; cambio = true; }
  if (cambio) await kv.set('laminas:' + id, guardadas);
  if (S.actual !== id) return;
  S.lamCache = guardadas;
  pintarLaminaFicha();
  if (!p.url || !navigator.onLine || !autorizado()) return;
  for (const l of lista) {
    if (guardadas[l.clave]?.svg && guardadas[l.clave].actualizado === l.actualizado) continue;
    try {
      const r = await A().llamar('lamina', { clave: l.clave });
      if (S.actual !== id) return;
      guardadas[l.clave] = { actualizado: l.actualizado, svg: r.svg, ...medidas(r.svg) };
      await kv.set('laminas:' + id, guardadas);
      S.lamCache = guardadas;
      pintarLaminaFicha();
    } catch (e) { if (!(await manejarAcceso(e))) pintarLaminaFicha('No se pudo descargar la lámina: ' + e.message); return; }
  }
}

function urlLamina(clave) {
  const g = S.lamCache[clave], k = clave + '|' + g.actualizado;
  if (!S.lamURL[k]) {
    for (const x of Object.keys(S.lamURL)) if (x.startsWith(clave + '|')) { URL.revokeObjectURL(S.lamURL[x]); delete S.lamURL[x]; }
    S.lamURL[k] = URL.createObjectURL(new Blob([g.svg], { type: 'image/svg+xml' }));
  }
  return S.lamURL[k];
}

// Bloque de la ficha: pestañas por tipo de sección, la lámina recortada en la sección y accesos a sus detalles.
// Sin láminas cargadas queda el esquema dibujado con los datos de SECCION_TIPICA.
function pintarLaminaFicha(error = '') {
  const c = $('#fk-lam');
  if (!c || !S.fichaProg) return;
  const { prog, curva, sec } = S.fichaProg;
  const tipicas = laminasEn(prog, 'SECCION_TIPICA'), otras = laminasEn(prog).filter((l) => l.tipo !== 'SECCION_TIPICA');
  if (!tipicas.length) {
    c.innerHTML = sec ? `${svgSeccion(sec, { sobreancho: curva.recta ? null : curva.lado })}
      <p class="ayuda">Esquema: anchos a escala, capas exageradas en vertical.</p>` : '';
    return;
  }
  // con la sección transversal se sabe cuál corresponde; sin ella, ninguna queda marcada
  const auto = S.fichaProg.tipo ? laminaParaTipo(S.fichaProg.tipo) : null;
  const l = tipicas.find((x) => x.clave === auto) || tipicas.find((x) => x.clave === S.lamSel) || tipicas[0];
  const g = S.lamCache[l.clave];
  const enf = l.enfoques['Sección'] || Object.values(l.enfoques)[0];
  // las tres pestañas se ven, pero no se eligen: la marcada es la que toca aquí
  c.innerHTML = `${tipicas.length > 1 ? `<div class="chips lam-tabs bloq">${tipicas.map((x) => `<button disabled class="${x === l && auto ? 'sel' : ''}">${x === l && auto ? '✔ ' : ''}${esc(nombreCorto(x.titulo))}</button>`).join('')}</div>` : ''}
    ${g ? `<button class="lam-ver" data-k="Sección">${miniatura(urlLamina(l.clave), g.W, g.H, enf)}
        <span class="lam-pie"><span>${esc(l.clave)} · ${esc(l.titulo)}</span><b>⤢ Ampliar</b></span></button>
      <div class="chips lam-chips">${Object.keys(l.enfoques).filter((k) => k !== 'Sección').map((k) => `<button data-k="${esc(k)}">${esc(k)}</button>`).join('')}
        <button data-k="">Lámina completa</button></div>`
      : `<div class="lam-espera">${error ? esc(error) : navigator.onLine ? 'Descargando la lámina del plano…' : 'La lámina se descargará cuando haya internet.'}</div>`}
    ${!curva.recta ? `<p class="ayuda">En las láminas el sobreancho (SA) está dibujado a la izquierda; en esta curva va al lado <b>${curva.lado === 'LI' ? 'izquierdo (LI)' : 'derecho (LD)'}</b>.</p>` : ''}
    ${otras.length ? `<div class="chips lam-chips">${otras.map((x) => `<button data-o-lam="${esc(x.clave)}">📐 ${esc(x.titulo)}</button>`).join('')}</div>` : ''}
    <p class="ayuda">${S.fichaProg.tipo
      ? `Aquí la vía va ${S.fichaProg.tipo === 'a nivel' ? 'casi a nivel del terreno' : `en <b>${S.fichaProg.tipo}</b>`}${auto ? `: corresponde la <b>${esc(auto)}</b>` : ''}. Toca «?» para ver cuándo va cada una.`
      : 'La sección típica se elige sola cuando cargue la sección transversal de arriba (corte, relleno o media ladera).'}</p>`;
  c.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => abrirLamina(l, b.dataset.k));
  c.querySelectorAll('[data-o-lam]').forEach((b) => b.onclick = () => abrirLamina(S.laminas.find((x) => x.clave === b.dataset.oLam), ''));
}

function abrirLamina(l, enfoque) {
  const g = l && S.lamCache[l.clave];
  if (!g) return mostrarAviso(navigator.onLine ? 'La lámina aún se está descargando' : 'La lámina se descargará cuando haya internet');
  try { abrirVisor({ titulo: `${l.clave} · ${l.titulo}`, svg: g.svg, enfoques: l.enfoques, inicial: enfoque }); }
  catch (e) { mostrarAviso('No se pudo abrir la lámina: ' + e.message); }
}

const offLado =(lado) => (lado === 'LI' ? -5 : lado === 'LD' ? 5 : 0);
const descSinLado = (d) => String(d).replace(/\s*\b(LI|LD)\b/g, '').trim();
// LI/LD de los planos (sentido de la progresiva) convertido al sentido en que avanzas
const ladoRel = (lado) => (!lado ? '' : (lado === 'LI') === (S.dir > 0) ? 'izquierda' : 'derecha');

// Cuadro del elemento: dónde está, su situación respecto del expediente (qué cambió y con qué documento), su seguimiento
// y las observaciones de campo que lo mencionan. delExp = se abrió desde su ubicación original (capa Expediente).
function popupElemento(e, delExp = false) {
  const d = document.createElement('div');
  const lado = e.lado ? `<br>Lado: ${e.lado === 'LI' ? 'izquierdo (LI)' : 'derecho (LD)'} según la progresiva${S.enVia ? ` · <b>a tu ${ladoRel(e.lado)}</b>` : ''}` : '';
  const editar = puede('tecnico'), sit = situacion(e), seg = seguimientoDe(e);
  const detalle = {
    REUBICADO: `En el expediente: Km ${fmtUbic(e.iniExp, e.finExp)}${e.ladoExp ? ' ' + e.ladoExp : ''} (progresiva del expediente)`,
    CAMBIADO: `En el expediente era: <b>${esc(e.descExp || nombreTipo(e.tipoExp))}</b>` +
      (movido(e) ? `<br>y estaba en el Km ${fmtUbic(e.iniExp, e.finExp)}${e.ladoExp ? ' ' + e.ladoExp : ''} (expediente)` : ''),
    ANULADO: 'Ya no va: se eliminó del proyecto. Queda solo como referencia del expediente.',
    NUEVO: 'No está en el expediente (agregado en el replanteo o en obra).',
    'SIN CAMBIO': 'Como en el expediente.',
  }[sit];
  const obsEl = S.obs.filter((o) => o.elemento === e.codigo && o.estado !== 'ANULADA'), obra = obraDe(e);
  d.innerHTML = `<h3>${esc(e.codigo)}</h3>${esc(e.desc)}<br>
    <b>Km ${fmtKmUbic(e.ini, e.fin)}</b>${obra ? ` <span class="ayuda">del replanteo</span><br><b style="color:${COLOR_PROP}">Km ${fmtProg(obra.p, 2)}</b> <span class="ayuda">de la propuesta (${esc(obra.q)})</span>` : ''}${lado}${delExp ? '<br><span class="ayuda">Este punto es su ubicación en el expediente.</span>' : ''}
    <div style="margin-top:6px"><span class="etq-sit">${distintivo(SITUACION[sit], 'linea')}${SITUACION[sit].nombre}</span><br><span class="ayuda">${detalle}</span></div>
    <div style="margin-top:4px">Seguimiento: <span class="etq-sit">${distintivo(SEGUIMIENTO[seg], 'seg linea')}<b>${SEGUIMIENTO[seg].nombre}</b></span>${e.pendiente ? ' <span class="etq pend">por enviar</span>' : ''}</div>
    ${e.obs ? `<p class="ayuda">${esc(e.obs)}</p>` : ''}
    ${e.documento ? `<span class="ayuda">Según: <b>${esc(e.documento)}</b></span><br>` : ''}
    ${e.actualizadoPor ? `<span class="ayuda">Último cambio: ${esc(e.actualizadoPor)}${e.actualizado ? ' · ' + fechaCorta(e.actualizado) : ''}</span>` : ''}
    ${obsEl.length ? `<div style="margin-top:6px"><b>Observaciones de campo (${obsEl.length})</b>${obsEl.slice(0, 4).map((o) => `<button class="item" data-o="${esc(o.id)}" style="padding:6px 8px">
      <span><span class="t">${esc(o.categoria)} · ${fechaCorta(o.fecha)}</span> ${etqEtapa(o)}<br><span class="s">${esc((o.texto || '').slice(0, 60))}</span></span>
      <span class="der"><span class="etq ${o.estado === 'LEVANTADA' ? 'ok' : 'mal'}">${esc(o.estado)}</span></span></button>`).join('')}</div>` : ''}
    <div class="fila" style="margin-top:8px"><button class="btn primario crece" data-a="obs">＋ Observación</button><button class="btn crece" data-a="ficha">Ficha Km</button></div>
    ${editar || proyActual()?.url ? `<div class="fila" style="margin-top:6px">${editar ? '<button class="btn crece" data-a="editar" title="Seguimiento, mover, cambiar o anular">✎ Seguimiento</button>' : ''}
      ${proyActual()?.url ? '<button class="btn crece" data-a="hist">🕘 Historial</button>' : ''}</div>` : ''}`;
  // la de una obra de arte del diseño se ubica en su cruce, no en el eje vigente
  const v = obra ? S.eje.ubicar(obra.E, obra.N, e.ini) : { prog: e.ini, off: offLado(e.lado) };
  d.querySelector('[data-a="obs"]').onclick = () => { mapa.closePopup(); abrirObs(null, { elemento: e.codigo, prog: v.prog, off: v.off, fuente: 'Elemento' }); };
  d.querySelector('[data-a="ficha"]').onclick = () => { mapa.closePopup(); fichaProgresiva(e.ini); };
  d.querySelector('[data-a="editar"]')?.addEventListener('click', () => { mapa.closePopup(); editarElemento(e); });
  d.querySelector('[data-a="hist"]')?.addEventListener('click', () => { mapa.closePopup(); verHistorialElem(e); });
  d.querySelectorAll('[data-o]').forEach((b) => b.onclick = () => { mapa.closePopup(); abrirObs(b.dataset.o); });
  return d;
}

// Situación respecto del expediente (sale de los datos, no se edita): eliminado, nuevo, cambió de elemento (otro tipo
// o descripción, p. ej. otro diámetro), reubicado o sin cambio. El seguimiento es el control de la supervisión.
function situacion(e) {
  if (e.estado === 'ANULADO') return 'ANULADO';
  if (e.origen === 'NUEVO') return 'NUEVO';
  if (e.tipoExp && (e.tipoExp !== e.tipo || e.descExp !== e.descHoja)) return 'CAMBIADO';
  return movido(e) ? 'REUBICADO' : 'SIN CAMBIO';
}
const SEGUIMIENTO_ELEM = ['PENDIENTE', 'EN PROCESO', 'OBSERVADO', 'SUBSANADO', 'CONFORME'];
// sin seguimiento anotado, el que se deduce del estado anterior a la v5.3
const seguimientoDe = (e) => e.seguimiento || { OBSERVADO: 'OBSERVADO', 'EN EJECUCIÓN': 'EN PROCESO', EJECUTADO: 'CONFORME' }[e.estado] || 'PENDIENTE';

// ================= cambios de elementos: mover, agregar, anular (con historial en el servidor) =================
const ACCION_ELEM = { NUEVO: 'Agregado', MOVIDO: 'Movido', EDITADO: 'Editado', ANULADO: 'Anulado', RESTAURADO: 'Restaurado', EDICION_HOJA: 'Editado en la hoja',
  CAMBIADO: 'Cambió de elemento', SEGUIMIENTO: 'Seguimiento' };
const numONull = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
const igualProg = (a, b) => (a == null ? b == null : b != null && Math.abs(a - b) < 0.005);
// progresivas del expediente, tal como están en la hoja
const fmtUbic = (ini, fin) => fmtProg(ini) + (fin != null ? ' – ' + fmtProg(fin) : '');
// el elemento ya no está donde decía el expediente (las dos ubicaciones, con las progresivas del expediente)
const movido = (e) => e.iniExp != null && (!igualProg(e.iniExp, e.iniRef) || !igualProg(e.finExp, e.finRef) || e.ladoExp !== e.lado);

// La hoja guarda la progresiva del expediente (iniRef/finRef); ini/fin son medidas del eje vigente, para dibujar y avisar
function leerElementos(filas) {
  return filas.filter((e) => e.CODIGO && e.PROG_INI !== '' && e.PROG_INI != null).map((e) => ({
    codigo: String(e.CODIGO), tipo: String(e.TIPO || 'OTR'), ini: deRef(+e.PROG_INI), fin: deRef(numONull(e.PROG_FIN)),
    iniRef: +e.PROG_INI, finRef: numONull(e.PROG_FIN),
    lado: String(e.LADO || '').toUpperCase(), desc: String(e.DESCRIPCION || nombreTipo(e.TIPO)),
    estado: String(e.ESTADO || 'PENDIENTE'), obs: e.OBS, origen: e.ORIGEN || '',
    iniExp: numONull(e.PROG_INI_EXP), finExp: numONull(e.PROG_FIN_EXP), ladoExp: String(e.LADO_EXP || '').toUpperCase(),
    descHoja: String(e.DESCRIPCION ?? ''), tipoExp: String(e.TIPO_EXP || '').toUpperCase(), descExp: String(e.DESC_EXP ?? ''),
    seguimiento: String(e.SEGUIMIENTO || '').toUpperCase(),
    actualizado: e.ACTUALIZADO || '', actualizadoPor: e.ACTUALIZADO_POR || '', documento: e.DOCUMENTO || '', pendiente: !!e._pend,
  })).sort((a, b) => a.ini - b.ini);
}

// Cambios hechos en el teléfono que aún no llegan al servidor: se ven como si ya estuvieran guardados
function conPendientes(filas, pend) {
  if (!pend?.length) return filas;
  const out = filas.map((f) => ({ ...f }));
  for (const d of pend) {
    let f = out.find((x) => String(x.CODIGO).toUpperCase() === d.codigo);
    if (!f) { if (!d.nuevo) continue; f = { CODIGO: d.codigo, ORIGEN: 'NUEVO' }; out.push(f); }
    const movio = !d.nuevo && (!igualProg(numONull(f.PROG_INI), d.ini) || !igualProg(numONull(f.PROG_FIN), d.fin) || String(f.LADO || '').toUpperCase() !== d.lado);
    if (movio && numONull(f.PROG_INI_EXP) == null && f.ORIGEN !== 'NUEVO') Object.assign(f, { PROG_INI_EXP: f.PROG_INI, PROG_FIN_EXP: f.PROG_FIN, LADO_EXP: f.LADO });
    const cambio = !d.nuevo && (String(f.TIPO || '').toUpperCase() !== d.tipo || String(f.DESCRIPCION ?? '') !== d.desc);
    if (cambio && !f.TIPO_EXP && f.ORIGEN !== 'NUEVO') Object.assign(f, { TIPO_EXP: f.TIPO, DESC_EXP: f.DESCRIPCION });
    Object.assign(f, { TIPO: d.tipo, PROG_INI: d.ini, PROG_FIN: d.fin ?? '', LADO: d.lado, DESCRIPCION: d.desc, ESTADO: d.estado, OBS: d.obs,
      SEGUIMIENTO: d.seguimiento ?? f.SEGUIMIENTO ?? '',
      ACTUALIZADO: new Date(d.t || Date.now()).toISOString(), ACTUALIZADO_POR: S.ajustes.nombre || S.sesion?.nombre || '', _pend: true });
  }
  return out;
}

// Guarda el cambio: en un proyecto con servidor queda en cola y se envía (también sin señal, más tarde)
async function guardarCambioElemento(d) {
  const p = proyActual();
  if (!p.url) {
    // proyecto de archivo: el cambio queda solo en este teléfono
    S.datos.elementos = conPendientes(S.datos.elementos || [], [d]).map(({ _pend, ...f }) => f);
    await kv.set('datos:' + p.id, S.datos);
    aplicarDatos(S.datos);
    return mostrarAviso('Cambio guardado en este teléfono', 'info');
  }
  S.elemPend.push({ ...d, t: Date.now() });
  await kv.set('elem_pend:' + p.id, S.elemPend);
  aplicarDatos(S.datos);
  mostrarAviso(navigator.onLine ? 'Cambio guardado. Enviando…' : 'Cambio guardado en el teléfono. Se enviará cuando haya señal.', 'info');
  await sincronizar();
}

// Pantalla para editar, mover o anular un elemento, o agregar uno nuevo.
// f trae el formulario a medio llenar al volver de elegir un punto en el mapa.
function editarElemento(e = null, pre = {}, f = null) {
  if (!S.eje) return;
  if (!puede('tecnico')) return mostrarAviso('Tu rol no permite cambiar elementos. Pídelo al administrador.');
  const nuevo = !e;
  const siguiente = (t) => { let n = 1; while (S.elementos.some((x) => x.codigo === `${t}-N${String(n).padStart(2, '0')}`)) n++; return `${t}-N${String(n).padStart(2, '0')}`; };
  const tipo0 = e?.tipo || pre.tipo || 'ALC';
  // los tramos (cunetas, muros, barreras) empiezan con 20 m: el fin se ajusta con «✛ Mapa» o con el GPS
  const deTramo = (t) => ['CUN', 'MUR', 'MCA', 'BAR'].includes(t);
  f = f || {
    codigo: e?.codigo || siguiente(tipo0), tipo: tipo0, ini: e?.ini ?? Math.round(pre.prog ?? 0),
    fin: e ? e.fin : deTramo(tipo0) ? Math.round(pre.prog ?? 0) + 20 : null,
    lado: e?.lado ?? pre.lado ?? '', desc: e ? e.descHoja : '', seguimiento: e ? seguimientoDe(e) : 'PENDIENTE', obs: e?.obs || '', motivo: '', documento: '',
  };
  const tipos = [...new Set([...Object.keys(S.tipos), ...Object.keys(TIPOS_BASE)])];
  const actual = e ? `Ahora: Km ${fmtKmUbic(e.ini, e.fin)}${e.lado ? ' ' + e.lado : ''}` : '';
  const exp = e && movido(e) ? ` · en el expediente: Km ${fmtUbic(e.iniExp, e.finExp)}${e.ladoExp ? ' ' + e.ladoExp : ''}` : '';
  const c = hoja(nuevo ? 'Nuevo elemento' : `Editar ${e.codigo}`, `
    ${nuevo ? `<label class="campo" for="ee-cod">Código</label><input id="ee-cod" type="text" value="${esc(f.codigo)}" autocapitalize="characters" maxlength="30">
      <p class="ayuda">Propuesto como TIPO-N01; puedes poner el código del replanteo.</p>` : ''}
    <label class="campo" for="ee-tipo">Tipo</label>
    <select id="ee-tipo">${tipos.map((t) => `<option value="${esc(t)}" ${t === f.tipo ? 'selected' : ''}>${esc(nombreTipo(t))}</option>`).join('')}</select>
    <label class="campo">Ubicación</label>
    ${e ? `<p class="ayuda" style="margin-top:0">${esc(actual + exp)}</p>` : ''}
    <div class="fila"><div class="crece"><span class="ayuda">Progresiva${f.fin != null ? ' de inicio' : ''}</span><input id="ee-ini" type="text" inputmode="decimal" value="${fmtKm(f.ini, 1)}"></div>
      <div class="crece"><span class="ayuda">Fin (solo tramos)</span><input id="ee-fin" type="text" inputmode="decimal" placeholder="—" value="${f.fin != null ? fmtKm(f.fin, 1) : ''}"></div></div>
    <div class="fila" style="margin-top:6px"><span class="ayuda" style="width:46px">Inicio</span><button class="btn crece" data-u="gps-ini">📍 Mi GPS</button><button class="btn crece" data-u="mapa-ini">✛ Mapa</button></div>
    <div class="fila" style="margin-top:6px"><span class="ayuda" style="width:46px">Fin</span><button class="btn crece" data-u="gps-fin">📍 Mi GPS</button><button class="btn crece" data-u="mapa-fin">✛ Mapa</button></div>
    <label class="campo">Lado (según los planos)</label>
    <div class="chips" id="ee-lado">${[['LI', 'Izquierdo (LI)'], ['', 'Eje / ambos'], ['LD', 'Derecho (LD)']].map(([k, t]) => `<button data-l="${k}" class="${f.lado === k ? 'sel' : ''}">${t}</button>`).join('')}</div>
    <label class="campo" for="ee-desc">Descripción</label><input id="ee-desc" type="text" value="${esc(f.desc)}" placeholder="${esc(nombreTipo(f.tipo))}">
    ${e ? `<label class="campo">Situación respecto del expediente</label>
      <p class="ayuda" style="margin-top:0"><span class="etq-sit">${distintivo(SITUACION[situacion(e)], 'linea')}${SITUACION[situacion(e)].nombre}</span>
      · se actualiza sola al moverlo, cambiar su tipo o descripción, o anularlo</p>` : ''}
    <label class="campo">Seguimiento de la supervisión</label>
    <div class="chips" id="ee-seg">${SEGUIMIENTO_ELEM.map((k) => `<button data-s="${k}" class="${k === f.seguimiento ? 'sel' : ''}">${distintivo(SEGUIMIENTO[k], 'seg linea')}${SEGUIMIENTO[k].nombre}</button>`).join('')}</div>
    <label class="campo" for="ee-obs">Nota del elemento</label><input id="ee-obs" type="text" value="${esc(f.obs)}">
    <label class="campo" for="ee-mot">Motivo del cambio <span style="color:var(--mal)">*</span></label>
    <textarea id="ee-mot" placeholder="Ej.: en el replanteo el cauce está 20 m antes">${esc(f.motivo)}</textarea>
    <label class="campo" for="ee-doc">Documento de sustento</label>
    <input id="ee-doc" type="text" value="${esc(f.documento)}" placeholder="Asiento N°, carta, consulta, plano…">
    <p class="ayuda">El cambio queda en el historial del elemento con tu nombre, la fecha, el motivo y el documento.${e && !movido(e) && e.origen !== 'NUEVO' ? ' Si lo mueves, se guarda su ubicación del expediente.' : ''}</p>
    <div class="botones"><button class="btn" id="ee-cancel">Cancelar</button><button class="btn primario" id="ee-ok">Guardar</button></div>
    ${nuevo ? '' : e.estado === 'ANULADO' ? '<button class="btn" id="ee-restaurar" style="width:100%;margin-top:8px">Restaurar elemento</button>'
      : '<button class="btn peligro" id="ee-anular" style="width:100%;margin-top:8px">Anular (eliminar) elemento</button>'}`);

  const leer = () => {
    if (nuevo) f.codigo = c.querySelector('#ee-cod').value.trim().toUpperCase();
    f.tipo = c.querySelector('#ee-tipo').value;
    // el campo muestra la progresiva al decímetro: si no se tocó, se conserva la exacta (si no, cada edición la correría unos cm)
    const iniTxt = c.querySelector('#ee-ini').value.trim(), finTxt = c.querySelector('#ee-fin').value.trim();
    if (iniTxt !== fmtKm(f.ini, 1)) f.ini = leerKm(iniTxt) ?? f.ini;
    if (!finTxt) f.fin = null;
    else if (f.fin == null || finTxt !== fmtKm(f.fin, 1)) f.fin = leerKm(finTxt) ?? f.fin;
    f.desc = c.querySelector('#ee-desc').value.trim();
    f.obs = c.querySelector('#ee-obs').value.trim();
    f.motivo = c.querySelector('#ee-mot').value.trim();
    f.documento = c.querySelector('#ee-doc').value.trim();
  };
  const ponerUbic = (cual, u) => {
    const p = Math.round(u.prog * 10) / 10;
    if (cual === 'ini') { f.ini = p; c.querySelector('#ee-ini').value = fmtKm(p, 1); if (f.lado && Math.abs(u.off) > 1.5) f.lado = u.off < 0 ? 'LI' : 'LD'; }
    else { f.fin = p; c.querySelector('#ee-fin').value = fmtKm(p, 1); }
    c.querySelectorAll('#ee-lado button').forEach((b) => b.classList.toggle('sel', b.dataset.l === f.lado));
  };
  c.querySelector('#ee-tipo').onchange = () => {
    if (!nuevo) return;
    const t = c.querySelector('#ee-tipo').value;
    if (/-N\d\d$/.test(c.querySelector('#ee-cod').value)) c.querySelector('#ee-cod').value = siguiente(t);
    if (deTramo(t) && !c.querySelector('#ee-fin').value.trim()) { leer(); c.querySelector('#ee-fin').value = fmtKm(f.ini + 20, 1); }
  };
  c.querySelectorAll('#ee-lado button').forEach((b) => b.onclick = () => {
    f.lado = b.dataset.l; c.querySelectorAll('#ee-lado button').forEach((x) => x.classList.toggle('sel', x === b));
  });
  c.querySelectorAll('#ee-seg button').forEach((b) => b.onclick = () => {
    f.seguimiento = b.dataset.s; c.querySelectorAll('#ee-seg button').forEach((x) => x.classList.toggle('sel', x === b));
  });
  c.querySelectorAll('[data-u]').forEach((b) => b.onclick = () => {
    const [como, cual] = b.dataset.u.split('-');
    leer();
    if (como === 'mapa') {
      cerrarHoja();
      return elegirEnMapa(`Mueve el mapa hasta poner la mira + en el ${cual === 'ini' ? 'inicio' : 'fin'} de ${f.codigo}`, (u) => {
        editarElemento(e, pre, f);
        if (u) ponerUbic(cual, u);
      }, e ? (cual === 'fin' && e.fin != null ? e.fin : e.ini) : f.ini);
    }
    // GPS: la posición del recorrido si es reciente; si no, se pide una nueva
    if (S.pos && !S.pos.simulada && Date.now() - S.pos.t < 15000 && S.u) return ponerUbic(cual, S.u);
    mostrarAviso('Buscando tu posición GPS…', 'info');
    navigator.geolocation.getCurrentPosition((p) => {
      $('#aviso').classList.add('oculto');
      const u = ubicarLatLon(p.coords.latitude, p.coords.longitude);
      if (u.dist > 200) return mostrarAviso(`Estás a ${Math.round(u.dist)} m del eje: acércate al elemento`);
      ponerUbic(cual, u);
    }, () => mostrarAviso('No se pudo obtener la posición GPS'), { enableHighAccuracy: true, timeout: 20000 });
  });
  c.querySelector('#ee-cancel').onclick = cerrarHoja;

  const guardar = async (accion = '') => {
    leer();
    const anular = accion === 'anular';
    // la situación sale sola: anulado, restaurado, nuevo o, si se movió un elemento del expediente, reubicado
    const seMovio = e && (!igualProg(f.ini, e.ini) || !igualProg(f.fin, e.fin) || f.lado !== e.lado);
    f.estado = anular ? 'ANULADO' : accion === 'restaurar' ? 'PENDIENTE' : nuevo ? 'NUEVO'
      : seMovio && ['PENDIENTE', 'REPLANTEADO'].includes(e.estado) ? 'REUBICADO' : e.estado;
    if (nuevo && !/^[A-Z0-9][\w.+-]{0,29}$/.test(f.codigo)) return mostrarAviso('Código no válido: usa letras, números y guiones');
    if (nuevo && S.elementos.some((x) => x.codigo.toUpperCase() === f.codigo)) return mostrarAviso(`Ya existe el elemento ${f.codigo}`);
    if (f.ini == null || isNaN(f.ini)) return mostrarAviso('Progresiva no válida');
    if (f.ini < S.eje.inicio - 50 || f.ini > S.eje.fin + 50) return mostrarAviso(`La progresiva está fuera de la vía (${fmtKm(S.eje.inicio)} a ${fmtKm(S.eje.fin)})`);
    if (f.fin != null && igualProg(f.fin, f.ini)) f.fin = null;
    if (!f.motivo) { c.querySelector('#ee-mot').focus(); return mostrarAviso('Escribe el motivo del cambio'); }
    if (anular && !confirm(`¿Anular ${f.codigo}? Pasa a la capa «Expediente» con el distintivo rojo y ya no se avisa en el recorrido. Queda en el historial y se puede restaurar.`)) return;
    cerrarHoja();
    // a la hoja va la progresiva del expediente de ese punto (si no se movió, la misma que tenía)
    const ref = (m, antes, ahora) => (antes != null && igualProg(m, ahora) ? antes : aRef(m));
    await guardarCambioElemento({
      codigo: f.codigo.toUpperCase(), nuevo, tipo: f.tipo, ini: ref(f.ini, e?.iniRef, e?.ini), fin: f.fin == null ? null : ref(f.fin, e?.finRef, e?.fin),
      lado: f.lado, desc: f.desc, estado: f.estado, seguimiento: f.seguimiento, obs: f.obs, motivo: f.motivo, documento: f.documento,
    });
  };
  c.querySelector('#ee-ok').onclick = () => guardar();
  c.querySelector('#ee-anular')?.addEventListener('click', () => guardar('anular'));
  c.querySelector('#ee-restaurar')?.addEventListener('click', () => guardar('restaurar'));
}

// Deja ver el mapa para elegir un punto con la mira +; al aceptar devuelve la progresiva y el lado
function elegirEnMapa(texto, alTerminar, cerca = null) {
  setSeguir(false);
  if (cerca != null) mapa.setView(S.eje.puntoLatLon(cerca), Math.max(mapa.getZoom(), 18));
  document.body.classList.add('eligiendo');
  const b = document.createElement('div');
  b.id = 'elegir';
  b.innerHTML = `<p>${esc(texto)}</p><p class="prog"></p>
    <div class="fila"><button class="btn crece" data-a="no">Cancelar</button><button class="btn primario crece" data-a="si">Aceptar este punto</button></div>`;
  document.body.appendChild(b);
  const leer = () => { const m = mapa.getCenter(), u = ubicarLatLon(m.lat, m.lng); b.querySelector('.prog').textContent = `Mira +: Km ${fmtKm(u.prog, 1)} · ${fmtLadoProg(u.off)}`; };
  mapa.on('move', leer); leer();
  const fin = (u) => { mapa.off('move', leer); b.remove(); document.body.classList.remove('eligiendo'); alTerminar(u); };
  b.querySelector('[data-a="si"]').onclick = () => { const m = mapa.getCenter(); fin(ubicarLatLon(m.lat, m.lng)); };
  b.querySelector('[data-a="no"]').onclick = () => fin(null);
}

// Historial de un punto de control o de una curva (hoja CAMBIOS_DATOS): cada cambio con su documento
async function verHistorialDatos(nombreHoja, clave, titulo) {
  const p = proyActual();
  const cont = hoja(`Historial ${titulo}`, '<p class="ayuda">Cargando…</p>');
  if (!p?.url) { cont.innerHTML = '<p class="ayuda">Proyecto de archivo: no tiene historial en el servidor.</p>'; return; }
  if (!navigator.onLine) { cont.innerHTML = '<p class="ayuda">Necesitas internet para ver el historial guardado en el servidor.</p>'; return; }
  try {
    const { cambios } = await api(p, S.sesion).llamar('datos_historial', { hoja: nombreHoja, clave });
    cont.innerHTML = cambios.map((h) => `<div class="hist"><b>${esc(ACCION_ELEM[h.accion] || h.accion)}</b> · ${fechaCorta(h.fecha)} · ${esc(h.nombre)}
        ${h.antes ? `<div class="s">Antes: ${esc(h.antes)}</div>` : ''}<div class="s">Después: ${esc(h.despues)}</div>
        ${h.motivo ? `<div>Motivo: ${esc(h.motivo)}</div>` : ''}${h.documento ? `<div>Documento: <b>${esc(h.documento)}</b></div>` : ''}</div>`).join('')
      || '<p class="ayuda">Sin cambios registrados: está como en el expediente.</p>';
  } catch (er) {
    if (!(await manejarAcceso(er))) cont.innerHTML = `<p class="ayuda">No se pudo cargar el historial: ${esc(er.message)}</p>`;
  }
}

async function verHistorialElem(e) {
  const p = proyActual();
  const pend = S.elemPend.filter((d) => d.codigo === e.codigo);
  const expTxt = movido(e) ? `<p class="ayuda">Ubicación del expediente: Km ${fmtUbic(e.iniExp, e.finExp)}${e.ladoExp ? ' ' + e.ladoExp : ''} · ahora: Km ${fmtKmUbic(e.ini, e.fin)}${e.lado ? ' ' + e.lado : ''}</p>` : '';
  const pendTxt = pend.map((d) => `<div class="hist pend"><b>Por enviar</b> · ${fechaCorta(d.t)}<div class="s">Km ${fmtKmUbic(deRef(d.ini), deRef(d.fin))}${d.lado ? ' ' + d.lado : ''} · ${esc(d.estado)}</div><div>Motivo: ${esc(d.motivo)}</div></div>`).join('');
  const c = hoja(`Historial ${e.codigo}`, `${expTxt}${pendTxt}<p class="ayuda">Cargando…</p>`);
  if (!navigator.onLine) { c.lastElementChild.textContent = 'Necesitas internet para ver el historial guardado en el servidor.'; return; }
  try {
    const { cambios } = await api(p, S.sesion).llamar('elem_historial', { codigo: e.codigo });
    c.innerHTML = expTxt + pendTxt + (cambios.map((h) => `<div class="hist"><b>${esc(ACCION_ELEM[h.accion] || h.accion)}</b> · ${fechaCorta(h.fecha)} · ${esc(h.nombre)}
        ${h.antes ? `<div class="s">Antes: ${esc(h.antes)}</div>` : ''}<div class="s">Después: ${esc(h.despues)}</div>
        ${h.motivo ? `<div>Motivo: ${esc(h.motivo)}</div>` : ''}${h.documento ? `<div>Documento: <b>${esc(h.documento)}</b></div>` : ''}</div>`).join('')
      || (pend.length ? '' : '<p class="ayuda">Sin cambios registrados: está como en el expediente.</p>'));
  } catch (er) {
    if (!(await manejarAcceso(er))) c.lastElementChild.textContent = 'No se pudo cargar el historial: ' + er.message;
  }
}

function dibujarObs() {
  G.obs.clearLayers();
  for (const o of S.obs) {
    if (o.lat == null || o.estado === 'ANULADA' || !enEtapa(o)) continue;
    const color = o.estado === 'LEVANTADA' ? '#2e7d32' : o.estado === 'EN PROCESO' ? '#1565c0' : '#e65100';
    L.marker([o.lat, o.lon], { icon: L.divIcon({ className: '', html: `<div class="pin-obs ${etapaDe(o).toLowerCase()}" style="background:${color}"><span>${ETAPAS[etapaDe(o)].letra}</span></div>`, iconSize: [26, 26], iconAnchor: [13, 26], popupAnchor: [0, -26] }) })
      .bindPopup(() => {
        const d = document.createElement('div');
        d.innerHTML = `<h3>${esc(o.categoria)} · Km ${fmtKm(mObs(o))}</h3>${etqEtapa(o)} <span class="etq ${o.estado === 'LEVANTADA' ? 'ok' : 'mal'}">${esc(o.estado)}</span><br>${esc((o.texto || '').slice(0, 160))}<br><span class="ayuda">${esc(o.usuario)} · ${new Date(o.fecha).toLocaleString('es-PE')}</span><button class="btn">Ver / editar</button>`;
        d.querySelector('button').onclick = () => { mapa.closePopup(); abrirObs(o.id); };
        return d;
      }, POPUP).addTo(G.obs);
  }
}

// Filtro por etapa (Todas / Propuesta / Ejecución): el mismo en el mapa, la lista y la ficha.
// Al abrir la app se vuelve a ver todo, para que nadie crea que faltan observaciones
const chipsEtapa = (lista) => `<div class="chips vista-sec etapas">${[['', 'Todas'], ...Object.entries(ETAPAS).map(([k, v]) => [k, v.corto])].map(([k, t]) =>
  `<button data-etapa="${k}" class="${S.etapaVer === k ? 'sel' : ''}">${t} (${k ? lista.filter((o) => etapaDe(o) === k).length : lista.length})</button>`).join('')}</div>`;
const alElegirEtapa = (c, despues) => c.querySelectorAll('.etapas [data-etapa]').forEach((b) => b.onclick = () => {
  S.etapaVer = b.dataset.etapa;
  dibujarObs(); despues();
});

const imagenDe = (src) => { const i = new Image(); i.src = src; return i; };
const listo = (img) => (img?.complete && img.naturalWidth ? img : null);
// logo para las fotos: el del celular si se cargó; si no, el del proyecto
const logoFotos = () => listo(S.logoLocal) || listo(S.logo);

const colorTipo = (t) => (S.tipos[t] || TIPOS_BASE[t] || TIPOS_BASE.OTR)[1];
const nombreTipo = (t) => (S.tipos[t] || TIPOS_BASE[t] || [t])[0];

// ================= posición y progresiva =================
function ubicarLatLon(lat, lon, previa = null) {
  const [E, N] = latLonAUtm(lat, lon, S.eje.zona, S.eje.sur);
  return S.eje.ubicar(E, N, previa);
}

// Modo consulta: sin GPS, en pausa o lejos de la vía, la mira + da la progresiva del centro del mapa
function mostrarCentro() {
  if (!S.eje || S.enVia) return;
  const c = mapa.getCenter(), u = ubicarLatLon(c.lat, c.lng);
  $('#etq-prog').textContent = 'Centro del mapa (mira +)';
  $('#prog').classList.remove('vivo');
  $('#prog').textContent = u.dist < 500 ? fmtKm(u.prog) : '—';
  $('#lado').textContent = u.dist < 500 ? fmtLadoProg(u.off) : 'Lejos del eje';
  $('#proximo').innerHTML = S.pausado ? 'GPS en pausa · ☰ → <b>Reanudar GPS</b>'
    : S.gpsError ? esc(S.gpsError)
    : S.u ? `Estás a <b>${(S.u.dist / 1000).toFixed(1)} km</b> de la vía. Mueve el mapa para consultar progresivas.`
    : 'Buscando señal GPS…';
}

function alPosicion(lat, lon, prec, simulada = false, rumbo = null, vel = null, alt = null) {
  if (!S.eje) return;
  S.gpsError = '';
  S.pos = { lat, lon, prec, t: Date.now(), simulada, rumbo, vel, alt: alt == null || isNaN(alt) ? null : alt };
  const u = ubicarLatLon(lat, lon, S.u && Date.now() - S.u.t < 60000 ? S.u.prog : null);
  u.t = Date.now();
  S.u = u;
  actualizarSentido(u, rumbo, vel);
  dibujarYo();

  const enVia = u.dist <= EN_VIA_M;
  if (enVia !== S.enVia) {
    S.enVia = enVia;
    document.body.classList.toggle('recorrido', enVia);
    if (enVia) { setSeguir(true); S.ultTramo = null; }
  }
  if (!enVia) { mostrarCentro(); pintarEstado(); return; }
  if (S.seguir) mapa.setView([lat, lon], Math.max(mapa.getZoom(), 16), { animate: false });
  actualizarGiro();
  pintarBarra();
  pintarEstado();
  avisos(u);
}

// Sentido de avance: rumbo del GPS si te mueves; si no, cómo cambió la progresiva en los últimos 20 s
function actualizarSentido(u, rumbo, vel) {
  S.hist.push({ t: u.t, p: u.prog });
  while (S.hist.length && u.t - S.hist[0].t > 20000) S.hist.shift();
  const antes = S.dir;
  if (rumbo != null && !isNaN(rumbo) && vel > 0.8) {
    const c = Math.cos((rumbo - u.az) * RAD);
    if (Math.abs(c) > 0.5) S.dir = c > 0 ? 1 : -1;
  } else {
    const dp = u.prog - S.hist[0].p;
    if (Math.abs(dp) > 8) S.dir = dp > 0 ? 1 : -1;
  }
  if (antes !== S.dir) S.hist = [{ t: u.t, p: u.prog }];
}

function dibujarYo() {
  const { lat, lon, prec, rumbo, vel } = S.pos;
  const giro = rumbo != null && !isNaN(rumbo) && vel > 0.8 ? rumbo : (S.u.az + (S.dir < 0 ? 180 : 0));
  if (!S.mkYo) {
    S.circPrec = L.circle([lat, lon], { radius: prec, color: '#1976d2', weight: 1, fillOpacity: .1, interactive: false }).addTo(G.yo);
    S.mkYo = L.marker([lat, lon], { icon: iconoUsuario(), interactive: false, zIndexOffset: 1000 }).addTo(G.yo);
  }
  S.circPrec.setLatLng([lat, lon]).setRadius(Math.min(prec, 200));
  S.mkYo.setLatLng([lat, lon]);
  const svg = S.mkYo.getElement()?.querySelector('svg');
  if (svg) svg.style.transform = `rotate(${giro}deg)`;
}

function quitarYo() { G.yo.clearLayers(); S.mkYo = null; S.circPrec = null; }

function pintarBarra() {
  const u = S.u;
  $('#etq-prog').textContent = S.pos?.simulada ? 'Simulación' : 'Estás en';
  $('#prog').classList.add('vivo');
  $('#prog').textContent = fmtKm(u.prog);
  // el lado se expresa respecto de hacia dónde avanzas, no del sentido de la progresiva
  $('#lado').textContent = fmtLado(u.off * S.dir);
  $('#sentido').innerHTML = S.dir > 0 ? `▲ hacia ${fmtKm(S.eje.fin)} <span>⇅</span>` : `▼ hacia ${fmtKm(S.eje.inicio)} <span>⇅</span>`;
  $('#proximo').innerHTML = textoProximo(u);
}

$('#sentido').onclick = () => {
  S.dir = -S.dir;
  S.hist = S.u ? [{ t: Date.now(), p: S.u.prog }] : [];
  S.avisados.clear();
  if (S.u && S.enVia) { pintarBarra(); dibujarYo(); }
  mostrarAviso(`Sentido de avance: hacia ${fmtKm(S.dir > 0 ? S.eje.fin : S.eje.inicio)}`, 'info');
};

// los anulados no se avisan en el recorrido
function elementosAvisables() {
  const t = S.ajustes.tipos;
  return S.elementos.filter((e) => e.estado !== 'ANULADO' && (!t || t.includes(e.tipo)));
}

function textoProximo(u) {
  const lr = (e) => (e.lado ? ` · <b>a tu ${ladoRel(e.lado)}</b>` : '');
  const dentro = S.elementos.filter((e) => e.estado !== 'ANULADO' && e.fin != null && u.prog >= Math.min(e.ini, e.fin) && u.prog <= Math.max(e.ini, e.fin));
  let prox = null, dmin = Infinity;
  for (const e of elementosAvisables()) {
    const pe = S.dir > 0 ? Math.min(e.ini, e.fin ?? e.ini) : Math.max(e.ini, e.fin ?? e.ini);
    const d = (pe - u.prog) * S.dir;
    if (d > 1 && d < dmin) { dmin = d; prox = e; }
  }
  const partes = [];
  if (dentro.length) partes.push('Sobre: ' + dentro.slice(0, 2).map((e) => `${esc(descSinLado(e.desc))}${lr(e)}`).join(', '));
  if (prox) partes.push(`Sigue: <b>${esc(prox.codigo)}</b> ${esc(descSinLado(prox.desc))} · ${Math.round(dmin)} m${lr(prox)}`);
  return partes.join('<br>') || 'Sin elementos adelante';
}

function avisos(u) {
  const aj = S.ajustes;
  if (u.dist > aj.fueraEje) {
    if (!S.avisoFuera && ++S.fueraCont >= 3) { S.avisoFuera = true; alerta(`Estás a ${Math.round(u.dist)} m del eje`, `Atención. Estás a ${Math.round(u.dist)} metros del eje`); }
    return;
  }
  S.fueraCont = 0; S.avisoFuera = false;

  if (aj.cada > 0) {
    // con la progresiva que se muestra (la del replanteo y, pasado el empalme, la del expediente)
    const tramo = Math.floor(S.eje.mostrar(u.prog) / aj.cada);
    if (S.ultTramo != null && tramo !== S.ultTramo) {
      const hito = Math.max(tramo, S.ultTramo) * aj.cada;
      alerta(`Km ${fmtProg(hito)}`, vozProg(hito), 'info');
    }
    S.ultTramo = tramo;
  }
  for (const e of elementosAvisables()) {
    const a = Math.min(e.ini, e.fin ?? e.ini), b = Math.max(e.ini, e.fin ?? e.ini);
    const pe = S.dir > 0 ? a : b, d = (pe - u.prog) * S.dir;
    const dentro = u.prog >= a - 5 && u.prog <= b + 5;
    if (!S.avisados.has(e.codigo) && (d > 0 && d <= aj.distAviso || dentro)) {
      S.avisados.add(e.codigo);
      const lado = ladoRel(e.lado), desc = descSinLado(e.desc);
      alerta(`${dentro ? 'Estás en' : `En ${Math.round(d)} m:`} ${e.codigo} · ${desc}${lado ? ` · a tu ${lado}` : ''}`,
        `${dentro ? 'Estás en' : `En ${redondear(d)} metros,`} ${vozTexto(desc)}${lado ? `, a tu ${lado}` : ''}`);
    } else if (S.avisados.has(e.codigo) && !dentro && Math.min(Math.abs(u.prog - a), Math.abs(u.prog - b)) > aj.distAviso * 2) {
      S.avisados.delete(e.codigo);
    }
  }
}

const redondear = (d) => (d > 20 ? Math.round(d / 10) * 10 : Math.round(d));
function vozProg(p) {
  const km = Math.floor(Math.round(p) / 1000), m = Math.round(p) % 1000;
  return `Kilómetro ${km}${m ? ' más ' + m : ''}`;
}
const vozTexto = (t) => String(t).replace(/Ø\s*(\d+)"?/g, 'de $1 pulgadas').replace(/\bTMC\b/g, 'T M C').replace(/\bL=\s*(\d+) m/g, 'de $1 metros').replace(/L≈\s*(\d+) m/g, 'de $1 metros');

let audio = null;
function alerta(texto, voz, clase = '') {
  mostrarAviso(texto, clase);
  if (S.ajustes.vibrar && navigator.vibrate) navigator.vibrate(clase === 'info' ? 120 : [200, 100, 200]);
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = clase === 'info' ? 660 : 880; g.gain.value = .15;
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .15);
  } catch { /* sin audio */ }
  if (S.ajustes.voz && 'speechSynthesis' in window && voz) {
    const u = new SpeechSynthesisUtterance(voz);
    u.lang = 'es-PE';
    const v = speechSynthesis.getVoices().find((x) => x.lang.startsWith('es'));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }
}

let avisoT = null;
function mostrarAviso(texto, clase = '') {
  const a = $('#aviso');
  a.textContent = texto; a.className = clase;
  clearTimeout(avisoT);
  avisoT = setTimeout(() => a.classList.add('oculto'), clase === 'info' ? 3000 : 6000);
}

// Los navegadores solo dejan hablar y sonar después del primer toque en la pantalla
function desbloquearAudio() {
  if (S.audioListo) return;
  S.audioListo = true;
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); } catch { /* sin audio */ }
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  pedirPantalla();
  pintarEstado();
}
document.addEventListener('pointerdown', desbloquearAudio, { capture: true });

// ---- GPS: arranca solo al abrir la app ----
function iniciarGPS() {
  if (S.watch != null || S.sim || S.pausado || !S.eje) return;
  if (!('geolocation' in navigator)) { S.gpsError = 'Este teléfono no permite usar el GPS en el navegador'; mostrarCentro(); return; }
  S.watch = navigator.geolocation.watchPosition(
    (p) => alPosicion(p.coords.latitude, p.coords.longitude, p.coords.accuracy, false, p.coords.heading, p.coords.speed, p.coords.altitude),
    (err) => {
      S.gpsError = err.code === 1 ? 'Ubicación bloqueada: permítela para esta app en los ajustes del navegador' : 'Buscando señal GPS…';
      if (!S.enVia) mostrarCentro();
      pintarEstado();
    },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 });
  pedirPantalla();
}

function detenerGPS() {
  if (S.watch != null) navigator.geolocation.clearWatch(S.watch);
  S.watch = null;
}

function salirDeVia() {
  S.enVia = false; S.pos = null; S.u = null; S.hist = []; S.ultTramo = null; S.avisados.clear();
  document.body.classList.remove('recorrido');
  quitarYo();
  actualizarGiro();
}

function pausarGPS(pausar) {
  S.pausado = pausar;
  if (pausar) {
    detenerGPS(); detenerSim(false); salirDeVia(); soltarPantalla();
    mostrarAviso('GPS en pausa', 'info');
  } else {
    iniciarGPS();
    mostrarAviso('GPS activo', 'info');
  }
  mostrarCentro(); pintarEstado();
}

async function pedirPantalla() {
  if (!S.ajustes.pantalla || !('wakeLock' in navigator) || S.wake || S.pausado) return;
  try { S.wake = await navigator.wakeLock.request('screen'); S.wake.addEventListener('release', () => { S.wake = null; }); } catch { /* no disponible */ }
}
function soltarPantalla() { if (S.wake) S.wake.release().catch(() => {}); S.wake = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pedirPantalla(); });

function setSeguir(v) {
  S.seguir = v;
  $('#btn-centrar').classList.toggle('activo', v && S.enVia);
  actualizarGiro();
}

// ---- mapa orientado según tu dirección (como un navegador) ----
// Mientras la app te sigue en la vía, el mapa gira para que lo que tienes delante quede arriba. Leaflet no gira
// mapas: gira su contenedor, del tamaño de la diagonal del marco para que no queden esquinas vacías, y los
// rótulos giran al revés (CSS). Al tocar el mapa vuelve al norte y deja de seguirte, para explorarlo con el dedo;
// ◎ vuelve a seguirte y a girar. La brújula pone el norte arriba sin dejar de seguirte.
S.giro = 0; S.norteFijo = false;
const girando = () => S.ajustes.girarMapa !== false && S.enVia && S.seguir && !S.norteFijo && !!S.u;
const rumboActual = () => (S.pos?.rumbo != null && !isNaN(S.pos.rumbo) && S.pos.vel > 0.8 ? S.pos.rumbo : S.u.az + (S.dir < 0 ? 180 : 0));
function medirGiro() {
  const el = mapa.getContainer(), W = marco.clientWidth, H = marco.clientHeight, D = Math.ceil(Math.hypot(W, H));
  Object.assign(el.style, { width: D + 'px', height: D + 'px', left: (W - D) / 2 + 'px', top: (H - D) / 2 + 'px' });
}
function actualizarGiro() {
  const el = mapa.getContainer();
  if (!girando()) {
    if (!el.classList.contains('girado')) return;
    el.classList.remove('girado');
    ['width', 'height', 'left', 'top', 'transform', '--contra'].forEach((p) => el.style.removeProperty(p));
    S.giro = 0;
    $('#brujula').classList.add('oculto');
    return;
  }
  if (!el.classList.contains('girado')) { mapa.closePopup(); el.classList.add('girado'); medirGiro(); }
  // el giro más corto (de 359° a 1° son 2°, no una vuelta); los cambios de menos de 6° no se notan y, con el ruido del
  // GPS, harían girar el mapa (y todos sus rótulos) cada segundo
  const d = ((-rumboActual() - S.giro) % 360 + 540) % 360 - 180;
  if (Math.abs(d) < 6 && el.style.transform) return;
  S.giro += d;
  el.style.transform = `rotate(${S.giro}deg)`;
  el.style.setProperty('--contra', `${-S.giro}deg`);
  $('#brujula').classList.remove('oculto');
  $('#brujula span').style.transform = `rotate(${S.giro}deg)`;
}
if (window.ResizeObserver) new ResizeObserver(() => { if (mapa.getContainer().classList.contains('girado')) medirGiro(); }).observe(marco);
// Primer toque con el mapa girado: vuelve al norte (el arrastre sigue normal) y se descarta el clic de ese toque, que
// ya no cae donde se tocó. Pero si se tocó un icono (elemento, punto, PI…) se abre su cuadro, y si se tocó la vía, su
// ficha: antes había que tocar dos veces y parecía que la app no respondía.
let tragarClic = 0;
const capaDe = (el) => {
  let hallada = null;
  const buscar = (g) => g.eachLayer((x) => { if (hallada) return; if (x.eachLayer) buscar(x); else if (x._icon === el || x._path === el) hallada = x; });
  [G.elem, G.bm, G.obs, G.curvas].forEach((g) => { if (!hallada && mapa.hasLayer(g)) buscar(g); });
  return hallada;
};
// punto del mapa bajo el dedo con el contenedor girado (Leaflet no sabe que está girado); el ángulo es el que tiene
// en ese instante (puede estar a mitad del giro animado), no el final
function latLngGirado(x, y) {
  const el = mapa.getContainer(), r = el.getBoundingClientRect(), t = new DOMMatrix(getComputedStyle(el).transform), a = -Math.atan2(t.b, t.a);
  const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
  return mapa.containerPointToLatLng([el.offsetWidth / 2 + dx * Math.cos(a) - dy * Math.sin(a), el.offsetHeight / 2 + dx * Math.sin(a) + dy * Math.cos(a)]);
}
const tocarGirado = (e) => {
  if (!mapa.getContainer().classList.contains('girado')) return;
  const blanco = e.target.closest?.('.leaflet-marker-icon, path.leaflet-interactive');
  const capa = blanco && !blanco.classList.contains('toque-eje') ? capaDe(blanco) : null;
  const x = e.clientX ?? e.touches?.[0]?.clientX, y = e.clientY ?? e.touches?.[0]?.clientY;
  const enVia = blanco?.classList.contains('toque-eje') && x != null ? latLngGirado(x, y) : null;
  tragarClic = Date.now() + 500;
  setSeguir(false);
  if (capa?.getPopup?.()) setTimeout(() => capa.openPopup(), 80);
  else if (enVia) setTimeout(() => fichaProgresiva(ubicarLatLon(enVia.lat, enVia.lng).prog), 80);
  else mostrarAviso('Mapa con el norte arriba para que lo explores. Toca ◎ para volver a seguirte', 'info');
};
['pointerdown', 'touchstart', 'mousedown', 'wheel'].forEach((t) => mapa.getContainer().addEventListener(t, tocarGirado, { capture: true, passive: true }));
mapa.getContainer().addEventListener('click', (e) => { if (Date.now() < tragarClic) { e.stopPropagation(); e.preventDefault(); } }, { capture: true });
$('#brujula').onclick = () => { S.norteFijo = true; actualizarGiro(); mostrarAviso('Norte arriba. Toca ◎ para que el mapa vuelva a girar contigo', 'info'); };

// ---- modo demostración: recorre el eje sin salir de la oficina ----
function iniciarSim(desde, kmh, sentido) {
  detenerSim(false); detenerGPS(); salirDeVia();
  S.pausado = false;
  S.sim = { prog: desde, v: kmh / 3.6, dir: sentido };
  S.dir = sentido;
  S.sim.timer = setInterval(() => {
    const s = S.sim;
    s.prog = Math.min(Math.max(s.prog + s.v * s.dir, S.eje.inicio), S.eje.fin);
    const [lat, lon] = S.eje.puntoLatLon(s.prog, 2 * Math.sin(s.prog / 37));
    const az = S.eje.ubicar(...S.eje.punto(s.prog)).az;
    alPosicion(lat, lon, 5, true, (az + (s.dir < 0 ? 180 : 0)) % 360, s.v);
    if (s.prog <= S.eje.inicio || s.prog >= S.eje.fin) detenerSim();
  }, 1000);
  pintarEstado();
}
// al terminar la simulación vuelve el GPS real
function detenerSim(volverGPS = true) {
  if (!S.sim) return;
  clearInterval(S.sim.timer); S.sim = null;
  salirDeVia(); mostrarCentro(); pintarEstado();
  if (volverGPS) iniciarGPS();
}

// ================= estado / sincronización =================
function pintarEstado(extra) {
  const p = proyActual(), partes = [];
  if (p) partes.push(esc(p.nombre));
  if (S.sim) partes.push('<span class="sim">SIMULACIÓN</span>');
  if (S.pausado) partes.push('<button class="chip" data-a="reanudar">⏸ GPS en pausa · Reanudar</button>');
  else if (S.pos && !S.pos.simulada) partes.push(S.pos.prec > 30 ? `<span class="mal">GPS débil ±${Math.round(S.pos.prec)} m</span>` : `GPS ±${Math.round(S.pos.prec)} m`);
  else if (S.gpsError && !S.sim) partes.push(`<span class="mal">${esc(S.gpsError.split(':')[0])}</span>`);
  if (S.ajustes.voz && !S.audioListo && p) partes.push('<button class="chip">🔇 Toca la pantalla para activar la voz</button>');
  if (!navigator.onLine) partes.push('<span class="mal">Sin internet</span>');
  const pend = S.obs.filter((o) => o.sync !== 'ok').length + S.elemPend.length;
  if (pend && p?.url) partes.push(`<span class="mal">${pend} por enviar</span>`);
  if (extra) partes.push(`<span class="mal">${esc(extra)}</span>`);
  $('#estado').innerHTML = partes.join(' · ');
}
$('#estado').addEventListener('click', (e) => { if (e.target.closest('[data-a="reanudar"]')) pausarGPS(false); });
window.addEventListener('online', () => { pintarEstado(); sincronizar(); });
window.addEventListener('offline', () => pintarEstado());

function aplicarDatos(datos) {
  S.datos = datos;
  const c = datos.config || {};
  const zona = +c.ZONA_UTM || 17, sur = String(c.HEMISFERIO || 'S').toUpperCase().startsWith('S');
  S.eje = datos.eje?.length > 1 ? new Eje(datos.eje, zona, sur) : null;
  S.ejeLL = S.eje ? S.eje.latlngs() : null;
  // eje del expediente (hoja EJE_EXPEDIENTE): solo de referencia, cuando el vigente ya tiene replanteo
  S.ejeRef = S.eje?.conReplanteo && datos.ejeRef?.length > 1 ? new Eje(datos.ejeRef, zona, sur) : null;
  // logo del supervisor para las fotos (se carga por proyecto desde la página de administración)
  S.logo = datos.logo ? imagenDe(datos.logo) : null;
  S.tipos = {};
  for (const t of datos.tipos || []) S.tipos[t.TIPO] = [t.NOMBRE, t.COLOR || '#757575'];
  S.elementos = leerElementos(conPendientes(datos.elementos || [], S.elemPend));
  S.secciones = leerSecciones(datos.seccionTipica);
  S.puntos = leerPuntos(datos);
  S.laminas = leerLaminas(datos);
  const firma = S.laminas.map((l) => l.clave + '|' + l.actualizado).join(';');
  if (firma !== S.lamFirma) { S.lamFirma = firma; colaLaminas(); }
  S.secJuegos = leerJuegosSecc(datos);
  const firmaS = S.secJuegos.map((j) => j.clave + '|' + j.actualizado).join(';');
  if (firmaS !== S.secFirma) { S.secFirma = firmaS; colaSecciones(); }
  S.curvas = leerCurvas(datos);
  S.zonas = leerZonas(datos);
  S.actividades = (datos.actividades || []).map(String).filter(Boolean);
  dibujarProyecto();
  if (S.eje && S.encuadrar && !S.enVia) mapa.fitBounds(L.latLngBounds(S.ejeLL), { padding: [20, 20] });
  S.encuadrar = false;
  mostrarCentro();
}

async function abrirProyecto(id) {
  detenerSim(false); detenerGPS(); salirDeVia(); ocultarAcceso();
  S.actual = id; await kv.set('actual', id);
  const p = proyActual();
  S.sesion = p.url ? (await kv.get('sesion:' + id)) || null : null;
  vaciarPantalla();
  if (p.url && !S.sesion) { pintarEstado(); return mostrarAcceso('login'); }
  // solicitud aún pendiente: se pregunta al servidor si ya fue autorizada
  if (p.url && S.sesion.estado !== 'AUTORIZADO' && !(await comprobarAcceso())) return;
  S.obs = await obsDB.todas(id);
  S.etapaVer = '';
  S.elemPend = (await kv.get('elem_pend:' + id)) || [];
  // los metrados y valorizaciones de la versión 4 ya no son de esta app: su copia (con montos) se borra del teléfono
  kv.del('met:' + id).catch(() => {});
  // logo cargado en este celular para esta obra (tiene prioridad sobre el del proyecto)
  const ll = await kv.get('logo:' + id);
  S.logoLocal = ll ? imagenDe(ll) : null;
  S.encuadrar = true;
  const cache = await kv.get('datos:' + id);
  if (cache) aplicarDatos(cache);
  pintarEstado();
  if (p.url) await actualizarDatos(!cache);
  iniciarGPS();
}

// Deja el mapa sin datos (al cambiar de proyecto o al perder el acceso)
function vaciarPantalla() {
  Object.values(S.lamURL).forEach((u) => URL.revokeObjectURL(u));
  Object.assign(S, { datos: null, eje: null, ejeLL: null, elementos: [], puntos: [], secciones: [], obs: [], logo: null, logoLocal: null, pendientes: 0,
    laminas: [], lamCache: {}, lamURL: {}, lamFirma: '', elemPend: [], secJuegos: [], secCache: {}, secFirma: '', curvas: [], actividades: [], zonas: [] });
  dibujarProyecto();
  $('#btn-menu').dataset.n = '';
}

async function actualizarDatos(forzar = false, avisar = false) {
  const p = proyActual();
  if (!p?.url || !navigator.onLine) { if (avisar) mostrarAviso(p?.url ? 'Sin internet: se usan los datos guardados' : 'Proyecto de archivo: no se actualiza desde internet', 'info'); return; }
  if (!autorizado()) return;
  try {
    const srv = A();
    // rol y solicitudes pendientes al día (el administrador puede haberlos cambiado)
    const yo = await srv.yo();
    S.sesion = { ...S.sesion, rol: yo.rol, nombre: yo.nombre };
    S.pendientes = yo.pendientes || 0;
    $('#btn-menu').dataset.n = S.pendientes || '';
    await kv.set('sesion:' + p.id, S.sesion);
    const v = await srv.version();
    if (forzar || v.version !== S.datos?.version) {
      const d = await srv.proyecto();
      await kv.set('datos:' + p.id, d);
      const habia = !!S.datos;
      aplicarDatos(d);
      if (habia) mostrarAviso('Se actualizaron el eje y los elementos del proyecto', 'info');
    } else if (avisar) mostrarAviso('Los datos ya están al día', 'info');
    // láminas que no se pudieron descargar antes
    if (S.laminas.some((l) => !S.lamCache[l.clave]?.svg)) colaLaminas();
    if (S.secJuegos.some((j) => !S.secCache[j.clave])) colaSecciones();
    await sincronizar();
  } catch (e) {
    if (await manejarAcceso(e)) return;
    pintarEstado('No se pudo conectar');
    if (avisar || !S.datos) mostrarAviso('No se pudo conectar con la hoja del proyecto: ' + e.message);
  }
}
setInterval(() => { if (document.visibilityState === 'visible') actualizarDatos(); }, 5 * 60 * 1000);

// ================= acceso: inicio de sesión con Google y autorización del administrador =================
// Respuestas del servidor que cambian el acceso. Devuelve true si se encargó del error.
async function manejarAcceso(e) {
  const id = S.actual;
  if (e?.codigo === 'SESION') {
    await kv.del('sesion:' + id); S.sesion = null; detenerGPS(); salirDeVia(); vaciarPantalla();
    mostrarAcceso('login', e.message); return true;
  }
  if (e?.codigo === 'PENDIENTE') {
    S.sesion = { ...S.sesion, estado: 'PENDIENTE' }; await kv.set('sesion:' + id, S.sesion);
    detenerGPS(); salirDeVia(); vaciarPantalla(); mostrarAcceso('pendiente'); return true;
  }
  if (e?.codigo === 'REVOCADO') { await borrarProyectoLocal(id); mostrarAcceso('revocado'); return true; }
  if (e?.codigo === 'ACTUALIZAR') { mostrarAviso(e.message); return true; }
  return false;
}

// Borra del teléfono los datos de un proyecto: datos, láminas, observaciones, sesión y logo propio
async function borrarProyectoLocal(id, quitarDeLista = false) {
  for (const k of ['datos:', 'laminas:', 'secc:', 'elem_pend:', 'met:', 'met_pend:', 'sesion:', 'logo:']) await kv.del(k + id);
  for (const o of await obsDB.todas(id)) await obsDB.borrar(o.id);
  if (S.actual === id) { S.sesion = null; detenerGPS(); detenerSim(false); salirDeVia(); vaciarPantalla(); }
  if (quitarDeLista) { S.proyectos = S.proyectos.filter((x) => x.id !== id); await kv.set('proyectos', S.proyectos); }
}

function ocultarAcceso() { $('#acceso').classList.add('oculto'); }

function mostrarAcceso(modo, mensaje = '') {
  const p = proyActual(), c = $('#acceso-cuerpo');
  $('#acceso').classList.remove('oculto');
  $('#acceso-proyecto').textContent = p?.nombre || '';
  const g = '<svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.8c4.3-4 6.9-9.9 6.9-17.2z"/><path fill="#FBBC05" d="M10.6 28.6c-.5-1.4-.8-2.9-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.8c-2.1 1.4-4.8 2.2-8.5 2.2-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>';
  const html = {
    login: `${mensaje ? `<p>${esc(mensaje)}</p>` : ''}
      <p>Los datos de la obra son privados del equipo de supervisión. Inicia sesión con tu cuenta de Google.</p>
      <button class="btn blanco" id="ac-login">${g} Iniciar sesión con Google</button>
      <p class="nota">Si es tu primera vez, tu correo queda como solicitud y el administrador debe autorizarte.</p>`,
    pendiente: `<div class="ok">✓</div><p><b>Solicitud enviada</b></p>
      <p>${esc(S.sesion?.correo || '')}</p>
      <p>El administrador de la supervisión debe autorizar tu acceso. Cuando lo haga, toca «Comprobar».</p>
      <button class="btn blanco" id="ac-comprobar">Comprobar de nuevo</button>
      <button class="btn secundario" id="ac-otra">Usar otra cuenta</button>`,
    revocado: `<p><b>El administrador retiró tu acceso a este proyecto.</b></p>
      <p>Los datos del proyecto se borraron de este teléfono.</p>
      <button class="btn secundario" id="ac-otra">Iniciar sesión con otra cuenta</button>`,
    denegado: `<p><b>Tu cuenta no tiene acceso a este proyecto.</b></p><p>${esc(mensaje)}</p>
      <button class="btn secundario" id="ac-otra">Usar otra cuenta</button>`,
    error: `<p>${esc(mensaje)}</p><button class="btn blanco" id="ac-login">Reintentar</button>`,
  }[modo];
  c.innerHTML = html + (S.proyectos.length > 1 || modo !== 'login' ? '<button class="btn secundario" id="ac-proyectos">Proyectos</button>' : '');
  c.querySelector('#ac-login')?.addEventListener('click', iniciarSesion);
  c.querySelector('#ac-otra')?.addEventListener('click', async () => { await kv.del('sesion:' + S.actual); S.sesion = null; iniciarSesion(); });
  c.querySelector('#ac-comprobar')?.addEventListener('click', async () => {
    if (await comprobarAcceso()) abrirProyecto(S.actual);
  });
  c.querySelector('#ac-proyectos')?.addEventListener('click', pantallaProyectos);
}

// Lleva a la página de Google para elegir la cuenta; al volver, terminarLogin completa el acceso
async function iniciarSesion() {
  const p = proyActual();
  if (!p?.url) return;
  if (!navigator.onLine) return mostrarAviso('Necesitas internet para iniciar sesión');
  try {
    const { clientId } = await api(p).info();
    if (!clientId) return mostrarAcceso('error', 'El administrador aún no configuró el inicio de sesión con Google.');
    const nonce = uid() + uid() + uid();
    await kv.set('login', { proyecto: p.id, nonce, t: Date.now() });
    irAGoogle(clientId, nonce, p.id);
  } catch (e) { mostrarAcceso('error', 'No se pudo conectar con el servidor del proyecto: ' + e.message); }
}

// Completa el inicio de sesión al volver de Google. Si algo falla, el motivo se muestra en la
// pantalla de acceso (y se devuelve 'detener' para no reabrir el proyecto por encima).
async function terminarLogin(regreso) {
  const pend = await kv.get('login');
  await kv.del('login');
  const fallo = async (msg) => {
    S.actual = pend?.proyecto || (await kv.get('actual')) || S.proyectos[0]?.id || null;
    mostrarAcceso('error', msg);
    return 'detener';
  };
  if (!pend) return fallo('El inicio de sesión volvió sin los datos de la solicitud (pudo abrirse en otra ventana). Toca «Reintentar» desde la app.');
  if (pend.proyecto !== regreso.estado) return fallo('El inicio de sesión no corresponde a este proyecto. Toca «Reintentar».');
  if (Date.now() - pend.t > 15 * 60000) return fallo('El inicio de sesión tardó demasiado. Toca «Reintentar».');
  const p = S.proyectos.find((x) => x.id === pend.proyecto);
  if (!p) return fallo('No se encontró el proyecto en este teléfono.');
  await kv.set('actual', p.id);
  if (regreso.error) return fallo(`Google no completó el inicio de sesión (${regreso.error}). Toca «Reintentar».`);
  try {
    const r = await api(p).llamar('login', { id_token: regreso.idToken, nonce: pend.nonce, dispositivo: dispositivo() });
    if (r.sesion) await kv.set('sesion:' + p.id, { token: r.sesion, correo: r.correo, nombre: r.nombre, rol: r.rol, estado: r.estado });
    else { S.actual = p.id; mostrarAcceso('denegado', `${r.correo}: acceso ${String(r.estado).toLowerCase()} por el administrador.`); return 'detener'; }
    if (r.estado === 'AUTORIZADO' && !S.ajustes.nombre) { S.ajustes.nombre = r.nombre; await kv.set('ajustes', S.ajustes); }
  } catch (e) { return fallo('El servidor del proyecto no aceptó el inicio de sesión: ' + e.message); }
}

const dispositivo = () => {
  const ua = navigator.userAgent;
  const so = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : 'Otro';
  return `${so} · ${matchMedia('(display-mode: standalone)').matches ? 'app instalada' : 'navegador'}`;
};

// Pregunta al servidor si la sesión ya está autorizada. Devuelve true si se puede continuar.
async function comprobarAcceso() {
  if (!navigator.onLine) { mostrarAcceso('pendiente'); mostrarAviso('Sin internet: no se pudo comprobar'); return false; }
  try {
    const yo = await A().yo();
    S.sesion = { ...S.sesion, estado: 'AUTORIZADO', rol: yo.rol, nombre: yo.nombre };
    await kv.set('sesion:' + S.actual, S.sesion);
    if (!S.ajustes.nombre) { S.ajustes.nombre = yo.nombre; await kv.set('ajustes', S.ajustes); }
    ocultarAcceso();
    return true;
  } catch (e) {
    if (!(await manejarAcceso(e))) mostrarAcceso('error', 'No se pudo comprobar el acceso: ' + e.message);
    return false;
  }
}

async function cerrarSesion() {
  const pend = S.obs.filter((o) => o.sync !== 'ok').length + S.elemPend.length;
  const msg = pend ? `Tienes ${pend} observaciones o cambios de elementos sin enviar: se perderán.\n\n¿Cerrar sesión igual?`
    : 'Al cerrar sesión se borran de este teléfono los datos del proyecto (se vuelven a descargar al entrar).\n\n¿Continuar?';
  if (!confirm(msg)) return;
  cerrarHoja();
  try { await A().llamar('salir'); } catch { /* sin señal: la sesión vence sola */ }
  await borrarProyectoLocal(S.actual);
  mostrarAcceso('login');
}

// En Android, Google puede abrir el inicio de sesión en otra ventana: al volver, se retoma
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !S.actual || $('#acceso').classList.contains('oculto') || S.sesion) return;
  if (await kv.get('sesion:' + S.actual)) abrirProyecto(S.actual);
});

let sincronizando = false;
async function sincronizar() {
  const p = proyActual();
  if (!p?.url || !navigator.onLine || sincronizando || !autorizado()) return;
  sincronizando = true;
  try {
    const A = api(p, S.sesion);
    // cambios de elementos hechos en el teléfono, en el orden en que se hicieron
    let enviados = 0, rechazados = 0;
    while (S.elemPend.length) {
      const { t: _t, ...d } = S.elemPend[0];
      try { await A.enviar('elemento_guardar', d); enviados++; } catch (e) {
        // sin señal o sin acceso: queda en cola; si el servidor lo rechaza (dato no válido), se avisa y se descarta
        if (!(e instanceof ErrorServidor) || ['SESION', 'PENDIENTE', 'REVOCADO', 'ACTUALIZAR'].includes(e.codigo)) throw e;
        rechazados++;
        mostrarAviso(`No se guardó el cambio de ${d.codigo}: ${e.message}`);
      }
      S.elemPend.shift();
      await kv.set('elem_pend:' + p.id, S.elemPend);
    }
    if (enviados) {
      const datos = await A.proyecto();
      await kv.set('datos:' + p.id, datos);
      aplicarDatos(datos);
      if (!rechazados) mostrarAviso(enviados > 1 ? `${enviados} cambios de elementos guardados` : 'Cambio del elemento guardado', 'info');
    } else if (rechazados) aplicarDatos(S.datos);
    for (const o of S.obs.filter((x) => x.sync !== 'ok')) {
      const { fotos: _, ...resto } = o;
      // la hoja guarda la progresiva del expediente (PROG_M) y, como texto, la vigente (PROGRESIVA)
      const obs = { ...resto, fotos: undefined, progTxt: fmtKm(mObs(o), 1) };
      // las fotos van de a una (son pesadas): si se corta la señal, lo enviado no se repite
      const porEnviar = (o.fotos || []).filter((f) => f.datos && !f.url);
      if (!porEnviar.length) await A.enviar('obs_guardar', { obs, fotos: [] });
      for (const f of porEnviar) {
        const r = await A.enviar('obs_guardar', { obs, fotos: [{ id: f.id, nombre: f.nombre, datos: f.datos.split(',')[1] }] });
        if (r.fotos?.[f.id]) { f.url = r.fotos[f.id]; delete f.datos; }
        await obsDB.guardar(o);
      }
      o.sync = 'ok';
      await obsDB.guardar(o);
    }
    const { obs } = await A.observaciones();
    for (const r of obs || []) {
      const l = S.obs.find((x) => x.id === r.id);
      if (l && l.sync !== 'ok') continue;
      if (!l || (r.actualizado || '') > (l.actualizado || '')) {
        const fotos = (r.fotos || []).map((url, i) => l?.fotos?.find((f) => f.url === url) || { id: r.id + '-' + i, url });
        const n = { ...r, fotos, proyecto: p.id, sync: 'ok' };
        await obsDB.guardar(n);
      }
    }
    S.obs = await obsDB.todas(p.id);
    dibujarObs();
  } catch (e) {
    sincronizando = false;
    if (await manejarAcceso(e)) return;
    pintarEstado('Envío pendiente');
  } finally { sincronizando = false; pintarEstado(); }
}

// ================= hoja inferior (pantallas) =================
function hoja(titulo, html, alCerrar) {
  $('#hoja-titulo').textContent = titulo;
  const c = $('#hoja-cuerpo');
  c.innerHTML = html; c.scrollTop = 0;
  $('#hoja').classList.remove('oculto'); $('#velo').classList.remove('oculto');
  hoja.alCerrar = alCerrar;
  return c;
}
function cerrarHoja() {
  $('#hoja').classList.add('oculto'); $('#velo').classList.add('oculto');
  if (hoja.alCerrar) { const f = hoja.alCerrar; hoja.alCerrar = null; f(); }
}
$('#hoja-cerrar').onclick = cerrarHoja;
$('#velo').onclick = cerrarHoja;

function menu() {
  const remoto = !!proyActual()?.url, admin = remoto && S.sesion?.rol === 'admin';
  const pend = remoto ? S.obs.filter((o) => o.sync !== 'ok').length : 0;
  const c = hoja('Menú', `${remoto && S.sesion ? `<div class="usuario-menu"><span style="font-size:26px">👤</span>
      <span><b>${esc(S.sesion.nombre)}</b> · ${esc(ROL_NOMBRE[S.sesion.rol] || S.sesion.rol)}<br><span class="s">${esc(S.sesion.correo)}</span></span></div>` : ''}
    <div class="lista-menu">
    ${admin ? `<button data-a="usuarios"><span class="ic">👥</span>Usuarios y permisos${S.pendientes ? `<span class="nota" style="color:var(--mal);font-weight:700">${S.pendientes} por autorizar</span>` : ''}</button>
    <button data-a="datos"><span class="ic">🛠️</span>Datos del proyecto<span class="nota">eje, elementos, logo</span></button>` : ''}
    <button data-a="nuevaobs"><span class="ic">＋</span>Nueva observación<span class="nota">con fotos</span></button>
    <button data-a="obs"><span class="ic">📝</span>Observaciones<span class="nota">${S.obs.filter((o) => o.estado !== 'ANULADA' && enEtapa(o)).length}${S.etapaVer ? ` · solo ${ETAPAS[S.etapaVer].corto}` : ''}${pend ? ` · ${pend} por enviar` : ''}</span></button>
    <button data-a="puntos"><span class="ic">📍</span>Puntos de control<span class="nota">${S.puntos.length}</span></button>
    <button data-a="elementos"><span class="ic">🧱</span>Elementos de obra<span class="nota">${S.elementos.length}</span></button>
    <button data-a="zonas"><span class="ic">⛏️</span>Zonas de trabajo<span class="nota">voladura, suelos · ${S.zonas.filter((z) => z.estado !== 'ANULADA').length}</span></button>
    ${puede('tecnico') && S.secJuegos.length ? '<button data-a="vol"><span class="ic">📐</span>Volúmenes por tramo<span class="nota">corte y relleno cada 5 km</span></button>' : ''}
    <button data-a="gps"><span class="ic">${S.pausado ? '▶️' : '⏸️'}</span>${S.pausado ? 'Reanudar GPS' : 'Pausar GPS (ahorrar batería)'}</button>
    <button data-a="proyectos"><span class="ic">📁</span>Proyectos<span class="nota">${esc(proyActual()?.nombre || 'ninguno')}</span></button>
    <button data-a="actualizar"><span class="ic">🔄</span>Actualizar datos ahora</button>
    <button data-a="ajustes"><span class="ic">⚙️</span>Ajustes y avisos</button>
    <button data-a="sello"><span class="ic">📷</span>Sello de las fotos</button>
    <button data-a="demo"><span class="ic">🚶</span>Modo demostración${S.sim ? '<span class="nota">en curso</span>' : ''}</button>
    <button data-a="ayuda"><span class="ic">❓</span>Cómo se usa</button>
    ${remoto && S.sesion ? '<button data-a="salir"><span class="ic">🔒</span>Cerrar sesión</button>' : ''}
  </div><p class="ayuda" style="text-align:center;margin-top:14px">Recorrido de Obra v${VERSION_APP}</p>`);
  c.querySelectorAll('.lista-menu button').forEach((b) => b.onclick = () => ({
    nuevaobs: () => abrirObs(), elementos: pantallaElementos, obs: pantallaObs, proyectos: pantallaProyectos,
    gps: () => { cerrarHoja(); pausarGPS(!S.pausado); },
    actualizar: () => { cerrarHoja(); actualizarDatos(true, true); }, ajustes: pantallaAjustes, sello: pantallaSello, demo: pantallaDemo, ayuda: pantallaAyuda,
    usuarios: pantallaUsuarios, datos: () => { location.href = 'admin.html'; }, salir: cerrarSesion,
    puntos: pantallaPuntos, vol: pantallaVolumenes, zonas: pantallaZonas,
  })[b.dataset.a]());
}

// ================= zonas de trabajo: voladura de roca fija o suelta, tipos de suelo… =================
// Un tramo de un lado (o de los dos) entre dos distancias al eje. La hoja guarda la progresiva del expediente.
const TIPOS_ZONA = {
  ROCA_FIJA: ['Voladura de roca fija', '#b71c1c'], ROCA_SUELTA: ['Voladura de roca suelta', '#ef6c00'],
  MATERIAL_SUELTO: ['Material suelto', '#f9a825'], SUELO: ['Tipo de suelo', '#6d4c41'], INESTABLE: ['Zona inestable / derrumbe', '#ad1457'],
  OTRO: ['Otro trabajo', '#546e7a'],
};
const ESTADOS_ZONA = ['PREVISTA', 'EN EJECUCIÓN', 'CONCLUIDA', 'ANULADA'];
const nombreZona = (t) => (TIPOS_ZONA[t] || TIPOS_ZONA.OTRO)[0];
const zonasEn = (m) => S.zonas.filter((z) => z.estado !== 'ANULADA' && m >= z.ini - 0.5 && m <= z.fin + 0.5);
const colorZona = (t) => (TIPOS_ZONA[t] || TIPOS_ZONA.OTRO)[1];

function leerZonas(datos) {
  const n = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
  return (datos.zonas || []).filter((z) => z.ID && n(z.PROG_INI) != null && n(z.PROG_FIN) != null).map((z) => ({
    id: String(z.ID), tipo: String(z.TIPO || 'OTRO').toUpperCase(), ini: deRef(n(z.PROG_INI)), fin: deRef(n(z.PROG_FIN)), iniRef: n(z.PROG_INI), finRef: n(z.PROG_FIN),
    lado: String(z.LADO || 'AMBOS').toUpperCase(), desde: n(z.DESDE_M) ?? 0, hasta: n(z.HASTA_M) ?? 15, desc: z.DESCRIPCION || '',
    estado: String(z.ESTADO || 'PREVISTA').toUpperCase(), obs: z.OBS || '', documento: z.DOCUMENTO || '',
    actualizado: z.ACTUALIZADO || '', actualizadoPor: z.ACTUALIZADO_POR || '',
  })).sort((a, b) => a.ini - b.ini);
}

// Franja de la zona a un lado del eje, de «desde» a «hasta» metros (+ = derecha)
function poligonoZona(z, signo) {
  const paso = Math.max(2, (z.fin - z.ini) / 60), ida = [], vuelta = [];
  for (let m = z.ini; m < z.fin + paso / 2; m += paso) {
    const p = Math.min(m, z.fin);
    ida.push(S.eje.puntoLatLon(p, signo * z.desde)); vuelta.push(S.eje.puntoLatLon(p, signo * z.hasta));
  }
  return ida.concat(vuelta.reverse());
}

function dibujarZonas() {
  for (const z of S.zonas) {
    if (z.estado === 'ANULADA') continue;
    const color = colorZona(z.tipo), concluida = z.estado === 'CONCLUIDA';
    z.capa = null;
    for (const s of z.lado === 'AMBOS' ? [-1, 1] : [z.lado === 'LI' ? -1 : 1]) {
      const pol = L.polygon(poligonoZona(z, s), { pane: 'zonas', color, weight: 2, opacity: .95, fillColor: color, fillOpacity: concluida ? .12 : .3, dashArray: concluida ? '6 4' : null })
        .bindPopup(() => popupZona(z), POPUP).addTo(G.zonas);
      z.capa = z.capa || pol;
    }
    const s = z.lado === 'LI' ? -1 : 1;
    L.marker(S.eje.puntoLatLon((z.ini + z.fin) / 2, s * z.hasta), {
      icon: L.divIcon({ className: '', html: `<div class="etq-zona" style="background:${color}">${esc(z.id)} · ${esc(nombreZona(z.tipo))}</div>`, iconSize: null, iconAnchor: [0, 8] }),
      interactive: false, pane: 'zonas',
    }).addTo(G.zonas);
  }
}

// lleva el mapa a la zona y abre su cuadro (desde la ficha o la lista de zonas)
function irAZona(z) {
  cerrarHoja(); setSeguir(false); G.zonas.addTo(mapa);
  const m = (z.ini + z.fin) / 2, s = z.lado === 'LI' ? -1 : 1;
  mapa.setView(S.eje.puntoLatLon(m), Math.max(mapa.getZoom(), 17));
  if (z.capa) z.capa.openPopup(S.eje.puntoLatLon(m, s * (z.desde + z.hasta) / 2));
  else L.popup(POPUP).setLatLng(S.eje.puntoLatLon(m)).setContent(popupZona(z)).openOn(mapa); // anulada: no se dibuja
}

const textoLadoZona = (z) => (z.lado === 'AMBOS' ? 'ambos lados' : z.lado) + ` · de ${z.desde} a ${z.hasta} m del eje`;
function popupZona(z) {
  const d = document.createElement('div');
  d.innerHTML = `<h3><span class="ley-zona" style="display:inline-block;border-color:${colorZona(z.tipo)};background:${colorZona(z.tipo)}55"></span> ${esc(z.id)}</h3>
    <b>${esc(nombreZona(z.tipo))}</b>${z.desc ? ` · ${esc(z.desc)}` : ''}<br>
    Km ${fmtKmUbic(z.ini, z.fin)} (${Math.round(z.fin - z.ini)} m) · ${esc(textoLadoZona(z))}<br>
    Estado: <b>${esc(z.estado)}</b>${z.obs ? `<p class="ayuda">${esc(z.obs)}</p>` : '<br>'}
    ${z.documento ? `<span class="ayuda">Según: <b>${esc(z.documento)}</b></span><br>` : ''}
    ${z.actualizadoPor ? `<span class="ayuda">Último cambio: ${esc(z.actualizadoPor)}${z.actualizado ? ' · ' + fechaCorta(z.actualizado) : ''}</span>` : ''}
    <div class="fila" style="margin-top:8px"><button class="btn crece" data-a="ficha">Ficha Km</button>${puede('tecnico') ? '<button class="btn crece" data-a="editar">✎ Editar</button>' : ''}</div>
    ${proyActual()?.url ? '<div class="fila" style="margin-top:6px"><button class="btn crece" data-a="hist">🕘 Historial</button></div>' : ''}`;
  d.querySelector('[data-a="ficha"]').onclick = () => { mapa.closePopup(); fichaProgresiva((z.ini + z.fin) / 2); };
  d.querySelector('[data-a="editar"]')?.addEventListener('click', () => { mapa.closePopup(); editarZona(z); });
  d.querySelector('[data-a="hist"]')?.addEventListener('click', () => { mapa.closePopup(); verHistorialDatos('ZONAS', z.id, z.id); });
  return d;
}

// Registrar o editar una zona (necesita internet: se guarda directo en la hoja, con su historial)
function editarZona(z = null, pre = {}, f = null) {
  if (!S.eje) return;
  if (!puede('tecnico')) return mostrarAviso('Tu rol no permite registrar zonas. Pídelo al administrador.');
  const p0 = Math.round(pre.prog ?? S.u?.prog ?? 0);
  f = f || { tipo: z?.tipo || 'ROCA_FIJA', ini: z?.ini ?? p0, fin: z?.fin ?? p0 + 40, lado: z?.lado || 'LD', desde: z?.desde ?? 0, hasta: z?.hasta ?? 15,
    desc: z?.desc || '', estado: z?.estado || 'PREVISTA', obs: z?.obs || '', motivo: '', documento: '' };
  const c = hoja(z ? `Zona ${z.id}` : 'Nueva zona de trabajo', `
    <label class="campo">Tipo de trabajo o de terreno</label>
    <div class="chips" id="zn-tipo">${Object.entries(TIPOS_ZONA).map(([k, [t, col]]) => `<button data-t="${k}" class="${k === f.tipo ? 'sel' : ''}"><span class="ley-zona" style="display:inline-block;border-color:${col};background:${col}55;margin-right:4px"></span>${t}</button>`).join('')}</div>
    <label class="campo" for="zn-desc">Detalle</label><input id="zn-desc" type="text" value="${esc(f.desc)}" placeholder="Ej.: GP-GM (SUCS) / A-1-a, voladura controlada…">
    <label class="campo">Tramo</label>
    <div class="fila"><div class="crece"><span class="ayuda">Desde</span><input id="zn-ini" type="text" inputmode="decimal" value="${fmtKm(f.ini, 1)}"></div>
      <div class="crece"><span class="ayuda">Hasta</span><input id="zn-fin" type="text" inputmode="decimal" value="${fmtKm(f.fin, 1)}"></div></div>
    <div class="fila" style="margin-top:6px"><span class="ayuda" style="width:46px">Desde</span><button class="btn crece" data-u="gps-ini">📍 Mi GPS</button><button class="btn crece" data-u="mapa-ini">✛ Mapa</button></div>
    <div class="fila" style="margin-top:6px"><span class="ayuda" style="width:46px">Hasta</span><button class="btn crece" data-u="gps-fin">📍 Mi GPS</button><button class="btn crece" data-u="mapa-fin">✛ Mapa</button></div>
    <label class="campo">Lado (según los planos)</label>
    <div class="chips" id="zn-lado">${[['LI', 'Izquierdo (LI)'], ['AMBOS', 'Ambos'], ['LD', 'Derecho (LD)']].map(([k, t]) => `<button data-l="${k}" class="${f.lado === k ? 'sel' : ''}">${t}</button>`).join('')}</div>
    <div class="fila"><div class="crece"><span class="ayuda">Desde (m del eje)</span><input id="zn-desde" type="text" inputmode="decimal" value="${f.desde}"></div>
      <div class="crece"><span class="ayuda">Hasta (m del eje)</span><input id="zn-hasta" type="text" inputmode="decimal" value="${f.hasta}"></div></div>
    <label class="campo">Estado</label>
    <div class="chips" id="zn-est">${ESTADOS_ZONA.map((k) => `<button data-s="${k}" class="${k === f.estado ? 'sel' : ''}">${k}</button>`).join('')}</div>
    <label class="campo" for="zn-obs">Nota</label><input id="zn-obs" type="text" value="${esc(f.obs)}">
    <label class="campo" for="zn-mot">Motivo del cambio <span style="color:var(--mal)">*</span></label>
    <textarea id="zn-mot" placeholder="Ej.: estudio de suelos, inspección de campo">${esc(f.motivo)}</textarea>
    <label class="campo" for="zn-doc">Documento de sustento</label><input id="zn-doc" type="text" value="${esc(f.documento)}" placeholder="Informe, carta, asiento…">
    <p class="ayuda">Se guarda en la hoja del proyecto con su historial (necesita internet).</p>
    <div class="botones"><button class="btn" id="zn-cancel">Cancelar</button><button class="btn primario" id="zn-ok">Guardar</button></div>`);
  const leer = () => {
    // sin tocar el campo se conserva la progresiva exacta (el campo la muestra al decímetro)
    const aTxt = c.querySelector('#zn-ini').value.trim(), bTxt = c.querySelector('#zn-fin').value.trim();
    if (aTxt !== fmtKm(f.ini, 1)) f.ini = leerKm(aTxt) ?? f.ini;
    if (bTxt !== fmtKm(f.fin, 1)) f.fin = leerKm(bTxt) ?? f.fin;
    f.desde = +String(c.querySelector('#zn-desde').value).replace(',', '.');
    f.hasta = +String(c.querySelector('#zn-hasta').value).replace(',', '.');
    f.desc = c.querySelector('#zn-desc').value.trim(); f.obs = c.querySelector('#zn-obs').value.trim();
    f.motivo = c.querySelector('#zn-mot').value.trim(); f.documento = c.querySelector('#zn-doc').value.trim();
  };
  const chips = (sel, campo, attr) => c.querySelectorAll(sel + ' button').forEach((b) => b.onclick = () => {
    f[campo] = b.dataset[attr]; c.querySelectorAll(sel + ' button').forEach((x) => x.classList.toggle('sel', x === b));
  });
  chips('#zn-tipo', 'tipo', 't'); chips('#zn-lado', 'lado', 'l'); chips('#zn-est', 'estado', 's');
  const poner = (cual, u) => { f[cual] = Math.round(u.prog * 10) / 10; c.querySelector('#zn-' + cual).value = fmtKm(f[cual], 1); };
  c.querySelectorAll('[data-u]').forEach((b) => b.onclick = () => {
    const [como, cual] = b.dataset.u.split('-');
    leer();
    if (como === 'mapa') {
      cerrarHoja();
      return elegirEnMapa(`Pon la mira + en el ${cual === 'ini' ? 'inicio' : 'fin'} de la zona`, (u) => { editarZona(z, pre, f); if (u) poner(cual, u); }, f[cual]);
    }
    if (S.pos && !S.pos.simulada && Date.now() - S.pos.t < 15000 && S.u) return poner(cual, S.u);
    navigator.geolocation.getCurrentPosition((p) => poner(cual, ubicarLatLon(p.coords.latitude, p.coords.longitude)),
      () => mostrarAviso('No se pudo obtener la posición GPS'), { enableHighAccuracy: true, timeout: 20000 });
  });
  c.querySelector('#zn-cancel').onclick = cerrarHoja;
  c.querySelector('#zn-ok').onclick = async () => {
    leer();
    if (Math.abs(f.fin - f.ini) < 1) return mostrarAviso('El tramo debe tener inicio y fin');
    if (!(f.hasta > f.desde && f.desde >= 0)) return mostrarAviso('Revisa las distancias al eje (desde < hasta)');
    if (!f.motivo) { c.querySelector('#zn-mot').focus(); return mostrarAviso('Escribe el motivo del cambio'); }
    if (!proyActual()?.url || !navigator.onLine) return mostrarAviso('Necesitas internet para guardar la zona');
    const ref = (m, antes, ahora) => (antes != null && igualProg(m, ahora) ? antes : aRef(m));
    try {
      const r = await A().llamar('zona_guardar', { id: z?.id || '', tipo: f.tipo, ini: ref(f.ini, z?.iniRef, z?.ini), fin: ref(f.fin, z?.finRef, z?.fin),
        lado: f.lado, desde: f.desde, hasta: f.hasta, desc: f.desc, estado: f.estado, obs: f.obs, motivo: f.motivo, documento: f.documento });
      cerrarHoja();
      mostrarAviso(`Zona ${r.id} guardada`, 'info');
      G.zonas.addTo(mapa);
      await actualizarDatos(true);
    } catch (er) { if (!(await manejarAcceso(er))) mostrarAviso('No se pudo guardar la zona: ' + er.message); }
  };
}

function pantallaZonas() {
  const activas = S.zonas.filter((z) => z.estado !== 'ANULADA');
  const c = hoja('Zonas de trabajo', `
    ${puede('tecnico') ? '<button class="btn primario" id="zn-nueva" style="width:100%;margin-bottom:10px">＋ Nueva zona (voladura, tipo de suelo…)</button>' : ''}
    <p class="ayuda">Tramos de la vía con un trabajo o un terreno particular. En el mapa: capa «Zonas de trabajo».</p>
    <div id="zn-lista">${S.zonas.map((z, i) => `<button class="item ${z.estado === 'ANULADA' ? 'anulado' : ''}" data-i="${i}">
      <span class="ley-zona" style="border-color:${colorZona(z.tipo)};background:${colorZona(z.tipo)}55"></span>
      <span><span class="t">${esc(z.id)} · ${esc(nombreZona(z.tipo))}</span><br><span class="s">${esc(z.desc || textoLadoZona(z))}</span></span>
      <span class="der">${fmtKm(z.ini)}<br><span class="s">a ${fmtKm(z.fin)}</span><br><span class="s">${esc(z.estado)}</span></span></button>`).join('')
      || '<p class="ayuda">Todavía no hay zonas registradas.</p>'}</div>
    <p class="ayuda">${activas.length} activa(s).</p>`);
  c.querySelector('#zn-nueva')?.addEventListener('click', () => editarZona(null, { prog: S.enVia && S.u ? S.u.prog : ubicarLatLon(mapa.getCenter().lat, mapa.getCenter().lng).prog }));
  c.querySelectorAll('[data-i]').forEach((b) => b.onclick = () => irAZona(S.zonas[+b.dataset.i]));
}

// Leyenda: distintivos de los elementos y colores de las zonas
function leyenda() {
  const fila = (html, t) => `<div class="ley-fila">${html}<span>${t}</span></div>`;
  dialogo('Leyenda', `
    <p><b>Situación respecto del expediente</b> (cuadrado arriba a la derecha del ícono)</p>
    ${['REUBICADO', 'CAMBIADO', 'NUEVO', 'ANULADO'].map((k) => fila(distintivo(SITUACION[k], 'linea'), SITUACION[k].nombre)).join('')}
    <p class="ayuda">Lo reubicado se ve también en su ubicación original (en gris, capa «Expediente»), unido con una línea magenta; lo eliminado queda solo en esa capa.</p>
    <p><b>Seguimiento de la supervisión</b> (círculo abajo a la derecha; sin círculo = pendiente)</p>
    ${['EN PROCESO', 'OBSERVADO', 'SUBSANADO', 'CONFORME'].map((k) => fila(distintivo(SEGUIMIENTO[k], 'seg linea'), SEGUIMIENTO[k].nombre)).join('')}
    <p><b>Observaciones</b> (el color es su estado; la forma, su etapa)</p>
    ${Object.entries(ETAPAS).map(([k, v]) => fila(`<span class="ley-obs ${k.toLowerCase()}">${v.letra}</span>`, v.nombre)).join('')}
    <p><b>Zonas de trabajo</b></p>
    ${Object.values(TIPOS_ZONA).map(([t, col]) => fila(`<span class="ley-zona" style="border-color:${col};background:${col}55"></span>`, t)).join('')}
    <p><b>Ejes</b></p>
    ${fila('<span style="display:inline-block;width:22px;border-top:4px solid #ffd54f;outline:1px solid #555"></span>', 'Eje vigente (replanteo del contratista donde lo hay)')}
    ${fila('<span style="display:inline-block;width:22px;border-top:3px dashed #8e24aa"></span>', 'Eje del expediente (referencia)')}
    ${juegosProp().length ? fila(`<span style="display:inline-block;width:22px;border-top:3px dashed ${COLOR_PROP}"></span>`, 'Propuesta de la supervisión, km 5-10 (rótulos «P» cada 500 m con sus progresivas; de cerca, sus curvas)') + fila('<span class="etq-prop-obra">Q-04</span>', 'Obra de arte de la propuesta: tócala para ver cauce, rasante y altura') : ''}`);
}

// Secciones transversales: la de donde estás (o la de la mira + del mapa) o la de una progresiva que escribas
function pantallaSecciones() {
  if (!S.eje) return mostrarAviso('El proyecto aún no tiene el eje cargado');
  const c = hoja('Secciones transversales', `
    <div class="opciones-sx">
      <button class="btn primario" id="sx-actual">📍 Actual<span>${S.enVia && S.u ? `Km ${fmtKm(S.u.prog)}, donde estás` : 'la del centro del mapa (mira +)'}</span></button>
      <button class="btn" id="sx-poner">⌨ Poner progresiva<span>escribe el Km y ve a esa sección</span></button>
      ${juegosProp().map((j) => `<button class="btn" data-perfil="${esc(j.clave)}">📈 Perfil de la propuesta<span>Km ${fmtProg(j.ini)} a ${fmtProg(j.fin)}, con PIV, curvas y obras de arte</span></button>`).join('')}
    </div>
    <div id="sx-form" class="oculto">
      <label class="campo" for="sx-prog">Progresiva</label>
      <input id="sx-prog" type="text" inputmode="decimal" placeholder="Ej. 12+500">
      <p class="ayuda">Como en los planos (12+500) o en metros (12500). La vía va de ${fmtKm(S.eje.inicio)} a ${fmtKm(S.eje.fin)}.</p>
      <button class="btn primario" id="sx-ir" style="width:100%">Ir a la sección</button>
    </div>`);
  const inp = c.querySelector('#sx-prog');
  c.querySelector('#sx-actual').onclick = fichaAqui;
  c.querySelectorAll('[data-perfil]').forEach((b) => b.onclick = () => verPerfilCompleto(S.secJuegos.find((j) => j.clave === b.dataset.perfil)));
  c.querySelector('#sx-poner').onclick = () => { c.querySelector('#sx-form').classList.remove('oculto'); inp.focus(); };
  const ir = () => {
    const p = leerKm(inp.value);
    if (p == null) return mostrarAviso('Escribe una progresiva válida, por ejemplo 12+500');
    if (p < S.eje.inicio || p > S.eje.fin) return mostrarAviso(`La vía va de ${fmtKm(S.eje.inicio)} a ${fmtKm(S.eje.fin)}`);
    setSeguir(false);
    mapa.setView(S.eje.puntoLatLon(p), Math.max(mapa.getZoom(), 17));
    fichaProgresiva(p);
  };
  c.querySelector('#sx-ir').onclick = ir;
  inp.onkeydown = (e) => { if (e.key === 'Enter') ir(); };
}

// Ficha en tu posición (en la vía) o en el centro del mapa (mira +)
function fichaAqui() {
  if (!S.eje) return;
  if (S.enVia && S.u) return fichaProgresiva(S.u.prog);
  const c = mapa.getCenter(), u = ubicarLatLon(c.lat, c.lng);
  if (u.dist > 500) return mostrarAviso('Acerca el centro del mapa (mira +) a la vía o usa «Poner progresiva»');
  fichaProgresiva(u.prog);
}
$('#prog').addEventListener('click', fichaAqui);

// ---- usuarios y permisos (solo administrador) ----
const fechaCorta = (v) => (v ? new Date(v).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');

async function pantallaUsuarios() {
  const c = hoja('Usuarios y permisos', '<p class="ayuda">Cargando…</p>');
  let lista;
  try { lista = (await A().llamar('usuarios')).usuarios; } catch (e) {
    if (!(await manejarAcceso(e))) c.innerHTML = `<p class="ayuda">No se pudo cargar: ${esc(e.message)}</p>`;
    return;
  }
  S.pendientes = lista.filter((u) => u.estado === 'PENDIENTE').length;
  $('#btn-menu').dataset.n = S.pendientes || '';
  const roles = (sel) => Object.entries(ROL_NOMBRE).filter(([k]) => k !== 'admin')
    .map(([k, t]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${t}</option>`).join('');
  const fila = (u) => `<div class="usuario-fila" data-c="${esc(u.correo)}">
    <div class="t">${esc(u.nombre || u.correo)}${u.principal ? ' <span class="etq ok">administrador principal</span>' : ''}</div>
    <div class="s">${esc(u.correo)}</div>
    <div class="s">${u.estado === 'PENDIENTE' ? `Solicitó acceso: ${fechaCorta(u.solicitado)}` : `Último acceso: ${fechaCorta(u.ultimoAcceso)}`}</div>
    ${u.principal ? '' : {
      PENDIENTE: `<div class="fila"><select data-rol>${roles('campo')}</select><button class="btn primario" data-est="AUTORIZADO">Autorizar</button><button class="btn peligro" data-est="RECHAZADO">Rechazar</button></div>`,
      AUTORIZADO: `<div class="fila"><select data-rol data-cambia>${roles(u.rol)}</select><button class="btn peligro" data-est="DESACTIVADO">Desactivar</button></div>`,
      DESACTIVADO: `<div class="fila"><select data-rol>${roles(u.rol)}</select><button class="btn" data-est="AUTORIZADO">Reactivar</button></div>`,
      RECHAZADO: `<div class="fila"><select data-rol>${roles(u.rol)}</select><button class="btn" data-est="AUTORIZADO">Autorizar</button></div>`,
    }[u.estado] || ''}</div>`;
  const grupo = (est, titulo) => {
    const g = lista.filter((u) => u.estado === est);
    return g.length ? `<h3 class="grupo-usuarios">${titulo} (${g.length})</h3>${g.map(fila).join('')}` : '';
  };
  c.innerHTML = `<p class="ayuda">Quien abre la app e inicia sesión por primera vez aparece aquí como solicitud.
      <b>Campo</b>: mapa, recorrido, secciones, fotos y observaciones · <b>Técnico</b> y <b>Acceso total</b>: + mueven, agregan o anulan elementos de obra.</p>
    ${grupo('PENDIENTE', 'Solicitudes por autorizar') || '<p class="ayuda">No hay solicitudes pendientes.</p>'}
    ${grupo('AUTORIZADO', 'Autorizados')}${grupo('DESACTIVADO', 'Desactivados')}${grupo('RECHAZADO', 'Rechazados')}
    <div class="botones"><button class="btn" id="u-registro">Registro de accesos</button><button class="btn peligro" id="u-cerrar">Cerrar todas las sesiones</button></div>`;

  const actualizar = async (correo, estado, rol) => {
    try {
      await A().llamar('usuario_actualizar', { correo, estado, rol });
      mostrarAviso(estado === 'AUTORIZADO' ? 'Acceso autorizado' : estado ? 'Acceso actualizado' : 'Rol actualizado', 'info');
    } catch (e) { if (!(await manejarAcceso(e))) mostrarAviso('No se pudo actualizar: ' + e.message); }
    pantallaUsuarios();
  };
  c.querySelectorAll('.usuario-fila[data-c]').forEach((f) => {
    const correo = f.dataset.c, sel = f.querySelector('[data-rol]');
    f.querySelectorAll('[data-est]').forEach((b) => b.onclick = () => {
      const est = b.dataset.est;
      if ((est === 'DESACTIVADO' || est === 'RECHAZADO') && !confirm(`¿${est === 'DESACTIVADO' ? 'Desactivar' : 'Rechazar'} a ${correo}?\n\nPierde el acceso y, en su próxima conexión, se borran los datos de su teléfono.`)) return;
      actualizar(correo, est, sel?.value);
    });
    if (sel?.dataset.cambia !== undefined) sel.onchange = () => actualizar(correo, '', sel.value);
  });
  c.querySelector('#u-registro').onclick = pantallaRegistro;
  c.querySelector('#u-cerrar').onclick = async () => {
    if (!confirm('Se cerrarán las sesiones de todos los demás usuarios. Tendrán que volver a iniciar sesión. ¿Continuar?')) return;
    try { const r = await A().llamar('cerrar_sesiones'); mostrarAviso(`Se cerraron ${r.cerradas} sesiones`, 'info'); }
    catch (e) { if (!(await manejarAcceso(e))) mostrarAviso('No se pudo: ' + e.message); }
  };
}

async function pantallaRegistro() {
  const c = hoja('Registro de accesos', '<p class="ayuda">Cargando…</p>', pantallaUsuarios);
  try {
    const { registro } = await A().llamar('registro', { n: 300 });
    c.innerHTML = `<p class="ayuda">Últimos ${registro.length} movimientos (el registro completo está en la hoja REGISTRO).</p>` +
      registro.map((r) => `<div class="registro-fila"><b>${fechaCorta(r.FECHA)}</b> · ${esc(r.CORREO)}<br>${esc(r.ACCION)}${r.DETALLE ? ` <span class="ayuda">${esc(r.DETALLE)}</span>` : ''}</div>`).join('');
  } catch (e) { if (!(await manejarAcceso(e))) c.innerHTML = `<p class="ayuda">No se pudo cargar: ${esc(e.message)}</p>`; }
}

function pantallaElementos() {
  const tipos = [...new Set(S.elementos.map((e) => e.tipo))];
  let filtro = null, vista = '';
  // vistas: por situación respecto del expediente o por seguimiento (con cuántos hay de cada uno)
  const VISTAS = [['', 'Todos', () => true], ...['REUBICADO', 'CAMBIADO', 'NUEVO', 'ANULADO'].map((k) => [k, SITUACION[k].nombre.split(' (')[0], (e) => situacion(e) === k]),
    ...['EN PROCESO', 'OBSERVADO', 'SUBSANADO', 'CONFORME'].map((k) => ['seg:' + k, SEGUIMIENTO[k].nombre, (e) => situacion(e) !== 'ANULADO' && seguimientoDe(e) === k])];
  const prueba = (v) => VISTAS.find((x) => x[0] === v)[2];
  const c = hoja('Elementos de obra', `
    ${puede('tecnico') ? '<button class="btn primario" id="e-nuevo" style="width:100%;margin-bottom:10px">＋ Nuevo elemento (o tramo: cuneta, muro…)</button>' : ''}
    <input id="e-txt" type="search" placeholder="Buscar código o descripción">
    <div class="chips" id="e-vista" style="margin-top:10px">${VISTAS.map(([k, t, fn]) => {
      const n = S.elementos.filter(fn).length, d = k.startsWith('seg:') ? distintivo(SEGUIMIENTO[k.slice(4)], 'seg linea') : k ? distintivo(SITUACION[k], 'linea') : '';
      return k && !n ? '' : `<button data-v="${esc(k)}" class="${k ? '' : 'sel'}">${d}${t} (${n})</button>`;
    }).join('')}</div>
    <div class="chips" id="e-tipos" style="margin:10px 0"><button data-t="" class="sel">Todos los tipos</button>${tipos.map((t) => `<button data-t="${esc(t)}">${miniTipo(t, colorTipo(t), 22)}${esc(nombreTipo(t))}</button>`).join('')}</div>
    <div id="e-lista"></div>`);
  const pintar = () => {
    const q = c.querySelector('#e-txt').value.trim().toLowerCase();
    const lst = S.elementos.filter((e) => (!filtro || e.tipo === filtro) && (!q || (e.codigo + ' ' + e.desc).toLowerCase().includes(q)) && prueba(vista)(e));
    c.querySelector('#e-lista').innerHTML = lst.slice(0, 400).map((e) => {
      const sit = situacion(e), seg = seguimientoDe(e);
      return `<button class="item ${sit === 'ANULADO' ? 'anulado' : ''}" data-i="${S.elementos.indexOf(e)}">
      ${miniTipo(e.tipo, sit === 'ANULADO' ? '#9e9e9e' : colorTipo(e.tipo))}
      <span><span class="t">${esc(e.codigo)}</span><br><span class="s">${esc(e.desc)}${e.obs ? ' · ⚠' : ''}${movido(e) ? ` · expediente: ${fmtProg(e.iniExp)}` : ''}</span></span>
      <span class="der">${fmtKm(e.ini)}${e.fin != null ? '<br><span class="s">a ' + fmtKm(e.fin) + '</span>' : ''}<br>
        ${sit !== 'SIN CAMBIO' ? distintivo(SITUACION[sit], 'linea') : ''}${sit !== 'ANULADO' && seg !== 'PENDIENTE' ? distintivo(SEGUIMIENTO[seg], 'seg linea') : ''}${e.pendiente ? ' <span class="etq pend">por enviar</span>' : ''}</span></button>`;
    }).join('') || '<p class="ayuda">No hay elementos con ese filtro.</p>';
    c.querySelectorAll('.item').forEach((b) => b.onclick = () => {
      const e = S.elementos[+b.dataset.i];
      cerrarHoja(); setSeguir(false);
      if (situacion(e) === 'ANULADO') G.exp.addTo(mapa); // los eliminados están en la capa del expediente
      mapa.setView(e.capa.getLatLng(), 17);
      setTimeout(() => e.capa?.openPopup(), 300);
    });
  };
  c.querySelector('#e-txt').oninput = pintar;
  c.querySelectorAll('#e-tipos button').forEach((b) => b.onclick = () => {
    filtro = b.dataset.t || null;
    c.querySelectorAll('#e-tipos button').forEach((x) => x.classList.toggle('sel', x === b));
    pintar();
  });
  c.querySelectorAll('#e-vista button').forEach((b) => b.onclick = () => {
    vista = b.dataset.v;
    c.querySelectorAll('#e-vista button').forEach((x) => x.classList.toggle('sel', x === b));
    pintar();
  });
  c.querySelector('#e-nuevo')?.addEventListener('click', () => {
    // en el punto donde estás (en la vía) o donde mira el mapa
    const m = mapa.getCenter(), u = S.enVia && S.u ? S.u : ubicarLatLon(m.lat, m.lng);
    editarElemento(null, { prog: u.prog });
  });
  pintar();
}

// anuladas = true: las retiradas (también las que el administrador quitó en lote); se abren y se pueden restaurar
function pantallaObs(anuladas = false) {
  const vivas = S.obs.filter((o) => o.estado !== 'ANULADA'), nAnul = S.obs.length - vivas.length;
  const lst = (anuladas ? S.obs.filter((o) => o.estado === 'ANULADA') : vivas.filter(enEtapa)).sort((a, b) => (b.fecha || '').localeCompare(a.fecha || ''));
  const c = hoja(anuladas ? 'Observaciones anuladas' : 'Observaciones', `
    ${anuladas ? '<p class="ayuda">No se ven en el mapa. Para restaurar una, ábrela y cambia su estado.</p>'
      : `<div class="fila"><button class="btn primario crece" id="o-nueva">＋ Nueva observación</button><button class="btn" id="o-csv">Exportar</button></div>
    <div style="margin-top:10px">${chipsEtapa(vivas)}</div>`}
    <div id="o-lista" style="margin-top:8px">${lst.map((o) => `<button class="item" data-id="${esc(o.id)}">
      <span><span class="t">${esc(o.categoria)} · Km ${fmtKm(mObs(o))}</span> ${etqEtapa(o)}<br>
      <span class="s">${esc((o.texto || '').slice(0, 80))}</span><br><span class="s">${esc(o.usuario)} · ${new Date(o.fecha).toLocaleDateString('es-PE')}${o.fotos?.length ? ` · 📷 ${o.fotos.length}` : ''}</span></span>
      <span class="der"><span class="etq ${o.estado === 'LEVANTADA' ? 'ok' : o.estado === 'ANULADA' ? '' : 'mal'}">${esc(o.estado)}</span><br>
      ${o.sync !== 'ok' && proyActual()?.url ? '<span class="etq pend">por enviar</span>' : ''}</span></button>`).join('') || `<p class="ayuda">${anuladas ? 'No hay observaciones anuladas.' : vivas.length ? 'Ninguna en esta etapa.' : 'Todavía no hay observaciones.'}</p>`}</div>
    ${nAnul || anuladas ? `<button class="btn" id="o-anul" style="width:100%;margin-top:8px">${anuladas ? '← Volver a las observaciones' : `Ver las anuladas (${nAnul})`}</button>` : ''}`);
  alElegirEtapa(c, () => pantallaObs());
  c.querySelector('#o-anul')?.addEventListener('click', () => pantallaObs(!anuladas));
  c.querySelector('#o-nueva')?.addEventListener('click', () => abrirObs());
  c.querySelector('#o-csv')?.addEventListener('click', exportarCSV);
  c.querySelectorAll('.item').forEach((b) => b.onclick = () => abrirObs(b.dataset.id));
}

function exportarCSV() {
  // PROGRESIVA = la vigente (la del replanteo donde lo hay); PROG_EXPEDIENTE = la guardada, con el eje del expediente
  const cols = ['fecha', 'usuario', 'prog', 'progExp', 'off', 'lat', 'lon', 'categoria', 'elemento', 'texto', 'estado', 'etapa'];
  const filas = [['FECHA', 'USUARIO', 'PROGRESIVA', 'PROG_EXPEDIENTE', 'LADO', 'LAT', 'LON', 'CATEGORIA', 'ELEMENTO', 'DESCRIPCION', 'ESTADO', 'ETAPA', 'FOTOS'].join(';')];
  for (const o of S.obs) {
    const v = cols.map((k) => k === 'prog' ? fmtKm(mObs(o), 1) : k === 'progExp' ? fmtProg(o.prog, 1) : k === 'off' ? fmtLadoProg(o.off) : k === 'etapa' ? ETAPAS[etapaDe(o)].nombre : o[k] ?? '');
    v.push((o.fotos || []).map((f) => f.url || '(en el teléfono)').join(' '));
    filas.push(v.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(';'));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + filas.join('\r\n')], { type: 'text/csv' }));
  a.download = `observaciones_${(proyActual()?.nombre || 'obra').replace(/\W+/g, '_')}.csv`;
  a.click();
}

// Texto del sello de las fotos, en el orden de la plantilla de Timestamp de la supervisión: progresiva (primero y
// resaltada), actividad, fecha y hora, UTM con zona, rumbo de la cámara, altitud del GPS, usuario y obra
// (el lado no va en la foto; queda registrado en la observación)
const BANDAS_UTM = 'CDEFGHJKLMNPQRSTUVWX';
const RUMBOS_SELLO = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
function lineasSello(rumbo = null, actividad = '') {
  const lineas = [], gps = S.pos && Date.now() - S.pos.t < 20000 && S.u;
  lineas.push(!gps ? 'Sin señal GPS' : S.u.dist <= EN_VIA_M ? `Km ${fmtKm(S.u.prog, 1)}` : `Fuera de la vía · ${(S.u.dist / 1000).toFixed(1)} km del eje`);
  if (actividad) lineas.push(`Actividad: ${actividad}`);
  lineas.push(new Date().toLocaleString('es-PE', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }));
  if (gps) {
    const [E, N] = latLonAUtm(S.pos.lat, S.pos.lon, S.eje.zona, S.eje.sur);
    const banda = BANDAS_UTM[Math.max(0, Math.min(19, Math.floor((S.pos.lat + 80) / 8)))];
    lineas.push(`${S.eje.zona}${banda} ${Math.round(E)} ${Math.round(N)}${S.pos.simulada ? ' (simulación)' : ''}`);
  }
  if (rumbo != null) lineas.push(`${Math.round(rumbo) % 360}° ${RUMBOS_SELLO[Math.round(rumbo / 45) % 8]}`);
  if (gps && S.pos.alt != null) lineas.push(`${S.pos.alt.toFixed(1)} m.s.n.m. (GPS)`);
  if (S.ajustes.nombre) lineas.push(S.ajustes.nombre);
  if (proyActual()) lineas.push(proyActual().nombre);
  return lineas;
}

// ---- foto suelta (botón 📷 Foto): se elige la actividad, se toma con el sello y queda en el teléfono ----
// No es una observación: no va a la hoja del proyecto. En Android y en la PC se descarga sola (queda en
// «Descargas», que la galería muestra); en iPhone, al terminar, «Guardar en Fotos» abre Compartir → Guardar imagen.
const ACTIVIDADES_BASE = ['Trabajos preliminares', 'Desbroce y limpieza', 'Corte (excavación)', 'Relleno y terraplén', 'Conformación de DME',
  'Perfilado y compactación de subrasante', 'Subbase granular', 'Base granular', 'Imprimación asfáltica', 'Tratamiento superficial bicapa',
  'Alcantarillas', 'Cunetas', 'Badenes', 'Zanjas de coronación', 'Muros', 'Puentes', 'Señalización y seguridad vial', 'Protección ambiental', 'Otro'];
const esIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

async function tomarFoto() {
  if (!S.eje) return mostrarAviso('Primero agrega un proyecto');
  if (!S.ajustes.nombre) return pantallaNombre(tomarFoto);
  const lista = S.actividades.length ? S.actividades : ACTIVIDADES_BASE, ultima = (await kv.get('actividad')) || '';
  const c = hoja('¿Qué actividad fotografías?', `
    <div class="actividades">${lista.map((a) => `<button class="btn ${a === ultima ? 'primario' : ''}" data-act="${esc(a)}">${esc(a)}</button>`).join('')}</div>
    <p class="ayuda">La foto lleva la actividad, la progresiva, las coordenadas, la fecha y tu nombre, y se guarda en tu teléfono (no es una observación).</p>`);
  c.querySelectorAll('[data-act]').forEach((b) => b.onclick = async () => {
    const act = b.dataset.act;
    await kv.set('actividad', act).catch(() => {});
    cerrarHoja();
    camaraFoto(act);
  });
}

function camaraFoto(act) {
  const fotos = [];
  let n = 0;
  abrirCamara({
    lineas: (rumbo) => lineasSello(rumbo, act),
    contexto: () => (S.pos && Date.now() - S.pos.t < 20000 ? { lat: S.pos.lat, lon: S.pos.lon, eje: S.ejeLL } : null),
    opciones: {
      logo: S.ajustes.fotoLogo ? logoFotos() : null,
      mapa: S.ajustes.fotoMapa, brujula: S.ajustes.fotoBrujula, estilo: S.ajustes.estiloFoto,
    },
    alFoto: async (f) => {
      const km = S.u && S.enVia ? 'Km' + fmtKm(S.u.prog).replace('+', '-') + '_' : '';
      const hora = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 19).replace(/\D/g, '');
      const nombre = `${act.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\W+/g, '_')}_${km}${hora}_${++n}.jpg`;
      const archivo = new File([await (await fetch(f.datos)).blob()], nombre, { type: 'image/jpeg' });
      if (esIOS()) fotos.push(archivo); else descargar(archivo);
    },
    alCerrar: () => { if (fotos.length) ofrecerGuardar(fotos); },
  });
}

function descargar(archivo) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(archivo); a.download = archivo.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// iPhone: guardar en Fotos necesita un toque del usuario (Compartir → Guardar imagen)
function ofrecerGuardar(fotos) {
  const c = hoja('Guardar las fotos', `
    <p>${fotos.length} foto${fotos.length > 1 ? 's' : ''} lista${fotos.length > 1 ? 's' : ''}.</p>
    <button class="btn primario" id="fg-ok" style="width:100%;min-height:56px">💾 Guardar en Fotos</button>
    <p class="ayuda">Se abre «Compartir»: elige <b>Guardar imagen</b>${fotos.length > 1 ? ` (o «Guardar ${fotos.length} imágenes»)` : ''}.</p>`);
  c.querySelector('#fg-ok').onclick = async () => {
    try {
      if (navigator.canShare?.({ files: fotos })) await navigator.share({ files: fotos });
      else fotos.forEach(descargar);
      cerrarHoja();
    } catch (e) { if (e.name !== 'AbortError') mostrarAviso('No se pudieron guardar: ' + e.message); }
  };
}

// ---- formulario de observación ----
async function abrirObs(id = null, pre = {}) {
  if (!S.eje) return mostrarAviso('Primero agrega un proyecto');
  if (!S.ajustes.nombre) return pantallaNombre(() => abrirObs(id, pre));
  let o = id ? structuredClone(S.obs.find((x) => x.id === id)) : null;
  if (!o) {
    o = { id: uid(), proyecto: S.actual, fecha: new Date().toISOString(), usuario: S.ajustes.nombre, categoria: 'Calidad', elemento: pre.elemento || '', texto: '', estado: 'ABIERTA',
      etapa: S.etapaVer || (await kv.get('etapaObs')) || 'PROPUESTA', fotos: [] }; // la etapa que se está viendo o la última usada
    if (pre.prog != null) ponerProg(o, pre.prog, pre.off || 0, pre.fuente);
    else if (S.pos && Date.now() - S.pos.t < 30000 && S.enVia) {
      o.lat = S.pos.lat; o.lon = S.pos.lon; o.prec = Math.round(S.pos.prec);
      o.prog = aRef(S.u.prog); o.off = S.u.off; o.fuente = S.pos.simulada ? 'Simulación' : 'GPS';
    } else {
      const c = mapa.getCenter(); const u = ubicarLatLon(c.lat, c.lng);
      ponerProg(o, u.prog, u.dist < 100 ? u.off : 0, 'Centro del mapa');
    }
    if (!o.elemento) {
      // si hay un elemento a menos de 20 m, se propone como relacionado
      const mo = mObs(o);
      const cerca = S.elementos.map((e) => [e, e.fin != null && mo >= Math.min(e.ini, e.fin) && mo <= Math.max(e.ini, e.fin) ? 0 : Math.abs(e.ini - mo)])
        .filter(([, d]) => d < 20).sort((a, b) => a[1] - b[1])[0];
      if (cerca) o.elemento = cerca[0].codigo;
    }
  }
  o.etapa = etapaDe(o);
  const nuevo = !S.obs.some((x) => x.id === o.id);
  const mo = mObs(o);
  const cercanos = S.elementos.filter((e) => Math.abs(e.ini - mo) < 250 || (e.fin != null && mo >= Math.min(e.ini, e.fin) && mo <= Math.max(e.ini, e.fin)));
  if (o.elemento && !cercanos.some((e) => e.codigo === o.elemento)) { const e = S.elementos.find((x) => x.codigo === o.elemento); if (e) cercanos.unshift(e); }
  const c = hoja(nuevo ? 'Nueva observación' : 'Observación', `
    <div class="caja"><div class="fila"><div class="crece"><b id="f-prog">Km ${fmtKm(mo, 1)}</b> <span id="f-lado">${fmtLadoProg(o.off)}</span><br>
      <span class="ayuda" id="f-fuente">Ubicación: ${esc(o.fuente || '')}${o.prec ? ` (±${o.prec} m)` : ''}</span></div>
      <button class="btn" id="f-cambiar">Cambiar</button></div>
      <div id="f-manual" class="oculto">
        <label class="campo" for="f-pin">Progresiva</label><input id="f-pin" type="text" inputmode="decimal" value="${fmtKm(mo, 1)}">
        <p class="ayuda">Lado según los planos (sentido de la progresiva):</p>
        <div class="chips" id="f-lados">${[['LI', 'Izquierdo (LI)'], ['EJE', 'Eje'], ['LD', 'Derecho (LD)']].map(([k, t]) => `<button data-l="${k}" class="${(o.off < -1 ? 'LI' : o.off > 1 ? 'LD' : 'EJE') === k ? 'sel' : ''}">${t}</button>`).join('')}</div>
        <div class="fila" style="margin-top:8px"><button class="btn crece" id="f-gps">📍 Mi posición GPS</button><button class="btn crece" id="f-centro">✛ Centro del mapa</button></div>
        <button class="btn primario" id="f-aplicar" style="width:100%;margin-top:8px">Aplicar progresiva</button>
      </div></div>
    <label class="campo">Etapa</label>
    <div class="chips" id="f-eta">${Object.entries(ETAPAS).map(([k, v]) => `<button data-k="${k}" class="${k === o.etapa ? 'sel' : ''}">${v.nombre}</button>`).join('')}</div>
    <label class="campo">Fotos</label>
    <div class="fila"><button class="btn primario crece" id="f-cam">📷 Cámara con sello</button>
      <label class="btn crece" style="display:flex;align-items:center;justify-content:center">🖼 Galería<input id="f-gal" type="file" accept="image/*" multiple hidden></label></div>
    <p class="ayuda">La cámara de la app imprime en la foto la progresiva, el lado, las coordenadas, la fecha y tu nombre. En «Galería» puedes adjuntar fotos de TimeStampCam u otra app.</p>
    <div class="fotos" id="f-fotos"></div>
    <div id="f-exif"></div>
    <label class="campo">Tipo de observación</label>
    <div class="chips" id="f-cat">${CATEGORIAS.map((k) => `<button class="${k === o.categoria ? 'sel' : ''}">${k}</button>`).join('')}</div>
    <label class="campo" for="f-elem">Elemento relacionado</label>
    <select id="f-elem"><option value="">— Ninguno —</option>${cercanos.map((e) => `<option value="${esc(e.codigo)}" ${e.codigo === o.elemento ? 'selected' : ''}>${esc(e.codigo)} · ${esc(e.desc)} (${fmtKm(e.ini)})</option>`).join('')}</select>
    <label class="campo" for="f-txt">Descripción</label>
    <textarea id="f-txt" placeholder="¿Qué observaste?">${esc(o.texto)}</textarea>
    <label class="campo">Estado</label>
    <div class="chips" id="f-est">${ESTADOS_OBS.map((k) => `<button class="${k === o.estado ? 'sel' : ''}">${k}</button>`).join('')}</div>
    <p class="ayuda">${nuevo ? '' : `Registrada por ${esc(o.usuario)} el ${new Date(o.fecha).toLocaleString('es-PE')}${o.actualizadoPor ? ` · última edición: ${esc(o.actualizadoPor)}` : ''}`}</p>
    <div class="botones"><button class="btn" id="f-cancel">Cancelar</button><button class="btn primario" id="f-guardar">Guardar</button></div>
    ${!nuevo && o.sync !== 'ok' ? '<button class="btn peligro" id="f-borrar" style="width:100%;margin-top:8px">Borrar (aún no enviada)</button>' : ''}`);

  const pintarUbic = () => {
    c.querySelector('#f-prog').textContent = `Km ${fmtKm(mObs(o), 1)}`;
    c.querySelector('#f-lado').textContent = fmtLadoProg(o.off);
    c.querySelector('#f-fuente').textContent = `Ubicación: ${o.fuente || ''}${o.prec ? ` (±${o.prec} m)` : ''}`;
  };
  const pintarFotos = () => {
    c.querySelector('#f-fotos').innerHTML = o.fotos.map((f, i) => `<div>${f.mini ? `<img src="${f.mini}" alt="Foto ${i + 1}" data-v="${i}">` : `<a href="#" data-v="${i}">Ver foto ${i + 1}</a>`}${!f.url ? `<button data-i="${i}" aria-label="Quitar">✕</button>` : ''}</div>`).join('');
    c.querySelectorAll('#f-fotos [data-i]').forEach((b) => b.onclick = () => { o.fotos.splice(+b.dataset.i, 1); pintarFotos(); });
    c.querySelectorAll('#f-fotos [data-v]').forEach((im) => im.onclick = (ev) => { ev.preventDefault(); verFoto(o.fotos[+im.dataset.v]); });
    // fotos de galería con GPS en sus datos: se ofrece usar esa ubicación
    const conGps = o.fotos.find((f) => f.exif?.lat != null && !f.url);
    const ex = c.querySelector('#f-exif');
    ex.innerHTML = conGps && o.fuente !== 'Foto' ? `<button class="btn" style="width:100%;margin-top:8px">📍 Usar la ubicación guardada en la foto</button>` : '';
    if (ex.firstChild) ex.firstChild.onclick = () => {
      const u = ubicarLatLon(conGps.exif.lat, conGps.exif.lon);
      o.lat = conGps.exif.lat; o.lon = conGps.exif.lon; o.prog = aRef(u.prog); o.off = u.off; o.fuente = 'Foto'; delete o.prec;
      pintarUbic(); pintarFotos();
    };
  };
  pintarFotos();

  c.querySelector('#f-cambiar').onclick = () => c.querySelector('#f-manual').classList.toggle('oculto');
  let ladoSel = o.off < -1 ? 'LI' : o.off > 1 ? 'LD' : 'EJE';
  c.querySelectorAll('#f-lados button').forEach((b) => b.onclick = () => { ladoSel = b.dataset.l; c.querySelectorAll('#f-lados button').forEach((x) => x.classList.toggle('sel', x === b)); });
  c.querySelector('#f-aplicar').onclick = () => {
    const p = leerKm(c.querySelector('#f-pin').value);
    if (p == null) return mostrarAviso('Progresiva no válida');
    ponerProg(o, p, offLado(ladoSel), 'Escrita a mano');
    pintarUbic(); c.querySelector('#f-manual').classList.add('oculto');
  };
  c.querySelector('#f-gps').onclick = () => {
    navigator.geolocation.getCurrentPosition((p) => {
      o.lat = p.coords.latitude; o.lon = p.coords.longitude; o.prec = Math.round(p.coords.accuracy);
      const u = ubicarLatLon(o.lat, o.lon); o.prog = aRef(u.prog); o.off = u.off; o.fuente = 'GPS';
      pintarUbic(); c.querySelector('#f-manual').classList.add('oculto');
    }, () => mostrarAviso('No se pudo obtener la posición GPS'), { enableHighAccuracy: true, timeout: 20000 });
  };
  c.querySelector('#f-centro').onclick = () => {
    const m = mapa.getCenter(), u = ubicarLatLon(m.lat, m.lng);
    o.lat = m.lat; o.lon = m.lng; o.prog = aRef(u.prog); o.off = u.off; o.fuente = 'Centro del mapa'; delete o.prec;
    pintarUbic(); c.querySelector('#f-manual').classList.add('oculto');
  };
  const chips = (sel, campo) => c.querySelectorAll(sel + ' button').forEach((b) => b.onclick = () => {
    o[campo] = b.dataset.k || b.textContent; c.querySelectorAll(sel + ' button').forEach((x) => x.classList.toggle('sel', x === b));
  });
  chips('#f-cat', 'categoria'); chips('#f-est', 'estado'); chips('#f-eta', 'etapa');

  const camara = () => abrirCamara({
    lineas: lineasSello,
    // posición y eje para el minimapa (sin GPS reciente no se dibuja)
    contexto: () => (S.pos && Date.now() - S.pos.t < 20000 ? { lat: S.pos.lat, lon: S.pos.lon, eje: S.ejeLL } : null),
    opciones: {
      logo: S.ajustes.fotoLogo ? logoFotos() : null,
      mapa: S.ajustes.fotoMapa, brujula: S.ajustes.fotoBrujula, estilo: S.ajustes.estiloFoto,
    },
    alFoto: (f) => {
      const gps = S.pos && S.u ? { lat: S.pos.lat, lon: S.pos.lon, prec: Math.round(S.pos.prec), prog: S.u.prog, off: S.u.off } : null;
      o.fotos.push({ id: uid(), nombre: `foto_${gps ? fmtKm(gps.prog).replace('+', '-') : 'sin-gps'}.jpg`, ...f, gps, sello: true });
    },
    alCerrar: pintarFotos,
  });
  c.querySelector('#f-cam').onclick = camara;
  c.querySelector('#f-gal').onchange = async (e) => {
    for (const file of e.target.files) {
      mostrarAviso('Procesando foto…', 'info');
      const exif = await leerExif(file);
      const [datos, mini] = await Promise.all([reducir(file), reducir(file, 320, .7)]);
      o.fotos.push({ id: uid(), nombre: file.name || 'foto.jpg', datos, mini, exif });
    }
    e.target.value = '';
    $('#aviso').classList.add('oculto');
    pintarFotos();
  };
  c.querySelector('#f-cancel').onclick = cerrarHoja;
  c.querySelector('#f-borrar')?.addEventListener('click', async () => {
    if (!confirm('¿Borrar esta observación del teléfono?')) return;
    await obsDB.borrar(o.id); S.obs = S.obs.filter((x) => x.id !== o.id); dibujarObs(); cerrarHoja(); pintarEstado();
  });
  c.querySelector('#f-guardar').onclick = async () => {
    o.texto = c.querySelector('#f-txt').value.trim();
    o.elemento = c.querySelector('#f-elem').value;
    if (!o.texto && !o.fotos.length) return mostrarAviso('Escribe una descripción o agrega una foto');
    o.actualizado = new Date().toISOString();
    if (!nuevo) o.actualizadoPor = S.ajustes.nombre;
    else kv.set('etapaObs', o.etapa).catch(() => {}); // la siguiente se propone en la misma etapa
    o.sync = 'pendiente';
    await obsDB.guardar(o);
    S.obs = await obsDB.todas(S.actual);
    dibujarObs(); cerrarHoja();
    const p = proyActual();
    mostrarAviso(p?.url ? (navigator.onLine ? 'Observación guardada. Enviando…' : 'Guardada en el teléfono. Se enviará cuando haya señal.') : 'Observación guardada en el teléfono', 'info');
    await sincronizar();
  };
  if (pre.camara) camara();
}

// Foto a tamaño completo. Si ya se envió, el teléfono solo guarda la miniatura: la original se pide
// al servidor del proyecto (solo usuarios autorizados; la carpeta de Drive no se comparte con nadie).
async function verFoto(f) {
  let datos = f.datos;
  if (!datos && f.url) {
    const id = (String(f.url).match(/\/d\/([\w-]+)/) || [])[1];
    if (!id || !proyActual()?.url) return mostrarAviso('Esta foto no está disponible');
    if (!navigator.onLine) return mostrarAviso('Sin internet: la foto original está en el servidor del proyecto');
    mostrarAviso('Descargando la foto…', 'info');
    try {
      const r = await A().llamar('foto', { id });
      datos = `data:${r.tipo};base64,${r.datos}`;
      f.nombre = f.nombre || r.nombre;
    } catch (e) { if (!(await manejarAcceso(e))) mostrarAviso('No se pudo descargar la foto: ' + e.message); return; }
    $('#aviso').classList.add('oculto');
  }
  if (!datos) return mostrarAviso('Esta foto no está disponible');
  const v = document.createElement('div');
  v.id = 'visor';
  v.innerHTML = `<img src="${datos}" alt="Foto">
    <div class="visor-barra"><span></span>
      <button class="btn" id="v-guardar">⬇ Guardar en el teléfono</button><button class="btn primario" id="v-cerrar">Cerrar</button></div>`;
  document.body.appendChild(v);
  const img = v.querySelector('img');
  img.onload = () => { v.querySelector('.visor-barra span').textContent = `${img.naturalWidth} × ${img.naturalHeight} px`; };
  v.querySelector('#v-cerrar').onclick = () => v.remove();
  v.querySelector('#v-guardar').onclick = async () => {
    const blob = await (await fetch(datos)).blob();
    const archivo = new File([blob], f.nombre || 'foto.jpg', { type: 'image/jpeg' });
    // en el celular se abre "Compartir" (Guardar imagen / Galería / Drive…); si no, se descarga
    if (navigator.canShare?.({ files: [archivo] })) { await navigator.share({ files: [archivo] }).catch(() => {}); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = archivo.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
}

// prog: medida del eje; la observación guarda la progresiva del expediente (como las ya registradas)
function ponerProg(o, prog, off, fuente) {
  const [lat, lon] = S.eje.puntoLatLon(prog, off);
  Object.assign(o, { prog: aRef(prog), off, lat, lon, fuente }); delete o.prec;
}

// ---- proyectos ----
function pantallaProyectos() {
  const c = hoja('Proyectos', `
    <div id="p-lista">${S.proyectos.map((p) => `<div class="item"><span class="punto" style="background:${p.id === S.actual ? '#2e7d32' : '#c5ccd3'}"></span>
      <span class="crece"><span class="t">${esc(p.nombre)}</span><br><span class="s">${p.url ? (p.id === S.actual && S.sesion?.correo ? `Sesión: ${esc(S.sesion.correo)}` : 'Servidor de la supervisión (requiere iniciar sesión)') : 'Abierto desde archivo (solo en este teléfono)'}</span></span>
      <span class="der">${p.id === S.actual ? '<span class="etq ok">en uso</span>' : `<button class="btn" data-usar="${p.id}">Usar</button>`}<br>
      <button class="btn peligro" data-quitar="${p.id}" style="margin-top:6px;min-height:36px">Quitar</button></span></div>`).join('') || '<p class="ayuda">Aún no tienes proyectos.</p>'}</div>
    <label class="campo" for="p-enlace">Agregar proyecto con su enlace</label>
    <textarea id="p-enlace" placeholder="Pega aquí el enlace que te envió el responsable del proyecto" style="min-height:70px"></textarea>
    <button class="btn primario" id="p-agregar" style="width:100%;margin-top:8px">Agregar</button>
    <label class="btn" style="display:flex;align-items:center;justify-content:center;margin-top:8px">Abrir archivo de proyecto (.json)<input id="p-archivo" type="file" accept=".json,application/json" hidden></label>
    <p class="ayuda">Cada obra es un proyecto. Puedes tener varios y cambiar entre ellos.</p>`);
  c.querySelectorAll('[data-usar]').forEach((b) => b.onclick = async () => { cerrarHoja(); await abrirProyecto(b.dataset.usar); });
  c.querySelectorAll('[data-quitar]').forEach((b) => b.onclick = async () => {
    const p = S.proyectos.find((x) => x.id === b.dataset.quitar);
    const pend = (await obsDB.todas(p.id)).filter((o) => o.sync !== 'ok').length;
    if (!confirm(`¿Quitar "${p.nombre}" de este teléfono?${pend ? `\n\nOJO: tiene ${pend} observaciones sin enviar que se perderán.` : ''}`)) return;
    const ses = await kv.get('sesion:' + p.id);
    if (ses && navigator.onLine) { try { await api(p, ses).llamar('salir'); } catch { /* la sesión vence sola */ } }
    const eraActual = S.actual === p.id;
    await borrarProyectoLocal(p.id, true);
    if (eraActual) {
      S.actual = null; ocultarAcceso();
      if (S.proyectos[0]) await abrirProyecto(S.proyectos[0].id); else { cerrarHoja(); return bienvenida(); }
    }
    pantallaProyectos();
  });
  c.querySelector('#p-agregar').onclick = async () => {
    const d = leerEnlace(c.querySelector('#p-enlace').value);
    if (!d) return mostrarAviso('El enlace no es válido. Cópialo completo, incluida la parte "#p=…"');
    cerrarHoja(); await agregarProyecto(d);
  };
  c.querySelector('#p-archivo').onchange = async (e) => {
    try {
      const d = JSON.parse(await e.target.files[0].text());
      if (!d.eje) throw new Error('sin eje');
      cerrarHoja(); await agregarArchivo(d);
    } catch { mostrarAviso('El archivo no es un proyecto válido'); }
  };
}

async function agregarProyecto(d) {
  let p = S.proyectos.find((x) => x.url === d.url);
  if (p) { p.nombre = d.nombre; delete p.k; }
  else { p = { id: uid(), nombre: d.nombre, url: d.url }; S.proyectos.push(p); }
  await kv.set('proyectos', S.proyectos);
  await abrirProyecto(p.id);
}

async function agregarArchivo(d) {
  const nombre = d.config?.NOMBRE || 'Proyecto';
  const p = { id: uid(), nombre, url: '', k: '' };
  S.proyectos.push(p);
  await kv.set('proyectos', S.proyectos);
  await kv.set('datos:' + p.id, d);
  await abrirProyecto(p.id);
  mostrarAviso(`Proyecto "${nombre}" abierto`, 'info');
}

// ---- ajustes ----
function pantallaAjustes() {
  const a = S.ajustes, tipos = [...new Set(S.elementos.map((e) => e.tipo))];
  const opc = (id, vals, act, fmt) => `<select id="${id}">${vals.map((v) => `<option value="${v}" ${v == act ? 'selected' : ''}>${fmt(v)}</option>`).join('')}</select>`;
  const c = hoja('Ajustes y avisos', `
    <label class="campo" for="a-nombre">Tu nombre (aparece en tus observaciones y fotos)</label>
    <input id="a-nombre" type="text" value="${esc(a.nombre)}" placeholder="Ej. Ing. Juan Pérez">
    <label class="campo">Avisos</label>
    <div class="chips">
      <label><input type="checkbox" id="a-voz" ${a.voz ? 'checked' : ''}> Voz</label>
      <label><input type="checkbox" id="a-vib" ${a.vibrar ? 'checked' : ''}> Vibración</label>
      <label><input type="checkbox" id="a-pant" ${a.pantalla ? 'checked' : ''}> Pantalla siempre encendida</label>
      <label><input type="checkbox" id="a-girar" ${a.girarMapa !== false ? 'checked' : ''}> Girar el mapa con mi dirección</label>
    </div>
    <label class="campo" for="a-cada">Avisar la progresiva cada</label>
    ${opc('a-cada', [0, 50, 100, 200, 500, 1000], a.cada, (v) => (v ? `${v} m` : 'No avisar'))}
    <label class="campo" for="a-dist">Avisar elementos cuando falten</label>
    ${opc('a-dist', [20, 30, 50, 100, 200], a.distAviso, (v) => `${v} m`)}
    <label class="campo" for="a-fuera">Avisar si me alejo del eje más de</label>
    ${opc('a-fuera', [20, 40, 60, 100, 200], a.fueraEje, (v) => `${v} m`)}
    <label class="campo">Elementos que quiero que me avise</label>
    <div class="chips" id="a-tipos">${tipos.map((t) => `<label><input type="checkbox" value="${esc(t)}" ${!a.tipos || a.tipos.includes(t) ? 'checked' : ''}>${miniTipo(t, colorTipo(t), 22)}${esc(nombreTipo(t))}</label>`).join('')}</div>
    <button class="btn" id="a-sello" style="width:100%;margin-top:16px">📷 Sello de las fotos (logo, brújula, minimapa, transparencia)</button>
    <div class="botones"><button class="btn" id="a-probar">🔊 Probar aviso</button><button class="btn primario" id="a-guardar">Guardar</button></div>`);
  c.querySelector('#a-sello').onclick = pantallaSello;
  c.querySelector('#a-probar').onclick = () => { S.ajustes.voz = c.querySelector('#a-voz').checked; alerta('Prueba: en 50 m, alcantarilla', 'En 50 metros, alcantarilla T M C de 36 pulgadas'); };
  c.querySelector('#a-guardar').onclick = async () => {
    const marcados = [...c.querySelectorAll('#a-tipos input:checked')].map((x) => x.value);
    Object.assign(S.ajustes, {
      nombre: c.querySelector('#a-nombre').value.trim(), voz: c.querySelector('#a-voz').checked,
      vibrar: c.querySelector('#a-vib').checked, pantalla: c.querySelector('#a-pant').checked, girarMapa: c.querySelector('#a-girar').checked,
      cada: +c.querySelector('#a-cada').value, distAviso: +c.querySelector('#a-dist').value, fueraEje: +c.querySelector('#a-fuera').value,
      tipos: marcados.length === tipos.length ? null : marcados,
    });
    await kv.set('ajustes', S.ajustes);
    if (S.ajustes.pantalla) pedirPantalla(); else soltarPantalla();
    actualizarGiro();
    cerrarHoja(); mostrarAviso('Ajustes guardados', 'info'); pintarEstado();
  };
}

// ---- sello de las fotos: qué se imprime y con qué transparencia, con vista previa en vivo ----
function escenaPrueba(ctx, w, h) {
  let g = ctx.createLinearGradient(0, 0, 0, h * .55);
  g.addColorStop(0, '#8fb9e0'); g.addColorStop(1, '#e9eef2');
  ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#6f8a6a';
  ctx.beginPath(); ctx.moveTo(0, h * .5);
  for (let x = 0; x <= w; x += w / 8) ctx.lineTo(x, h * (.36 + .1 * Math.sin(x / w * 7)));
  ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.fill();
  g = ctx.createLinearGradient(0, h * .5, 0, h);
  g.addColorStop(0, '#4f7a3a'); g.addColorStop(1, '#2f4f22');
  ctx.fillStyle = g; ctx.fillRect(0, h * .52, w, h);
  ctx.fillStyle = '#8d8578';
  ctx.beginPath(); ctx.moveTo(w * .46, h * .52); ctx.lineTo(w * .54, h * .52); ctx.lineTo(w * .95, h); ctx.lineTo(w * .2, h); ctx.fill();
  for (let i = 0; i < 14; i++) {
    ctx.fillStyle = i % 2 ? '#2e5a1f' : '#3d6e2a';
    ctx.beginPath(); ctx.arc((i * 137) % w, h * (.5 + (i % 5) * .03), h * (.05 + (i % 3) * .02), 0, 2 * Math.PI); ctx.fill();
  }
}

function logoEjemplo() {
  const c = document.createElement('canvas'); c.width = 360; c.height = 160;
  const x = c.getContext('2d');
  x.fillStyle = '#0f2a3d'; x.beginPath(); x.roundRect?.(10, 10, 140, 140, 24); x.fill();
  x.strokeStyle = '#ffb300'; x.lineWidth = 10; x.beginPath(); x.moveTo(40, 130); x.quadraticCurveTo(80, 40, 120, 30); x.stroke();
  x.fillStyle = '#0f2a3d'; x.font = '800 44px system-ui, sans-serif'; x.fillText('TU LOGO', 165, 95);
  return c;
}

function pantallaSello() {
  const a = S.ajustes, est = { ...ESTILO_BASE, ...a.estiloFoto };
  const on = { logo: a.fotoLogo, brujula: a.fotoBrujula, mapa: a.fotoMapa };
  const barra = (k, t) => `<div class="desliz"><label for="r-${k}">${t}</label><b id="v-${k}">${Math.round(est[k] * 100)} %</b>
    <input type="range" id="r-${k}" min="0" max="100" step="1" value="${Math.round(est[k] * 100)}"></div>`;
  const grupo = (id, titulo, barras, nota = '') => `<div class="grupo-sello${on[id] ? '' : ' apagado'}" id="g-${id}">
    <label class="campo"><input type="checkbox" id="t-${id}" ${on[id] ? 'checked' : ''}> ${titulo}</label>${nota}${barras}</div>`;
  const c = hoja('Sello de las fotos', `
    <div class="prev-sello"><canvas id="s-prev" width="720" height="540"></canvas></div>
    <label class="btn" style="display:flex;align-items:center;justify-content:center;margin-top:8px">🖼 Ver sobre una foto mía<input id="s-foto" type="file" accept="image/*" hidden></label>
    ${grupo('logo', 'Logo', barra('logo', 'Logo') + barra('logoFondo', 'Recuadro blanco'), `
      <p class="ayuda" id="s-logo-estado"></p>
      <div class="fila"><label class="btn crece" style="display:flex;align-items:center;justify-content:center">📁 Cargar logo de mi empresa<input id="s-logo" type="file" accept="image/png,image/jpeg,image/webp" hidden></label>
        <button class="btn peligro" id="s-logo-quitar">Quitar</button></div>`)}
    ${grupo('brujula', 'Brújula', barra('brujula', 'Brújula') + barra('brujulaFondo', 'Fondo oscuro'))}
    ${grupo('mapa', 'Minimapa', barra('mapa', 'Minimapa'))}
    <div class="grupo-sello"><label class="campo">Texto</label>${barra('texto', 'Fondo oscuro')}</div>
    <p class="ayuda">0 % = invisible · 100 % = sin transparencia. El ajuste se guarda en este celular.</p>
    <div class="botones"><button class="btn" id="s-reset">Restablecer</button><button class="btn primario" id="s-guardar">Guardar</button></div>`);

  const prev = c.querySelector('#s-prev'), claves = Object.keys(ESTILO_BASE);
  const leer = () => Object.fromEntries(claves.map((k) => [k, +c.querySelector('#r-' + k).value / 100]));
  const activo = (id) => c.querySelector('#t-' + id).checked;
  const ejemplo = logoEjemplo();
  let fondo = null, turno = 0;
  const estadoLogo = () => {
    c.querySelector('#s-logo-estado').textContent = S.logoLocal ? 'Usando el logo cargado en este celular.'
      : S.logo ? 'Usando el logo del proyecto (cargado por el administrador).'
      : 'Aún no hay logo: se muestra uno de ejemplo. Cárgalo aquí o desde la página de administración (para todo el equipo).';
    c.querySelector('#s-logo-quitar').classList.toggle('oculto', !S.logoLocal);
  };
  estadoLogo();

  const pintar = async () => {
    const t = ++turno;
    const cv = document.createElement('canvas'); cv.width = prev.width; cv.height = prev.height;
    const ctx = cv.getContext('2d');
    if (fondo) { // la foto elegida, recortada para llenar el cuadro
      const k = Math.max(cv.width / fondo.naturalWidth, cv.height / fondo.naturalHeight);
      ctx.drawImage(fondo, (cv.width - fondo.naturalWidth * k) / 2, (cv.height - fondo.naturalHeight * k) / 2, fondo.naturalWidth * k, fondo.naturalHeight * k);
    } else escenaPrueba(ctx, cv.width, cv.height);
    const gps = S.pos && Date.now() - S.pos.t < 20000;
    // sin GPS: el punto del eje más cercano al centro del mapa, para que el minimapa muestre la vía
    let centro = gps ? { lat: S.pos.lat, lng: S.pos.lon } : mapa.getCenter();
    if (!gps && S.eje) { const [la, lo] = S.eje.puntoLatLon(ubicarLatLon(centro.lat, centro.lng).prog); centro = { lat: la, lng: lo }; }
    const lineas = gps ? lineasSello(activo('brujula') ? 245 : null, 'Cunetas') : ['Km 10+337.8', 'Actividad: Cunetas',
      new Date().toLocaleString('es-PE', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }),
      '17M 732672 9426974', ...(activo('brujula') ? ['245° SO'] : []), '558.9 m.s.n.m. (GPS)', S.ajustes.nombre || 'Usuario', proyActual()?.nombre || 'Obra'];
    await componer(cv, {
      lineas, logo: activo('logo') ? (logoFotos() || ejemplo) : null, rumbo: activo('brujula') ? 245 : null, estilo: leer(),
      mapa: activo('mapa') && S.ejeLL ? { lat: centro.lat, lon: centro.lng, eje: S.ejeLL } : null,
    });
    if (t === turno) prev.getContext('2d').drawImage(cv, 0, 0);
  };

  claves.forEach((k) => c.querySelector('#r-' + k).addEventListener('input', (e) => {
    c.querySelector('#v-' + k).textContent = `${e.target.value} %`;
    pintar();
  }));
  ['logo', 'brujula', 'mapa'].forEach((id) => c.querySelector('#t-' + id).addEventListener('change', (e) => {
    c.querySelector('#g-' + id).classList.toggle('apagado', !e.target.checked);
    pintar();
  }));
  // logo desde el celular: se reduce a 600 px (PNG conserva la transparencia) y se guarda por obra
  c.querySelector('#s-logo').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const img = await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = URL.createObjectURL(f); });
    e.target.value = '';
    if (!img) return mostrarAviso('No se pudo leer la imagen');
    const k = Math.min(1, 600 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const url = cv.toDataURL('image/png');
    await kv.set('logo:' + S.actual, url);
    S.logoLocal = imagenDe(url);
    await S.logoLocal.decode().catch(() => {});
    c.querySelector('#t-logo').checked = true; c.querySelector('#g-logo').classList.remove('apagado');
    estadoLogo(); pintar();
  };
  c.querySelector('#s-logo-quitar').onclick = async () => {
    await kv.del('logo:' + S.actual);
    S.logoLocal = null;
    estadoLogo(); pintar();
  };
  c.querySelector('#s-foto').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    fondo = await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = URL.createObjectURL(f); });
    pintar();
  };
  c.querySelector('#s-reset').onclick = () => {
    claves.forEach((k) => { c.querySelector('#r-' + k).value = Math.round(ESTILO_BASE[k] * 100); c.querySelector('#v-' + k).textContent = `${Math.round(ESTILO_BASE[k] * 100)} %`; });
    ['logo', 'brujula', 'mapa'].forEach((id) => { c.querySelector('#t-' + id).checked = true; c.querySelector('#g-' + id).classList.remove('apagado'); });
    pintar();
  };
  c.querySelector('#s-guardar').onclick = async () => {
    Object.assign(S.ajustes, { estiloFoto: leer(), fotoLogo: activo('logo'), fotoBrujula: activo('brujula'), fotoMapa: activo('mapa') });
    await kv.set('ajustes', S.ajustes);
    cerrarHoja(); mostrarAviso('Sello de las fotos guardado', 'info');
  };
  pintar();
}

function pantallaNombre(luego) {
  const c = hoja('¿Cómo te llamas?', `
    <p>Tu nombre se guarda con cada observación y se imprime en tus fotos.</p>
    <input id="n-nombre" type="text" placeholder="Ej. Ing. Juan Pérez">
    <button class="btn primario" id="n-ok" style="width:100%;margin-top:12px">Continuar</button>`);
  c.querySelector('#n-ok').onclick = async () => {
    const v = c.querySelector('#n-nombre').value.trim();
    if (!v) return;
    S.ajustes.nombre = v; await kv.set('ajustes', S.ajustes);
    cerrarHoja(); luego?.();
  };
}

function pantallaDemo() {
  const desde = S.u && S.enVia ? Math.round(S.u.prog) : S.eje ? Math.round(ubicarLatLon(mapa.getCenter().lat, mapa.getCenter().lng).prog) : 0;
  const c = hoja('Modo demostración', `
    <p>Simula que caminas o vas en camioneta por el eje para probar los avisos sin salir de la oficina. Mientras dura, el GPS real queda en pausa.</p>
    <label class="campo" for="d-desde">Desde la progresiva</label><input id="d-desde" type="text" value="${fmtKm(desde)}">
    <label class="campo" for="d-vel">Velocidad</label>
    <select id="d-vel"><option value="5">Caminando (5 km/h)</option><option value="20" selected>Camioneta lenta (20 km/h)</option><option value="40">Camioneta (40 km/h)</option><option value="150">Rápido (150 km/h)</option></select>
    <label class="campo">Sentido</label>
    <div class="chips" id="d-sent"><button class="sel" data-s="1">Progresiva creciente</button><button data-s="-1">Decreciente</button></div>
    <div class="botones"><button class="btn" id="d-parar">Terminar simulación</button><button class="btn primario" id="d-ir">▶ Simular</button></div>`);
  let sent = 1;
  c.querySelectorAll('#d-sent button').forEach((b) => b.onclick = () => { sent = +b.dataset.s; c.querySelectorAll('#d-sent button').forEach((x) => x.classList.toggle('sel', x === b)); });
  c.querySelector('#d-ir').onclick = () => {
    const p = leerKm(c.querySelector('#d-desde').value);
    if (p == null || !S.eje) return mostrarAviso('Progresiva no válida');
    cerrarHoja();
    iniciarSim(p, +c.querySelector('#d-vel').value, sent);
  };
  c.querySelector('#d-parar').onclick = () => { cerrarHoja(); detenerSim(); };
}

function pantallaAyuda() {
  hoja('Cómo se usa', `
    <ol style="padding-left:20px;margin:0">
      <li>Al abrir la app el GPS se enciende solo. Arriba verás la progresiva donde estás y a qué lado del eje vas (izquierda o derecha <b>según hacia dónde avanzas</b>).</li>
      <li>El indicador <b>▲ hacia 56+687</b> muestra tu sentido de avance. Se detecta solo al moverte; si estás quieto y está al revés, tócalo para invertirlo.</li>
      <li>La app avisa con voz y vibración cada 100 m y al acercarte a cada elemento, diciendo si está a tu izquierda o a tu derecha. Toca la pantalla una vez al abrir la app para activar la voz.</li>
      <li><b>📷 Foto</b>: eliges la actividad y tomas la foto; lleva impresa la actividad, la progresiva, las coordenadas, la fecha y tu nombre, y se guarda en tu teléfono (en Android, en «Descargas»; en iPhone, «Guardar en Fotos» al terminar). No es una observación.</li>
      <li>☰ → <b>Nueva observación</b>: categoría, descripción y fotos con el mismo sello; se envían a la hoja del proyecto.</li>
      <li>Sin señal también funciona: las observaciones se guardan en el teléfono y se envían solas cuando vuelve internet.</li>
      <li>Lejos de la vía (o con el GPS en pausa), la mira <b>+</b> del centro del mapa te dice la progresiva del punto que mires.</li>
      <li>En el mapa: cuadros de color = elementos de obra (cada tipo con su dibujo), flecha azul = tú, gota = observación, triángulo negro = BM, triángulo azul = punto geodésico (rojo si está observado).</li>
      <li>Cada elemento lleva <b>distintivos</b>: arriba a la derecha, su situación respecto del expediente (magenta = reubicado, morado = cambió de elemento, verde + = nuevo, rojo ✕ = eliminado); abajo a la derecha, su seguimiento (en proceso, observado, subsanado, conforme). El botón <b>?</b> del mapa muestra la leyenda completa.</li>
      <li>La capa <b>Expediente</b> (botón de capas) muestra el eje del expediente, los elementos eliminados y, en gris con una línea magenta, dónde estaba cada elemento reubicado. Se puede apagar.</li>
      <li>Técnicos y administrador: en el elemento, <b>✎ Seguimiento</b> para anotar su seguimiento, cambiar su progresiva o lado (con tu GPS o la mira del mapa), su tipo o descripción, o anularlo; en ☰ → Elementos de obra, <b>＋ Nuevo elemento</b>. Cada cambio pide el motivo y el documento y queda en el <b>historial</b>.</li>
      <li>☰ → <b>Zonas de trabajo</b>: tramos con voladura de roca fija o suelta, material suelto, tipo de suelo o zona inestable, por lado y distancia al eje. Se ven en el mapa y en la ficha de cada progresiva.</li>
      <li><b>Secciones transversales</b> (abajo): «Actual» abre la sección donde estás (o la de la mira + del mapa); «Poner progresiva» te lleva a la que escribas. También se abre tocando la vía o la progresiva de arriba. Ahí están la sección transversal, la sección típica del plano, el paquete estructural, la curva (PC, PI, PT, radio), los elementos, los puntos de control y las observaciones cercanas.</li>
      <li>Para ahorrar batería: ☰ → <b>Pausar GPS</b>.</li>
    </ol>
    <p class="ayuda">En iPhone, los avisos funcionan con la app abierta y la pantalla encendida.</p>`);
}

// ================= botones y arranque =================
$('#btn-secc').onclick = pantallaSecciones;
$('#btn-foto').onclick = tomarFoto;
$('#btn-menu').onclick = menu;
$('#btn-centrar').onclick = () => {
  S.norteFijo = false;
  if (S.pos) {
    if (S.enVia) setSeguir(true);
    mapa.setView([S.pos.lat, S.pos.lon], Math.max(mapa.getZoom(), 16));
  } else mostrarAviso(S.pausado ? 'El GPS está en pausa (☰ → Reanudar GPS)' : 'Todavía no hay señal GPS');
};

function bienvenida() {
  const c = hoja('Bienvenido', `
    <p><b>Recorrido de Obra</b> te muestra el eje de la vía, los elementos a ejecutar y la progresiva donde estás.</p>
    <p>Para empezar, abre el <b>enlace del proyecto</b> que te envió el responsable (por WhatsApp o correo), o pégalo aquí:</p>
    <textarea id="w-enlace" placeholder="Pega aquí el enlace del proyecto" style="min-height:70px"></textarea>
    <button class="btn primario" id="w-ok" style="width:100%;margin-top:8px">Agregar proyecto</button>
    <label class="btn" style="display:flex;align-items:center;justify-content:center;margin-top:8px">Abrir archivo de proyecto (.json)<input id="w-archivo" type="file" accept=".json,application/json" hidden></label>`);
  c.querySelector('#w-ok').onclick = async () => {
    const d = leerEnlace(c.querySelector('#w-enlace').value);
    if (!d) return mostrarAviso('El enlace no es válido');
    cerrarHoja(); await agregarProyecto(d);
  };
  c.querySelector('#w-archivo').onchange = async (e) => {
    try { const d = JSON.parse(await e.target.files[0].text()); if (!d.eje) throw 0; cerrarHoja(); await agregarArchivo(d); }
    catch { mostrarAviso('El archivo no es un proyecto válido'); }
  };
}

// ---- actualización de la app ----
// El service worker nuevo toma el control apenas se instala; aquí se recarga la página para usarlo.
function vigilarActualizaciones() {
  if (!('serviceWorker' in navigator)) return;
  const habia = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const revisar = () => reg.update().catch(() => {});
    setInterval(revisar, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') revisar(); });
  }).catch(() => {});
  let recargando = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!habia || recargando) return;
    const ocupado = !$('#hoja').classList.contains('oculto') || $('#camara');
    if (!ocupado) { recargando = true; location.reload(); return; }
    // hay un formulario abierto: no se interrumpe; se ofrece actualizar al terminar
    if ($('#actualizar')) return;
    const b = document.createElement('button');
    b.id = 'actualizar';
    b.textContent = '⬆ Nueva versión de la app lista · Toca para actualizar';
    b.onclick = () => { recargando = true; location.reload(); };
    document.body.appendChild(b);
  });
}

async function arrancar() {
  vigilarActualizaciones();
  S.ajustes = { ...AJUSTES_BASE, ...(await kv.get('ajustes')) };
  S.proyectos = (await kv.get('proyectos')) || [];
  const vPrev = await kv.get('version_app');
  if (vPrev !== VERSION_APP) {
    await kv.set('version_app', VERSION_APP);
    if (vPrev) setTimeout(() => mostrarAviso(`App actualizada a la versión ${VERSION_APP}`, 'info'), 1500);
  }
  // la dirección puede traer: el regreso de Google (#id_token=…), un enlace de proyecto (#p=…) o un archivo
  const regreso = leerRegreso(location.hash);
  const inv = leerEnlace(location.hash);
  const archivo = location.hash.match(/#archivo=(.+)$/);
  history.replaceState(null, '', location.pathname + location.search); // el token no queda en la dirección
  if (regreso) {
    const r = await terminarLogin(regreso);
    const act = await kv.get('actual');
    if (r !== 'detener' && S.proyectos.some((p) => p.id === act)) await abrirProyecto(act);
  } else if (inv) {
    await agregarProyecto(inv);
  } else if (archivo) {
    try { await agregarArchivo(await (await fetch(decodeURIComponent(archivo[1]))).json()); } catch { mostrarAviso('No se pudo abrir el archivo del proyecto'); }
  } else {
    const act = await kv.get('actual');
    const id = S.proyectos.some((p) => p.id === act) ? act : S.proyectos[0]?.id;
    if (id) await abrirProyecto(id);
  }
  if (!S.proyectos.length) bienvenida();
  else if (!S.ajustes.nombre && autorizado() && $('#acceso').classList.contains('oculto')) pantallaNombre();
  pintarEstado();
}
arrancar();
window.__recorrido = { S, alPosicion, iniciarSim, detenerSim, pausarGPS, sincronizar, abrirProyecto, fichaProgresiva };
