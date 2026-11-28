// Puerta alternativa de Radio Porche (fuera de Cloudflare).
// Los fines de semana con fútbol, las operadoras españolas bloquean IPs de Cloudflare (LaLiga)
// y la web no carga. Este pequeño programa vive en otro proveedor (Deno Deploy) y reenvía
// todo —páginas, API y directos (WebSocket)— al Worker de siempre. Nada se guarda aquí.
const TARGET = Deno.env.get('TARGET') ?? 'https://radio-porche.marcfont1991.workers.dev';
const T = new URL(TARGET);

Deno.serve({ port: Number(Deno.env.get('PORT') || 8000) }, async (req) => {
  const u = new URL(req.url);
  const dest = new URL(u.pathname + u.search, T);

  // Directo: enlazamos el WebSocket del móvil con el del Worker
  if ((req.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
    const { socket, response } = Deno.upgradeWebSocket(req);
    const up = new WebSocket(dest.toString().replace(/^http/, 'ws'));
    const queue: (string | ArrayBuffer | Blob)[] = [];
    up.binaryType = 'arraybuffer';
    socket.onmessage = (e) => (up.readyState === WebSocket.OPEN ? up.send(e.data) : queue.push(e.data));
    up.onopen = () => { for (const m of queue.splice(0)) up.send(m); };
    up.onmessage = (e) => { if (socket.readyState === WebSocket.OPEN) socket.send(e.data); };
    const closeBoth = (code?: number, reason?: string) => {
      try { if (socket.readyState <= 1) socket.close(code && code >= 3000 ? code : 1000, reason); } catch {}
      try { if (up.readyState <= 1) up.close(1000); } catch {}
    };
    up.onclose = (e) => closeBoth(e.code, e.reason);
    up.onerror = () => closeBoth();
    socket.onclose = () => closeBoth();
    return response;
  }

  // Páginas y API
  const h = new Headers(req.headers);
  h.delete('host');
  if (h.has('origin')) h.set('origin', T.origin); // el Worker solo acepta escrituras de su propio origen
  if (h.has('referer')) h.set('referer', h.get('referer')!.replace(u.origin, T.origin));
  const res = await fetch(dest, {
    method: req.method,
    headers: h,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body,
    redirect: 'manual',
  });
  const out = new Headers(res.headers);
  out.delete('content-encoding'); out.delete('content-length'); // fetch ya lo ha descomprimido
  const loc = out.get('location');
  if (loc) out.set('location', loc.replace(T.origin, u.origin));
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
});
