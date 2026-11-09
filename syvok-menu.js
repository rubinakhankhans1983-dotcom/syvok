/* Syvok Round-2 cleanup (Nov 8, 2026) — menu + CTA click handling.
 *
 * The site is a single-page build whose menu items and CTAs pointed at "#"
 * or non-existent pages. This script (loaded by index.html) wires them to
 * the site's OWN mechanisms — it does not touch any animation code:
 *
 *  - Menu section links (href="#hero-section", "#vision-section", etc.):
 *    intercepted in the capture phase (so Next's TransitionLink/router never
 *    navigates), then the site's own "syvok-scroll-to" custom event is
 *    dispatched, which the site's Lenis integration already listens for.
 *    The menu is then closed by clicking the MENU toggle button.
 *  - CTA links (href="#syvok-contact"): intercepted the same way, then the
 *    header's "LET'S TALK" button is clicked, which opens the existing
 *    inquiry popup exactly as if the user had pressed it.
 *  - Logo (href="/"): intercepted and scrolled to the top (#hero-section)
 *    instead of triggering a page transition/reload.
 */
(function () {
  var SECTIONS = [
    '#hero-section', '#vision-section', '#keyfacts-section',
    '#work-section', '#syvok-services', '#testimonials',
    '#showcase', '#site-footer'
  ];

  function openPopup() {
    var btns = document.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (t.indexOf("let's talk") !== -1 || t.indexOf('lets talk') !== -1) {
        btns[i].click();
        return true;
      }
    }
    return false;
  }

  function closeMenu() {
    // The MENU toggle is a DIV.main-toggle (not a <button>). A menu link
    // can only be clicked while the menu is open, so clicking the toggle
    // always closes it here. There are separate desktop/mobile toggles;
    // the visible one is the one whose panel is open.
    var burger = document.querySelector('.main__humburger');
    var tog = burger && burger.closest('.main-toggle');
    if (tog) { tog.click(); return; }
    // fallback: click any visible .main-toggle
    var toggles = document.querySelectorAll('.main-toggle');
    for (var i = 0; i < toggles.length; i++) {
      var r = toggles[i].getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { toggles[i].click(); return; }
    }
  }

  function scrollToSection(target) {
    window.dispatchEvent(new CustomEvent('syvok-scroll-to', {
      detail: { target: target, offset: 0 }
    }));
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('a') : null;
    if (!el) return;
    var href = el.getAttribute('href');
    if (!href) return;

    if (href === '#syvok-contact') {
      ev.preventDefault();
      ev.stopPropagation();
      openPopup();
      return;
    }
    if (SECTIONS.indexOf(href) !== -1) {
      ev.preventDefault();
      ev.stopPropagation();
      scrollToSection(href);
      closeMenu();
      return;
    }
    if (href === '/') {
      ev.preventDefault();
      ev.stopPropagation();
      scrollToSection('#hero-section');
      return;
    }
  }, true); // capture phase: runs before React/Next's handlers
})();
