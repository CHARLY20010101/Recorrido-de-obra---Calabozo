// Sección transversal dibujada como en el plano: grilla rotulada (distancia al eje y cota), terreno,
// línea de proyecto (subrasante, cunetas y taludes), capas del pavimento y achurados de corte y relleno.
// Las coordenadas vienen planas [x1, z1, x2, z2, …] en metros (x + = derecha del eje).

export const FUENTES = {
  EXPEDIENTE: ['Expediente', '#6d4c41'],
  LINEA_BASE: ['Línea base', '#8e24aa'],
  REPLANTEO: ['Replanteo', '#00897b'],
  CONTROL: ['Control', '#e53935'],
  OTRO: ['Otra fuente', '#546e7a'],
};
export const nombreFuente = (f) => (FUENTES[f] || FUENTES.OTRO)[0];
export const colorFuente = (f) => (FUENTES[f] || FUENTES.OTRO)[1];

const pares = (a) => { const r = []; for (let i = 0; i + 1 < (a?.length || 0); i += 2) r.push([a[i], a[i + 1]]); return r; };

// Corte, relleno, media ladera o a nivel, por la proporción de áreas
export function tipoSeccion(s) {
  const ac = s.ac || 0, ar = s.ar || 0;
  if (ac + ar < 0.3) return 'a nivel';
  const r = ar / (ac + ar);
  return r < 0.15 ? 'corte' : r > 0.85 ? 'relleno' : 'media ladera';
}

// Cota de una línea en la distancia x (null si x queda fuera)
export function cotaEn(flat, x) {
  const p = pares(flat).sort((a, b) => a[0] - b[0]);
  for (let i = 0; i + 1 < p.length; i++) {
    const [x1, z1] = p[i], [x2, z2] = p[i + 1];
    if (x >= x1 && x <= x2 && x2 > x1) return z1 + (z2 - z1) * (x - x1) / (x2 - x1);
  }
  return null;
}

// principal: {s, fuente}; otras: terrenos de otras fuentes en la misma progresiva, para comparar.
// recorte: solo la zona de la obra (plataforma, cunetas y taludes) con unos metros de terreno a cada lado,
// para que en la ficha se lea bien; sin recorte, todo el ancho levantado (para el visor).
// Dibujo como en el plano de secciones (Civil 3D / AutoCAD): escala real (H = V), líneas finas de grosor fijo en
// pantalla, grilla con las cotas a los dos lados y las distancias abajo, verticales solo bajo el terreno, el Km
// arriba, AC y AR, y cotas: terreno (CT) y subrasante (CR) en el eje, rasante en los bordes de la plataforma,
// anchos a cada lado del eje y bombeo.
const CAD = { titulo: '#0097a7', grilla: '#cfd6db', marco: '#546e7a', texto: '#37474f', proyecto: '#1565c0', corte: '#e53935',
  relleno: '#43a047', cota: '#2e7d32', eje: '#b71c1c', ts: '#455a64', base: '#b0bec5', subbase: '#d7ccc8' };
const fino = (w) => `stroke-width="${w}" vector-effect="non-scaling-stroke"`; // grosor en píxeles, no crece con el zoom
const f2 = (v) => v.toFixed(2);

// rasante en x: el borde más alto de la carpeta (tratamiento superficial) que cruza la vertical de x
function rasanteEn(ts, x) {
  let z = null;
  for (const poli of ts) {
    const p = pares(poli);
    for (let i = 0; i < p.length; i++) {
      const [xa, za] = p[i], [xb, zb] = p[(i + 1) % p.length];
      if (x < Math.min(xa, xb) - 1e-6 || x > Math.max(xa, xb) + 1e-6) continue;
      const zi = xb === xa ? Math.max(za, zb) : za + ((zb - za) * (x - xa)) / (xb - xa);
      if (z == null || zi > z) z = zi;
    }
  }
  return z;
}

// ---- cuneta como en la sección típica ----
// En el plano de secciones del expediente (1.16.6) el corredor dejó la cuneta (0.75 × 0.30) al nivel de la subrasante,
// al pie del talud del paquete (~0.5 m debajo y ~1 m afuera del borde de la berma); la sección típica PST-02 la pone
// pegada a la carpeta: borde interior en el borde de la berma, talud interior 1V:2H, exterior 2V:1H, revestida de
// concreto e = 10 cm, con la base y la subbase debajo. ajustarCuneta() redibuja así cada lado que tiene cuneta:
// cuneta en el borde de la berma, el talud de corte del plano corrido hasta su borde exterior (con sus banquetas) y
// cortado en el terreno, y el corte recalculado. Devuelve una copia de la sección (acPlano = el área del plano).
const interpX = (a, b, z) => a[0] + (b[0] - a[0]) * (z - a[1]) / ((b[1] - a[1]) || 1e-9);

// Polígonos donde la línea de arriba (terreno) va por encima de la de abajo (proyecto); las dos como [[x, z], …]
function entreLineas(arriba, abajo) {
  const xs = [...new Set([...arriba, ...abajo].map((p) => p[0]))].sort((a, b) => a - b);
  const zA = (x) => cotaEn(arriba.flat(), x), zB = (x) => cotaEn(abajo.flat(), x);
  const polis = [];
  let sup = [], inf = [];
  const cerrar = () => { if (sup.length > 1) polis.push([...sup, ...inf.reverse()]); sup = []; inf = []; };
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i], a = zA(x), b = zB(x);
    if (a == null || b == null) { cerrar(); continue; }
    if (i > 0) {
      const xp = xs[i - 1], ap = zA(xp), bp = zB(xp);
      if (ap != null && bp != null && (ap - bp) * (a - b) < 0) { // cruce entre los dos puntos
        const t = (ap - bp) / ((ap - bp) - (a - b)), xc = xp + t * (x - xp), zc = ap + t * (a - ap);
        sup.push([xc, zc]); inf.push([xc, zc]);
        if (a - b < 0) cerrar();
      }
    }
    if (a - b > 1e-6) { sup.push([x, a]); inf.push([x, b]); } else if (sup.length) { sup.push([x, a]); inf.push([x, b]); cerrar(); }
  }
  cerrar();
  return polis.filter((p) => p.length >= 3);
}
const areaPoli = (p) => Math.abs(p.reduce((s, [x, z], i) => { const [x2, z2] = p[(i + 1) % p.length]; return s + x * z2 - x2 * z; }, 0)) / 2;

export function ajustarCuneta(s, { ancho = 0.75, prof = 0.30, forro = 0.10, interior = 2 } = {}) {
  const tsP = (s.ts || []).flatMap(pares), tn = pares(s.tn).sort((a, b) => a[0] - b[0]);
  const sr = pares(s.sr).sort((a, b) => a[0] - b[0]);
  if (!tsP.length || sr.length < 4 || tn.length < 2) return s;
  const cunetas = [];
  let izq = null, der = null; // tramos nuevos de cada lado, del borde exterior hacia el eje
  for (const sg of [-1, 1]) {
    const xb = sg < 0 ? Math.min(...tsP.map((q) => q[0])) : Math.max(...tsP.map((q) => q[0]));
    const zb = rasanteEn(s.ts, xb);
    if (zb == null) continue;
    // la V de la cuneta del plano: un mínimo a menos de 3.5 m del borde de la berma, con el talud subiendo afuera
    let iv = -1;
    for (let i = 1; i + 1 < sr.length; i++) {
      const [x, z] = sr[i];
      if (Math.sign(x) !== sg || Math.abs(x) < Math.abs(xb) || Math.abs(x) > Math.abs(xb) + 3.5) continue;
      if (z < sr[i - 1][1] - 0.1 && z < sr[i + 1][1] - 0.1) { iv = i; break; }
    }
    if (iv < 0) continue;
    const io = iv - sg; // borde exterior de la cuneta del plano (pie del talud)
    const talud = sg < 0 ? sr.slice(0, io + 1).reverse() : sr.slice(io); // del pie hacia afuera
    const A = [xb, zb], B = [xb + sg * interior * prof, zb - prof], C = [xb + sg * ancho, zb];
    // el talud del plano, corrido para que pase por el borde exterior C (a la altura de la rasante)
    let xT = talud[0][0];
    for (let k = 0; k + 1 < talud.length; k++) if ((talud[k][1] - zb) * (talud[k + 1][1] - zb) <= 0 && talud[k][1] !== talud[k + 1][1]) { xT = interpX(talud[k], talud[k + 1], zb); break; }
    const dx = C[0] - xT;
    const arriba = [C, ...talud.filter((q) => q[1] > zb + 1e-6).map(([x, z]) => [x + dx, z])];
    // se corta donde toca el terreno (si no lo toca, se prolonga el último tramo)
    const nuevo = [C];
    const dif = (q) => { const zt = cotaEn(s.tn, q[0]); return zt == null ? null : zt - q[1]; };
    let tocado = dif(C) != null && dif(C) <= 0;
    for (let k = 1; k < arriba.length && !tocado; k++) {
      const p = arriba[k - 1], q = arriba[k], dp = dif(p), dq = dif(q);
      if (dp != null && dq != null && dp > 0 && dq <= 0) { const t = dp / (dp - dq); nuevo.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]); tocado = true; }
      else nuevo.push(q);
    }
    if (!tocado) {
      const p = nuevo.at(-2) || [C[0] - sg * 0.25, C[1] - 1], q = nuevo.at(-1), ux = q[0] - p[0], uz = q[1] - p[1], L = Math.hypot(ux, uz) || 1;
      for (let d = 0.25; d <= 60; d += 0.25) {
        const r = [q[0] + ux / L * d, q[1] + uz / L * d], dr = dif(r);
        if (dr == null) break;
        if (dr <= 0) { nuevo.push(r); tocado = true; break; }
      }
    }
    // subrasante bajo la cuneta: la del plano en ese punto (la base y la subbase siguen debajo, como en la PST-02)
    const zsr = cotaEn(s.sr, C[0]) ?? zb - 0.45;
    const tramo = [...nuevo.reverse(), [C[0] - sg * 1e-3, Math.min(zsr, zb - prof - forro)]]; // baja por la cara exterior
    if (sg < 0) izq = tramo; else der = tramo.reverse();
    const forroPoli = [A, B, C, [C[0] + sg * forro * 0.5, C[1]], [B[0] + sg * forro * 0.25, B[1] - forro], [A[0], A[1] - forro]];
    cunetas.push({ lado: sg < 0 ? 'LI' : 'LD', sg, A, B, C, forro: forroPoli });
  }
  if (!cunetas.length) return s;
  const xi = izq ? izq.at(-1)[0] : -Infinity, xd = der ? der[0][0] : Infinity;
  const medio = sr.filter((q) => q[0] > xi + 1e-6 && q[0] < xd - 1e-6);
  const nueva = [...(izq || sr.filter((q) => q[0] <= xi)), ...medio, ...(der || sr.filter((q) => q[0] >= xd))];
  const corte = entreLineas(tn, nueva);
  const plano = (pts) => pts.flatMap(([x, z]) => [+x.toFixed(3), +z.toFixed(3)]);
  return { ...s, sr: plano(nueva), corte: corte.map(plano), ac: +corte.reduce((a, p) => a + areaPoli(p), 0).toFixed(2), acPlano: s.ac, cunetas };
}

// Elementos de obra en la sección (de la hoja ELEMENTOS, según la progresiva): {tipo, codigo, desc, lado, tramo, d, color}
//   tramo y lado LI/LD (cunetas, barreras, muros…) → en su lado: la cuneta se resalta, la barrera se dibuja en el borde
//   puntuales cercanos (alcantarillas, badenes, puentes…) → arriba a la izquierda, con la distancia (d > 0 = adelante)
const NOMBRE_ELEM = { ALC: 'Alcantarilla', BAD: 'Badén', PTE: 'Puente', CUN: 'Cuneta', BAR: 'Barrera', DME: 'DME', AGU: 'Fuente de agua',
  PAT: 'Patio de máquinas', MCA: 'Muro C°A°', MUR: 'Muro', SEN: 'Señal', OTR: 'Elemento' };
const xmlEsc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function svgTransversal(principal, otras = [], { recorte = false, elementos = [], titulo = '' } = {}) {
  const s = principal.s, K = 10; // 10 unidades por metro, igual en horizontal y en vertical
  const obra = [s.sr, ...(s.corte || []), ...(s.relleno || []), ...(s.sb || [])].flatMap(pares);
  const todas = [s.tn, ...otras.map((o) => o.s.tn)].flatMap(pares).concat(obra);
  if (!todas.length) return '';
  let x0, x1;
  if (recorte && obra.length) {
    x0 = Math.min(...obra.map((p) => p[0])) - 4; x1 = Math.max(...obra.map((p) => p[0])) + 4;
    if (x1 - x0 < 16) { const m = (x0 + x1) / 2; x0 = m - 8; x1 = m + 8; }
  } else { x0 = Math.min(...todas.map((p) => p[0])); x1 = Math.max(...todas.map((p) => p[0])); }
  const pts = todas.filter((p) => p[0] >= x0 - 0.01 && p[0] <= x1 + 0.01);
  let z0 = Math.min(...pts.map((p) => p[1])), z1 = Math.max(...pts.map((p) => p[1]));
  for (const f of [s.tn, ...otras.map((o) => o.s.tn)]) { // el terreno en los bordes del recorte también cuenta
    for (const x of [x0, x1]) { const z = cotaEn(f, x); if (z != null) { z0 = Math.min(z0, z); z1 = Math.max(z1, z); } }
  }
  const paso = x1 - x0 > 60 || z1 - z0 > 30 ? 5 : x1 - x0 < 12 ? 1 : 2;
  const fs = Math.max(6, Math.min(13, ((x1 - x0) * K) / 30)); // letra en unidades de dibujo
  // elementos de obra: los de un lado van rotulados abajo en su lado; los puntuales, en una lista bajo el dibujo
  const ladoDe = (e) => (e.lado === 'LI' ? -1 : e.lado === 'LD' ? 1 : 0);
  const deLado = elementos.filter((e) => e.tramo && ladoDe(e)), puntuales = elementos.filter((e) => !e.tramo || !ladoDe(e));
  const filasLado = Math.max(deLado.filter((e) => ladoDe(e) < 0).length, deLado.filter((e) => ladoDe(e) > 0).length);
  x0 = Math.floor(x0 / paso) * paso; x1 = Math.ceil(x1 / paso) * paso;
  // abajo queda sitio para las cotas del eje y los rótulos de los elementos; arriba, para el título, los anchos y el bombeo
  z0 = Math.floor((z0 - (fs * (3.2 + 1.3 * filasLado)) / K) / paso) * paso; z1 = Math.ceil((z1 + (fs * 3.4) / K) / paso) * paso;
  const mx = fs * 4.2, mr = fs * 4.2, mb = fs * (2.4 + 1.3 * puntuales.length), mt = fs * 2.6; // márgenes en unidades de dibujo
  const W = (x1 - x0) * K + mx + mr, H = (z1 - z0) * K + mb + mt;
  const X = (x) => +((x - x0) * K + mx).toFixed(1), Y = (z) => +((z1 - z) * K + mt).toFixed(1);
  const pl = (flat) => pares(flat).map(([x, z]) => `${X(x)},${Y(z)}`).join(' ');
  const txt = (x, y, t, { tam = fs, color = CAD.texto, ancla = 'middle', peso = 400 } = {}) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${tam.toFixed(1)}" fill="${color}" text-anchor="${ancla}" font-weight="${peso}">${t}</text>`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" width="${W.toFixed(0)}" height="${H.toFixed(0)}" font-family="Arial, Helvetica, sans-serif">`);
  out.push(`<defs>
    <pattern id="pc" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="${CAD.corte}" stroke-width=".5"/></pattern>
    <pattern id="pr" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="6" stroke="${CAD.relleno}" stroke-width=".5"/></pattern>
  </defs><rect width="100%" height="100%" fill="#fff"/>`);
  // grilla: horizontales de lado a lado con la cota a los dos lados; verticales solo bajo el terreno, como en el plano
  const gx0 = X(x0), gx1 = X(x1), gy0 = Y(z0), gy1 = Y(z1);
  for (let i = 0, z = z0; z <= z1 + 1e-6; i++, z = z0 + i * paso) {
    out.push(`<line x1="${gx0}" y1="${Y(z)}" x2="${gx1}" y2="${Y(z)}" stroke="${CAD.grilla}" ${fino(.7)}/>`);
    out.push(txt(gx0 - fs * .5, Y(z) + fs * .35, z.toFixed(0), { ancla: 'end' }), txt(gx1 + fs * .5, Y(z) + fs * .35, z.toFixed(0), { ancla: 'start' }));
  }
  for (let x = x0; x <= x1 + 1e-6; x += paso) {
    const zt = cotaEn(s.tn, x);
    if (zt != null && x !== 0) out.push(`<line x1="${X(x)}" y1="${Y(Math.min(zt, z1))}" x2="${X(x)}" y2="${gy0}" stroke="${CAD.grilla}" ${fino(.7)}/>`);
    out.push(`<line x1="${X(x)}" y1="${gy1}" x2="${X(x)}" y2="${(gy1 + fs * .5).toFixed(1)}" stroke="${CAD.marco}" ${fino(.8)}/>`); // marcas arriba
    out.push(txt(X(x), gy0 + fs * 1.3, String(x)));
  }
  out.push(`<rect x="${gx0}" y="${gy1}" width="${(gx1 - gx0).toFixed(1)}" height="${(gy0 - gy1).toFixed(1)}" fill="none" stroke="${CAD.marco}" ${fino(1)}/>`);
  out.push(`<clipPath id="marco"><rect x="${gx0}" y="${gy1}" width="${(gx1 - gx0).toFixed(1)}" height="${(gy0 - gy1).toFixed(1)}"/></clipPath><g clip-path="url(#marco)">`);
  // corte y relleno (achurados), pavimento (subbase, base y carpeta), proyecto y terrenos
  for (const c of s.corte || []) out.push(`<polygon points="${pl(c)}" fill="url(#pc)" stroke="${CAD.corte}" ${fino(.8)}/>`);
  for (const c of s.relleno || []) out.push(`<polygon points="${pl(c)}" fill="url(#pr)" stroke="${CAD.relleno}" ${fino(.8)}/>`);
  // con la cuneta de la sección típica, la base y la subbase llegan hasta su cara exterior (como en la PST-02)
  const cun = s.cunetas || [], cL = cun.find((c) => c.sg < 0), cR = cun.find((c) => c.sg > 0);
  if (cun.length) {
    const a = cL ? X(cL.C[0]) : gx0, b = cR ? X(cR.C[0]) : gx1;
    out.push(`<clipPath id="paquete"><rect x="${a}" y="${gy1}" width="${(b - a).toFixed(1)}" height="${(gy0 - gy1).toFixed(1)}"/></clipPath><g clip-path="url(#paquete)">`);
  }
  for (const c of s.sb || []) out.push(`<polygon points="${pl(c)}" fill="${CAD.subbase}" stroke="#8d6e63" ${fino(.6)}/>`);
  for (const c of s.bg || []) out.push(`<polygon points="${pl(c)}" fill="${CAD.base}" stroke="#607d8b" ${fino(.6)}/>`);
  if (cun.length) out.push('</g>');
  for (const c of s.ts || []) out.push(`<polygon points="${pl(c)}" fill="${CAD.ts}" stroke="#263238" ${fino(.8)}/>`);
  // cuneta revestida: el canal libre en blanco y el concreto, pegados al borde de la carpeta
  for (const c of cun) {
    out.push(`<polygon points="${pl([c.A, c.B, c.C].flat())}" fill="#fff" stroke="none"/>`);
    out.push(`<polygon points="${pl(c.forro.flat())}" fill="#9e9e9e" stroke="#424242" ${fino(.8)} stroke-linejoin="round"/>`);
  }
  for (const o of otras) out.push(`<polyline points="${pl(o.s.tn)}" fill="none" stroke="${colorFuente(o.fuente)}" ${fino(1.2)} stroke-dasharray="8 3 2 3"/>`);
  out.push(`<polyline points="${pl(s.sr)}" fill="none" stroke="${CAD.proyecto}" ${fino(1.4)} stroke-linejoin="round"/>`);
  out.push(`<polyline points="${pl(s.tn)}" fill="none" stroke="${colorFuente(principal.fuente)}" ${fino(1.4)} stroke-dasharray="6 3" stroke-linejoin="round"/>`);
  out.push('</g>');
  // eje
  out.push(`<line x1="${X(0)}" y1="${gy1}" x2="${X(0)}" y2="${gy0}" stroke="${CAD.eje}" ${fino(.9)} stroke-dasharray="12 3 2 3"/>`);
  // título (Km) y áreas
  out.push(txt(X(0), gy1 - fs * .9, xmlEsc(titulo || `Km ${fmtKm(s.p)}`), { tam: fs * 1.5, color: CAD.titulo, peso: 700 }));
  out.push(txt(gx1 - fs * .6, gy1 + fs * 1.5, `AC = ${f2(s.ac || 0)} m²`, { color: CAD.corte, ancla: 'end' }));
  out.push(txt(gx1 - fs * .6, gy1 + fs * 2.8, `AR = ${f2(s.ar || 0)} m²`, { color: CAD.relleno, ancla: 'end' }));
  if (s.acPlano != null) out.push(txt(gx1 - fs * .6, gy1 + fs * 4.0, `AC del plano = ${f2(s.acPlano)} m²`, { color: CAD.marco, ancla: 'end', tam: fs * .8 }));
  // cotas en el eje: terreno y subrasante, debajo de la obra
  const ct = s.ct ?? cotaEn(s.tn, 0), cr = s.cr ?? cotaEn(s.sr, 0);
  if (ct != null || cr != null) {
    const zb = Math.min(...[ct, cr, ...pares(s.sr).filter((q) => Math.abs(q[0]) < 6).map((q) => q[1])].filter((v) => v != null));
    const yb = Math.min(gy0 - fs * (2.4 + 1.3 * filasLado), Y(zb) + fs * 1.4);
    out.push(`<line x1="${X(0)}" y1="${Y(Math.min(ct ?? cr, cr ?? ct))}" x2="${X(0) + fs * .4}" y2="${(yb - fs * .3).toFixed(1)}" stroke="${CAD.cota}" ${fino(.7)}/>`);
    if (ct != null) out.push(txt(X(0) + fs * .5, yb, `CT ${f2(ct)}`, { color: CAD.cota, ancla: 'start', tam: fs * .95 }));
    if (cr != null) out.push(txt(X(0) + fs * .5, yb + fs * 1.15, `CR ${f2(cr)}`, { color: CAD.cota, ancla: 'start', tam: fs * .95 }));
  }
  // plataforma: rasante en los bordes, anchos a cada lado del eje y bombeo (de la carpeta, si está en la sección)
  const tsP = (s.ts || []).flatMap(pares);
  const bordeL = tsP.length ? Math.min(...tsP.map((q) => q[0])) : -3, bordeR = tsP.length ? Math.max(...tsP.map((q) => q[0])) : 3;
  if (tsP.length) {
    const xL = bordeL, xR = bordeR;
    const zL = rasanteEn(s.ts, xL), zR = rasanteEn(s.ts, xR), z0r = rasanteEn(s.ts, 0) ?? (zL != null && zR != null ? (zL + zR) / 2 : null);
    const alto = Math.max(...[zL, zR, z0r].filter((v) => v != null));
    const yd = Y(alto) - fs * 2.2; // línea de cota de los anchos
    const marca = (x) => `<line x1="${(X(x) - fs * .3).toFixed(1)}" y1="${(yd + fs * .3).toFixed(1)}" x2="${(X(x) + fs * .3).toFixed(1)}" y2="${(yd - fs * .3).toFixed(1)}" stroke="${CAD.texto}" ${fino(1)}/>`;
    for (const [x, z] of [[xL, zL], [xR, zR]]) {
      if (z == null) continue;
      out.push(`<line x1="${X(x)}" y1="${(Y(z) - fs * .2).toFixed(1)}" x2="${X(x)}" y2="${(yd - fs * .5).toFixed(1)}" stroke="${CAD.texto}" ${fino(.6)}/>`);
      // cota de la rasante en el borde, al lado de la línea de referencia
      out.push(txt(X(x) + (x < 0 ? -fs * .3 : fs * .3), yd - fs * .8, f2(z), { color: CAD.cota, ancla: x < 0 ? 'end' : 'start', tam: fs * .9 }));
    }
    out.push(`<line x1="${X(xL)}" y1="${yd.toFixed(1)}" x2="${X(xR)}" y2="${yd.toFixed(1)}" stroke="${CAD.texto}" ${fino(.7)}/>`, marca(xL), marca(0), marca(xR));
    if (xL < 0) out.push(txt((X(xL) + X(0)) / 2, yd - fs * .35, f2(-xL), { tam: fs * .9 }));
    if (xR > 0) out.push(txt((X(0) + X(xR)) / 2, yd - fs * .35, f2(xR), { tam: fs * .9 }));
    // bombeo: pendiente de la carpeta del eje al borde; la flecha apunta hacia donde baja
    if (z0r != null) for (const [x, z] of [[xL, zL], [xR, zR]]) {
      if (z == null || !x) continue;
      const pct = (100 * (z0r - z)) / Math.abs(x), xm = x / 2, baja = pct >= 0 ? Math.sign(x) : -Math.sign(x);
      const flecha = baja < 0 ? `← ${Math.abs(pct).toFixed(1)}%` : `${Math.abs(pct).toFixed(1)}% →`;
      out.push(txt(X(xm), Y(rasanteEn(s.ts, xm) ?? (z0r + z) / 2) - fs * .55, flecha, { tam: fs * .8, color: CAD.texto }));
    }
  }
  // elementos de un lado: la cuneta se resalta en el fondo de la subrasante junto al borde, la barrera se dibuja en el
  // borde de la plataforma; cada uno con su rótulo abajo, en su lado, y una línea de referencia
  const srP = pares(s.sr), fila = { '-1': 0, '1': 0 };
  for (const e of deLado) {
    const sg = ladoDe(e), borde = sg < 0 ? bordeL : bordeR;
    let ax = borde, az = (s.ts?.length ? rasanteEn(s.ts, borde) : null) ?? cotaEn(s.sr, borde);
    if (e.tipo === 'CUN') {
      const c = cun.find((x) => x.sg === sg); // la cuneta de la sección típica, si se redibujó
      const tramo = c ? [c.A, c.B, c.C] : srP.filter((q) => Math.sign(q[0]) === sg && Math.abs(q[0]) >= Math.abs(borde) - 0.05 && Math.abs(q[0]) <= Math.abs(borde) + 2).sort((a, b) => a[0] - b[0]);
      if (tramo.length > 1) {
        const fondo = tramo.reduce((a, b) => (b[1] < a[1] ? b : a));
        ax = fondo[0]; az = fondo[1];
        out.push(`<polyline points="${tramo.map(([x, z]) => `${X(x)},${Y(z)}`).join(' ')}" fill="none" stroke="${e.color}" ${fino(3.5)} stroke-linejoin="round" stroke-linecap="round" opacity=".85"/>`);
      }
    } else if (e.tipo === 'BAR' && az != null) {
      const xb = X(borde) - sg * fs * .2;
      out.push(`<line x1="${xb}" y1="${Y(az)}" x2="${xb}" y2="${Y(az + .75)}" stroke="${e.color}" ${fino(3)}/>`,
        `<line x1="${xb - fs * .45}" y1="${Y(az + .6)}" x2="${xb + fs * .45}" y2="${Y(az + .6)}" stroke="${e.color}" ${fino(4)}/>`);
      az += .6;
    }
    const k = fila[sg]++, ty = gy0 - fs * (.7 + 1.3 * k), tx = sg < 0 ? gx0 + fs * .6 : gx1 - fs * .6;
    // las zonas de trabajo (voladura, suelos) se rotulan con su tipo
    const texto = e.tipo === 'ZONA' ? `${xmlEsc(e.desc)} ${xmlEsc(e.codigo)}` : `${NOMBRE_ELEM[e.tipo] || e.tipo} ${xmlEsc(e.codigo)}`, largo = texto.length * fs * .5;
    const cx = sg < 0 ? tx + fs * 1.1 + largo : tx - fs * 1.1 - largo; // extremo del rótulo hacia el eje
    if (az != null && e.tipo !== 'ZONA') out.push(`<line x1="${cx.toFixed(1)}" y1="${(ty - fs * .35).toFixed(1)}" x2="${X(ax)}" y2="${Y(az)}" stroke="${CAD.texto}" ${fino(.6)}/>`);
    out.push(`<rect x="${(sg < 0 ? tx : tx - fs * .8).toFixed(1)}" y="${(ty - fs * .75).toFixed(1)}" width="${(fs * .8).toFixed(1)}" height="${(fs * .8).toFixed(1)}" fill="${e.color}" stroke="#263238" ${fino(.5)}/>`);
    out.push(txt(sg < 0 ? tx + fs * 1.1 : tx - fs * 1.1, ty, texto, { ancla: sg < 0 ? 'start' : 'end', tam: fs * .9 }));
  }
  // elementos puntuales cerca de esta progresiva (alcantarillas, badenes, puentes…): lista bajo el dibujo
  puntuales.forEach((e, k) => {
    const ty = gy0 + fs * (2.8 + 1.3 * k), d = Math.round(e.d);
    const donde = d === 0 ? 'aquí' : `a ${Math.abs(d)} m ${d > 0 ? 'adelante' : 'atrás'}`;
    out.push(`<rect x="${gx0.toFixed(1)}" y="${(ty - fs * .75).toFixed(1)}" width="${(fs * .8).toFixed(1)}" height="${(fs * .8).toFixed(1)}" fill="${e.color}" stroke="#263238" ${fino(.5)}/>`);
    out.push(txt(gx0 + fs * 1.1, ty, `${xmlEsc(e.codigo)} · ${xmlEsc(e.desc || NOMBRE_ELEM[e.tipo] || e.tipo)}${e.lado ? ' ' + e.lado : ''} · ${donde}`, { ancla: 'start', tam: fs * .9 }));
  });
  out.push('</svg>');
  return out.join('');
}
const fmtKm = (p) => { const r = Math.round(p * 100) / 100, km = Math.floor(r / 1000); return `${km}+${(r - km * 1000).toFixed(2).padStart(6, '0')}`; };
