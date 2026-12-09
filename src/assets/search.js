// Client-side search over a JSON index built at publish time.
// Results are built with DOM methods (textContent), never innerHTML, so page
// content cannot inject markup.
(function () {
  var params = new URLSearchParams(window.location.search);
  var query = (params.get("q") || "").trim();
  var status = document.getElementById("search-status");
  var list = document.getElementById("search-results");
  var input = document.getElementById("q");
  if (input) input.value = query;
  if (!query || !status || !list) return;

  var indexUrl = document.querySelector('link[rel="stylesheet"]').getAttribute("href").replace(/site\.css$/, "search-index.json");
  status.textContent = "Searching…";

  fetch(indexUrl, { credentials: "same-origin" })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (pages) { show(search(pages, query)); })
    .catch(function () { status.textContent = "Search is not available right now. Use the menu to browse."; });

  function terms(q) {
    return q.toLowerCase().split(/\s+/).filter(function (t) { return t.length > 1; }).slice(0, 8);
  }

  function search(pages, q) {
    var ts = terms(q);
    if (!ts.length) return [];
    var phrase = q.toLowerCase();
    return pages
      .map(function (p) {
        var t = p.t.toLowerCase(), h = (p.h || "").toLowerCase(), x = p.x.toLowerCase();
        var score = 0, all = true;
        ts.forEach(function (term) {
          var hit = false;
          if (t.indexOf(term) > -1) { score += 10; hit = true; }
          if (h.indexOf(term) > -1) { score += 4; hit = true; }
          var n = count(x, term);
          if (n) { score += Math.min(n, 10); hit = true; }
          if (!hit) all = false;
        });
        if (t.indexOf(phrase) > -1) score += 15;
        else if (x.indexOf(phrase) > -1) score += 5;
        return { page: p, score: all ? score : 0 };
      })
      .filter(function (r) { return r.score > 0; })
      .sort(function (a, b) { return b.score - a.score; })
      .slice(0, 30);
  }

  function count(text, term) {
    var n = 0, i = text.indexOf(term);
    while (i > -1 && n < 50) { n++; i = text.indexOf(term, i + term.length); }
    return n;
  }

  function snippet(text, ts) {
    var lower = text.toLowerCase(), at = -1;
    for (var i = 0; i < ts.length && at < 0; i++) at = lower.indexOf(ts[i]);
    if (at < 0) return text.slice(0, 180) + (text.length > 180 ? "…" : "");
    var start = Math.max(0, at - 70);
    return (start ? "…" : "") + text.slice(start, start + 200).trim() + (start + 200 < text.length ? "…" : "");
  }

  function show(results) {
    list.textContent = "";
    status.textContent = results.length
      ? results.length + (results.length === 1 ? " result" : " results") + " for “" + query + "”"
      : "No results for “" + query + "”. Try fewer or different words.";
    var ts = terms(query);
    results.forEach(function (r) {
      var li = document.createElement("li");
      var a = document.createElement("a");
      a.href = r.page.u;
      a.textContent = r.page.t;
      li.appendChild(a);
      if (r.page.s) {
        var s = document.createElement("p");
        s.className = "result-section";
        s.textContent = r.page.s;
        li.appendChild(s);
      }
      var p = document.createElement("p");
      p.className = "result-snippet";
      p.textContent = snippet(r.page.x, ts);
      li.appendChild(p);
      list.appendChild(li);
    });
  }
})();
