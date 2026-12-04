/**
 * Diagnostic snippet injected into the served page.
 *
 * The view's transport has failed at every layer in turn (wrong protocol, missing port,
 * CORS). The remaining question is authentication: the shared `/api` carrier answers 401
 * before a plugin route runs, and a 401 carries no CORS headers, so the browser can only
 * report `Failed to fetch`.
 *
 * This reports, from inside the page, whether the session cookie that the carrier expects
 * is even visible, what the injected origin is, and what each candidate origin answers.
 * Stored at `~/.dsh-memory/_meta/diag.json`.
 */
export const DIAG_SCRIPT = `
(function () {
  if (window.__gyDiagInstalled) return;
  window.__gyDiagInstalled = true;

  function originCandidates() {
    var out = [];
    var seen = {};
    var push = function (label, value) {
      if (typeof value !== 'string' || !/^https?:\\/\\//.test(value)) return;
      var key = value.replace(/\\/$/, '');
      if (seen[key]) return;
      seen[key] = true;
      out.push({ label: label, origin: key });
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
    return out;
  }

  /** Cookies visible to this document: the carrier's session cookie should be among them. */
  function cookieReport() {
    try {
      var raw = document.cookie || '';
      var names = raw === '' ? [] : raw.split(';').map(function (part) {
        return part.split('=')[0].trim();
      });
      return {
        readable: true,
        count: names.length,
        names: names,
        hasDshAuth: names.some(function (name) { return name.indexOf('dsh-auth-') === 0; }),
      };
    } catch (error) {
      return { readable: false, error: String(error && error.message) };
    }
  }

  function probe(origin) {
    var url = origin + '/api/memory-plus.overview';
    var startedAt = Date.now();
    return fetch(url, { credentials: 'include', headers: { accept: 'application/json' } })
      .then(function (response) {
        return { url: url, status: response.status, ok: response.ok, type: response.type, elapsedMs: Date.now() - startedAt };
      })
      .catch(function (error) {
        return { url: url, status: 0, ok: false, error: String((error && error.message) || error), elapsedMs: Date.now() - startedAt };
      });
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
    var list = originCandidates();
    Promise.all(list.map(function (entry) {
      return probe(entry.origin).then(function (result) {
        result.label = entry.label;
        return result;
      });
    })).then(function (probes) {
      post({
        at: Date.now(),
        url: location.href,
        origin: location.origin,
        injected: window.__GY_MEMORY_API_ORIGIN__ || null,
        cookies: cookieReport(),
        userAgent: navigator.userAgent,
        probes: probes,
      });
    });
  }
  function boot() {
    run();
    var timer = setInterval(run, 500);
    setTimeout(function () { clearInterval(timer); }, 120000);
  }
  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot);
})();
`
