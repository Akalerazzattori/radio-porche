// Puerta alternativa de Radio Porche (fuera de Cloudflare), para Render u otro servidor Node 18+.
// Los fines de semana con fútbol, las operadoras españolas bloquean IPs de Cloudflare (LaLiga)
// y la web no carga. Esto reenvía todo —páginas, API y directos (WebSocket)— al Worker de siempre.
// Sin dependencias. Nada se guarda aquí.
import http from 'node:http';
import net from 'node:net';
import https from 'node:https';
import tls from 'node:tls';

const T = new URL(process.env.TARGET || 'https://radio-porche.marcfont1991.workers.dev');
const PORT = Number(process.env.PORT || 10000);
// Clave compartida con el Worker (variable PROXY_KEY en los dos sitios): así el Worker se fía de la IP real que le mandamos.
const KEY = process.env.PROXY_KEY || '';
const realIp = (req) => String(req.headers['true-client-ip'] || req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '').trim();
const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection', 'te', 'trailer']);

// Páginas y API: se reenvían tal cual, sin descomprimir (llegan comprimidas al móvil = más rápido)
const agent = new (T.protocol === 'https:' ? https : http).Agent({ keepAlive: true, maxSockets: 64 });
const server = http.createServer((req, res) => {
  const self = `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers.host}`;
  const h = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && !k.startsWith('x-forwarded') && !k.startsWith('cf-') && !k.startsWith('rndr-')) h[k] = v;
  h.host = T.host;
  delete h['x-rp-proxy-key']; delete h['x-rp-client-ip'];
  if (KEY) { h['x-rp-proxy-key'] = KEY; h['x-rp-client-ip'] = realIp(req); }
  if (h.origin) h.origin = T.origin; // el Worker solo acepta escrituras de su propio origen
  if (h.referer) h.referer = String(h.referer).replace(self, T.origin);
  const up = (T.protocol === 'https:' ? https : http).request({ host: T.hostname, port: T.port || undefined, servername: T.hostname, method: req.method, path: req.url, headers: h, agent }, (r) => {
    const out = { ...r.headers };
    delete out.connection; delete out['transfer-encoding'];
    if (out.location) out.location = String(out.location).replace(T.origin, self);
    res.writeHead(r.statusCode || 502, out);
    r.pipe(res);
  });
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Radio Porche no responde ahora mismo. Prueba en un momento.');
  });
  req.pipe(up);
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
      if (lk === 'host' || lk === 'origin' || lk.startsWith('x-forwarded') || lk.startsWith('cf-') || lk.startsWith('x-rp-')) continue;
      raw += `${k}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    if (KEY) raw += `x-rp-proxy-key: ${KEY}\r\nx-rp-client-ip: ${realIp(req)}\r\n`;
    up.write(raw + '\r\n');
    if (head?.length) up.write(head);
    up.pipe(sock); sock.pipe(up);
  });
  const end = () => { sock.destroy(); up.destroy(); };
  up.on('error', end); sock.on('error', end); up.on('close', end); sock.on('close', end);
});

server.listen(PORT, () => console.log(`Puerta de Radio Porche en :${PORT} → ${T.origin}`));
