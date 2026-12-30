/* Dec 28: adds "Consent records" to the admin side menu (under People & mail) without touching assets/admin.js. */
(function () {
  'use strict';
  function add() {
    var nav = document.querySelector('#side .nav');
    if (!nav) return false;
    if (nav.querySelector('[data-extra="consents"]')) return true;
    var a = document.createElement('a');
    a.href = '/consents';
    a.setAttribute('data-extra', 'consents');
    a.innerHTML = '<svg aria-hidden="true"><use href="#i-shield"/></svg><span>Consent records</span>';
    var heads = nav.querySelectorAll('h5'), before = null;
    for (var i = 0; i < heads.length; i++) if (heads[i].textContent.trim() === 'System') { before = heads[i]; break; }
    if (before) nav.insertBefore(a, before); else nav.appendChild(a);
    return true;
  }
  var tries = 0, t = setInterval(function () { if (add() || ++tries > 200) clearInterval(t); }, 150);
})();
