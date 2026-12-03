/**
 * Diagnostic snippet injected into the served page.
 *
 * The 光忆 view has failed at the transport layer three times in a row: first 404 (wrong
 * protocol), then ERR_CONNECTION_REFUSED (missing port), now `Failed to fetch`. Each time
 * the fix was a guess about what the page can reach. This script stops guessing: it walks
 * the origin candidates, performs one request per candidate, and reports which one actually
 * answers — so the rule-based resolver in `client.js` can be rewritten from evidence.
 *
 * Posts once per page load to `/api/memory-plus.diag`; the Host stores it at
 * `~/.dsh-memory/_meta/diag.json`.
 */
export const DIAG_SCRIPT = `
(function () {
  if (window.__gyDiagInstalled) return;
  window.__gyDiagInstalled = true;

  function candidates() {
    var out = [];
    var push = function (label, value) {
      if (typeof value === 'string' && /^https?:\\/\\//.test(value)) out.push({ label: label, origin: value });
    };
    push('injected', window.__GY_MEMORY_API_ORIGIN__);
    var boot = window.__DSH_BOOT__;
    if (boot) {
      push('boot.origin', boot.origin);
      push('boot.apiOrigin', boot.apiOrigin);
      push('boot.baseUrl', boot.baseUrl);
      push('boot.url', boot.url);
    }
    push('location.origin', location.origin);
    if (location.port) {
      push('location.host', location.protocol + '//' + location.host);
    }
    return out;
  }

  function probe(origin) {
    var url = origin.replace(/\\/$/, '') + '/api/memory-plus.overview';
    var startedAt = Date.now();
    return fetch(url, { credentials: 'include', headers: { accept: 'application/json' } })
      .then(function (response) {
        return {
          url: url,
          ok: response.ok,
          status: response.status,
          elapsedMs: Date.now() - startedAt,
          body: null,
        };
      })
      .catch(function (error) {
        return {
          url: url,
          ok: false,
          status: 0,
          elapsedMs: Date.now() - startedAt,
          error: String((error && error.message) || error),
        };
      });
  }

  // The page's own WebSocket is proof of the real listener host and port.
  function socketHint() {
    try {
      var entries = performance.getEntriesByType('resource');
      for (var i = entries.length - 1; i >= 0; i--) {
        var name = entries[i].name;
        if (name.indexOf('ws://') === 0 || name.indexOf('wss://') === 0) return name;
      }
    } catch (e) {}
    return null;
  }

  function collect(probes) {
    var page = document.querySelector('.gy-page');
    return {
      at: Date.now(),
      url: location.href,
      origin: location.origin,
      injected: window.__GY_MEMORY_API_ORIGIN__ || null,
      bootKeys: window.__DSH_BOOT__ ? Object.keys(window.__DSH_BOOT__) : null,
      socketHint: socketHint(),
      pageFound: !!page,
      probes: probes,
      userAgent: navigator.userAgent,
    };
  }

  function post(payload) {
    var origin = window.__GY_MEMORY_API_ORIGIN__;
    if (typeof origin !== 'string' || !/^https?:\\/\\//.test(origin)) return;
    fetch(origin.replace(/\\/$/, '') + '/api/memory-plus.diag', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(function () {});
  }

  var sent = false;
  function run() {
    if (sent) return;
    if (!document.querySelector('.gy-page')) return;
    sent = true;
    var list = candidates();
    var unique = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      if (seen[list[i].origin]) continue;
      seen[list[i].origin] = true;
      unique.push(list[i]);
    }
    Promise.all(unique.map(function (entry) {
      return probe(entry.origin).then(function (result) {
        result.label = entry.label;
        return result;
      });
    })).then(function (probes) {
      post(collect(probes));
    });
  }
  function boot() {
    var timer = setInterval(run, 500);
    setTimeout(function () { clearInterval(timer); }, 120000);
    run();
  }
  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot);
})();
`
