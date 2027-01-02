const cfg = UP_CONFIG;
const map = L.map('map', {
  zoomControl:false, zoomSnap:.25, minZoom:7, maxZoom:17,
  maxBounds:cfg.maxBounds, maxBoundsViscosity:1, zoomAnimation:false,
  fadeAnimation:false, markerZoomAnimation:false
});
function fitArea(){
  const zoom = map.getBoundsZoom(cfg.lakeBounds,false,[18,220]);
  map.setView(cfg.center, Math.max(9.5,zoom + (innerWidth<600?.5:0)), {animate:false});
}
function wholeArea(){
  map.fitBounds(cfg.bounds,{paddingTopLeft:[24,innerWidth<=760?174:100],paddingBottomRight:[36,112],animate:false});
}
fitArea();
// At overview zoom, pan limits can prevent Leaflet from moving a popup clear of the controls.
L.Popup.mergeOptions({autoPan:false});
map.on('popupopen', ({popup})=>{
  const el=popup.getElement();
  const rect=el.getBoundingClientRect();
  const dx=Math.max(10-rect.left,Math.min(0,innerWidth-10-rect.right));
  const dy=Math.max(88-rect.top,Math.min(0,innerHeight-108-rect.bottom));
  el.style.translate=dx+'px '+dy+'px';
  el.classList.toggle('shifted',Math.abs(dx)>24 || Math.abs(dy)>24);
});
map.attributionControl.setPrefix(false);
map.attributionControl.addAttribution('<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>');
L.control.scale({position:'bottomleft',metric:false,maxWidth:75}).addTo(map);

// Schematic overview under the tiles. Outer coast adapted from the bundled regional land polygons.
const coast = [[45.785,-84.73],[45.766,-84.78],[45.744,-84.82],[45.7,-84.87],[45.68,-84.94],[45.65,-85.014],[45.62,-85.06],[45.54,-85.115],[45.482,-85.094],[45.451,-85.063],[45.435,-85.037],[45.42,-84.985],[45.419,-84.977],[45.428,-84.991],[45.428,-84.956],[45.422,-84.922],[45.41,-84.913],[45.393,-84.916],[45.376,-84.96],[45.369,-84.987],[45.371,-85.013],[45.361,-85.043],[45.366,-85.096],[45.373,-85.136],[45.361,-85.183],[45.362,-85.204],[45.339,-85.236],[45.34,-85.25],[45.326,-85.255],[45.315,-85.274],[45.314,-85.292],[45.321,-85.301],[45.306,-85.313],[45.303,-85.327],[45.287,-85.342],[45.271,-85.372],[45.235,-85.389],[45.18,-85.386],[45.108,-85.36],[45,-85.39],[44.99,-85.366],[44.9,-85.42],[44.82,-85.49],[44.75,-85.55],[44.77,-85.58],[44.86,-85.51],[44.99,-85.48],[44.96,-85.52],[44.85,-85.56],[44.765,-85.62],[44.79,-85.64],[44.93,-85.62],[44.97,-85.65],[45.01,-85.58],[45.1,-85.58],[45.21,-85.55],[45.17,-85.62],[45.05,-85.75],[44.94,-85.87],[44.89,-86.05],[44.6,-86.22],[44,-86.5],[44,-88],[46.5,-88],[46.5,-83],[45.45,-83],[45.62,-84.25],[45.65,-84.47],[45.68,-84.56],[45.75,-84.65]];
const lake = [[45.319,-85.265],[45.317,-85.257],[45.32,-85.249],[45.315,-85.251],[45.319,-85.24],[45.323,-85.233],[45.319,-85.22],[45.31,-85.198],[45.308,-85.18],[45.299,-85.166],[45.296,-85.148],[45.29,-85.139],[45.284,-85.12],[45.286,-85.111],[45.281,-85.1],[45.281,-85.082],[45.273,-85.088],[45.263,-85.07],[45.254,-85.06],[45.242,-85.042],[45.239,-85.045],[45.231,-85.037],[45.224,-85.016],[45.215,-85.014],[45.206,-85.033],[45.211,-85.05],[45.22,-85.067],[45.22,-85.078],[45.232,-85.094],[45.233,-85.118],[45.241,-85.127],[45.245,-85.147],[45.257,-85.159],[45.26,-85.181],[45.255,-85.184],[45.235,-85.166],[45.226,-85.167],[45.215,-85.156],[45.204,-85.158],[45.185,-85.146],[45.178,-85.135],[45.156,-85.125],[45.155,-85.136],[45.178,-85.162],[45.21,-85.174],[45.23,-85.184],[45.248,-85.19],[45.256,-85.186],[45.267,-85.196],[45.284,-85.211],[45.29,-85.207],[45.302,-85.221],[45.304,-85.249],[45.314,-85.245],[45.313,-85.257]];
const base = map.createPane('overview');
base.style.zIndex = 150;
const renderer = L.svg({pane:'overview'});
const torch = [[45.09,-85.35],[45.06,-85.31],[44.94,-85.28],[44.85,-85.31],[44.86,-85.34],[44.98,-85.31]];
const burt = [[45.52,-84.68],[45.45,-84.63],[45.41,-84.64],[45.46,-84.72],[45.5,-84.73]];
const mullett = [[45.59,-84.52],[45.56,-84.48],[45.47,-84.56],[45.49,-84.6]];
for(const shape of [coast,lake,torch,burt,mullett]){
  for(const weight of [48,28,16,7,1.4]){
    L.polygon(shape,{renderer, interactive:false, smoothFactor:.4,
      fill:weight<2,fillColor:shape!==coast?'#0b5366':'#082f48',fillOpacity:1,
      color:'#41d9da',weight,opacity:weight<2?.73:.065}).addTo(map);
  }
}
const satellite = L.layerGroup(['World_Imagery','Reference/World_Transportation'].map((path,i)=>
  L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/'+path+'/MapServer/tile/{z}/{y}/{x}', {
    attribution:i?'':'Tiles © Esri, Maxar, Earthstar Geographics, USGS',
    bounds:cfg.maxBounds, className:i?'roads':'imagery',opacity:i?.65:1
  })));
const labels = L.layerGroup().addTo(map);
function label(point,name,style){
  const icon = L.divIcon({className:'geo '+style,html:'<span>'+UP_STORE.escapeHtml(name)+'</span>',iconSize:[0,0]});
  L.marker(point,{icon,interactive:false,keyboard:false,zIndexOffset:-1000}).addTo(labels);
}
function nameMap(){
  labels.clearLayers();
  const compact = map.getZoom()<10.5;
  cfg.towns.forEach(([name,lat,lon],i)=>{
    if(map.getZoom()<9.5){
      if([0,1,2,11,16,17,18,19,22,23].includes(i)) label([lat,lon],name,'town regional r'+i);
      return;
    }
    if(compact && i===8 && map.getZoom()<10) return;
    label([lat,lon],name,'town t'+i+(i>=5?' small':''));
  });
  if(map.getZoom()<9.5){
    label([45.49,-85.52],'Lake Michigan','water');
  } else if(map.getZoom()<=12){
    label([45.273,-85.134],'Lake Charlevoix','water inland');
    label([45.414,-85.27],'Lake Michigan','water');
    if(!compact) label([45.4,-85.046],'Little Traverse Bay','water bay');
  }
}
// Place the regional names around the active clusters. Measure once per frame after pins settle.
let labelFrame;
function scheduleLabels(){
  if(map.getZoom()>=9.5) return;
  cancelAnimationFrame(labelFrame);
  labelFrame=requestAnimationFrame(()=>{
    const occupied=Array.from(document.querySelectorAll('.pin,.pin b,.event-icon-wrap'),el=>el.getBoundingClientRect());
    const spans=document.querySelectorAll('.regional span');
    spans.forEach(el=>el.hidden=false);
    const names=Array.from(spans,el=>{
      const {left:x,top:y}=el.parentElement.getBoundingClientRect();
      return {el,x,y,w:el.offsetWidth,h:el.offsetHeight};
    });
    for(const {el,x,y,w,h} of names){
      const slots=[[0,21],[w/3,21],[-w/3,21],[0,-h-24],[-w/2-21,-h/2],[w/2+23,-h/2],
        [-w/3,-h-23],[w/3,-h-23],[0,34]];
      el.hidden=true;
      for(const [dx,dy] of slots){
        const left=x+dx-w/2, right=left+w, top=y+dy, bottom=top+h;
        if(left<3 || right>innerWidth-3 || occupied.some(r=>left<r.right+2 && right>r.left-2 && top<r.bottom+2 && bottom>r.top-2)) continue;
        el.style.transform=`translate(${dx}px,${dy}px)`;
        el.hidden=false;
        occupied.push({left,right,top,bottom});
        break;
      }
    }
  });
}
map.on('zoomend',nameMap);
map.on('moveend',scheduleLabels);
nameMap();
