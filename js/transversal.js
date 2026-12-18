// Sección transversal dibujada como en el plano: grilla rotulada (distancia al eje y cota), terreno,
// línea de proyecto (subrasante, cunetas y taludes), capas del pavimento y achurados de corte y relleno.
// Las coordenadas vienen planas [x1, z1, x2, z2, …] en metros (x + = derecha del eje).

export const FUENTES = {
  EXPEDIENTE: ['Expediente', '#6d4c41'],
  LINEA_BASE: ['Línea base', '#8e24aa'],
  REPLANTEO: ['Replanteo', '#00897b'],
  CONTROL: ['Control', '#e53935'],
  PROPUESTA: ['Propuesta', '#ef6c00'],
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
// recorte: en la ficha, la zona de la obra (al menos ±10 m); sin recorte, ±18 m como el plano (para el visor).
// Dibujo como el plano de secciones transversales 1.16.6 (v5.3.1): escala real (ESC. H = ESC. V), cuadrícula de 2 m
// simétrica respecto del eje, cotas a los dos lados y distancias abajo, verticales solo bajo el terreno, el Km
// arriba, AC y AR arriba a la derecha y CT y CR junto al eje. Los anchos, la rasante y el bombeo van en la tabla de
// la ficha (datosPlataforma), no sobre el dibujo.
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

// Elementos de obra en la sección (de la hoja ELEMENTOS, según la progresiva): {tipo, codigo, desc, lado, tramo, d, color}.
// En el dibujo van en una lista bajo la cuadrícula (como una nota del plano), sin líneas que crucen la sección.
const NOMBRE_ELEM = { ALC: 'Alcantarilla', BAD: 'Badén', PTE: 'Puente', CUN: 'Cuneta', BAR: 'Barrera', DME: 'DME', AGU: 'Fuente de agua',
  PAT: 'Patio de máquinas', MCA: 'Muro C°A°', MUR: 'Muro', SEN: 'Señal', OTR: 'Elemento' };
const xmlEsc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Datos de la plataforma para la tabla de la ficha: bordes de la carpeta, anchos, rasante (eje y bordes) y
// pendiente transversal de cada lado (+ sube hacia afuera, − baja hacia afuera: bombeo o peralte)
export function datosPlataforma(s) {
  // replanteo: la rasante viene del corredor (techo de la carpeta hasta su borde); expediente: del contorno de la carpeta
  const car = pares(s.car).sort((a, b) => a[0] - b[0]);
  if (car.length >= 2) {
    const [xL, zL] = car[0], [xR, zR] = car.at(-1), z0 = s.rs ?? cotaEn(s.car, 0);
    const pend = (x, z) => (z0 == null || !x ? null : (100 * (z - z0)) / Math.abs(x));
    return { xL, xR, zL, zR, z0, ancho: xR - xL, pL: pend(xL, zL), pR: pend(xR, zR) };
  }
  const tsP = (s.ts || []).flatMap(pares);
  if (!tsP.length) return null;
  const xL = Math.min(...tsP.map((q) => q[0])), xR = Math.max(...tsP.map((q) => q[0]));
  const zL = rasanteEn(s.ts, xL), zR = rasanteEn(s.ts, xR), z0 = s.rs ?? rasanteEn(s.ts, 0);
  const pend = (x, z) => (z == null || z0 == null || !x ? null : (100 * (z - z0)) / Math.abs(x));
  return { xL, xR, zL, zR, z0, ancho: xR - xL, pL: pend(xL, zL), pR: pend(xR, zR) };
}

// Colores y trazos del plano de secciones 1.16.6 (impreso en blanco): grilla gris, marco y textos negros, Km en
// celeste, áreas en rojo, cotas del eje en verde, terreno a trazos rojizos, taludes y cunetas en magenta,
// paquete en grises, corte achurado en rojo y relleno en verde
const PLANO = { titulo: '#0097c4', grilla: '#a9a9a9', marco: '#1a1a1a', texto: '#1a1a1a', terreno: '#c0471c', talud: '#c800c8',
  corte: '#e8202a', relleno: '#169c3a', cota: '#008f00', eje: '#1a1a1a', ts: '#4d4d4d', base: '#9b9b9b', subbase: '#cfcfcf', datum: '#6b6b6b' };

export function svgTransversal(principal, otras = [], { recorte = false, elementos = [], titulo = '' } = {}) {
  const s = principal.s, K = 10; // 10 unidades por metro, igual en horizontal y en vertical (ESC. H = ESC. V)
  // línea terminada del proyecto: la superficie del corredor (replanteo) o la subrasante con cunetas y taludes (expediente)
  const sup = s.sup || s.sr;
  const obra = [sup, s.sr, ...(s.corte || []), ...(s.relleno || []), ...(s.sb || [])].flatMap(pares);
  const terrenos = [s.tn, ...otras.map((o) => o.s.tn)];
  if (!obra.length && !terrenos.flatMap(pares).length) return '';
  // ancho simétrico respecto del eje, como en el plano (±18 m); en la ficha, la zona de la obra (al menos ±10 m)
  const ext = obra.length ? Math.max(...obra.map((p) => Math.abs(p[0]))) : 8;
  const mitad = recorte ? Math.max(10, Math.ceil((ext + 2) / 2) * 2) : Math.max(18, Math.ceil((ext + 1) / 2) * 2);
  const x0 = -mitad, x1 = mitad;
  const zs = [...obra, ...terrenos.flatMap(pares)].filter((p) => p[0] >= x0 - 1e-6 && p[0] <= x1 + 1e-6).map((p) => p[1]);
  for (const f of terrenos) for (const x of [x0, x1]) { const z = cotaEn(f, x); if (z != null) zs.push(z); }
  const paso = mitad > 30 || Math.max(...zs) - Math.min(...zs) > 30 ? 5 : 2;
  const fs = Math.max(6, Math.min(14, ((x1 - x0) * K) / 28)); // letra en unidades de dibujo
  // arriba, sitio para AC y AR; abajo, para CT y CR (como en el plano: dentro de la grilla)
  let z0 = Math.floor((Math.min(...zs) - (fs * 2.8) / K) / paso) * paso, z1 = Math.ceil((Math.max(...zs) + (fs * 3.2) / K) / paso) * paso;
  while (z1 - z0 < 4 * paso) { z0 -= paso; if (z1 - z0 < 4 * paso) z1 += paso; }
  const lista = elementos.slice(0, 6);
  const mx = fs * 4.4, mr = fs * 4.4, mt = fs * 2.8, mb = fs * (3.6 + 1.25 * lista.length); // márgenes en unidades de dibujo
  const W = (x1 - x0) * K + mx + mr, H = (z1 - z0) * K + mt + mb;
  const X = (x) => +((x - x0) * K + mx).toFixed(1), Y = (z) => +((z1 - z) * K + mt).toFixed(1);
  const pl = (flat) => pares(flat).map(([x, z]) => `${X(x)},${Y(z)}`).join(' ');
  const txt = (x, y, t, { tam = fs, color = PLANO.texto, ancla = 'middle', peso = 400, halo = false } = {}) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${tam.toFixed(1)}" fill="${color}" text-anchor="${ancla}" font-weight="${peso}"${halo ? ' stroke="#fff" stroke-width="3" paint-order="stroke" stroke-linejoin="round"' : ''}>${t}</text>`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W.toFixed(0)} ${H.toFixed(0)}" width="${W.toFixed(0)}" height="${H.toFixed(0)}" font-family="Arial, Helvetica, sans-serif">`);
  out.push(`<defs>
    <pattern id="pc" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="5" stroke="${PLANO.corte}" stroke-width=".6"/></pattern>
    <pattern id="pr" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="5" stroke="${PLANO.relleno}" stroke-width=".6"/></pattern>
  </defs><rect width="100%" height="100%" fill="#fff"/>`);
  // grilla del plano: horizontales de lado a lado con la cota a los dos lados; verticales solo bajo el terreno; marcas
  // en el borde de arriba y las distancias al eje abajo
  const gx0 = X(x0), gx1 = X(x1), gy0 = Y(z0), gy1 = Y(z1);
  for (let i = 0, z = z0; z <= z1 + 1e-6; i++, z = z0 + i * paso) {
    if (z > z0 && z < z1) out.push(`<line x1="${gx0}" y1="${Y(z)}" x2="${gx1}" y2="${Y(z)}" stroke="${PLANO.grilla}" ${fino(.6)}/>`);
    out.push(txt(gx0 - fs * .45, Y(z) + fs * .35, z.toFixed(0), { ancla: 'end' }), txt(gx1 + fs * .45, Y(z) + fs * .35, z.toFixed(0), { ancla: 'start' }));
    out.push(`<line x1="${(gx0 - fs * .25).toFixed(1)}" y1="${Y(z)}" x2="${gx0}" y2="${Y(z)}" stroke="${PLANO.marco}" ${fino(.8)}/>`,
      `<line x1="${gx1}" y1="${Y(z)}" x2="${(gx1 + fs * .25).toFixed(1)}" y2="${Y(z)}" stroke="${PLANO.marco}" ${fino(.8)}/>`);
  }
  for (let x = x0; x <= x1 + 1e-6; x += paso) {
    const zt = cotaEn(s.tn, x);
    if (zt != null && x !== 0 && x > x0 && x < x1) out.push(`<line x1="${X(x)}" y1="${Y(Math.min(zt, z1))}" x2="${X(x)}" y2="${gy0}" stroke="${PLANO.grilla}" ${fino(.6)}/>`);
    out.push(`<line x1="${X(x)}" y1="${gy1}" x2="${X(x)}" y2="${(gy1 + fs * .45).toFixed(1)}" stroke="${PLANO.marco}" ${fino(.8)}/>`); // marcas arriba
    out.push(`<line x1="${X(x)}" y1="${gy0}" x2="${X(x)}" y2="${(gy0 + fs * .3).toFixed(1)}" stroke="${PLANO.marco}" ${fino(.8)}/>`); // marcas abajo
    out.push(txt(X(x), gy0 + fs * 1.35, String(x)));
  }
  out.push(`<rect x="${gx0}" y="${gy1}" width="${(gx1 - gx0).toFixed(1)}" height="${(gy0 - gy1).toFixed(1)}" fill="none" stroke="${PLANO.marco}" ${fino(1.1)}/>`);
  out.push(`<clipPath id="marco"><rect x="${gx0}" y="${gy1}" width="${(gx1 - gx0).toFixed(1)}" height="${(gy0 - gy1).toFixed(1)}"/></clipPath><g clip-path="url(#marco)">`);
  // corte y relleno achurados (sin borde, como en el plano)
  for (const c of s.corte || []) out.push(`<polygon points="${pl(c)}" fill="url(#pc)" stroke="none"/>`);
  for (const c of s.relleno || []) out.push(`<polygon points="${pl(c)}" fill="url(#pr)" stroke="none"/>`);
  // proyecto: cunetas y taludes en magenta; debajo de la plataforma, la subrasante (Datum) fina
  out.push(`<polyline points="${pl(sup)}" fill="none" stroke="${PLANO.talud}" ${fino(1.4)} stroke-linejoin="round"/>`);
  // escalones en el terreno, bajo el relleno (los de la propuesta)
  if (s.esc) out.push(`<polyline points="${pl(s.esc)}" fill="none" stroke="#5d4037" ${fino(1)} stroke-dasharray="4 2" stroke-linejoin="round"/>`);
  if (s.sup) out.push(`<polyline points="${pl(s.sr)}" fill="none" stroke="${PLANO.datum}" ${fino(.7)} stroke-linejoin="round"/>`);
  // paquete: subbase, base y tratamiento superficial en grises; con la cuneta de la sección típica (expediente), la
  // base y la subbase llegan hasta su cara exterior (como en la PST-02)
  const cun = s.cunetas || [], cL = cun.find((c) => c.sg < 0), cR = cun.find((c) => c.sg > 0);
  if (cun.length) {
    const a = cL ? X(cL.C[0]) : gx0, b = cR ? X(cR.C[0]) : gx1;
    out.push(`<clipPath id="paquete"><rect x="${a}" y="${gy1}" width="${(b - a).toFixed(1)}" height="${(gy0 - gy1).toFixed(1)}"/></clipPath><g clip-path="url(#paquete)">`);
  }
  for (const c of s.sb || []) out.push(`<polygon points="${pl(c)}" fill="${PLANO.subbase}" stroke="#7a7a7a" ${fino(.5)}/>`);
  for (const c of s.bg || []) out.push(`<polygon points="${pl(c)}" fill="${PLANO.base}" stroke="#666" ${fino(.5)}/>`);
  if (cun.length) out.push('</g>');
  for (const c of s.ts || []) out.push(`<polygon points="${pl(c)}" fill="${PLANO.ts}" stroke="#262626" ${fino(.7)}/>`);
  // cuneta revestida de la sección típica: el canal libre en blanco y el concreto
  for (const c of cun) {
    out.push(`<polygon points="${pl([c.A, c.B, c.C].flat())}" fill="#fff" stroke="none"/>`);
    out.push(`<polygon points="${pl(c.forro.flat())}" fill="#9e9e9e" stroke="#424242" ${fino(.7)} stroke-linejoin="round"/>`);
    out.push(`<polyline points="${pl([c.A, c.B, c.C].flat())}" fill="none" stroke="${PLANO.talud}" ${fino(1.2)}/>`);
  }
  // terrenos: el de la sección a trazos rojizos (como el plano); los de otras fuentes, raya-punto en su color
  for (const o of otras) out.push(`<polyline points="${pl(o.s.tn)}" fill="none" stroke="${colorFuente(o.fuente)}" ${fino(1.1)} stroke-dasharray="8 3 2 3"/>`);
  out.push(`<polyline points="${pl(s.tn)}" fill="none" stroke="${PLANO.terreno}" ${fino(1.3)} stroke-dasharray="7 3" stroke-linejoin="round"/>`);
  out.push('</g>');
  // eje de la vía: línea de trazos de lado a lado de la grilla
  out.push(`<line x1="${X(0)}" y1="${(gy1 - fs * .2).toFixed(1)}" x2="${X(0)}" y2="${gy0}" stroke="${PLANO.eje}" ${fino(.9)} stroke-dasharray="10 3 2 3"/>`);
  // título (Km) sobre la grilla y áreas arriba a la derecha
  out.push(txt(X(0), gy1 - fs * .75, xmlEsc(titulo || `Km ${fmtKm(s.p)}`), { tam: fs * 1.45, color: PLANO.titulo, peso: 700 }));
  out.push(txt(gx1 - fs * .7, gy1 + fs * 1.55, `AC = ${f2(s.ac || 0)} m²`, { color: PLANO.corte, ancla: 'end', halo: true }));
  out.push(txt(gx1 - fs * .7, gy1 + fs * 2.85, `AR = ${f2(s.ar || 0)} m²`, { color: PLANO.corte, ancla: 'end', halo: true }));
  // cotas en el eje: terreno (CT) y subrasante (CR), abajo a la derecha del eje, como en el plano
  const ct = s.ct ?? cotaEn(s.tn, 0), cr = s.cr ?? cotaEn(s.sr, 0);
  if (ct != null) out.push(txt(X(0) + fs * .45, gy0 - fs * 1.45, `CT: ${f2(ct)}`, { color: PLANO.cota, ancla: 'start', tam: fs * .85, halo: true }));
  if (cr != null) out.push(txt(X(0) + fs * .45, gy0 - fs * .45, `CR: ${f2(cr)}`, { color: PLANO.cota, ancla: 'start', tam: fs * .85, halo: true }));
  // escala y elementos de obra de esta progresiva, bajo la grilla
  out.push(txt(gx0, gy0 + fs * 2.75, 'ESC. H = ESC. V', { ancla: 'start', tam: fs * .85 }));
  lista.forEach((e, k) => {
    const ty = gy0 + fs * (4.0 + 1.25 * k), d = Math.round(e.d);
    const donde = e.tramo ? (e.lado ? `lado ${e.lado}` : 'en esta progresiva') : d === 0 ? 'aquí' : `a ${Math.abs(d)} m ${d > 0 ? 'adelante' : 'atrás'}`;
    const nombre = e.tipo === 'ZONA' ? e.desc : NOMBRE_ELEM[e.tipo] || e.desc || e.tipo;
    out.push(`<rect x="${gx0.toFixed(1)}" y="${(ty - fs * .7).toFixed(1)}" width="${(fs * .75).toFixed(1)}" height="${(fs * .75).toFixed(1)}" fill="${e.color}" stroke="#262626" ${fino(.5)}/>`);
    out.push(txt(gx0 + fs * 1.05, ty, `${xmlEsc(nombre)} ${xmlEsc(e.codigo)} · ${donde}`, { ancla: 'start', tam: fs * .85 }));
  });
  out.push('</svg>');
  return out.join('');
}
const fmtKm = (p) => { const r = Math.round(p * 100) / 100, km = Math.floor(r / 1000); return `${km}+${(r - km * 1000).toFixed(2).padStart(6, '0')}`; };
