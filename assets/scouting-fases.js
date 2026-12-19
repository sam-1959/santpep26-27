(() => {
  const form = document.querySelector('#resources');
  if (!form) return;
  const path = document.body.dataset.scoutingResource;
  if (!['ceng-tallers-cardenyes', 'cb-boet-mataro-2010', 'cb-boet-mataro-2010-20-desembre'].includes(path)) return;
  const endpoint = 'https://coord-fa09e-default-rtdb.europe-west1.firebasedatabase.app/scoutingResources/season-26-27/jbf/' + path + '.json';
  const video = document.querySelector('#video'), notes = document.querySelector('#notes');
  const status = document.querySelector('#status'), openVideo = document.querySelector('#openVideo');
  const clear = document.querySelector('#clear');
  let ready = false;
  function syncVideo() {
    openVideo.hidden = true;
    openVideo.removeAttribute('href');
    try {
      const value = new URL(video.value.trim());
      if (!['http:', 'https:'].includes(value.protocol)) return;
      openVideo.href = value.href;
      openVideo.hidden = false;
    } catch {}
  }
  function busy(value) {
    form.querySelectorAll('button,input,textarea').forEach(el => { el.disabled = value; });
  }
  async function load() {
    busy(true);
    status.textContent = 'Carregant observacions compartides…';
    try {
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error('load');
      const saved = await response.json() || {};
      video.value = typeof saved.videoUrl === 'string' ? saved.videoUrl : '';
      notes.value = typeof saved.notes === 'string' ? saved.notes : '';
      ready = true;
      syncVideo();
      status.textContent = saved.updatedAt ? 'Observacions compartides actualitzades.' : 'Encara no hi ha observacions compartides.';
      busy(false);
    } catch {
      status.textContent = 'No s’han pogut carregar les observacions. Recarrega la pàgina per tornar-ho a provar.';
    }
  }
  video.addEventListener('input', syncVideo);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ready) return;
    const value = video.value.trim();
    if (value) {
      try { if (!['http:', 'https:'].includes(new URL(value).protocol)) throw new Error('url'); }
      catch { status.textContent = 'Introdueix un enllaç de vídeo http o https vàlid.'; return; }
    }
    busy(true);
    status.textContent = 'Guardant observacions compartides…';
    try {
      const response = await fetch(endpoint, {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({videoUrl:value, notes:notes.value.trim(), updatedAt:new Date().toISOString()})});
      if (!response.ok) throw new Error('save');
      syncVideo();
      status.textContent = 'Observacions guardades i compartides amb l’staff.';
    } catch { status.textContent = 'No s’han pogut guardar les observacions. El text es conserva per tornar-ho a provar.'; }
    finally { busy(false); }
  });
  clear.addEventListener('click', async () => {
    if (!ready || !window.confirm('Vols eliminar el vídeo i les observacions compartides d’aquest rival?')) return;
    busy(true);
    try {
      const response = await fetch(endpoint, {method:'DELETE'});
      if (!response.ok) throw new Error('delete');
      video.value = notes.value = '';
      syncVideo();
      status.textContent = 'Observacions compartides eliminades.';
    } catch { status.textContent = 'No s’han pogut eliminar les observacions compartides.'; }
    finally { busy(false); }
  });
  load();
})();
