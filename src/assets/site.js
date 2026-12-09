// Small-screen menu toggle. Without JavaScript the menu is simply always shown.
(function () {
  document.documentElement.classList.add("js");
  var button = document.querySelector(".menu-button");
  var sidebar = document.querySelector(".sidebar");
  if (!button || !sidebar) return;
  button.hidden = false;
  button.addEventListener("click", function () {
    var open = sidebar.classList.toggle("nav-open");
    button.setAttribute("aria-expanded", String(open));
    button.textContent = open ? "Close" : "Menu";
  });
  // Show the button only where the layout needs it.
  var mq = window.matchMedia("(max-width: 900px)");
  function sync() { button.hidden = !mq.matches; }
  mq.addEventListener ? mq.addEventListener("change", sync) : mq.addListener(sync);
  sync();
})();
