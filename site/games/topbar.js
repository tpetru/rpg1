// Bara fixă de sus cu linkuri către toate jocurile (no-santos.com/games/).
// Se include imediat după <body> cu <script src="/games/topbar.js?v=20261207"></script>.
// Lista jocurilor e aici o singură dată; pagina /games/ o citește din window.NS_GAMES.
// Seteaza variabila CSS --gb (înălțimea barei) pe <html>, ca jocurile să-și mute HUD-ul sub ea:
//   #hud { top: calc(12px + var(--gb, 0px)); }
(function () {
  var GAMES = [
    { href: '/flappy-cat/', icon: '🐱', name: 'Flappy Cat', short: 'Pisici', desc: 'Lansează pisici cu praștia și dărâmă turnurile șobolanilor. 32 de niveluri, 3D.', color: '#4aa8ff' },
    { href: '/santa-claus/', icon: '🎅', name: 'Santa Claus', short: 'Moș', desc: 'Moș Crăciun prinde cadourile și împodobește bradul. Ferește-te de cărbuni.', color: '#e0463c' },
    { href: '/padurar/', icon: '🪓', name: 'Pădurarul', short: 'Pădurar', desc: 'Taie copaci bolnavi, vinde lemnul la gater și fugi de urși și de reporteri.', color: '#4f9a4a' },
    { href: '/drift/', icon: '🏎️', name: 'Drift', short: 'Drift', desc: 'Drift 3D cu BMW, Audi, Porsche, Passat, Dacia de poliție, TIR, kart și moto.', color: '#f0a020' },
    { href: '/tom-and-jerry/', icon: '🐭', name: 'Pisica și șoarecii', short: 'Șoareci', desc: 'Ești o pisică într-un sat românesc. Vezi lumea dintre urechi și prinzi 15 șoareci prin curți.', color: '#e0823a' },
    { href: '/fastfood/', icon: '🍔', name: 'Fastfood Owner', short: 'Fastfood', desc: 'Ai o rulotă cu fastfood în oraș. Clienții vin la geam, tu gătești ce comandă.', color: '#d4421e' },
    { href: '/car-mechanic/', icon: '🔧', name: 'Car Mechanic', short: 'Mecanic', desc: 'Ai un service auto. Cauți defectul, schimbi piesele stricate și iei banii de la client.', color: '#c2410c' },
    { href: '/pc-builder/', icon: '🖥️', name: 'PC Builder', short: 'PC', desc: 'Clienții comandă calculatoare online. Alegi piesele, le montezi și livrezi PC-ul perfect în bugetul lor.', color: '#2b6cd6' },
    { href: '/fireworks/', icon: '🎆', name: 'Fireworks', short: 'Artificii', desc: 'Organizezi spectacole de artificii: cumperi din buget, le programezi pe rampe și privești show-ul 3D din mijlocul publicului.', color: '#8a2bb8' },
    { href: '/bus-simulator/', icon: '🚌', name: 'Bus Simulator 2026', short: 'Autobuz', desc: 'Conduci un autobuz prin Iași: Gară, Piața Unirii, Palatul Culturii, Copou. Iei pasagerii din stații și respecți semafoarele.', color: '#f2a31b' },
    { href: 'https://city.no-santos.com/', icon: '🏙️', name: 'City', short: 'City', desc: 'Orașul No-Santos: case, magazine, drumuri și locuitori care trăiesc și circulă prin el.', color: '#7aa95c' }
  ];
  window.NS_GAMES = GAMES;

  var H = 34;
  var path = location.pathname.replace(/index\.html$/, '');
  if (path.slice(-1) !== '/') path += '/';
  // Pe alt subdomeniu (ex. city.no-santos.com) linkurile relative ar rămâne acolo, așa că le facem absolute.
  var host = location.hostname;
  var BASE = (host === 'no-santos.com' || host === 'www.no-santos.com' || host === 'games.no-santos.com' || host.indexOf('.') < 0) ? '' : 'https://games.no-santos.com';
  function url(h) { return /^https?:/.test(h) ? h : BASE + h; }
  function isOn(h) { return /^https?:/.test(h) ? location.href.indexOf(h) === 0 : (!BASE && path.indexOf(h) === 0); }

  var css = document.createElement('style');
  css.textContent =
    ':root{--gb:' + H + 'px}' +
    '#ns-gbar{position:fixed;left:0;right:0;top:0;height:' + H + 'px;z-index:2147483000;display:flex;align-items:center;gap:2px;' +
    'padding:0 6px;box-sizing:border-box;background:rgba(14,16,22,.82);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);' +
    'border-bottom:1px solid rgba(255,255,255,.12);font:600 13px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;' +
    'overflow-x:auto;overflow-y:hidden;scrollbar-width:none;white-space:nowrap;touch-action:pan-x;user-select:none;-webkit-user-select:none}' +
    '#ns-gbar::-webkit-scrollbar{display:none}' +
    '#ns-gbar a{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:7px;color:#d8dde6;text-decoration:none;flex:none}' +
    '#ns-gbar a:hover{background:rgba(255,255,255,.1);color:#fff}' +
    '#ns-gbar a.on{background:rgba(255,255,255,.16);color:#fff}' +
    '#ns-gbar a.hub{font-weight:800;color:#fff}' +
    '#ns-gbar .sep{width:1px;height:18px;background:rgba(255,255,255,.18);margin:0 4px;flex:none}' +
    '#ns-gbar .s{display:none}' +
    '#ns-gbar .sp{flex:1 0 8px}' +
    '#ns-gbar button.rst{position:sticky;right:0;box-shadow:-10px 0 10px 2px rgba(14,16,22,.95);display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 10px;border-radius:7px;flex:none;cursor:pointer;' +
    'font:inherit;color:#ffd2cc;background:#4a1f1e;border:1px solid rgba(224,70,60,.7)}' +
    '#ns-gbar button.rst:hover{background:#7a2a25;color:#fff}' +
    '@media (max-width:560px){#ns-gbar .l{display:none}#ns-gbar .s{display:inline}#ns-gbar a{padding:0 8px}}';
  (document.head || document.documentElement).appendChild(css);

  var bar = document.createElement('nav');
  bar.id = 'ns-gbar';
  bar.setAttribute('aria-label', 'Jocuri');
  var html = '<a class="hub' + (!BASE && (path === '/games/' || path === '/') ? ' on' : '') + '" href="' + url('/games/') + '">🎮 <span class="l">Jocuri</span></a><span class="sep"></span>';
  GAMES.forEach(function (g) {
    var on = isOn(g.href);
    html += '<a href="' + url(g.href) + '"' + (on ? ' class="on" aria-current="page"' : '') + '>' + g.icon +
      ' <span class="l">' + g.name + '</span><span class="s">' + g.short + '</span></a>';
  });
  html += '<span class="sp"></span><button type="button" class="rst" title="Șterge tot cache-ul și progresul salvat, apoi pornește jocul de la 0">🔄 <span class="l">Restart everything</span><span class="s">Restart</span></button>';
  bar.innerHTML = html;
  // jocurile ascultă tastatura/pointerul pe window; nu le lăsăm să vadă click-urile din bară
  ['pointerdown', 'mousedown', 'touchstart', 'wheel'].forEach(function (t) {
    bar.addEventListener(t, function (e) { e.stopPropagation(); }, { passive: true });
  });
  bar.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a'); if (a) a.blur(); });
  bar.querySelector('button.rst').addEventListener('click', function (e) {
    e.preventDefault(); this.blur();
    if (!confirm('Restart everything?\n\nȘterg tot cache-ul site-ului și tot progresul salvat (bani, niveluri, setări) la toate jocurile, apoi jocul pornește de la 0.')) return;
    restartEverything();
  });

  // Șterge tot ce ține browserul pentru site (localStorage, sessionStorage, cookies, Cache Storage,
  // service workers, IndexedDB), apoi reîncarcă pagina fără cache.
  function restartEverything() {
    var jobs = [];
    try { localStorage.clear(); } catch (e) {}
    try { sessionStorage.clear(); } catch (e) {}
    // jocurile pot salva din nou până la reload (timere, pauză la ieșire); de acum nu mai pot scrie
    try { Storage.prototype.setItem = function () {}; } catch (e) {}
    try {
      var parts = location.hostname.split('.'), doms = [''];
      for (var i = 0; i < parts.length - 1; i++) doms.push('; domain=.' + parts.slice(i).join('.'));
      var segs = location.pathname.split('/'), paths = ['/'];
      for (var j = 2; j <= segs.length; j++) paths.push(segs.slice(0, j).join('/') || '/');
      document.cookie.split(';').forEach(function (c) {
        var n = c.split('=')[0].trim();
        if (!n) return;
        doms.forEach(function (d) { paths.forEach(function (p) {
          document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=' + p + d;
        }); });
      });
    } catch (e) {}
    try { if (window.caches && caches.keys) jobs.push(caches.keys().then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); })); } catch (e) {}
    try { if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) { return Promise.all(rs.map(function (r) { return r.unregister(); })); })); } catch (e) {}
    try {
      if (window.indexedDB && indexedDB.databases) jobs.push(indexedDB.databases().then(function (dbs) {
        return Promise.all(dbs.map(function (d) { return new Promise(function (ok) {
          var q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = function () { ok(); };
        }); }));
      }));
    } catch (e) {}
    var done = false;
    function go() {
      if (done) return; done = true;
      // ?r= nou ca browserul să nu ia pagina din cache-ul HTTP
      var u = new URL(location.href); u.searchParams.set('r', Date.now().toString(36));
      location.replace(u.toString());
    }
    Promise.all(jobs.map(function (p) { return p.catch(function () {}); })).then(go, go);
    setTimeout(go, 1500);
  }

  function mount() { document.body.insertBefore(bar, document.body.firstChild); }
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
})();
