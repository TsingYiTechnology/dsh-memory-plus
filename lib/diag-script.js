/**
 * Diagnostic snippet injected into the served page.
 *
 * Answers, from inside the page, the question the Host cannot: *what is stacked above
 * what*. It waits for the 光忆 page to actually render (`MutationObserver` on the body),
 * then posts one payload describing:
 *   - the computed chain of the page element (position / z-index / transform / isolation)
 *   - every fixed-positioned element with an explicit z-index (the pet and other frame
 *     overlays among them), including shadow-root hosts
 *   - `elementsFromPoint` at the four corners and the centre
 *
 * Posts once per page load to `/api/memory-plus.diag`; the Host stores it at
 * `~/.dsh-memory/_meta/diag.json`.
 */
export const DIAG_SCRIPT = `
(function () {
  if (window.__gyDiagInstalled) return;
  window.__gyDiagInstalled = true;

  function cls(el) {
    var name = typeof el.className === 'string' ? el.className : '';
    return el.tagName.toLowerCase()
      + (el.id ? '#' + el.id : '')
      + (name ? '.' + name.trim().split(/\\s+/).slice(0, 3).join('.') : '');
  }
  function box(el) {
    try {
      var r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    } catch (e) { return null; }
  }
  function chain(el, max) {
    var out = [];
    for (var node = el; node && node.nodeType === 1 && out.length < (max || 8); node = node.parentElement) {
      var s = getComputedStyle(node);
      out.push({
        el: cls(node),
        position: s.position,
        zIndex: s.zIndex,
        transform: s.transform === 'none' ? null : 'yes',
        isolation: s.isolation,
        contain: s.contain,
        opacity: s.opacity,
      });
    }
    return out;
  }
  function layers() {
    var out = [];
    var all = document.querySelectorAll('*');
    for (var i = 0; i < all.length && out.length < 40; i++) {
      var el = all[i];
      var s;
      try { s = getComputedStyle(el); } catch (e) { continue; }
      if (s.position !== 'fixed' && s.position !== 'absolute') continue;
      if (s.zIndex === 'auto' || s.zIndex === '0') continue;
      out.push({ el: cls(el), position: s.position, zIndex: Number(s.zIndex), box: box(el) });
    }
    out.sort(function (a, b) { return b.zIndex - a.zIndex; });
    return out;
  }
  function atPoint(x, y) {
    try {
      return document.elementsFromPoint(x, y).slice(0, 6).map(function (el) {
        var s = getComputedStyle(el);
        return cls(el) + ' [pos=' + s.position + ' z=' + s.zIndex + ']';
      });
    } catch (e) { return []; }
  }
  function collect() {
    var page = document.querySelector('.gy-page');
    var w = innerWidth;
    var h = innerHeight;
    var petCandidates = [];
    var nodes = document.querySelectorAll('[class*="pet"],[id*="pet"],[class*="dsh-pet"]');
    for (var i = 0; i < nodes.length && i < 20; i++) {
      petCandidates.push({ el: cls(nodes[i]), box: box(nodes[i]), chain: chain(nodes[i], 6) });
    }
    return {
      at: Date.now(),
      url: location.href,
      viewport: { w: w, h: h },
      pageFound: !!page,
      pageChain: page ? chain(page) : null,
      pageBox: page ? box(page) : null,
      petCandidates: petCandidates,
      stackedLayers: layers(),
      corners: {
        topLeft: atPoint(40, 40),
        topRight: atPoint(w - 40, 40),
        bottomRight: atPoint(w - 60, h - 60),
        bottomLeft: atPoint(60, h - 60),
        centre: atPoint(Math.round(w / 2), Math.round(h / 2)),
      },
      shadowHosts: (function () {
        var hosts = [];
        var all = document.querySelectorAll('*');
        for (var i = 0; i < all.length && hosts.length < 10; i++) {
          if (all[i].shadowRoot) hosts.push(cls(all[i]));
        }
        return hosts;
      })(),
    };
  }
  function post(payload) {
    fetch('api/memory-plus.diag', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(function () {});
  }
  var sent = false;
  var ticks = 0;
  function trySend() {
    if (sent) return;
    ticks += 1;
    if (ticks > 240) return;
    if (!document.querySelector('.gy-page')) return;
    sent = true;
    post(collect());
  }
  function boot() {
    trySend();
    var timer = setInterval(trySend, 500);
    setTimeout(function () { clearInterval(timer); }, 120000);
  }
  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot);
})();
`
