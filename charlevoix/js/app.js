const $ = s=>document.querySelector(s);
const {events,daylight,aurora} = UP_LAYERS;
const icon = UP_ICONS.svg;
const titles = {places:'Explore',events:'Events',cams:'Cams',weather:'Weather',layers:'Layers',compare:'Compare towns',towns:'Towns & areas'};
const symbols = {places:'explore',events:'event',cams:'cam',weather:'weather',layers:'layers',compare:'weather'};
const enabled = {places:true,cams:false,events:false,satellite:true,daylight:true,aurora:true};
const layerNames = {places:'Places',cams:'Cameras',events:'2027 events',satellite:'Satellite & roads',daylight:'Day / night line',aurora:'Aurora after dark'};
const items = {places:[],cams:[]};
const filters = {places:'all',cams:'all'};
const cameraHosts = {
  image:['micamerasimages.net','www.mackinacbridge.org'],
  iframe:['www.youtube.com','api.wetmet.net','g1.ipcamlive.com','v.angelcam.com']
};
function mediaUrl(row,mode){
  if(row.embed!==mode) return '';
  const url=safeHref(mode==='image'?row.image_url:row.embed_url);
  return url && cameraHosts[mode].includes(new URL(url).host) ? url : '';
}
const pins = L.layerGroup().addTo(map);
const kinds = {xc_ski:'XC ski',boat_launch:'Launch',ice_rink:'Ice rink',landmark:'Landmark'};
const labelKind = kind=>kinds[kind]||kind.charAt(0).toUpperCase()+kind.slice(1).replaceAll('_',' ');
const symbol = (key,row)=>key==='cams'?'cam':row.id.startsWith('earl-young')?'mushroom':
  ({ferry:'ship',museum:'history',landmark:'history',attraction:'star'})[row.kind]||row.kind;
let town = '';
function matchesTown(row){
  return !town || row.town.split(' / ').some(part=>part===town || part===town+' area' || part===town+' County');
}
function townButtons(){
  const names = cfg.towns.map(t=>t[0]);
  names.splice(1,0,...names.splice(names.indexOf('Traverse City'),1));
  return '<div class="filters towns">'+['',...names].map(name=>
    `<button data-town="${esc(name)}" aria-pressed="${town===name}">${esc(name||'All towns')}</button>`).join('')+'</div>';
}
function townMenu(){
  return `<details class="town-menu"><summary>${icon('explore',16)} ${esc(town||'All towns')} ▾</summary>${townButtons()}</details>`;
}
function chooseTown(name,jump,reset=wholeArea){
  town=name;
  $('#towns span').textContent=name||'All towns';
  events.invalidateMarkers();
  map.closePopup();
  drawPins();
  if(jump) openPanel('');
  else { render(); $('#content').scrollTop=0; $('.town-menu').open=false; }
  if(name){
    const [,lat,lon]=cfg.towns.find(t=>t[0]===name);
    map.setView([lat,lon],11.5,{animate:false});
  } else reset();
}
function badge(row){
  return `<span class="winter ${row.winter_usable?'usable':'limited'}">❄ ${esc(row.winter_status)}</span>`;
}
const filtered = k=>items[k].filter(matchesTown).filter(row=>filters[k]==='all'||row.kind===filters[k]);
let panel = '';
function entry(key,row){
  return `<button class="entry ${key}" data-key="${key}" data-id="${esc(row.id)}">
    <i>${icon(symbol(key,row),20)}</i><span>${esc(row.name)}<small>${esc(row.town)} · ${esc(labelKind(row.kind))}</small>${key==='places'?badge(row):''}</span>›</button>`;
}
function link(url,title){
  return safeHref(url)?`<a class="popup-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${title} ↗</a>`:'';
}
function pop(point,html){
  const popup = L.popup({maxWidth:Math.min(300,innerWidth-72)})
    .setLatLng(point).setContent(html).openOn(map);
  const img = popup.getElement().querySelector('img');
  if(img) img.onerror=()=>img.replaceWith('Image unavailable');
}
function showFeature(key,row){
  const cam = key==='cams';
  const image = cam && mediaUrl(row,'image');
  const video = cam && mediaUrl(row,'iframe');
  pop([row.lat,row.lon],`<div data-feature="${key}" data-id="${esc(row.id)}" class="${key}">
    <strong>${icon(symbol(key,row),18)} ${esc(labelKind(row.kind))} · ${esc(row.town)}</strong>
    <div class="popup-title">${esc(row.name)}</div>
    ${image?`<img class="snapshot" alt="${esc(row.name)}" referrerpolicy="no-referrer" src="${esc(image)}">`:''}
    ${video?`<iframe class="snapshot" title="${esc(row.name)}" src="${esc(video)}" referrerpolicy="strict-origin" allowfullscreen></iframe><small>Live playback may vary.</small>`:''}
    ${cam?'':badge(row)}
    <p>${esc(cam?(row.embed==='link-only'?'Watch on the official camera page.':row.location_note):row.note)}</p>
    ${cam?'':'<p>'+esc(row.seasonal_note)+'</p>'}
    <div class="popup-links">${link(cam?row.page_url:row.url,cam?'Open camera page':'Visit website')}</div></div>`);
}
function drawPins(){
  pins.clearLayers();
  const groups = [];
  for(const key of ['cams','places']){
    if(!enabled[key]) continue;
    for(const row of filtered(key)){
      const point = [row.lat,row.lon];
      const px = map.project(point);
      let group = groups.find(g=>g.key===key && g.px.distanceTo(px)<40);
      if(!group){ group={key,px,point,rows:[]}; groups.push(group); }
      group.rows.push({key,row});
    }
  }
  for(const {point,rows} of groups){
    const {key,row} = rows[0];
    const n = rows.length;
    const title = n===1?row.name:n+(key==='cams'?' cameras':' places')+' nearby';
    // Keep nearby camera and place totals separate when multiple overlays are enabled.
    const offset = key==='places' && enabled.cams &&
      groups.some(g=>g.key==='cams' && g.px.distanceTo(map.project(point))<34) ? 33 : 0;
    const marker = L.marker(point,{title,icon:L.divIcon({
      className:'pin '+key,iconSize:[32,32],iconAnchor:[enabled.events?46:16,16+offset],
      html:icon(symbol(key,row),18)+(n>1?`<b>${n}</b>`:'')
    })}).addTo(pins);
    marker.on('click',()=>n===1?showFeature(key,row):pop(point,
      `<div class="popup-title">${esc(title)}</div>`+rows.map(r=>entry(r.key,r.row)).join('')));
  }
  scheduleLabels();
}
function syncLayers(){
  for(const [k,layer] of Object.entries({events,daylight,aurora})) layer.setVisible(enabled[k]);
  if(enabled.satellite) satellite.addTo(map); else satellite.remove();
  drawPins();
}
function directory(k){
  if(!items[k].length) return "Directory unavailable. Reload to try again.";
  const options = k==='cams'?['harbor','town','ski','road','bridge','lake']:[...new Set(items[k].map(r=>r.kind))];
  const rows = filtered(k);
  return townMenu()+`<div class="filters">${['all',...options].map(v=>
    `<button data-${k==='cams'?'cam':'place'}-filter="${esc(v)}" aria-pressed="${filters[k]===v}">${esc(labelKind(v))}</button>`).join('')}</div>
    <small>${rows.length} ${k==='cams'?'cameras':'places'} · ${enabled[k]?'Pins shown':'Pins hidden'}</small>
    ${rows.map(row=>entry(k,row)).join('')||'<p>No matches. Try All towns or another category.</p>'}`;
}
function render(){
  const el = $('#content');
  if(!panel) return;
  if(panel==='events') return events.renderEventsTab(el);
  if(panel==='towns'){
    el.innerHTML='<p>Jump to a town and filter places, events and cameras.</p>'+townButtons();
  } else if(panel==='layers'){
    el.innerHTML='<h3>Map pins</h3>'+Object.keys(enabled).map(k=>`${k==="satellite"?"<h3>Map & sky</h3>":""}<button class="switch ${k}" data-layer="${k}" aria-pressed="${enabled[k]}">
      ${icon(symbols[k]||({satellite:'lake',daylight:'moon',aurora:'star'})[k],21)}
      ${layerNames[k]}<i></i></button>`).join('')+
      '<p>Camera counts and place counts group nearby pins. Tap a group to choose a location.</p><small>Local shoreline overview is approximate. Use official charts for navigation.</small>';
  } else if(panel in items) el.innerHTML=directory(panel);
  else UP_STORE.patchPanel(el,weatherPanel(panel==='compare'));
}
function openPanel(k){
  panel=k;
  $('aside').hidden=!panel;
  document.body.classList.toggle('panel',!!panel);
  document.querySelectorAll('nav button').forEach(b=>b.setAttribute('aria-pressed',b.dataset.open===(k==='compare'?'weather':k)));
  $('#content').replaceChildren();
  $('#content').scrollTop=0;
  if(!panel) return;
  map.closePopup();
  $('h2').textContent=titles[k];
  if(k in enabled && !enabled[k]){ enabled[k]=true; syncLayers(); }
  render();
}
function focusRow(row){
  openPanel('');
  map.setView([row.lat,row.lon],Math.max(13,map.getZoom()),{animate:false});
}
function updateWeather(){
  $('#tonight').innerHTML=tonight();
  if(panel==='weather'||panel==='compare') render();
}
function refresh(){
  events.refresh();
  refreshWeather(updateWeather);
  updateWeather();
}
function controls(){
  $('nav').innerHTML=Object.keys(titles).slice(0,5).map(k=>
    `<button data-open="${k}" class="${k}" aria-pressed="false">${icon(symbols[k],22)}${titles[k]}</button>`).join('');
  document.querySelectorAll('[data-icon]').forEach(b=>b.insertAdjacentHTML('afterbegin',icon(b.dataset.icon,19)));
  $('#close').onclick=()=>openPanel('');
  $('#share-btn').onclick=shareView;
  $('#refresh-btn').onclick=refresh;
  $('#whole').onclick=()=>chooseTown('',true);
  $('#fit').onclick=()=>chooseTown('',true,fitArea);
  $('#plus').onclick=()=>map.zoomIn();
  $('#minus').onclick=()=>map.zoomOut();
  $('#select-calendar').onclick=()=>$('textarea').select();
  $('#close-calendar').onclick=()=>$('#calendar-fallback').close();
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('dialog').open) openPanel('');});
  document.addEventListener("click",e=>{
    const b=e.target.closest('button');
    if(!b) return;
    const d=b.dataset;
    if('town' in d) return chooseTown(d.town,panel==='towns');
    if(d.open) openPanel(b.closest('nav')&&panel===d.open?'':d.open);
    if(d.layer){
      enabled[d.layer]=!enabled[d.layer];
      syncLayers(); render();
    }
    if(d.camFilter||d.placeFilter){
      filters[panel]=d.camFilter||d.placeFilter;
      render(); drawPins(); $('#content').scrollTop=0;
    }
    if(d.key){
      const row=items[d.key].find(r=>r.id===d.id);
      focusRow(row); showFeature(d.key,row);
    }
  },true);
}
async function init(){
  daylight.init(map);
  aurora.init(map);
  events.init(map,{
    onUpdate:()=>{if(panel==='events') render();},
    onFocusEvent:row=>{
      enabled.events=true;
      syncLayers();
      if(row){focusRow(row);events.openEventPopup(row);}
    }
  });
  map.on('zoomend',drawPins);
  map.on('click',()=>openPanel(''));
  map.on('popupopen',()=>openPanel(''));
  refreshWeather(updateWeather);
  updateWeather();
  await Promise.all([events.refresh(),...Object.keys(items).map(async k=>{
    try {
      const data=await fetchJson('data/'+k+'.json');
      items[k]=data[k].filter(row=>Number.isFinite(row.lat)&&Number.isFinite(row.lon));
    } catch { items[k]=[]; }
  })]);
  restoreView();
  syncLayers();
  controls();
  setInterval(()=>{if(!document.hidden) refresh();},600000);
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden && Date.now()-live.checked>600000) refresh();
  });
}
init();
