/*
 * Static-hosting shim for the NESS dashboard.
 * The real app.js talks to a FastAPI backend at /api/*. On GitHub Pages there is
 * no backend, so we intercept fetch() and serve the embedded demo fixtures
 * (window.__NESS_FIXTURES__). GET endpoints return captured data; POST mutations
 * resolve with a benign success so buttons never throw. Read-only by design.
 */
(function () {
  var F = window.__NESS_FIXTURES__ || {};
  var realFetch = window.fetch ? window.fetch.bind(window) : null;

  function json(data, status) {
    return new Response(JSON.stringify(data == null ? {} : data), {
      status: status || 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // pull the /api/... path regardless of absolute/relative/origin form
  function apiPath(url) {
    var s = String(url);
    var i = s.indexOf("/api/");
    return i === -1 ? null : s.slice(i);
  }

  function route(method, path) {
    var seg = path.split("?")[0].split("/").filter(Boolean); // ['api','clients','brand-02',...]
    method = (method || "GET").toUpperCase();

    if (method === "GET") {
      if (path.indexOf("/api/health") === 0) return F.health;
      if (path.indexOf("/api/queue") === 0) return F.queue;
      if (path.indexOf("/api/sent") === 0) return F.sent;
      if (seg[1] === "clients") {
        if (seg.length === 2) return F.clients;            // /api/clients
        var id = decodeURIComponent(seg[2] || "");
        if (seg[3] === "knowledge")                        // /api/clients/{id}/knowledge
          return (F.knowledgeById || {})[id] || { available: false, client_id: id, sections: [] };
        return (F.clientsById || {})[id] || { error: "not_found" }; // /api/clients/{id}
      }
      if (seg[1] === "meetings" && seg[2] === "jobs")      // polling a meeting job
        return { ok: true, status: "done", job_id: seg[3] || "demo", topics: [] };
    }

    // mutations + everything else: benign success (demo is read-only)
    return { ok: true, demo: true };
  }

  window.fetch = function (input, init) {
    var url = (input && input.url) ? input.url : input;
    var path = apiPath(url);
    if (path == null) {
      // not an API call (fonts, assets) -> real network if available
      if (realFetch) return realFetch(input, init);
      return Promise.resolve(json({}, 200));
    }
    var method = (init && init.method) || (input && input.method) || "GET";
    try {
      return Promise.resolve(json(route(method, path), 200));
    } catch (e) {
      return Promise.resolve(json({ ok: true, demo: true }, 200));
    }
  };
})();
