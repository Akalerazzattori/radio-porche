// Radio Porche · Worker principal
// Sirve la web estática (con cabeceras de seguridad), la API (Hub) y los WebSockets (Room).
import { turnServers } from './lib/turn.js';
import { Hub } from './hub.js';
import { Room } from './room.js';
import { Locker } from './locker.js';
import { APP } from '../public/js/config.js';

export { Hub, Room, Locker };

const TURNSTILE = 'https://challenges.cloudflare.com';

/** Identidad del token: deviceId, null si no vale, undefined si no se ha podido comprobar. */
async function whoami(env, req) {
  const h = req.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  try {
    const r = await env.HUB.get(env.HUB.idFromName('main')).fetch('https://hub/internal/whoami', { method: 'POST', body: JSON.stringify({ token }) });
    return (await r.json()).deviceId || null;
  } catch { return undefined; }
}

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "connect-src 'self' wss: " + TURNSTILE + ' https://accounts.google.com/gsi/',
    "media-src 'self' blob:",
    "img-src 'self' data: blob:",
    "script-src 'self' " + TURNSTILE + ' https://accounts.google.com/gsi/client',
    "style-src 'self' https://accounts.google.com/gsi/style",
    "font-src 'self'",
    "worker-src 'self' blob:",
    'frame-src ' + TURNSTILE + ' https://accounts.google.com/gsi/',
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "manifest-src 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=(), display-capture=(self)',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups', // el botón de Google abre una ventanita
};

function withHeaders(res, extra = {}) {
  if (res.status === 101) return res;
  const r = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) r.headers.set(k, v);
  if (NOINDEX) r.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  for (const [k, v] of Object.entries(extra)) r.headers.set(k, v);
  return r;
}

const hub = (env) => env.HUB.get(env.HUB.idFromName('main'));

/** IP real del visitante. Detrás de la puerta de Render, todos llegan con la IP de Render: ahí la puerta nos manda
 *  la IP real junto con una clave compartida (PROXY_KEY). Sin esa clave válida, nunca nos fiamos de esa cabecera. */
function clientIp(req, env) {
  const key = env.PROXY_KEY;
  const given = req.headers.get('x-rp-proxy-key') || '';
  if (key && given && given.length === key.length) {
    let d = 0; for (let i = 0; i < key.length; i++) d |= key.charCodeAt(i) ^ given.charCodeAt(i);
    const fwd = (req.headers.get('x-rp-client-ip') || '').trim();
    if (d === 0 && /^[0-9a-fA-F:.]{3,45}$/.test(fwd)) return fwd;
  }
  return req.headers.get('CF-Connecting-IP') || '0.0.0.0';
}

/** Mientras la app no se abra al público, ningún buscador la indexa. Para abrirla: variable NOINDEX = "0". */
let NOINDEX = true;

function escAttr(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Inyecta metadatos para buscadores y redes sociales en las páginas compartibles. */
async function seoPage(req, env, url, meta) {
  const res = await env.ASSETS.fetch(new Request(new URL('/', url), { headers: { accept: 'text/html' } }));
  const origin = url.origin;
  const title = meta.title ? `${meta.title} · ${APP.name}` : APP.name;
  const desc = (meta.description || APP.description).slice(0, 200);
  const image = meta.image ? origin + meta.image : origin + '/img/og.jpg';
  const canonical = origin + url.pathname;
  const set = (attr) => ({ element(el) { el.setAttribute('content', attr); } });
  return new HTMLRewriter()
    .on('title', { element(el) { el.setInnerContent(title); } })
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[property="og:image"]', set(image))
    .on('meta[property="og:url"]', set(canonical))
    .on('meta[property="og:type"]', set(meta.type || 'website'))
    .on('meta[name="twitter:title"]', set(title))
    .on('meta[name="twitter:description"]', set(desc))
    .on('meta[name="twitter:image"]', set(image))
    .on('link[rel="canonical"]', { element(el) { el.setAttribute('href', canonical); } })
    .on('meta[name="robots"]', { element(el) { if (meta.noindex || NOINDEX) el.setAttribute('content', 'noindex, nofollow'); } })
    .on('script#ld', {
      element(el) {
        if (meta.ld) el.setInnerContent(JSON.stringify(meta.ld).replace(/</g, '\\u003c'), { html: false });
      },
    })
    .transform(res);
}

export default {
  // Cada 10 min despierta la puerta de Render (en el plan gratis se duerme a los 15 min sin uso)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(fetch('https://radio-porche.onrender.com/robots.txt').catch(() => {}));
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    NOINDEX = env.NOINDEX !== '0';
    const ip = clientIp(req, env);

    // ---------- Feed RSS de un programa (dirección corta para Spotify, Apple Podcasts, iVoox…)
    const rss = /^\/rss\/([A-Za-z0-9_-]{4,40})(?:\.xml)?$/.exec(path);
    if (rss) return withHeaders(await hub(env).fetch(`https://hub/api/program/${rss[1]}/rss`, { method: req.method }));

    // ---------- WebSocket de sala
    const ws = /^\/api\/room\/([A-Za-z0-9_-]{4,40})\/ws$/.exec(path);
    if (ws) {
      if (req.headers.get('upgrade') !== 'websocket') return withHeaders(new Response('Se esperaba WebSocket', { status: 426 }));
      const origin = req.headers.get('origin');
      if (origin && new URL(origin).host !== url.host) return withHeaders(new Response('Origen no permitido', { status: 403 }));
      const a = await hub(env).fetch('https://hub/internal/auth', {
        method: 'POST',
        body: JSON.stringify({ porchId: ws[1], token: url.searchParams.get('t') || '', mod: url.searchParams.get('m') || '' }),
      });
      const auth = await a.json();
      auth.ip = ip;
      auth.invite = url.searchParams.get('i') || '';
      auth.tab = (url.searchParams.get('c') || '').replace(/[^A-Za-z0-9_-]/g, '');
      auth.kind = url.searchParams.get('d') === 'ordenador' ? 'ordenador' : 'móvil';
      const room = env.ROOM.get(env.ROOM.idFromName(ws[1]));
      const fwd = new Request(req.url, { headers: { upgrade: 'websocket', 'x-rp-auth': JSON.stringify(auth) } });
      return room.fetch(fwd);
    }

    // ---------- Versión desplegada (la app se recarga sola si cambia)
    if (path === '/api/version') {
      return withHeaders(new Response(JSON.stringify({ v: env.CF_VERSION_METADATA?.id || 'dev' }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }));
    }

    // ---------- Credenciales TURN (solo para quien ha entrado; vacío si el servidor TURN no está configurado)
    if (path === '/api/turn' && req.method === 'GET') {
      const dev = await whoami(env, req);
      const iceServers = dev ? await turnServers(env) : [];
      return withHeaders(new Response(JSON.stringify({ iceServers }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }));
    }

    // ---------- API
    if (path.startsWith('/api/')) {
      // CSRF: las escrituras deben venir de este mismo origen
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const origin = req.headers.get('origin');
        if (origin && new URL(origin).host !== url.host) return withHeaders(new Response('Origen no permitido', { status: 403 }));
      }
      const headers = new Headers(req.headers);
      headers.set('x-rp-ip', ip);
      headers.delete('cookie');
      headers.delete('x-rp-proxy-key'); headers.delete('x-rp-client-ip');

      // Grabación compartida en privado: la escucha quien tenga el enlace (sin entrar)
      const sh = /^\/api\/share\/([A-Za-z0-9_-]{8,40})\/([A-Za-z0-9_-]{8,40})(\/audio|\/cover)?$/.exec(path);
      if (sh && (req.method === 'GET' || req.method === 'HEAD')) {
        const lk = env.LOCKER.get(env.LOCKER.idFromName(sh[1]));
        const h = new Headers(); if (req.headers.get('range')) h.set('range', req.headers.get('range'));
        return withHeaders(await lk.fetch(`https://locker/internal/share/${sh[2]}${sh[3] || ''}`, { method: req.method, headers: h }));
      }

      // Tu espacio (grabaciones y sonidos en tu cuenta): un Durable Object por identidad
      if (path === '/api/cloud' || path.startsWith('/api/cloud/')) {
        const dev = await whoami(env, req);
        if (dev === undefined) return withHeaders(new Response(JSON.stringify({ error: 'Inténtalo de nuevo en un momento' }), { status: 503, headers: { 'content-type': 'application/json' } }));
        if (!dev) return withHeaders(new Response(JSON.stringify({ error: 'Entra con tu nombre para usar tu espacio' }), { status: 401, headers: { 'content-type': 'application/json' } }));
        if (path === '/api/cloud/wipe') return withHeaders(new Response('No', { status: 403 }));
        const lk = env.LOCKER.get(env.LOCKER.idFromName(dev));
        return withHeaders(await lk.fetch(new Request(new URL(path + url.search, 'https://locker'), { method: req.method, headers, body: req.body })));
      }

      // Borrar mi identidad: también se vacía su espacio
      const wipeDev = path === '/api/me/delete' && req.method === 'POST' ? await whoami(env, req) : null;

      const fwd = new Request(new URL(path + url.search, 'https://hub'), { method: req.method, headers, body: req.body });
      const res = await hub(env).fetch(fwd);
      if (wipeDev && res.ok) {
        try { await env.LOCKER.get(env.LOCKER.idFromName(wipeDev)).fetch('https://locker/api/cloud/wipe', { method: 'POST' }); } catch {}
      }
      return withHeaders(res);
    }

    // ---------- SEO: sitemap
    if (path === '/sitemap.xml') {
      if (NOINDEX) return withHeaders(new Response('Sin indexar por ahora', { status: 404 }));
      const d = await (await hub(env).fetch('https://hub/internal/sitemap')).json();
      const o = url.origin;
      const urls = [
        `<url><loc>${o}/</loc><changefreq>hourly</changefreq><priority>1.0</priority></url>`,
        `<url><loc>${o}/podcasts</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`,
        ...['aviso-legal', 'privacidad', 'condiciones', 'normas'].map((s) => `<url><loc>${o}/legal/${s}</loc><priority>0.2</priority></url>`),
        ...(d.programs || []).map((p) => `<url><loc>${o}/programa/${escAttr(p.id)}</loc><changefreq>weekly</changefreq><priority>0.7</priority></url>`),
        ...d.porches.map((p) => `<url><loc>${o}/porche/${escAttr(p.slug)}</loc><changefreq>daily</changefreq><priority>0.7</priority></url>`),
        ...d.podcasts.map((p) => `<url><loc>${o}/p/${escAttr(p.id)}</loc><lastmod>${new Date(p.created).toISOString().slice(0, 10)}</lastmod><priority>0.6</priority></url>`),
      ];
      return withHeaders(new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, {
        headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' },
      }));
    }
    if (path === '/robots.txt') {
      if (NOINDEX) return withHeaders(new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } }));
      return withHeaders(new Response(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /admin\n\nSitemap: ${url.origin}/sitemap.xml\n`, {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }));
    }

    // ---------- SEO: páginas compartibles
    let m;
    if ((m = /^\/p\/([A-Za-z0-9_-]{4,40})$/.exec(path))) {
      const d = await (await hub(env).fetch(`https://hub/internal/meta?p=${m[1]}`)).json();
      const p = d.podcast;
      if (p) {
        return withHeaders(await seoPage(req, env, url, {
          title: p.title, type: 'music.song',
          description: `${p.porchName} · ${Math.round(p.duration / 60)} min. ${p.description || 'Escúchalo en Radio Porche.'}`,
          image: p.hasCover ? `/api/podcasts/${p.id}/cover` : `/img/scenes/escena-${p.scene || 1}.jpg`,
          ld: {
            '@context': 'https://schema.org', '@type': 'PodcastEpisode', name: p.title, description: p.description || p.title,
            datePublished: new Date(p.created).toISOString(), timeRequired: `PT${Math.round(p.duration / 60)}M`,
            associatedMedia: { '@type': 'MediaObject', contentUrl: `${url.origin}/api/podcasts/${p.id}/audio` },
            partOfSeries: { '@type': 'PodcastSeries', name: p.porchName, url: `${url.origin}/porche/${p.porchSlug}` },
          },
        }));
      }
    }
    // Grabación compartida en privado: la vista previa enseña su portada, su título y el porche (sin indexar)
    if ((m = /^\/escucha\/([A-Za-z0-9_-]{8,40})\/([A-Za-z0-9_-]{8,40})$/.exec(path))) {
      try {
        const lk = env.LOCKER.get(env.LOCKER.idFromName(m[1]));
        const r = await lk.fetch(`https://locker/internal/share/${m[2]}`);
        if (r.ok) {
          const s = await r.json();
          const min = Math.max(1, Math.round((s.duration || 0) / 60));
          return withHeaders(await seoPage(req, env, url, {
            title: s.title, type: 'music.song', noindex: true,
            description: `${s.porchName ? s.porchName + ' te ha' : 'Te han'} compartido esta grabación · ${min} min. Escúchala en Radio Porche, la radio de tu barrio.`,
            image: s.hasCover ? `/api/share/${m[1]}/${m[2]}/cover` : `/img/scenes/escena-${s.scene || 1}.jpg`,
          }));
        }
      } catch {}
    }
    if ((m = /^\/programa\/([A-Za-z0-9_-]{4,40})$/.exec(path))) {
      const d = await (await hub(env).fetch(`https://hub/internal/meta?program=${m[1]}`)).json();
      const p = d.program;
      if (p) {
        return withHeaders(await seoPage(req, env, url, {
          title: `${p.name} · ${p.porchName}`, description: p.description || `Podcast de ${p.porchName} en Radio Porche. ${p.episodes} episodios.`,
          image: p.hasCover ? `/api/program/${p.id}/cover` : `/img/scenes/escena-${p.scene || 1}.jpg`,
          ld: { '@context': 'https://schema.org', '@type': 'PodcastSeries', name: p.name, description: p.description || p.name, url: `${url.origin}/programa/${p.id}` },
        }));
      }
    }
    if ((m = /^\/porche\/([A-Za-z0-9_-]{2,60})$/.exec(path))) {
      const d = await (await hub(env).fetch(`https://hub/internal/meta?porch=${m[1]}`)).json();
      const p = d.porch;
      if (p) {
        return withHeaders(await seoPage(req, env, url, {
          title: `${p.freq.toFixed(1)} · ${p.name}`,
          description: p.live ? `En directo ahora: ${p.liveTitle || p.name}. Entra a escuchar y comenta.` : (p.description || `Radio de barrio de ${p.ownerName}. ${p.nextShow ? 'Vuelve ' + p.nextShow + '.' : ''}`),
          image: p.hasCover ? `/api/porch/${p.id}/cover` : `/img/scenes/escena-${p.scene || 1}.jpg`,
          ld: { '@context': 'https://schema.org', '@type': 'RadioStation', name: p.name, url: `${url.origin}/porche/${p.slug}` },
        }));
      }
    }

    // ---------- /reparar: un enlace que deja el aparato limpio si la app se queda atascada al abrir.
    // El navegador borra la app guardada, el service worker y los datos de esta web en ese aparato
    // (la sesión se recupera entrando con Google o con el código de otro aparato).
    if (path === '/reparar') {
      const head = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Radio Porche · Reparar</title><link rel="stylesheet" href="/css/app.css"></head><body><main class="screen">';
      // Entrar por enlace solo pide confirmación: así ninguna otra web puede cerrarte la sesión sin que toques el botón
      if (req.method !== 'POST') {
        return withHeaders(new Response(head + '<h1 class="h1">Reparar Radio Porche</h1><p>Se borrarán los datos guardados de la app en este aparato (sesión incluida). Podrás recuperar tu porche entrando con Google.</p><form method="post" action="/reparar"><button class="btn yellow big" type="submit">Reparar ahora</button></form><p><a class="muted" href="/">Cancelar</a></p></main></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }));
      }
      const site = req.headers.get('sec-fetch-site');
      if (site && site !== 'same-origin') return withHeaders(new Response('No permitido', { status: 403 }));
      const page = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Radio Porche · Reparar</title><link rel="stylesheet" href="/css/app.css"></head><body><main class="screen"><h1 class="h1">Listo</h1><p>Hemos limpiado Radio Porche en este aparato.</p><p class="muted">Ábrela otra vez y entra con Google desde Perfil para recuperar tu porche.</p><p><a class="btn yellow big" href="/">Abrir Radio Porche</a></p></main></body></html>`;
      return withHeaders(new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'Clear-Site-Data': '"cache", "storage", "executionContexts"' } }));
    }

    // ---------- estáticos (con caché para recursos con huella)
    const res = await env.ASSETS.fetch(req);
    const extra = {};
    if (/^\/(fonts|img|library)\//.test(path)) extra['Cache-Control'] = 'public, max-age=2592000';
    if (path === '/sw.js') extra['Cache-Control'] = 'no-cache';
    return withHeaders(res, extra);
  },
};
