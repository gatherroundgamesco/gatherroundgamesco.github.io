const {fetchJson, escapeHtml:esc, safeHref} = UP_STORE;
const nws = path => fetchJson('https://api.weather.gov/'+path);
const cities = cfg.towns.slice(0,3);
const live = {};
const et = time => new Date(time).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',timeZone:'America/Detroit'})+' ET';
const recent = time => Date.now()>=Date.parse(time) && Date.now()-Date.parse(time)<4*3600000;
const missing = 'Unavailable';
async function marine(){
  const list = await nws('products/types/NSH/locations/APX');
  const id = list['@graph'][0].id;
  if(!/^[a-z0-9-]+$/i.test(id)) return;
  const product = await nws('products/'+id);
  const age = Date.now()-Date.parse(product.issuanceTime);
  if(!Number.isFinite(age) || age>86400000) return;
  const part = product.productText.split(/\$\$/).find(section=>{
    const zones = section.match(/^LMZ[\dZLM>\-\r\n]+/m)?.[0] || '';
    return zones.replace(/LMZ/g,'').split('-').some(code=>{
      const [start,end=start] = code.split('>').map(Number);
      return start<=342 && end>=342;
    });
  });
  if(!part) return;
  return part.slice(part.search(/^LMZ/m)).replace(/^LMZ[^\n]+\n/,'').trim();
}
const stations = {
  '04127800':'Jordan River · Upstream of East Jordan',
  '04126970':'Boardman River · Brown Bridge Rd',
  '04127200':'Boardman River · Beitner Rd',
  '04127997':'Sturgeon River · Wolverine',
  '04128990':'Pigeon River · Vanderbilt',
  '04129950':'Mullett Lake outlet',
  '04132052':'Cheboygan Pond',
  '445512084415301':'Otsego Lake',
  '450415085153501':'Intermediate Lake · Central Lake'
};
const readingTime = time=>new Date(time).toLocaleDateString('en-US',{
  month:'short',day:'numeric',timeZone:'America/Detroit'
})+' · '+et(time);
async function gauge(){
  const data = await fetchJson('https://waterservices.usgs.gov/nwis/iv/?format=json&sites='+Object.keys(stations).join(',')+'&period=PT4H');
  const rows = new Map();
  for(const series of data.value.timeSeries){
    const site = series.sourceInfo?.siteCode?.[0]?.value;
    if(!Object.hasOwn(stations,site)) continue;
    const sample = series.values[0]?.value?.at(-1);
    const variable = series.variable;
    const unit = {'00060':'ft³/s flow','00065':'ft gauge height'}[variable.variableCode[0].value]
      || (/elevation|lake level/i.test(variable.variableDescription) && variable.unit?.unitCode==='ft' ? variable.variableDescription : '');
    if(!unit || !recent(sample?.dateTime) || !String(sample.value??'').trim() ||
       !Number.isFinite(+sample.value) || +sample.value===-999999 || +sample.value===+variable.noDataValue) continue;
    const readings = rows.get(site)||[];
    readings.push(`${sample.value} ${unit} · ${readingTime(sample.dateTime)}`);
    rows.set(site,readings);
  }
  return rows;
}
async function waterLevel(){
  const result = await fetchJson('https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=9075080&product=water_level&datum=IGLD&units=english&time_zone=gmt&format=json');
  const sample = result.data?.at(-1);
  if(!sample?.v?.trim() || !Number.isFinite(+sample.v) || +sample.v<=0) return;
  const time = sample.t.replace(' ','T')+'Z';
  if(recent(time)) return sample.v+' ft IGLD · '+readingTime(time);
}
async function buoy(){
  const {table} = await fetchJson('https://seagull-erddap.glos.org/erddap/tabledap/obs_61_latest.json');
  const i = table.columnNames.indexOf('time');
  const j = table.columnNames.findIndex(n=>/water_temperature/i.test(n));
  const row = table.rows.filter(r=>Number.isFinite(r[j])).sort((a,b)=>Date.parse(b[i])-Date.parse(a[i]))[0];
  if(!row || !recent(row[i])) return 'No recent water temperature';
  const unit = table.columnUnits[j];
  const c = /^(K|kelvin)$/i.test(unit) ? row[j]-273.15 : /celsius|degC|°C/i.test(unit) ? row[j] : NaN;
  if(c>=-2 && c<40) return `Water ${Math.round(c*1.8+32)}°F · ${et(row[i])}`;
}
async function alerts(){
  const data = await nws('alerts/active?zone=MIZ099,MIZ016,MIZ021,MIC029,MIC047,MIC009,LMZ342');
  return data.features.map(f=>f.properties);
}
async function refreshWeather(update){
  if(live.loading) return;
  live.loading = true;
  const feeds = {alerts,marine,buoy,gauge,waterLevel,aurora:()=>UP_LAYERS.aurora.refresh()};
  for(const [name,,,grid] of cities) feeds[name] = async()=>{
    const data = await nws('gridpoints/APX/'+grid+'/forecast');
    return data.properties.periods.filter(p=>Date.parse(p.endTime)>Date.now());
  };
  await Promise.all(Object.entries(feeds).map(async ([key,load])=>{
    try { live[key] = await load(); } catch { live[key] = null; }
    update();
  }));
  live.loading = false;
  live.checked = Date.now();
  update();
}
function temp(p){
  return Number.isFinite(p?.temperature) ? p.temperature+'°'+esc(p.temperatureUnit) : '—';
}
function forecast(p){
  return p ? `<b>${temp(p)} · ${esc(p.shortForecast)}</b><div>Wind ${esc(p.windDirection)} ${esc(p.windSpeed)}</div>` : missing;
}
function tonight(){
  const period = live.Charlevoix?.find(p=>!p.isDaytime);
  const warning = live.alerts?.length;
  return `${UP_ICONS.svg('moon',24)}<span><strong>Tonight · Charlevoix</strong><small>${period?temp(period)+' · '+esc(period.shortForecast):live.loading?'Checking forecast…':missing}</small></span>${warning?'<b>'+warning+(warning===1?' alert':' alerts')+'</b>':live.alerts===null?'<b>Alerts unavailable</b>':''} ›`;
}
function weatherPanel(compare){
  const periods = live.Charlevoix || [];
  const period = periods.find(p=>!p.isDaytime);
  const sun = UP_DAYLIGHT.getSunTimes(cfg.refPoint.lat,cfg.refPoint.lon);
  const kp = UP_LAYERS.aurora;
  const sky = !sun.isDark?'Aurora updates after dark':kp.isFresh()?'NOAA Kp '+esc(kp.getState().kp):'Kp unavailable';
  const switcher = `<div class="filters"><button data-open="weather" aria-pressed="${!compare}">Weather & marine</button><button data-open="compare" aria-pressed="${compare}">Compare towns</button></div>
    <small>NWS Gaylord · ${live.loading?'Checking…':'Checked '+et(live.checked)}</small>`;
  if(compare) return switcher+cities.map(([name])=>{
    const p = live[name]?.[0];
    return `<article class="compare"><h3>${name}</h3><small>${esc(p?.name || 'Forecast')}</small><p>${forecast(p)}</p></article>`;
  }).join('');
  const notices = live.alerts?.map(a=>`<details><summary>${esc(a.headline||a.event)}</summary>${esc(a.description)} ${esc(a.instruction)}</details>`).join('');
  const marineText = live.marine?.replace(/\r/g,'').replace(/([^\n])\n(?![.\n])/g,'$1 ');
  return switcher+`
    <article><h3>Tonight in Charlevoix</h3>${forecast(period)}
    <p>Sunset ${et(sun.sunset)} · Sunrise ${et(sun.nextSunrise)}<br>${sky}</p>
    <details><summary>Extended forecast</summary>${periods.map(p=>`<p><b>${esc(p.name)}</b> ${esc(p.detailedForecast)}</p>`).join('')||missing}</details></article>
    <article><h3>Regional alerts</h3>${notices || (live.alerts?'No active alerts':missing)}
    <small>Charlevoix · Emmet · Antrim · LMZ342</small></article>
    <article><h3>Lake Michigan · LMZ342</h3><small>Charlevoix & Little Traverse Bay nearshore</small>
    <div class="bulletin">${esc(marineText || missing)}</div>
    <p>Lake Charlevoix has no separate marine zone or verified live lake level.</p></article>
    <article><h3>Mackinaw City · NOAA 9075080</h3>${esc(live.waterLevel||missing)}<small>Water level at the Straits of Mackinac</small></article>
    <article><h3>Rivers & lakes · USGS</h3><small>Provisional readings within four hours</small>
    ${Object.entries(stations).map(([id,name])=>`<p><b>${name}</b><small>${esc(live.gauge?.get(id)?.join(' • ')||missing)}</small></p>`).join('')}</article>
    <article><h3>Little Traverse Bay · 45022</h3>${esc(live.buoy||missing)}<small>Seasonal buoy · GLOS</small></article>
    <article><h3>County homepages</h3><div class="popup-links">${Object.entries({
      Charlevoix:'www.charlevoixcounty.org',Emmet:'www.emmetcounty.org',Antrim:'www.antrimcounty.org',
      Otsego:'otsegocountymi.gov',Cheboygan:'www.cheboygancounty.net','Grand Traverse':'www.gtcountymi.gov'
    }).map(([name,host])=>link('https://'+host+'/',name)).join('')}</div></article>`;
}
