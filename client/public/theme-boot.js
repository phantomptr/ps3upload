/* The theme before the first paint, so that a light one does not start with a dark flash. src/theme.ts has
 * the real logic. */
(function (w, d) {
  "use strict";
  try {
    var t = w.localStorage.getItem("ps3upload.theme") || "system";
    if (t === "system") t = w.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    if (t !== "dark") d.documentElement.setAttribute("data-theme", t);
  } catch (e) {
    /* no storage: dark */
  }
})(window, document);
