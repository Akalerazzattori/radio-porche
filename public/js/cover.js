// Portadas con el estilo de la marca: foto (o escena por defecto) + fecha + título.
import { LIMITS, SCENE_COUNT } from './config.js';
import { fmtDate } from './util.js';

export const SCENES = Array.from({ length: SCENE_COUNT }, (_, i) => `/img/scenes/escena-${i + 1}.webp`);

function loadImg(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

function wrap(ctx, text, maxW) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Devuelve un Blob JPEG/WebP ≤ 500 KB. */
/** Portada: foto (o ilustración) + fecha arriba + programa y episodio (kicker) + título del episodio grande. */
export async function composeCover({ photo, scene = 1, title = '', date = Date.now(), label = '', kicker = '' }) {
  await Promise.all([document.fonts.load('120px Anton'), document.fonts.load('bold 40px "Space Mono"')]).catch(() => {});
  const S = 1080;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const x = c.getContext('2d');
  const src = photo ? URL.createObjectURL(photo) : SCENES[(scene - 1) % SCENES.length];
  try {
    const img = await loadImg(src);
    const r = Math.max(S / img.width, S / img.height);
    const w = img.width * r, h = img.height * r;
    x.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
  } catch {
    x.fillStyle = '#f47a1f'; x.fillRect(0, 0, S, S);
  } finally { if (photo) URL.revokeObjectURL(src); }
  // Diseño: foto limpia arriba, franja oscura abajo con «Programa · Ep. N» en etiqueta amarilla
  // y el título en dos líneas como mucho. La fecha, discreta arriba a la izquierda.
  const g = x.createLinearGradient(0, S * 0.32, 0, S);
  g.addColorStop(0, 'rgba(18,13,12,0)');
  g.addColorStop(0.5, 'rgba(18,13,12,0.78)');
  g.addColorStop(1, 'rgba(18,13,12,0.95)');
  x.fillStyle = g; x.fillRect(0, 0, S, S);
  const M = 64; // margen
  // fecha
  const chip = (label ? label + ' · ' : '') + fmtDate(date).toUpperCase();
  x.font = 'bold 30px "Space Mono", monospace';
  const cw = x.measureText(chip).width + 36;
  x.fillStyle = 'rgba(18,13,12,0.72)'; roundRect(x, M, M, cw, 52, 26); x.fill();
  x.fillStyle = '#fbeee0'; x.textBaseline = 'middle'; x.fillText(chip, M + 18, M + 27);
  // título: hasta 2 líneas, tamaño que quepa
  const t = (title || 'Radio Porche').toUpperCase();
  let size = 132, lines;
  do { x.font = `${size}px Anton, Impact, sans-serif`; lines = wrap(x, t, S - M * 2); size -= 4; } while ((lines.length > 3 || lines.some((l) => x.measureText(l).width > S - M * 2)) && size > 72);
  size += 4;
  if (lines.length > 3) { lines = lines.slice(0, 3); lines[2] = lines[2].replace(/\s*\S*$/, '') + '…'; }
  const lh = size * 1.02;
  x.textBaseline = 'alphabetic';
  let y = S - M - (lines.length - 1) * lh;
  // «Programa · Ep. N» en etiqueta amarilla, encima del título
  if (kicker) {
    let ks = 34; x.font = `bold ${ks}px "Space Mono", monospace`;
    const k = kicker.toUpperCase();
    while (x.measureText(k).width > S - M * 2 - 40 && ks > 22) { ks -= 2; x.font = `bold ${ks}px "Space Mono", monospace`; }
    const kw = x.measureText(k).width + 36, kh = ks + 26, ky = y - size - kh + 6;
    x.fillStyle = '#ffc72c'; roundRect(x, M, ky, kw, kh, 10); x.fill();
    x.fillStyle = '#120d0c'; x.textBaseline = 'middle'; x.fillText(k, M + 18, ky + kh / 2 + 2);
    x.textBaseline = 'alphabetic';
  }
  x.shadowColor = 'rgba(0,0,0,0.45)'; x.shadowBlur = 18; x.shadowOffsetY = 4;
  x.fillStyle = '#fbeee0';
  for (const l of lines) { x.font = `${size}px Anton, Impact, sans-serif`; x.fillText(l, M, y); y += lh; }
  x.shadowColor = 'transparent'; x.shadowBlur = 0; x.shadowOffsetY = 0;
  return compress(c);
}

async function compress(canvas) {
  for (const [type, q] of [['image/webp', 0.82], ['image/jpeg', 0.82], ['image/jpeg', 0.7], ['image/jpeg', 0.55]]) {
    const b = await new Promise((r) => canvas.toBlob(r, type, q));
    if (b && b.size <= LIMITS.COVER_MAX_BYTES && (b.type === type)) return b;
  }
  const small = document.createElement('canvas');
  small.width = small.height = 720;
  small.getContext('2d').drawImage(canvas, 0, 0, 720, 720);
  return new Promise((r) => small.toBlob(r, 'image/jpeg', 0.6));
}

/** La foto limpia (sin texto) que va debajo del título: la foto elegida o la ilustración. ≤ 500 KB. */
export async function cleanPhoto({ photo, scene = 1 }) {
  if (photo) return shrinkPhoto(photo, 1000);
  const b = await (await fetch(SCENES[(scene - 1) % SCENES.length])).blob();
  return b.size <= LIMITS.COVER_MAX_BYTES ? b : shrinkPhoto(b, 1000);
}

/** «Programa · Ep. N» (la etiqueta amarilla de la portada). */
export const kickerOf = (programName, episode) => (programName ? `${programName}${episode ? ` · Ep. ${episode}` : ''}` : '');

/** LA receta de portada de un episodio (publicar y editar usan esta): foto limpia + texto. Devuelve { blob (con texto), photo (limpia) }. */
export async function episodeCover({ photo = null, scene = 1, title = '', date = Date.now(), programName = '', episode = 0 }) {
  const clean = await cleanPhoto({ photo, scene });
  const blob = await composeCover({ photo: clean, title, date, kicker: kickerOf(programName, episode) });
  return { blob, photo: clean };
}

/** Foto de perfil: recorte cuadrado de 256 px, muy ligera (unos 15–40 KB). */
export async function avatarBlob(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const S = 256, side = Math.min(img.width, img.height);
    const c = document.createElement('canvas');
    c.width = c.height = S;
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, S, S);
    for (const [t, q] of [['image/webp', 0.8], ['image/jpeg', 0.8], ['image/jpeg', 0.6], ['image/jpeg', 0.45]]) {
      const b = await new Promise((r) => c.toBlob(r, t, q));
      if (b && b.type === t && b.size <= 75 * 1024) return b;
    }
    throw new Error('No se ha podido reducir la foto');
  } finally { URL.revokeObjectURL(url); }
}

/** Reduce una foto cualquiera (para la portada del porche). */
export async function shrinkPhoto(file, max = 900) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const r = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return compress(c);
  } finally { URL.revokeObjectURL(url); }
}

function roundRect(x, l, t, w, h, r) {
  x.beginPath(); x.moveTo(l + r, t); x.arcTo(l + w, t, l + w, t + h, r); x.arcTo(l + w, t + h, l, t + h, r);
  x.arcTo(l, t + h, l, t, r); x.arcTo(l, t, l + w, t, r); x.closePath();
}
