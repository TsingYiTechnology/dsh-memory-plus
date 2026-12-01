/**
 * Diagnostic snippet injected into the served page.
 *
 * It answers one question that cannot be answered from the Host side: when the 光忆 page
 * covers something, *what is actually on top of it*. It reports the live stacking chain,
 * the computed styles of the portal parent, and `elementsFromPoint` at the centre of the
 * desktop pet — which names the covering element outright.
 *
 * Posts once per page load to the authenticated `/api/memory-plus.diag` route, which
 * stores the payload in `~/.dsh-memory/_meta/diag.json`.
 */
export const DIAG_SCRIPT = `
(function () {
  function cls(el) {
    var name = typeof el.className === 'string' ? el.className : '';
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (name ? '.' + name.split(/\\s+/).slice(0, 2).join('.') : '');
  }
  function box(el) {
    try {
      var r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    } catch (e) { return null; }
  }
  function chain(el) {
    var out = [];
    for (var node = el; node && node.nodeType === 1 && out.length < 8; node = node.parentElement) {
      var s = getComputedStyle(node);
      out.push({ el: cls(node), position: s.position, zIndex: s.zIndex, transform: s.transform === 'none' ? null : 'yes', isolation: s.isolation, opacity: s.opacity, contain: s.contain });
    }
    return out;
  }
  function send() {
    try {
      var page = document.querySelector('.gy-page');
      var pet = document.querySelector('[class*="dsh-pet-root"]') || document.querySelector('[class*="dsh-pet"]');
      var stack = [];
      if (pet) {
        var r = pet.getBoundingClientRect();
        var els = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        stack = els.slice(0, 8).map(function (el) {
          var s = getComputedStyle(el);
          return { el: cls(el), position: s.position, zIndex: s.zIndex, box: box(el) };
        });
      }
      var payload = {
        at: Date.now(),
        url: location.href,
        viewport: { w: innerWidth, h: innerHeight },
        pageFound: !!page,
        pageChain: page ? chain(page) : null,
        pageBox: page ? box(page) : null,
        petFound: !!pet,
        petChain: pet ? chain(pet) : null,
        petBox: pet ? box(pet) : null,
        stackAtPet: stack,
        bodyChildren: Array.prototype.map.call(document.body.children, function (el) { return cls(el); }),
        rootChildren: (function () {
          var root = document.getElementById('root');
          return root ? Array.prototype.map.call(root.children, function (el) { return cls(el); }) : null;
        })(),
      };
      fetch('api/memory-plus.diag', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e) {}
  }
  if (document.readyState === 'complete') setTimeout(send, 900);
  else window.addEventListener('load', function () { setTimeout(send, 900); });
})();
`
