// Compresor MP3 en segundo plano (Web Worker clásico) con lamejs (LGPL-3.0, ver vendor/LAMEJS-LICENSE.txt).
// Recibe PCM mono Float32 y devuelve el MP3 por trozos, con progreso. No toca la pantalla: no se congela.
importScripts('/js/vendor/lame.min.js');
self.onmessage = (e) => {
  const { pcm, sr, kbps } = e.data;
  try {
    const enc = new lamejs.Mp3Encoder(1, sr, kbps);
    const BLOCK = 1152 * 20, i16 = new Int16Array(BLOCK), out = [];
    let last = 0;
    for (let i = 0; i < pcm.length; i += BLOCK) {
      const n = Math.min(BLOCK, pcm.length - i);
      for (let j = 0; j < n; j++) { const v = pcm[i + j]; i16[j] = v < -1 ? -32768 : v > 1 ? 32767 : (v * 32767) | 0; }
      const b = enc.encodeBuffer(n === BLOCK ? i16 : i16.subarray(0, n));
      if (b.length) out.push(new Uint8Array(b));
      const k = i / pcm.length;
      if (k - last > 0.02) { last = k; self.postMessage({ progress: k }); }
    }
    const f = enc.flush(); if (f.length) out.push(new Uint8Array(f));
    self.postMessage({ done: true, parts: out });
  } catch (err) { self.postMessage({ error: String(err && err.message || err) }); }
};
