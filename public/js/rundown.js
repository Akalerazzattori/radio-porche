// Guion (escaleta) del programa y reloj de bloques.
//  · Antes de salir al aire: el anfitrión prepara una lista de bloques (nombre, minutos, notas privadas) que se guarda en su aparato por programa.
//  · En directo: el servidor reparte solo nombre y minutos a quien participa (anfitrión e invitados con micro); las notas no salen del aparato.
import { html, sheet, icon, esc, fmtTime, toast } from './util.js';
import { live, onLive } from './live.js';

const key = (programId) => `rp_plan_${programId || 'x'}`;

export function loadPlan(programId) {
  try {
    const l = JSON.parse(localStorage.getItem(key(programId)) || '[]');
    return Array.isArray(l) ? l.filter((b) => b && b.t).map((b) => ({ t: String(b.t).slice(0, 60), m: Math.max(0, Math.min(240, Number(b.m) || 0)), n: String(b.n || '').slice(0, 500) })) : [];
  } catch { return []; }
}
export function savePlan(programId, blocks) {
  try { localStorage.setItem(key(programId), JSON.stringify(blocks)); } catch {}
}
const totalMin = (l) => l.reduce((a, b) => a + (Number(b.m) || 0), 0);
export const planLabel = (programId) => {
  const l = loadPlan(programId);
  if (!l.length) return 'Guion: sin preparar';
  const m = totalMin(l);
  return `Guion · ${l.length} bloque${l.length === 1 ? '' : 's'}${m ? ` · ${m} min` : ''}`;
};

/** Lo que se manda al servidor al salir al aire (sin notas). */
export const planForAir = (programId) => loadPlan(programId).map(({ t, m }) => ({ t, m }));

/** Dónde vamos: bloque en curso, lo que llevamos y lo que queda (el tiempo no cuenta las pausas). */
export function runStatus(now = Date.now()) {
  const run = live.run, s = live.state;
  if (!run || !s?.live || !live.role || live.role === 'listener' || !run.blocks?.length) return null;
  const t = now + (run.skew || 0);
  const pausedNow = (s.pausedTotal || 0) + (s.paused && s.pausedAt ? t - s.pausedAt : 0);
  const elapsed = Math.max(0, (t - run.t0 - (pausedNow - (run.p0 || 0))) / 1000);
  const block = run.blocks[run.i];
  const left = block.m ? block.m * 60 - elapsed : null;
  return { i: run.i, n: run.blocks.length, block, elapsed, left, over: left !== null && left < 0, next: run.blocks[run.i + 1] || null, blocks: run.blocks };
}
const clockText = (st) => (st.left === null ? fmtTime(st.elapsed) : `${st.over ? '+' : ''}${fmtTime(Math.abs(st.left))}`);

/** Tira de arriba del estudio. Se pinta entera solo cuando cambia de bloque o de papel; cada segundo solo cambia la cuenta (así los toques no se pierden). */
export function paintRunStrip(el) {
  const st = runStatus();
  if (!st) { el.hidden = true; el.dataset.k = ''; return; }
  el.hidden = false;
  const host = live.role === 'host';
  const k = `${st.i}|${st.n}|${host}|${st.block.t}|${st.block.m}`;
  if (el.dataset.k !== k) {
    el.dataset.k = k;
    el.innerHTML = `<button class="run-main" data-act="runlist" aria-label="Ver el guion"><span class="run-k">${st.i + 1}/${st.n}</span><span class="run-t">${esc(st.block.t)}</span><span class="run-c mono"></span></button>${host ? (st.next ? `<button class="run-next" data-act="runnext" aria-label="Pasar al siguiente bloque">Siguiente ▸</button>` : `<span class="run-last">Último</span>`) : ''}`;
  }
  const c = el.querySelector('.run-c');
  c.textContent = clockText(st);
  el.classList.toggle('over', st.over);
  el.classList.toggle('warn', !st.over && st.left !== null && st.left <= 60);
  el.classList.toggle('paused', !!live.state.paused);
}

/** Pasar de bloque (solo el anfitrión). */
export function runGo(i) { live.send({ t: 'rundown', i }); }

/** Lista completa en una ventana: el anfitrión salta de bloque y ve sus notas; los demás solo miran. */
export function runSheet(programId) {
  const host = live.role === 'host';
  const notes = host ? loadPlan(programId).map((b) => b.n) : [];
  let off = () => {};
  const paint = (root) => {
    const st = runStatus();
    if (!st) { root.innerHTML = '<p class="muted">El guion ya no está en marcha.</p>'; return; }
    const sameLen = notes.length === st.blocks.length;
    const left = st.blocks.slice(st.i).reduce((a, b) => a + (b.m || 0), 0) * 60 - (st.block.m ? Math.min(st.elapsed, st.block.m * 60) : 0);
    root.innerHTML = `<h2 class="h2">Guion</h2>
      <div class="run-list">${st.blocks.map((b, i) => `
        <${host ? 'button' : 'div'} class="rl ${i < st.i ? 'done' : i === st.i ? 'now' : ''}" ${host ? `data-go="${i}"` : ''}>
          <span class="rl-n">${i < st.i ? '✓' : i + 1}</span>
          <span class="grow"><span class="rl-t">${esc(b.t)}</span>${sameLen && notes[i] ? `<span class="rl-note">${esc(notes[i])}</span>` : ''}</span>
          <span class="mono rl-m">${b.m ? `${b.m} min` : ''}</span>
        </${host ? 'button' : 'div'}>`).join('')}</div>
      <div class="muted small">${left > 0 ? `Quedan unos ${Math.max(1, Math.round(left / 60))} min según lo previsto.` : 'Sin tiempo previsto en los bloques que quedan.'}${host ? ' Toca un bloque para pasar a él.' : ''}</div>`;
  };
  const s = sheet(html`<div data-el="runroot"></div>`, {
    onMount(a) {
      const root = a.el.querySelector('[data-el=runroot]');
      paint(root);
      const iv = setInterval(() => paint(root), 1000);
      const o = onLive('update', () => paint(root));
      off = () => { clearInterval(iv); o(); };
      a.el.addEventListener('click', (e) => {
        const g = e.target.closest('[data-go]');
        if (g) { runGo(Number(g.dataset.go)); a.close(); }
      });
    },
  });
  s.done.then(() => off());
  return s;
}

/** Preparar el guion antes de salir al aire. Se guarda en el aparato, por programa. Devuelve la lista guardada o null. */
export function runEditor(programId, programName = '') {
  let blocks = loadPlan(programId);
  const rowHtml = (b, i) => `
    <div class="rb" data-i="${i}">
      <span class="rl-n">${i + 1}</span>
      <div class="col gap-s grow">
        <input class="input" data-f="t" placeholder="Nombre del bloque (p. ej. Entrevista)" maxlength="60" value="${esc(b.t)}">
        <div class="row gap-s"><input class="input mono rb-m" data-f="m" inputmode="numeric" maxlength="3" placeholder="min" value="${b.m || ''}"><span class="muted small">minutos previstos (opcional)</span></div>
        <textarea class="input" data-f="n" rows="2" maxlength="500" placeholder="Notas solo para ti (opcional)">${esc(b.n || '')}</textarea>
      </div>
      <div class="col gap-s rb-ctl">
        <button class="mini-ic" data-a="up" aria-label="Subir" ${i === 0 ? 'disabled' : ''}>▲</button>
        <button class="mini-ic" data-a="down" aria-label="Bajar" ${i === blocks.length - 1 ? 'disabled' : ''}>▼</button>
        <button class="mini-ic" data-a="del" aria-label="Quitar este bloque">${icon('trash')}</button>
      </div>
    </div>`;
  const s = sheet(html`<div data-el="edroot"></div>`, {
    onMount(a) {
      const root = a.el.querySelector('[data-el=edroot]');
      const read = () => { root.querySelectorAll('.rb').forEach((r, i) => { if (!blocks[i]) return; blocks[i] = { t: r.querySelector('[data-f=t]').value.trim(), m: Math.max(0, Math.min(240, Number(r.querySelector('[data-f=m]').value) || 0)), n: r.querySelector('[data-f=n]').value.trim() }; }); };
      const total = () => { const el = root.querySelector('[data-el=tot]'); if (el) { const m = totalMin(blocks); el.textContent = m ? `Total previsto: ${m} min` : ''; } };
      const draw = () => {
        root.innerHTML = `<h2 class="h2">Guion${programName ? ` · ${esc(programName)}` : ''}</h2>
          <p class="muted small">Los bloques de tu programa, en orden. En directo verás el reloj y el bloque en curso. Tus invitados ven el nombre y el tiempo; las notas son solo tuyas. Se guarda en este aparato para la próxima vez.</p>
          ${blocks.length ? blocks.map(rowHtml).join('') : `<div class="empty"><p>Aún no hay bloques.</p><button class="btn ghost" data-a="tpl">Empezar con un esquema típico</button></div>`}
          <button class="btn sm ghost" data-a="add">${icon('plus')} Añadir bloque</button>
          <div class="muted small" data-el="tot"></div>
          <button class="btn yellow big" data-a="save">Guardar guion</button>`;
        total();
      };
      draw();
      root.addEventListener('input', (e) => { if (e.target.closest('[data-f=m]')) { read(); total(); } });
      root.addEventListener('click', (e) => {
        const b = e.target.closest('[data-a]');
        if (!b) return;
        read();
        const i = Number(b.closest('.rb')?.dataset.i);
        const act = b.dataset.a;
        if (act === 'add') { if (blocks.length >= 30) return toast('Máximo 30 bloques'); blocks.push({ t: '', m: 0, n: '' }); draw(); root.querySelector('.rb:last-of-type [data-f=t]')?.focus(); return; }
        if (act === 'tpl') { blocks = [{ t: 'Intro', m: 2, n: '' }, { t: 'Tema principal', m: 20, n: '' }, { t: 'Música', m: 3, n: '' }, { t: 'Despedida', m: 2, n: '' }]; draw(); return; }
        if (act === 'up' && i > 0) { [blocks[i - 1], blocks[i]] = [blocks[i], blocks[i - 1]]; draw(); return; }
        if (act === 'down' && i < blocks.length - 1) { [blocks[i + 1], blocks[i]] = [blocks[i], blocks[i + 1]]; draw(); return; }
        if (act === 'del') { blocks.splice(i, 1); draw(); return; }
        if (act === 'save') {
          const clean = blocks.filter((x) => x.t);
          savePlan(programId, clean);
          a.resolve(clean); a.close(clean);
        }
      });
    },
  });
  return s.done.then((v) => (Array.isArray(v) ? v : null));
}
