/* mini-highlight: a tiny, dependency-free syntax highlighter for TS/TSX/JS, JSON, CSS and Prisma. MIT. */
(function (root) {
  "use strict";
  var KW = "import export from default function return const let var if else for while do switch case break continue new class extends interface type enum async await try catch finally throw typeof instanceof in of as satisfies implements public private protected readonly static void null undefined true false this super yield keyof declare namespace module require";
  var PRISMA_KW = "model generator datasource enum true false env";
  var TYPES = "string number boolean any unknown never object Promise Record Date Array String Int Float Boolean DateTime Json BigInt Decimal Bytes";
  function set(s) { var o = {}; s.split(" ").forEach(function (w) { o[w] = 1; }); return o; }
  var K = set(KW), PK = set(PRISMA_KW), T = set(TYPES);
  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function span(c, s) { return '<span class="tok-' + c + '">' + esc(s) + "</span>"; }
  function lang(path) {
    if (/\.(json)$/.test(path)) return "json";
    if (/\.(css)$/.test(path)) return "css";
    if (/\.prisma$/.test(path)) return "prisma";
    return "js";
  }
  var RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d[\d_.]*\b)|(@{1,2}[A-Za-z_][\w.]*)|([A-Za-z_$][\w$]*)|(\s+)|([\s\S])/g;
  function highlight(code, path) {
    var l = lang(path || ""), out = "", m, prevDot = false;
    RE.lastIndex = 0;
    while ((m = RE.exec(code))) {
      if (m[1] !== undefined) { if (m[1][0] === "#" && l !== "css") { out += esc(m[1]); } else out += span("c", m[1]); }
      else if (m[2] !== undefined) out += span(l === "json" && /^\s*:/.test(code.slice(RE.lastIndex)) ? "a" : "s", m[2]);
      else if (m[3] !== undefined) out += span("n", m[3]);
      else if (m[4] !== undefined) out += span(l === "css" || l === "prisma" ? "k" : "f", m[4]);
      else if (m[5] !== undefined) {
        var w = m[5], next = code.slice(RE.lastIndex, RE.lastIndex + 1);
        if (l === "prisma" ? PK[w] : K[w]) out += span("k", w);
        else if (T[w]) out += span("t", w);
        else if (next === "(") out += span("f", w);
        else if (/^[A-Z]/.test(w)) out += span("t", w);
        else if (prevDot) out += span("a", w);
        else out += esc(w);
      }
      else if (m[6] !== undefined) out += m[6];
      else out += /[{}()[\];,]/.test(m[7]) ? esc(m[7]) : span("p", m[7]);
      prevDot = m[7] === ".";
    }
    return out;
  }
  function withLines(html) {
    return html.split("\n").map(function (line, i) { return '<span class="ln">' + (i + 1) + "</span>" + line; }).join("\n");
  }
  root.MiniHighlight = { highlight: highlight, withLines: withLines };
})(window);
