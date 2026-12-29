(function () {
  'use strict';
  var D = document, $ = function (s) { return D.querySelector(s); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  var PUR = { signup: 'Account created', login: 'Signed in', age_18plus: '18+ confirmed', hire: 'Hire request', ticket: 'Support ticket', checkout: 'Checkout / payment' };
  var METH = { tick: 'Ticked the box', scroll_agree: 'Read to the end and agreed', google_continue: 'Continued with Google', dob_checked: 'Date of birth checked' };
  var q = '', purpose = '', items = [], more = false, busy = false, timer = 0;
  function when(ms) { return new Date(+ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }); }
  function ver(v) { var m = /^pages@(\d+)$/.exec(String(v || '')); return m ? new Date(+m[1]).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : 'Original text'; }
  function url(before, csv) {
    return '/api/admin/consents?q=' + encodeURIComponent(q) + '&purpose=' + encodeURIComponent(purpose) + (before ? '&before=' + before : '') + (csv ? '&format=csv' : '');
  }
  function load(before) {
    if (busy) return; busy = true;
    $('#csv').href = url(0, true);
    fetch(url(before), { credentials: 'same-origin' }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: 'Something went wrong' }; }).then(function (j) { j._s = r.status; return j; });
    }).then(function (j) {
      busy = false;
      if (j._s === 403 || j._s === 401) { $('#list').innerHTML = '<p class="err">Please open the <a href="/admin" style="color:#2BF5C0">Admin panel</a>, sign in (and enter your 2-step code), then come back to this page.</p>'; $('#sum').innerHTML = ''; $('#more').classList.add('hidden'); return; }
      if (!j.ok) { $('#list').innerHTML = '<p class="err">' + esc(j.error || 'Could not load the records.') + '</p>'; return; }
      items = before ? items.concat(j.items) : j.items; more = !!j.more;
      if (!before) {
        var chips = '<span class="chip">Total records: <b>' + j.total + '</b></span><span class="chip">People: <b>' + j.people + '</b></span>';
        Object.keys(PUR).forEach(function (k) { if (j.counts[k]) chips += '<span class="chip">' + esc(PUR[k]) + ': <b>' + j.counts[k] + '</b></span>'; });
        $('#sum').innerHTML = chips;
      }
      draw();
    }).catch(function () { busy = false; $('#list').innerHTML = '<p class="err">You seem to be offline. Please try again.</p>'; });
  }
  function draw() {
    if (!items.length) { $('#list').innerHTML = '<p class="muted">No records found.</p>'; $('#more').classList.add('hidden'); return; }
    $('#list').innerHTML = items.map(function (r) {
      return '<div class="rec"><div class="t"><b>' + esc(PUR[r.purpose] || r.purpose) + '</b><span class="muted">' + esc(when(r.at)) + '</span></div>' +
        '<div class="m">' + esc(r.email || '(no email)') + (r.ref ? ' · ' + esc(r.ref) : '') + '</div>' +
        '<div class="m">' + esc(METH[r.method] || r.method || '') + ' · Terms and Privacy text saved on ' + esc(ver(r.doc_version)) + '</div></div>';
    }).join('');
    $('#more').classList.toggle('hidden', !more);
  }
  D.addEventListener('DOMContentLoaded', function () {
    $('#q').addEventListener('input', function () { clearTimeout(timer); var v = this.value; timer = setTimeout(function () { q = v.trim(); load(0); }, 350); });
    $('#p').addEventListener('change', function () { purpose = this.value; load(0); });
    $('#more').addEventListener('click', function () { if (items.length) load(items[items.length - 1].id); });
    load(0);
  });
})();
