// Puerta alternativa de Radio Porche (fuera de Cloudflare), para Render u otro servidor Node 18+.
// Los fines de semana con fútbol, las operadoras españolas bloquean IPs de Cloudflare (LaLiga)
// y la web no carga. Esto reenvía todo —páginas, API y directos (WebSocket)— al Worker de siempre.
// Sin dependencias. Nada se guarda aquí.
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';

const T = new URL(process.env.TARGET || 'https://radio-porche.marcfont1991.workers.dev');
const PORT = Number(process.env.PORT || 10000);
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer']);

const server = http.createServer(async (req, res) => {
  try {
    const self = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
    const h = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !k.startsWith('x-forwarded') && !k.startsWith('cf-')) h[k] = v;
    if (h.origin) h.origin = T.origin; // el Worker solo acepta escrituras de su propio origen
    if (h.referer) h.referer = String(h.referer).replace(self, T.origin);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req);
    const r = await fetch(new URL(req.url, T), { method: req.method, headers: h, body, duplex: 'half', redirect: 'manual' });
    const out = {};
    r.headers.forEach((v, k) => { if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(k)) out[k] = v; });
    if (out.location) out.location = out.location.replace(T.origin, self);
    res.writeHead(r.status, out);
    if (r.body && req.method !== 'HEAD') Readable.fromWeb(r.body).pipe(res); else res.end();
  } catch (e) {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Radio Porche no responde ahora mismo. Prueba en un momento.');
  }
});

// Directo: túnel del WebSocket tal cual hasta el Worker
server.on('upgrade', (req, sock, head) => {
  const secure = T.protocol === 'https:';
  const port = Number(T.port || (secure ? 443 : 80));
  const up = secure ? tls.connect({ host: T.hostname, port, servername: T.hostname }) : net.connect({ host: T.hostname, port });
  up.on(secure ? 'secureConnect' : 'connect', () => {
    let raw = `${req.method} ${req.url} HTTP/1.1\r\nHost: ${T.host}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i], lk = k.toLowerCase();
      if (lk === 'host' || lk === 'origin' || lk.startsWith('x-forwarded') || lk.startsWith('cf-')) continue;
      raw += `${k}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    up.write(raw + '\r\n');
    if (head?.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
  });
  const end = () => { sock.destroy(); up.destroy(); };
  up.on('error', end); sock.on('error', end); up.on('close', end); sock.on('close', end);
});

server.listen(PORT, () => console.log(`Puerta de Radio Porche en :${PORT} → ${T.origin}`));
