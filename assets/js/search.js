window.Takitsubo.register(function (page) {
/* エピソード一覧: 検索 + タグ絞り込み + 並び替え */
return (function () {
  var state = { q: "", tag: "all", sort: "relevance" };
  var listEl = document.getElementById("list");
  var countEl = document.getElementById("count");
  var emptyEl = document.getElementById("empty");
  var input = document.getElementById("q");
  var clearBtn = document.getElementById("qClear");
  var sortEl = document.getElementById("sort");
  if (!listEl || !input) return;
  var episodes = null;
  var norm = window.Takitsubo.searchKey;
  var filters = Array.from(document.querySelectorAll(".filter-btn[data-tag]"));

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function jd(iso) { return iso.replace(/-/g, "."); }

  // 正規化はデータ取得時に一度だけ。別々のゲーム名をまたぐ部分一致も防ぐ。
  function indexEpisode(e, aliases) {
    return {
      episode: e,
      title: norm(e.title),
      tags: e.tags.map(norm),
      games: e.games.map(function (name) {
        var names = Object.hasOwn(aliases, name) ? aliases[name] : [];
        return { name: name, key: norm(name), aliases: names.map(norm) };
      })
    };
  }

  function match(item, kw, number) {
    var e = item.episode;
    if (state.tag !== "all" && !e.tags.includes(state.tag)) return null;
    if (number !== null) return e.number === number ? { episode: e, rank: 0 } : null;
    if (!kw || item.title.includes(kw) || ("#" + e.number).includes(kw)) return { episode: e, rank: 0 };
    if (item.tags.some(function (tag) { return tag.includes(kw); })) return { episode: e, rank: 1 };
    var games = item.games.filter(function (game) {
      return game.key.includes(kw) || game.aliases.includes(kw);
    });
    return games.length ? { episode: e, rank: 2, games: games } : null;
  }

  // 検索状態をURLに反映(共有・ブックマーク可能に)。履歴は汚さない
  function syncUrl() {
    var p = new URLSearchParams();
    if (state.q) p.set("q", state.q);
    if (state.tag !== "all") p.set("tag", state.tag);
    if (state.sort !== "relevance") p.set("sort", state.sort);
    var qs = p.toString();
    history.replaceState(history.state, "", location.pathname + (qs ? "?" + qs : "") + location.hash);
  }

  function render() {
    clearBtn.hidden = state.q.length === 0;
    syncUrl();
    if (!episodes) return; // 取得中・失敗時に「0件」で案内を上書きしない
    var kw = norm(state.q);
    var explicit = /^(?:#(\d+)|第(\d+)回)$/.exec(kw);
    var number = explicit ? Number(explicit[1] || explicit[2]) : null;
    var out = episodes.map(function (item) { return match(item, kw, number); }).filter(Boolean);
    out.sort(function (a, b) {
      if (state.sort === "relevance" && a.rank !== b.rank) return a.rank - b.rank;
      var delta = a.episode.number - b.episode.number;
      return state.sort === "old" ? delta : -delta;
    });

    countEl.textContent = "全" + episodes.length + "回中 " + out.length + "件";
    emptyEl.style.display = out.length ? "none" : "block";
    listEl.innerHTML = out.map(function (result) {
      var e = result.episode;
      var tags = e.tags.slice(0, 2).map(function (t) {
        return '<a class="tag" href="./?tag=' + esc(encodeURIComponent(t)) + '">' + esc(t) + '</a>';
      }).join("");
      var art = e.image
        ? '<img class="ep-card-img" src="../' + esc(e.image) + '" alt="" loading="lazy" width="800" height="800">'
        : '<span class="ep-card-img ep-card-num">#' + e.number + "</span>";
      // タイトルに無い語でヒットした回は、当たったゲーム名を明示して分かりやすく
      var reason = "";
      if (result.games) {
        var gs = result.games.slice(0, 2).map(function (game) {
          return '<span class="mg">' + esc(game.name) + "</span>";
        }).join("");
        reason = '<span class="ep-match">🎮 この回で話題に: ' + gs + "</span>";
      }
      return '<div class="ep-card">' + art +
        '<div class="ep-card-body"><a class="ep-title ep-card-link" href="' + e.number + '.html">' + esc(e.title) + "</a>" +
        '<span class="ep-meta"><span class="ep-hash">#' + e.number + "</span>" + jd(e.date) + tags + "</span>" +
        reason + "</div></div>";
    }).join("");
  }

  input.addEventListener("input", function (ev) { state.q = ev.target.value; render(); });
  clearBtn.addEventListener("click", function () {
    state.q = ""; input.value = ""; input.focus(); render();
  });
  sortEl.addEventListener("change", function (ev) { state.sort = ev.target.value; render(); });
  filters.forEach(function (b) {
    b.addEventListener("click", function () {
      state.tag = b.dataset.tag;
      window.Takitsubo.setFilter(filters, "tag", state.tag);
      render();
    });
  });

  // 「/」キーで検索欄にフォーカス(入力中は除く)
  page.listen(document, "keydown", function (ev) {
    if (ev.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
      ev.preventDefault();
      input.focus();
    }
  });

  // URLパラメータで初期状態を復元(?q= / ?tag= / ?sort=)
  var params = new URLSearchParams(location.search);
  if (params.get("q")) { state.q = params.get("q"); input.value = state.q; }
  if (params.get("sort") && ["relevance", "new", "old"].indexOf(params.get("sort")) !== -1) {
    state.sort = params.get("sort");
    sortEl.value = state.sort;
  }
  var tag = params.get("tag");
  if (filters.some(function (b) { return b.dataset.tag === tag; })) state.tag = tag;
  window.Takitsubo.setFilter(filters, "tag", state.tag);
  clearBtn.hidden = !state.q;
  countEl.textContent = "読み込み中…";

  return fetch("../data/search.json?v=" + listEl.dataset.version, { signal: page.signal })
    .then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    })
    .then(function (d) {
      if (page.signal.aborted) return;
      episodes = d.episodes.map(function (e) { return indexEpisode(e, d.gameAliases || {}); });
      render();
    })
    .catch(function () {
      if (page.signal.aborted) return;
      countEl.textContent = "";
      listEl.innerHTML = '<p style="color:var(--faint);text-align:center;">エピソードの読み込みに失敗しました。ページを再読み込みしてください。</p>';
    });
})();

});
