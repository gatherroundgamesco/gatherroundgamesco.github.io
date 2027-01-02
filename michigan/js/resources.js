window.UP_RESOURCES = (() => {
  const { escapeHtml: esc, safeHref, fetchJson } = window.UP_STORE;
  let data;
  function link(key, label) {
    const url = safeHref(data.sources[key]);
    return url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>` : '';
  }

  const destinations = [
    [/pictured rocks|miners castle|au sable light|sable falls|grand sable|chapel falls|mosquito falls/i, 'Pictured'],
    [/isle royale|copper harbor$/i, 'Isle'],
    [/drummond island/i, 'Drummond'],
    [/mackinac island|arch rock|sugar loaf rock/i, 'Mackinac'],
    [/grand island/i, 'Grand'],
    [/brockway mountain/i, 'Brockway'],
    [/^presque isle park$|^black rocks$/i, 'Presque'],
    [/forest road|seasonal road|mount arvon/i, 'forest'],
    [/porcupine mountain|tahquamenon falls|little presque isle|lake of the clouds|kitch-iti-kipi|fayette|bond falls|laughing whitefish|campground|state park/i, 'dnr']
  ];
  function access(place) {
    if (!data) return '';
    const key = destinations.find(([pattern]) => pattern.test(place.name))?.[1] ||
      (place.type === 'drive' ? 'road' : place.type === 'park' ? 'dnr' : null);
    if (!key) return '';
    const ferry = ['Isle', 'Drummond', 'Mackinac', 'Grand'].includes(key);
    return `<div class="access-note">${link(key, ferry ? 'Seasonal access · ferry' : 'Seasonal access')} · <span>link checked ${esc(data.checked)}</span></div>`;
  }

  const utility = {
    Alger: 'Alger Delta', UPPCO: 'UPPCO', We: 'We Energies', WPS: 'Wisconsin Public Service',
    Xcel: 'Xcel Energy', CloverlandMap: 'Cloverland'
  };
  const ready = fetchJson('data/access.json').then(result => {
    data = result;
    const county = document.getElementById('county');
    for (const name of Object.keys(data.counties)) county.add(new Option(name + ' County', name));
    county.value = 'Marquette';
    county.onchange = () => {
      const name = county.value;
      const countyKey = 'em:' + name;
      const em = data.sources[countyKey] ? countyKey : 'em:msp';
      const links = data.counties[name].split(' ').map(key =>
        link(key, utility[key] + ' outage map'));
      links.push(link(em, name + ' emergency management' + (em === 'em:msp' ? ' · MSP directory (PDF)' : '')));
      links.push(link('211', 'Michigan 211'));
      document.getElementById('county-links').innerHTML = links.join('') +
        `<p>Links checked ${esc(data.checked)} · Select your provider.</p>`;
    };
    county.onchange();
    document.getElementById('county-help').hidden = false;
    window.UP_NATURE?.refreshPopup();
  }).catch(() => {});
  document.getElementById('close-calendar').onclick = () => {
    const dialog = document.getElementById('calendar-fallback');
    if (dialog.close) dialog.close();
    else dialog.removeAttribute('open');
  };
  document.getElementById('select-calendar').onclick = () => document.querySelector('#calendar-fallback textarea').select();
  return { ready, access };
})();
