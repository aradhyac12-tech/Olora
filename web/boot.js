// Runs before the first paint: applies the saved look and tells the stylesheet a signed-in person is arriving, so the public page never flashes.
(function () {
  try {
    var d = document.documentElement, t = localStorage.getItem('olora.theme');
    if (t === 'light' || t === 'dark') d.setAttribute('data-theme', t);
    if (localStorage.getItem('olora.motion') === 'reduce') d.setAttribute('data-motion', 'reduce');
    var s = JSON.parse(localStorage.getItem('wcim.session') || 'null');
    if (s && s.userId && (s.token || s.cookie)) d.classList.add('boot-in');
  } catch (e) { /* the app decides once it has loaded */ }
}());
