// Servidor TURN (Cloudflare Realtime): credenciales de corta duración para que las voces lleguen
// aunque la conexión directa entre dos aparatos no sea posible (datos móviles, wifis cerrados).
// Se activa solo si existen los secretos TURN_KEY_ID y TURN_KEY_API_TOKEN; sin ellos todo sigue como antes (solo STUN).

/** Acepta las dos formas de respuesta de Cloudflare ({iceServers:{…}} o {iceServers:[…]}) y deja solo lo que hace falta (TURN con credenciales). */
export function normalizeTurn(json) {
  const raw = json?.iceServers;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .filter((s) => s && s.username && s.credential && s.urls)
    .map((s) => ({ urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => /^turns?:/i.test(u)), username: String(s.username), credential: String(s.credential) }))
    .filter((s) => s.urls.length);
}

let cache = { at: 0, servers: [] };
const TTL = 24 * 3600, REFRESH_MS = 6 * 3600 * 1000;

export async function turnServers(env, now = Date.now(), doFetch = fetch) {
  const id = env.TURN_KEY_ID, token = env.TURN_KEY_API_TOKEN;
  if (!id || !token) return [];
  if (cache.servers.length && now - cache.at < REFRESH_MS) return cache.servers;
  try {
    const r = await doFetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: TTL }),
    });
    if (!r.ok) throw new Error(String(r.status));
    const servers = normalizeTurn(await r.json());
    if (servers.length) cache = { at: now, servers };
    return servers.length ? servers : cache.servers;
  } catch {
    return cache.servers; // si falla, lo último que funcionó (o nada: la app sigue con STUN)
  }
}
export const _resetTurnCache = () => { cache = { at: 0, servers: [] }; };
