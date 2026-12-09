// Runs in <head>, before anything is painted: the main process puts the saved theme in the address
// (index.html?theme=...), and this puts it on <html> so that not a single frame is drawn in another theme.
// The app bundle applies the theme again once it has loaded (src/renderer/theme.ts).
(function () {
  var m = /[?&]theme=(hazard-dark|hazard-light)(?:&|$)/.exec(location.search);
  if (m) document.documentElement.dataset.theme = m[1];
  var l = /[?&]lang=(en)(?:&|$)/.exec(location.search);
  if (l) { document.documentElement.dataset.lang = 'en'; document.documentElement.lang = 'en'; }
})();
