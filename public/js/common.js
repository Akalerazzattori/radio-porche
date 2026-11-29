// Piezas compartidas: entrar con nombre, aceptar condiciones, reportar, bloquear, compartir.
import { api, session, getConfig, turnstileWidget } from './api.js';
import { renderGoogleButton } from './google.js';
import { LEGAL, LIMITS, NAME_PATTERN, REPORT_REASONS, VECINO_COUNT } from './config.js';
import { html, sheet, toast, icon, esc, fmtDate } from './util.js';

/** Avatar: su foto si la tiene, si no la inicial en un círculo de color. */
/** Vecino ilustrado de una persona: el que eligió, o uno fijo según su identidad. */
export function vecinoOf(p) {
  const av = Number(p?.av) || 0;
  if (av < 0) return Math.min(VECINO_COUNT, -av);
  let h = 0;
  for (const ch of String(p?.dev || p?.name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (h % VECINO_COUNT) + 1;
}
export function avatar(p, cls = '') {
  if (p && p.av > 0 && p.dev) return html`<img class="av ${cls}" src="/api/avatar/${p.dev}?v=${p.av}" alt="">`;
  return html`<img class="av ${cls}" src="/img/vecinos/vecino-${vecinoOf(p)}.webp" alt="">`;
}

export function porchCover(p) {
  if (!p) return '/img/scenes/escena-1.webp';
  // En directo se ve la portada del programa que se está emitiendo
  if (p.live && p.liveProgram) return p.liveProgram.hasCover ? `/api/program/${p.liveProgram.id}/cover` : `/img/scenes/escena-${p.liveProgram.scene || 1}.webp`;
  return p.hasCover ? `/api/porch/${p.id}/cover` : `/img/scenes/escena-${p.scene || 1}.webp`;
}
/** Foto limpia del episodio (sin texto): para miniaturas, donde el título va al lado en letra legible. */
export function podcastPhoto(p) {
  return p.hasPhoto ? `/api/podcasts/${p.id}/photo${p.coverV ? `?v=${p.coverV}` : ''}` : podcastCover(p);
}
/** Portada con el título integrado, dibujada en HTML (foto limpia + texto): se ve legible a cualquier tamaño y siempre al día. */
export function epArt(p) {
  const n = (p.title || '').length;
  const sz = n <= 12 ? 'xl' : n <= 28 ? 'l' : 'm';
  const k = epKicker(p);
  return html`<div class="epart"><img src="${podcastPhoto(p)}" alt="Portada de ${p.title}" loading="lazy"><div class="epart-date">${fmtDate(p.created)}</div><div class="epart-txt">${k ? html`<span class="epart-k">${k}</span>` : ''}<div class="epart-t ${sz}">${p.title}</div></div></div>`;
}
/** «Programa · Ep. N» (o el porche si no tiene programa). */
export function epKicker(p) {
  return p.programName ? `${p.programName}${p.episode ? ` · Ep. ${p.episode}` : ''}` : (p.porchName || '');
}
export function podcastCover(p) {
  return p.hasCover ? `/api/podcasts/${p.id}/cover${p.coverV ? `?v=${p.coverV}` : ''}` : `/img/scenes/escena-${p.scene || 1}.webp`;
}

// ---------- Bloqueos (en el dispositivo) ----------
export function blockedList() { try { return JSON.parse(localStorage.getItem('rp_blocked') || '[]'); } catch { return []; } }
export function isBlocked(dev) { return !!dev && blockedList().includes(dev); }
export function blockPerson(dev) {
  const l = blockedList();
  if (!l.includes(dev)) l.push(dev);
  localStorage.setItem('rp_blocked', JSON.stringify(l.slice(-500)));
}
export function unblockAll() { localStorage.removeItem('rp_blocked'); }

// ---------- Condiciones con versión ----------
export function termsAccepted() { return localStorage.getItem('rp_terms') === LEGAL.TERMS_VERSION; }
function setTerms() { localStorage.setItem('rp_terms', LEGAL.TERMS_VERSION); }

const legalLinks = html`<a href="/legal/condiciones" data-close="">Condiciones</a>, <a href="/legal/normas" data-close="">Normas</a> y <a href="/legal/privacidad" data-close="">Privacidad</a>`;

/** Primera visita sin cuenta: hay que crearla, entrar con Google o vincular un porche que ya tienes. */
export async function welcomeOnce() {
  if (!session.token && !location.pathname.startsWith('/admin')) { // el panel de admin va con su clave, sin cuenta
    while (!session.token) {
      const r = await requireIdentity('', { mandatory: true });
      if (r === 'recover' && !session.token) await recoverSheet();
      // Si ha abierto las Condiciones o la Privacidad, le dejamos leerlas y volvemos al salir
      await new Promise((ok) => setTimeout(ok, 250)); // deja que la navegación ocurra
      while (!session.token && location.pathname.startsWith('/legal')) await new Promise((ok) => setTimeout(ok, 400));
    }
    localStorage.setItem('rp_welcome', '1');
    return;
  }
  if (localStorage.getItem('rp_welcome')) return;
  const s = sheet(html`
    <img class="welcome-logo" src="/img/logo-v3.webp" alt="Radio Porche" width="300" height="104">
    <p class="center b">Radios de barrio en directo. Sintoniza, comenta y pide micro.</p>
    <div class="banner yellow">${icon('shield')} Solo para mayores de 18 años</div>
    <p class="muted small">Sin cookies de seguimiento ni analítica: solo guardamos en tu aparato lo necesario para que funcione. Más en ${legalLinks}.</p>
    <button class="btn yellow big" data-close="ok">Tengo 18 o más · Entrar</button>`, { dismissable: false });
  s.done.then(() => localStorage.setItem('rp_welcome', '1'));
}

/** Si cambió la versión de las condiciones, se vuelven a pedir. */
export async function checkTermsVersion() {
  if (!session.token || termsAccepted()) return;
  const s = sheet(html`
    <h2 class="h2">Hemos actualizado las condiciones</h2>
    <p class="muted">Para seguir usando Radio Porche, revisa y acepta las ${legalLinks} (versión ${LEGAL.TERMS_VERSION}).</p>
    <button class="btn yellow big" data-close="ok">Acepto</button>`, { dismissable: false });
  await s.done;
  setTerms();
  api('/api/me/terms', { method: 'POST', body: { terms: LEGAL.TERMS_VERSION } }).catch(() => {});
}

/** Devuelve true si hay identidad (pide el nombre si no). */
export async function requireIdentity(reason = '', { mandatory = false } = {}) {
  if (session.token) return true;
  const cfg = await getConfig();
  if (cfg.pausePorches) toast('Ahora mismo no se pueden abrir porches nuevos, pero puedes entrar para escuchar y comentar.');
  let getToken = () => '';
  const s = sheet(html`
    ${mandatory ? html`<img class="welcome-logo" src="/img/logo-v3.webp" alt="Radio Porche" width="300" height="104"><p class="center b">Radios de barrio en directo. Crea tu cuenta para escuchar, comentar y emitir.</p><p class="center small"><b>¿Ya tienes cuenta?</b> Entra con Google o con «Ya tengo porche en otro aparato». No crees otra: tendrías dos.</p>` : html`<h2 class="h2">Entra en Radio Porche</h2>`}
    ${reason ? html`<p class="muted small">${reason}</p>` : ''}
    <div class="g-wrap hidden" data-el="gwrap"><div class="gbtn" data-el="gbtn"></div><p class="muted tiny center">Con Google entras igual en todos tus aparatos, sin códigos.</p><div class="or-sep"><span>o solo con tu nombre</span></div></div>
    <label class="field">Tu nombre
      <input class="input" name="name" autocomplete="nickname" minlength="${LIMITS.NAME_MIN}" maxlength="${LIMITS.NAME_MAX}" pattern="${NAME_PATTERN}" placeholder="Lucía, Paco del bar…" required>
    </label>
    <label class="check"><input type="checkbox" name="adult"> <span>Tengo 18 años o más.</span></label>
    <label class="check"><input type="checkbox" name="terms"> <span>Acepto las ${legalLinks}.</span></label>
    <div class="ts"></div>
    <button class="btn yellow big" data-act="go">Entrar</button>
    <button class="btn ghost" data-act="recover">Ya tengo porche en otro aparato</button>`, {
    dismissable: !mandatory,
    async onMount(api2) {
      const el = api2.el;
      // Entrar con Google (si está activado)
      renderGoogleButton(el.querySelector('[data-el=gbtn]'), async (credential) => {
        try {
          const r = await api('/api/google/login', { method: 'POST', body: { credential } });
          if (r.token) { finishLogin(r); api2.close('ok'); return; }
          if (r.needSignup) {
            const ok = await googleSignupSheet(credential, r.suggestedName);
            if (ok) api2.close('ok');
          }
        } catch (e) { toast(e.message, 'bad'); }
      }).then((on) => { if (on) el.querySelector('[data-el=gwrap]').classList.remove('hidden'); });
      getToken = await turnstileWidget(el.querySelector('.ts'));
      setTimeout(() => el.querySelector('input[name=name]').focus(), 80);
      el.querySelector('[data-act=recover]').onclick = () => { api2.close('recover'); if (!mandatory) recoverSheet(); };
      el.querySelector('[data-act=go]').onclick = async () => {
        const name = el.querySelector('input[name=name]').value.trim();
        if (name.length < LIMITS.NAME_MIN || !new RegExp(NAME_PATTERN).test(name)) return toast('Escribe un nombre válido (2–30 letras o números)', 'bad');
        if (!el.querySelector('input[name=adult]').checked) return toast('Radio Porche es solo para mayores de 18', 'bad');
        if (!el.querySelector('input[name=terms]').checked) return toast('Acepta las condiciones para continuar', 'bad');
        const btn = el.querySelector('[data-act=go]');
        btn.disabled = true;
        try {
          const r = await api('/api/identity', { method: 'POST', body: { name, adult: true, terms: LEGAL.TERMS_VERSION, turnstile: getToken() } });
          session.set({ token: r.token, deviceId: r.deviceId, name: r.name, porchId: r.porch?.id || null });
          setTerms();
          toast(`¡Bienvenido, ${r.name}!`, 'good');
          api2.close('ok');
          window.dispatchEvent(new CustomEvent('rp:identity'));
        } catch (e) { toast(e.message, 'bad'); btn.disabled = false; try { window.turnstile?.reset(); } catch {} }
      };
    },
  });
  const v = await s.done;
  return mandatory && v === 'recover' ? 'recover' : v === 'ok';
}

/** Después de entrar (con nombre, Google, código…): guarda la sesión y avisa. */
export function finishLogin(r) {
  session.set({ token: r.token, deviceId: r.deviceId, name: r.name, porchId: r.porch?.id || null, avatar: r.avatar || 0 });
  setTerms();
  toast(`¡Hola, ${r.name}!`, 'good');
  window.dispatchEvent(new CustomEvent('rp:identity'));
}

/** Primera vez con Google: nombre de barrio, 18+ y condiciones. */
function googleSignupSheet(credential, suggested = '') {
  const s = sheet(html`
    <h2 class="h2">¡Bienvenido al barrio!</h2>
    <p class="muted small">Es la primera vez que entras con esta cuenta de Google. ¿Cómo quieres que te llamen en Radio Porche? (No guardamos tu correo.)</p>
    <label class="field">Tu nombre<input class="input" name="name" maxlength="${LIMITS.NAME_MAX}" value="${suggested}" placeholder="Lucía, Paco del bar…"></label>
    <label class="check"><input type="checkbox" name="adult"> <span>Tengo 18 años o más.</span></label>
    <label class="check"><input type="checkbox" name="terms"> <span>Acepto las ${legalLinks}.</span></label>
    <button class="btn yellow big" data-act="go">Entrar</button>`, {
    onMount(a) {
      a.el.querySelector('[data-act=go]').onclick = async () => {
        const name = a.el.querySelector('[name=name]').value.trim();
        if (name.length < LIMITS.NAME_MIN || !new RegExp(NAME_PATTERN).test(name)) return toast('Escribe un nombre válido (2–30 letras o números)', 'bad');
        if (!a.el.querySelector('[name=adult]').checked) return toast('Radio Porche es solo para mayores de 18', 'bad');
        if (!a.el.querySelector('[name=terms]').checked) return toast('Acepta las condiciones para continuar', 'bad');
        try {
          const r = await api('/api/google/login', { method: 'POST', body: { credential, create: true, name, adult: true, terms: LEGAL.TERMS_VERSION } });
          finishLogin(r); a.close('ok');
        } catch (e) { toast(e.message, 'bad'); }
      };
    },
  });
  return s.done.then((v) => v === 'ok');
}

/** Cabecera común de las pantallas principales: logo + título alineados en la misma línea. */
export function brandHead(title, sub = null, cls = '') {
  return html`<div class="brand-head ${cls}"><div class="brand-row"><img class="brand-wm" src="/img/logo-sm.webp" alt="Radio Porche" width="116" height="40"><h1 class="h1">${title}</h1></div>${sub ? html`<div class="sub">${sub}</div>` : ''}</div>`;
}

export function recoveryLink() {
  return `${location.origin}/#recuperar=${encodeURIComponent(session.token)}`;
}

export function recoverSheet() {
  const s = sheet(html`
    <h2 class="h2">Usar mi porche en este aparato</h2>
    <div class="g-wrap hidden" data-el="gwrap"><p class="muted small">¿Uniste tu porche a Google? Entra directamente:</p><div class="gbtn" data-el="gbtn"></div><div class="or-sep"><span>o con un código</span></div></div>
    <p class="muted small">En el aparato donde ya tienes tu porche, ve a <b>Perfil → Vincular otro aparato</b>. Te saldrá un código de 6 cifras: escríbelo aquí.</p>
    <input class="input link-code" inputmode="numeric" autocomplete="one-time-code" placeholder="000000" data-el="code">
    <button class="btn yellow big" data-a="code">Vincular</button>
    <details class="small muted"><summary>Tengo un enlace de recuperación</summary>
      <button class="btn yellow mt-s" data-a="paste">Pegar el enlace copiado</button>
      <input class="input mt-s" placeholder="…o pégalo aquí: https://…/#recuperar=…" data-el="link">
      <button class="btn ghost mt-s" data-a="link">Usar enlace</button>
    </details>`, {
    onMount(a) {
      renderGoogleButton(a.el.querySelector('[data-el=gbtn]'), async (credential) => {
        try {
          const r = await api('/api/google/login', { method: 'POST', body: { credential } });
          if (r.token) { finishLogin(r); a.close('ok'); return; }
          toast('Esa cuenta de Google aún no está unida a ningún porche. En tu otro aparato ve a Perfil → «Entra con Google en todos tus aparatos», o usa un código.', 'bad');
        } catch (e) { toast(e.message, 'bad'); }
      }).then((on) => { if (on) a.el.querySelector('[data-el=gwrap]').classList.remove('hidden'); });
      const code = a.el.querySelector('[data-el=code]');
      setTimeout(() => code.focus(), 80);
      const tryLink = async (v) => {
        const t = recoveryTokenFrom(v);
        if (!t) return false;
        if (await useRecoveryToken(t)) a.close('ok');
        return true;
      };
      const go = async () => {
        if (await tryLink(code.value)) return;
        const c = code.value.replace(/\D/g, '');
        if (c.length !== 6) return toast('El código tiene 6 cifras', 'bad');
        try {
          const r = await api('/api/link/claim', { method: 'POST', body: { code: c } });
          session.set({ token: r.token, deviceId: r.deviceId, name: r.name, porchId: r.porchId });
          try { const me = await api('/api/me'); session.update({ avatar: me.avatar || 0 }); } catch {}
          setTerms();
          toast(`Vinculado. Hola, ${r.name}`, 'good');
          window.dispatchEvent(new CustomEvent('rp:identity'));
          a.close('ok');
        } catch (e) { toast(e.message, 'bad'); }
      };
      code.addEventListener('input', () => {
        const v = code.value.trim();
        if (recoveryTokenFrom(v)) return go();
        if (/^\d{6}$/.test(v.replace(/\s/g, ''))) go();
      });
      a.el.querySelector('[data-a=code]').onclick = go;
      a.el.querySelector('[data-a=paste]').onclick = async () => {
        let v = '';
        try { v = await navigator.clipboard.readText(); } catch { return toast('No me deja leer lo copiado: pégalo en la casilla de abajo.', 'bad'); }
        if (!(await tryLink(v))) toast('Lo que tienes copiado no es un enlace de recuperación.', 'bad');
      };
      a.el.querySelector('[data-a=link]').onclick = async () => {
        const v = a.el.querySelector('[data-el=link]').value;
        if (!(await tryLink(v))) toast('Ese enlace no parece de recuperación', 'bad');
      };
    },
  });
  return s.done;
}

/** Muestra un código de 6 cifras para entrar con esta misma identidad en otro aparato. */
export async function linkDeviceSheet() {
  let r;
  try { r = await api('/api/link/create', { method: 'POST', body: {} }); } catch (e) { toast(e.message, 'bad'); return; }
  let s;
  s = sheet(html`
    <h2 class="h2">Vincular otro aparato</h2>
    <p class="muted small">En el ordenador (o el otro móvil) abre <b>${location.host}</b>, ve a <b>Perfil → Ya tengo porche en otro aparato</b> y escribe:</p>
    <div class="link-code">${r.code}</div>
    <p class="muted tiny center" data-el="left"></p>
    <p class="muted tiny">Ese aparato será tú: tendrás el mismo porche y el mismo Estudio en los dos. El código sirve una sola vez y caduca en 10 minutos. No se lo des a nadie.</p>
    <div class="row gap"><button class="btn ghost grow" data-a="new">Código nuevo</button><button class="btn yellow grow" data-close="">Hecho</button></div>`);
  const left = s.el.querySelector('[data-el=left]');
  s.el.querySelector('[data-a=new]').onclick = async () => {
    try { r = await api('/api/link/create', { method: 'POST', body: {} }); s.el.querySelector('.link-code').textContent = r.code; toast('Código nuevo. El anterior ya no vale.'); } catch (e) { toast(e.message, 'bad'); }
  };
  const iv = setInterval(() => {
    const ms = r.exp - Date.now();
    if (ms <= 0) { left.textContent = 'Caducado. Pide otro.'; clearInterval(iv); return; }
    left.textContent = `Caduca en ${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
  }, 500);
  await s.done;
  clearInterval(iv);
}

/** Saca el token de un enlace de recuperación (o del token suelto). */
export function recoveryTokenFrom(v) {
  v = String(v || '').trim();
  try { v = decodeURIComponent(v); } catch {}
  const m = /([A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,})/.exec(v);
  return m ? m[1] : null;
}

export async function useRecoveryToken(token) {
  const prev = session.get();
  session.set({ token });
  try {
    const me = await api('/api/me');
    session.set({ token, deviceId: me.deviceId, name: me.name, porchId: me.porch?.id || null, avatar: me.avatar || 0 });
    setTerms();
    toast(`Hola de nuevo, ${me.name}`, 'good');
    window.dispatchEvent(new CustomEvent('rp:identity'));
    return true;
  } catch {
    if (prev) session.set(prev); else session.clear();
    toast('Ese enlace no es válido o la identidad se borró', 'bad');
    return false;
  }
}

// ---------- Reportar ----------
export async function reportSheet({ kind, obj, snapshot = '', target = '', what = 'esto' }) {
  if (!(await requireIdentity('Para reportar necesitas entrar con tu nombre.'))) return;
  const s = sheet(html`
    <h2 class="h2">Reportar ${what}</h2>
    <p class="muted small">Elige el motivo. Varios reportes lo ocultan automáticamente hasta que se revise.</p>
    ${REPORT_REASONS.map((r) => html`<button class="opt" data-r="${r.id}">${icon('flag')} ${r.name}</button>`)}
    <button class="btn ghost" data-close="">Cancelar</button>`, {
    onMount(a) {
      a.el.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-r]');
        if (!b) return;
        try {
          await api('/api/report', { method: 'POST', body: { kind, obj: String(obj), reason: b.dataset.r, snapshot: String(snapshot).slice(0, 400), target } });
          toast('Gracias. Lo revisaremos.', 'good');
        } catch (err) { toast(err.message, 'bad'); }
        a.close('ok');
      });
    },
  });
  return s.done;
}

/** Menú de una persona (chat): bloquear / reportar (y moderar si procede). */
export function personMenu({ name, dev, cid, msg, canMod, isHost, onMod }) {
  const s = sheet(html`
    <h2 class="h2">${name}</h2>
    ${msg ? html`<p class="muted small">"${msg.text}"</p>` : ''}
    ${canMod ? html`
      <button class="opt" data-a="mute">${icon('micoff')} Silenciar micro</button>
      <button class="opt" data-a="kick">${icon('close')} Expulsar de la sala</button>
      ${isHost ? html`<button class="opt danger" data-a="ban">${icon('block')} Expulsar y bloquear en mi porche</button>` : ''}
      ${msg && canMod ? html`<button class="opt" data-a="pin">${icon('flag')} Fijar este mensaje</button>` : ''}` : ''}
    ${dev && dev !== session.deviceId ? html`
      <button class="opt" data-a="block">${icon('block')} Bloquear (dejar de verle y oírle)</button>
      <button class="opt danger" data-a="report">${icon('flag')} Reportar</button>` : ''}
    <button class="btn ghost" data-close="">Cerrar</button>`, {
    onMount(a) {
      a.el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b) return;
        const act = b.dataset.a;
        a.close(act);
        if (act === 'block') { blockPerson(dev); toast(`Has bloqueado a ${name}`); window.dispatchEvent(new CustomEvent('rp:blocked')); }
        else if (act === 'report') reportSheet({ kind: 'chat', obj: msg ? msg.id : dev, snapshot: msg ? `${name}: ${msg.text}` : name, target: dev, what: 'este mensaje' });
        else onMod?.(act, { cid, dev, msg });
      });
    },
  });
  return s.done;
}

export async function shareUrl(url, title) {
  try {
    if (navigator.share) { await navigator.share({ title, url }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Enlace copiado'); } catch { prompt('Copia el enlace:', url); }
}

export async function copy(text, msg = 'Copiado') {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { prompt('Copia:', text); }
}

export function nameColor(seed) {
  const c = ['c-yellow', 'c-orange', 'c-teal', 'c-red', 'c-cream', 'c-violet'];
  let h = 0;
  for (const ch of String(seed || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return c[h % c.length];
}

export { esc };
