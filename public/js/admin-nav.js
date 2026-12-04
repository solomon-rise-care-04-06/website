// Small extras for the grouped staff navigation (views/admin/navigation.ejs).
// Michael, Dec 2026. Progressive enhancement only: the groups are native
// <details>, so without this file they still open and close with a click,
// Enter or Space. This adds:
//   - one menu open at a time (opening a group closes the others in the
//     same nav), so two panels never overlap on a laptop;
//   - Escape closes the open group and puts focus back on its button
//     (otherwise a keyboard user has no quick way out of an open panel);
//   - a click outside the nav closes any open group.
// No framework, no build step, a few hundred bytes: the admin site is used
// over slow, paid mobile data.
(function () {
  if (window.srcaAdminNav) return; // the partial can appear twice on a page
  window.srcaAdminNav = true;

  var groups = function () { return document.querySelectorAll('details.admin-nav-group'); };

  document.addEventListener('toggle', function (event) {
    var opened = event.target;
    if (!opened.matches || !opened.matches('details.admin-nav-group') || !opened.open) return;
    var nav = opened.closest('nav');
    groups().forEach(function (other) {
      if (other !== opened && other.open && other.closest('nav') === nav) other.open = false;
    });
  }, true); // 'toggle' doesn't bubble; capture sees it anyway

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    var open = event.target.closest && event.target.closest('details.admin-nav-group[open]');
    if (!open) open = Array.prototype.find.call(groups(), function (g) { return g.open && g.offsetParent !== null; });
    if (!open) return;
    open.open = false;
    open.querySelector('summary').focus();
  });

  document.addEventListener('click', function (event) {
    groups().forEach(function (g) { if (g.open && !g.contains(event.target)) g.open = false; });
    // Admin tables: mark the row last clicked (styled in admin.css).
    var row = event.target.closest && event.target.closest('.admin-main .srca-table tbody tr');
    if (!row) return;
    var old = row.closest('tbody').querySelectorAll('tr.is-selected');
    for (var i = 0; i < old.length; i += 1) old[i].classList.remove('is-selected');
    row.classList.add('is-selected');
  });
}());
