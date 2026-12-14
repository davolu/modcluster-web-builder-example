/* ModCluster Web Builder UI: vanilla JS, no build step. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var state = { job: null, es: null, files: {}, active: null, steps: {}, t0: 0, timer: null, previewUrl: null };

  var STEP_NAMES = {
    toolchain: "Checking Node.js", download: "Loading 9 tiny specialist models", runtime: "Preparing the runtime", install: "Preparing the Next.js template",
    plan: "Planning the app", data: "Writing schema and types", api: "Writing API routes", auth: "Adding login and sessions",
    pages: "Building pages and dashboard", ui: "Building tables and forms", assemble: "Assembling the project",
    "verify:prisma_validate": "Validating the Prisma schema", "verify:prisma_generate": "Generating the Prisma client",
    "verify:db_push": "Creating the SQLite database", "verify:seed": "Seeding sample data", "verify:tsc": "Type-checking",
    "verify:next_build": "Running next build", fix: "Fixing a build error", preview: "Starting live preview"
  };

  // ---------- landing ----------
  function status() {
    fetch("/api/status").then(function (r) { return r.json(); }).then(function (s) {
      var parts = [];
      parts.push(s.cached_models === s.total_models ? "All " + s.total_models + " tiny specialist models cached, builds run offline" :
        (s.cached_models + "/" + s.total_models + " tiny specialist models cached, the first build downloads the rest (about 570 MB, once)"));
      if (!s.node) parts.unshift("Node.js not found");
      else if (!s.api_key && s.cached_models < s.total_models) parts.unshift("Set MODCLUSTER_API_KEY to download the models");
      $("status-line").textContent = parts.join(" · ");
    }).catch(function () {});
  }
  document.querySelectorAll(".chip").forEach(function (c) {
    c.addEventListener("click", function () { $("hero-prompt").value = c.textContent; $("hero-prompt").focus(); });
  });
  $("hero-prompt").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("hero-form").requestSubmit(); }
  });
  $("side-prompt").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("side-form").requestSubmit(); }
  });
  $("hero-form").addEventListener("submit", function (e) { e.preventDefault(); start($("hero-prompt").value); });
  $("side-form").addEventListener("submit", function (e) { e.preventDefault(); start($("side-prompt").value); $("side-prompt").value = ""; });
  $("new-btn").addEventListener("click", function () {
    if (state.es) return;
    $("workspace").classList.add("hidden"); $("landing").classList.remove("hidden"); $("hero-prompt").value = ""; status();
  });

  // ---------- tabs ----------
  document.querySelectorAll(".tab").forEach(function (t) {
    t.addEventListener("click", function () { showTab(t.dataset.tab); });
  });
  function showTab(name) {
    document.querySelectorAll(".tab").forEach(function (t) { t.classList.toggle("active", t.dataset.tab === name); });
    $("preview-pane").classList.toggle("hidden", name !== "preview");
    $("code-pane").classList.toggle("hidden", name !== "code");
  }

  // ---------- chat ----------
  function say(text, who) {
    var d = document.createElement("div");
    d.className = "msg " + (who || "bot");
    d.textContent = text;
    $("chat").appendChild(d);
    d.scrollIntoView({ block: "nearest" });
    return d;
  }

  // ---------- progress feed ----------
  function fmt(ms) { return ms == null ? "" : ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s"; }
  function stepRow(key, label, model) {
    var s = state.steps[key];
    if (!s) {
      var li = document.createElement("li");
      li.className = "step pending";
      li.innerHTML = '<span class="ico"></span><span class="name"></span><span class="ms"></span>';
      $("steps").appendChild(li);
      s = state.steps[key] = { el: li, started: Date.now() };
    }
    s.el.querySelector(".name").innerHTML = "";
    s.el.querySelector(".name").appendChild(document.createTextNode(label));
    if (model) { var m = document.createElement("span"); m.className = "model"; m.textContent = model; s.el.querySelector(".name").appendChild(m); s.model = model; }
    else if (s.model) { var m2 = document.createElement("span"); m2.className = "model"; m2.textContent = s.model; s.el.querySelector(".name").appendChild(m2); }
    return s;
  }
  function setStep(key, status, label, model, ms, sub) {
    var s = stepRow(key, label || STEP_NAMES[key] || key, model);
    s.el.className = "step " + ({ start: "running", done: "done", cached: "done", error: "error" }[status] || "pending");
    s.el.querySelector(".ico").textContent = status === "done" || status === "cached" ? "\u2713" : status === "error" ? "!" : "";
    if (status === "start") s.started = Date.now();
    s.el.querySelector(".ms").textContent = status === "cached" ? "cached" : ms != null ? fmt(ms) : "";
    var old = s.el.querySelector(".sub-file"); if (old) old.remove();
    if (sub) { var f = document.createElement("span"); f.className = "sub-file"; f.textContent = sub; s.el.querySelector(".name").appendChild(f); }
    s.el.scrollIntoView({ block: "nearest" });
  }
  function tick() {
    $("elapsed").textContent = fmt(Date.now() - state.t0).replace(/\.\d s$/, " s");
    Object.keys(state.steps).forEach(function (k) {
      var s = state.steps[k];
      if (s.el.classList.contains("running")) s.el.querySelector(".ms").textContent = fmt(Date.now() - s.started);
    });
  }

  // ---------- file tree + code view ----------
  function addFile(path) {
    if (state.files[path]) return;
    state.files[path] = true;
    renderTree(path);
  }
  function renderTree(fresh) {
    var paths = Object.keys(state.files).sort(), tree = {};
    paths.forEach(function (p) {
      var node = tree; p.split("/").forEach(function (part, i, arr) {
        if (i === arr.length - 1) { node[part] = p; } else { node[part] = node[part] || {}; node = node[part]; }
      });
    });
    var host = $("tree"); host.innerHTML = "";
    (function walk(node, depth) {
      Object.keys(node).sort(function (a, b) {
        var da = typeof node[a] === "object", db = typeof node[b] === "object"; return da === db ? a.localeCompare(b) : da ? -1 : 1;
      }).forEach(function (name) {
        var v = node[name], row = document.createElement("div");
        row.style.paddingLeft = (6 + depth * 14) + "px";
        if (typeof v === "object") { row.className = "dir"; row.textContent = "\u25BE " + name + "/"; host.appendChild(row); walk(v, depth + 1); }
        else {
          row.className = "file" + (v === state.active ? " active" : "") + (v === fresh ? " new" : "");
          row.textContent = name; row.title = v;
          row.addEventListener("click", function () { openFile(v); });
          host.appendChild(row);
        }
      });
    })(tree, 0);
    $("file-count").textContent = paths.length ? paths.length + " files" : "";
  }
  function openFile(path) {
    if (!state.job) return;
    state.active = path; renderTree();
    $("code-path").textContent = path; showTab("code");
    fetch("/api/build/" + state.job + "/file?path=" + encodeURIComponent(path)).then(function (r) { return r.json(); }).then(function (d) {
      if (d.error) { $("code").textContent = d.error === "not found" ? "This file is written when the project is assembled." : d.error; return; }
      $("code").innerHTML = MiniHighlight.withLines(MiniHighlight.highlight(d.content, path));
    });
  }

  // ---------- build ----------
  function start(prompt) {
    prompt = (prompt || "").trim();
    if (!prompt || state.es) return;
    fetch("/api/build", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: prompt }) })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { alert(res.d.error || "Could not start the build"); return; }
        $("landing").classList.add("hidden"); $("workspace").classList.remove("hidden");
        reset(); state.job = res.d.id; state.t0 = Date.now();
        state.timer = setInterval(tick, 200);
        say(prompt, "user");
        state.thinking = say("On it. Planning your app...");
        listen(res.d.id);
      });
  }
  function reset() {
    $("steps").innerHTML = ""; $("tree").innerHTML = ""; $("file-count").textContent = ""; $("code").textContent = ""; $("code-path").textContent = "Pick a file from the tree";
    state.files = {}; state.steps = {}; state.active = null; state.dl = 0;
    $("preview").classList.add("hidden"); $("preview").removeAttribute("src"); $("preview-empty").classList.remove("hidden");
    $("preview-msg").textContent = "Your app will appear here once it compiles.";
    $("url-bar").classList.remove("live"); $("url-text").textContent = "Building..."; $("open-link").classList.add("hidden");
    showTab("preview");
  }
  function listen(id) {
    var es = state.es = new EventSource("/api/build/" + id + "/events");
    es.onmessage = function (m) { handle(JSON.parse(m.data)); };
    es.addEventListener("end", function () { finish(); });
    es.onerror = function () { if (es.readyState === 2) finish(); };
  }
  function finish() {
    if (state.es) { state.es.close(); state.es = null; }
    clearInterval(state.timer); tick();
  }
  function handle(ev) {
    var t = ev.type, st = ev.step;
    if (t === "step" && st === "download") {
      if (ev.status !== "start") state.dl += 1;
      var all = state.dl >= 9;
      setStep("download", all ? (ev.status === "cached" ? "cached" : "done") : "start", "Loading 9 tiny specialist models (" + state.dl + "/9)", null,
        null, all ? null : ev.model);
      return;
    }
    if (t === "step" && st === "verify") {
      setStep("verify:" + ev.name, ev.status, null, null, ev.ms);
      if (ev.status === "error") say("The " + ev.name.replace(/_/g, " ") + " step reported an error. The build fixer is on it.");
      return;
    }
    if (t === "step") {
      var key = st === "fix" ? "fix:" + Object.keys(state.steps).length : st;
      if (st === "fix" && ev.status !== "start") key = state.lastFix || key;
      if (st === "fix" && ev.status === "start") state.lastFix = key;
      setStep(key, ev.status, STEP_NAMES[st], ev.model, ev.status === "start" ? null : ev.ms, ev.status === "start" && ev.path ? ev.path : null);
      if (st === "plan" && ev.status === "done" && state.thinking) state.thinking.textContent = "Plan ready.";
      if (ev.files && st !== "assemble") ev.files.forEach(addFile);
      if (st === "assemble" && ev.files) ev.files.forEach(addFile);
      return;
    }
    if (t === "file") {
      if (ev.status === "start") setStep(st, "start", STEP_NAMES[st], ev.model, null, ev.path + (ev.part ? " #" + ev.part : ""));
      else addFile(ev.path);
      return;
    }
    if (t === "spec") {
      var s = ev.spec, lines = [s.title + (s.auth ? " (with login)" : "")];
      s.entities.forEach(function (e) { lines.push("\u2022 " + e.model + ": " + e.fields.join(", ")); });
      say("Here is the plan:\n" + lines.join("\n"));
      return;
    }
    if (t === "preview") {
      state.previewUrl = ev.url;
      $("preview-empty").classList.add("hidden"); $("preview").classList.remove("hidden"); $("preview").src = ev.url;
      $("url-bar").classList.add("live"); $("url-text").textContent = ev.url;
      $("open-link").href = ev.url; $("open-link").classList.remove("hidden");
      return;
    }
    if (t === "report") {
      if (ev.ok) say("Your app is ready: " + ev.files.length + " files, compiled with next build in " + fmt(Math.round(ev.wall_s * 1000)) +
        ". Click any file to read its code, or use the preview on the right.");
      else { say("The build stopped at " + (ev.stage || "an unknown step") + ". " + (ev.error ? ev.error.split("\n").slice(-6).join("\n") : ""), "err");
        $("preview-msg").textContent = "The app did not compile, so there is no preview. Try rephrasing the prompt."; $("url-text").textContent = "Build failed"; }
      return;
    }
    if (t === "error") {
      say(ev.message, "err");
      $("preview-msg").textContent = "The build could not run. See the message on the left.";
      $("url-text").textContent = "Build failed";
      Object.keys(state.steps).forEach(function (k) { var s = state.steps[k]; if (s.el.classList.contains("running")) setStep(k, "error"); });
    }
  }
  status();
})();
