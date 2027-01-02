function shareURL(hash, origin=location.href){
  const base = /^https:/.test(origin) ? origin.split('#')[0] : cfg.publicUrl;
  return base+hash;
}
async function shareView(){
  const {lat,lng} = map.getCenter();
  const params = new URLSearchParams({
    view:[lat.toFixed(6),lng.toFixed(6),map.getZoom()].join(','),
    layers:Object.keys(enabled).filter(k=>enabled[k]).join(','),
    town, camKind:filters.cams, placeKind:filters.places
  });
  const state = events.getState();
  for(const k of eventFilters) params.set(k,state[k]);
  const data = document.querySelector('.leaflet-popup [data-event-id],.leaflet-popup [data-feature]')?.dataset;
  if(data) params.set(data.feature||'event',data.id||data.eventId);
  const hash = '#'+params;
  const url = shareURL(hash);
  try { history.replaceState(null,'',hash); } catch {}
  if(navigator.share){
    try { await navigator.share({title:document.title,url}); return; }
    catch(e){ if(e.name==='AbortError') return; }
  }
  const toast = document.querySelector('#toast');
  toast.hidden=false;
  try {
    await navigator.clipboard.writeText(url);
    toast.textContent='Map link copied';
  } catch {
    const field = document.createElement('input');
    field.value=url;
    field.readOnly=true;
    toast.replaceChildren('Copy map link ',field);
    field.select();
  }
  clearTimeout(shareView.timer);
  shareView.timer=setTimeout(()=>toast.hidden=true,toast.querySelector('input')?20000:3000);
}
const eventFilters = ['timeFilter','categoryFilter'];
function restoreView(){
  const params = new URLSearchParams(location.hash.slice(1,2049));
  const [lat,lon,zoom] = (params.get('view')||'').split(',').map(Number);
  if(![lat,lon,zoom].every(Number.isFinite) || !L.latLngBounds(cfg.maxBounds).contains([lat,lon])) return;
  const state = events.getState();
  const allowed = [['all','week','month','weekend'],['all',...state.categories]];
  eventFilters.forEach((k,i)=>{ if(allowed[i].includes(params.get(k))) state[k]=params.get(k); });
  for(const k of Object.keys(filters)){
    const kind=params.get(k==='cams'?'camKind':'placeKind')||params.get(k);
    if(items[k].some(row=>row.kind===kind)) filters[k]=kind;
  }
  if(cfg.towns.some(t=>t[0]===params.get('town'))) chooseTown(params.get('town'),true);
  const selected = params.get('layers')?.split(',');
  if(selected) for(const k of Object.keys(enabled)) enabled[k]=selected.includes(k);
  map.setView([lat,lon],zoom,{animate:false});
  const event = events.getActiveEvents().find(e=>e.id===params.get('event'));
  if(event) events.openEventPopup(event);
  for(const k of Object.keys(filters)){
    const row = items[k].find(r=>r.id===params.get(k));
    if(row) showFeature(k,row);
  }
}
