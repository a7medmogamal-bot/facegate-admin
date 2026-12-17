/* FaceGate — admin site
   One teacher's own data: his students, their month, their money, and the
   faces the camera could not place. Every read and write goes through a
   store built on his account, so nothing here can reach another teacher.
*/

(function () {
  'use strict';

  var A = window.FaceGateAuth;
  var session = A.requireSession();     // sends back to login if not signed in
  if (!session) return;
  A.watchFirebase();                    // and Firebase has the last word on it

  var S = window.FaceGateStore;
  var store = new S.LocalStore(session.accountId, session.accountName);

  /* The Firebase mirror, if a project is configured. The store stays the thing
     every screen reads; the mirror only copies it, so a dead network shows a
     teacher his own data and a warning, never an empty page. */
  var sync = null;
  var fb = (window.FaceGateConfig && window.FaceGateConfig.firebase) || {};
  var emu = window.FaceGateConfig && window.FaceGateConfig.emulator;
  var syncProject = (emu && emu.projectId) || fb.projectId;
  if (window.FaceGateSync && syncProject) {
    sync = window.FaceGateSync.attach(store, {
      uid: (session && session.uid) || '',
      projectId: syncProject,
      apiKey: fb.apiKey || 'fake-api-key',
      idToken: (session && session.fbToken) || '',
      endpoint: (emu && emu.firestore) || ''
    });
  }
  /* The face engine belongs to the kiosk. The admin project is built without
     it, so every use here is optional: without it the dashboard still reads,
     writes, counts and prints, and the face itself is enrolled at the camera.
     Nothing on this page may throw because the engine is absent. */
  var face = window.FaceGateFace || null;
  var hasEngine = !!(face && face.enrol && face.rebuild);
  function rebuildFaces() {
    if (!hasEngine) return;
    try { face.rebuild(store.listStudents()); }
    catch (e) { console.warn('FaceGate admin index:', e && e.message); }
  }

  /* The engine is 17 MB of runtime and models, and this dashboard does not need
     a byte of it to show a roll call. Nothing here prefetches it, warms it on
     idle or pulls it with the page: it is fetched the moment the teacher asks
     to enrol a face, and not before. */
  var ENGINE_SRC = ['assets/vendor/ort/ort.min.js', 'assets/js/face-engine.js'];
  var enginePromise = null;
  function loadEngine() {
    if (hasEngine) return Promise.resolve(face);
    if (enginePromise) return enginePromise;
    enginePromise = new Promise(function (resolve, reject) {
      var i = 0;
      (function next() {
        if (i >= ENGINE_SRC.length) {
          face = window.FaceGateFace || null;
          hasEngine = !!(face && face.enrol && face.rebuild);
          return hasEngine ? resolve(face) : reject(new Error('engine did not register'));
        }
        var s = document.createElement('script');
        s.src = ENGINE_SRC[i++];
        s.onload = next;
        s.onerror = function () { reject(new Error('failed to load ' + s.src)); };
        document.head.appendChild(s);
      })();
    }).catch(function (e) { enginePromise = null; throw e; });
    return enginePromise;
  }
  var IN = window.FaceGateInsights;

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
                'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAYS = ['سبت', 'حد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة'];

  var view = 'overview';
  var month = S.monthKey();
  var q = '';

  /* ---------------- small helpers ---------------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function monthLabel(mk) {
    var p = mk.split('-');
    return MONTHS[Number(p[1]) - 1] + ' ' + p[0];
  }

  function daysInMonth(mk) {
    var p = mk.split('-');
    return new Date(Number(p[0]), Number(p[1]), 0).getDate();
  }

  // Egypt's week starts on Saturday; getDay() puts Sunday at 0.
  function firstWeekday(mk) {
    var p = mk.split('-');
    return (new Date(Number(p[0]), Number(p[1]) - 1, 1).getDay() + 1) % 7;
  }

  function timeOf(ts) {
    var d = new Date(ts);
    var h = d.getHours();
    var m = String(d.getMinutes()).padStart(2, '0');
    var am = h < 12;
    var h12 = h % 12 || 12;
    return h12 + ':' + m + (am ? ' ص' : ' م');
  }

  function money(n) {
    if (n == null || n === '') return '—';
    return Number(n).toLocaleString('en-US') + ' ج';
  }

  function phoneDigits(p) {
    return String(p || '').replace(/[^\d+]/g, '').replace(/^\+/, '');
  }

  // wa.me needs the international number, and Egyptian numbers are stored
  // the way the teacher writes them: 01xxxxxxxxx.
  function waLink(phone, text) {
    var d = phoneDigits(phone);
    if (!d) return null;
    if (d.indexOf('00') === 0) d = d.slice(2);
    else if (d.charAt(0) === '0') d = '20' + d.slice(1);
    return 'https://wa.me/' + d + '?text=' + encodeURIComponent(text);
  }

  // A photo is either a small local data URL or a hosted link from Imgbb.
  function photoUrl(a) {
    if (!a || !a.photo) return null;
    return typeof a.photo === 'string' ? a.photo : (a.photo.url || null);
  }

  /* A toast carries a line, and sometimes one thing the person must remember:
     a student's new code is the whole point of that moment, so it gets its own
     element instead of being the last clause of a sentence. */
  function toast(msg, strong) {
    var t = $('#toast');
    t.innerHTML = '<span>' + esc(msg) + '</span>' +
      (strong ? '<b class="toast-strong">' + esc(strong) + '</b>' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 3200);
  }

  function distance(a, b) {
    if (!a || !b || a.length !== b.length) return Infinity;
    var s = 0;
    for (var i = 0; i < a.length; i++) {
      var d = a[i] - b[i];
      s += d * d;
    }
    return Math.sqrt(s);
  }

  /* ---------------- shell ---------------- */

  var TITLES = {
    overview: ['نظرة عامة', 'اللي بيحصل النهاردة'],
    students: ['الطلاب', 'كل طالب ببياناته وكوده'],
    attendance: ['الحضور', 'مين جه ومين غاب في الشهر'],
    schedule: ['الجدول', 'حصة لكل يوم، وتقدر تغير أي حصة لوحدها'],
    money: ['الفلوس', 'المدفوع والمش مدفوع على كل طالب'],
    alerts: ['دخلاء', 'أوش الكاميرا مش عارفاها، مستنية قرارك']
  };

  function setView(name) {
    view = name;
    $$('#nav button').forEach(function (b) {
      b.setAttribute('aria-current', b.dataset.view === name ? 'true' : 'false');
    });
    $$('.view').forEach(function (v) {
      v.dataset.on = v.dataset.view === name ? '1' : '0';
    });
    var active = document.querySelector('#nav button[aria-current="true"]');
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
    var t = TITLES[name] || ['', ''];
    $('#viewTitle').textContent = t[0];
    $('#viewSub').textContent = t[1];
    render();
  }

  $('#nav').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-view]');
    if (b) setView(b.dataset.view);
  });

  $('#wkPrev').addEventListener('click', function () { weekOffset -= 1; render(); });
  $('#wkNext').addEventListener('click', function () { weekOffset += 1; render(); });

  $('#prevMonth').addEventListener('click', function () { shiftMonth(-1); });
  $('#nextMonth').addEventListener('click', function () { shiftMonth(1); });

  function shiftMonth(d) {
    var p = month.split('-');
    var dt = new Date(Number(p[0]), Number(p[1]) - 1 + d, 1);
    month = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0');
    render();
  }

  $('#search').addEventListener('input', function (e) {
    q = e.target.value.trim().toLowerCase();
    render();
  });

  $('#signOut').addEventListener('click', function () {
    A.signOut();
    location.replace('login.html');
  });

  /* ---------------- render ---------------- */

  /* The kiosk tells a student only what he can do. What actually went wrong is
     written down on the device by the kiosk and read here, where the teacher can
     act on it: a model that did not download, or a camera that refused. */
  function paintKioskDiag() {
    var box = $('#kioskDiag');
    if (!box) return;
    var d = null;
    try {
      var raw = localStorage.getItem('facegate.diag.' + store.id);
      d = raw ? JSON.parse(raw) : null;
    } catch (e) { d = null; }
    if (!d || !d.at || Date.now() - d.at > 7 * 86400000) { box.hidden = true; return; }
    var what = d.kind === 'camera' ? 'الكاميرا' : 'محرك التعرف';
    box.hidden = false;
    box.innerHTML = '<b>' + what + ' وقف في الكاميرا</b>' +
      '<span>آخر مرة ' + esc(timeOf(d.at)) + ' · ' + esc(d.detail || '') + '</span>' +
      attemptsHtml();
  }

  /* The kiosk writes one row per recognition attempt into this device's
     storage. Reading it here is the difference between "the camera is bad" and
     "this student's face needs re-shooting", so it is on the page rather than
     behind a console. */
  function nameOf(id) {
    var list = store.listStudents();
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name || id;
    return id;
  }

  function attemptsHtml() {
    var rows = [];
    try {
      rows = JSON.parse(localStorage.getItem('facegate.attempts.' + store.id) || '[]') || [];
    } catch (e) { rows = []; }
    if (!rows.length) return '';
    var lines = rows.slice(-20).reverse().map(function (a) {
      var d = new Date(a.t || Date.now());
      var hh = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      var who = a.studentId ? (nameOf(a.studentId)) : (a.best || a.nearest || '—');
      var dist = (a.distance == null) ? '—' : (Math.round(a.distance * 100) / 100).toFixed(2);
      return hh + '  ' + (a.kind || 'detect') + '  ' + who + '  ' + dist + (a.faceFound === false ? '  no-face' : '');
    });
    return '<div class="attempts"><b>آخر محاولات الكاميرا</b>' +
      '<pre id="attBody">' + esc(lines.join('\n')) + '</pre>' +
      '<div class="attempts-b"><button class="btn sm ghost" type="button" id="attCopy">انسخ السجل</button>' +
      '<span class="att-ok" id="attOk" hidden>اتنسخ</span></div></div>';
  }

  document.addEventListener('click', function (e) {
    if (!e.target.closest('#attCopy')) return;
    var pre = document.getElementById('attBody');
    if (!pre) return;
    var done = function () {
      var ok = document.getElementById('attOk');
      if (ok) ok.hidden = false;
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(pre.textContent).then(done).catch(function () {});
    }
  });

  function render() {
    $('#meName').textContent = session.accountName;
    $('#meMail').textContent = session.email;
    $('#monthLabel').textContent = monthLabel(month);

    var open = store.openAlerts().length;
    var pill = $('#alertCount');
    pill.textContent = open;
    pill.hidden = open === 0;

    paintKioskDiag();
    if (view === 'overview') renderOverview();
    if (view === 'students') renderStudents();
    if (view === 'attendance') renderAttendance();
    if (view === 'schedule') renderSchedule();
    if (view === 'money') renderMoney();
    if (view === 'alerts') renderAlerts();
  }

  var noFaceOnly = false;

  function hasFace(s) {
    return !!((s.descriptors && s.descriptors.length) || s.descriptor);
  }

  /* The new engine reads 512 numbers per face. A student enrolled by the old one
     has 128, and those two cannot be compared at all: the engine says so instead
     of mismatching them silently, and this is the same rule on this side, so the
     dashboard can show it without pulling a 17 MB engine to answer a question
     about a record. */
  function faceState(s) {
    var list = (s && s.descriptors && s.descriptors.length) ? s.descriptors
      : (s && s.descriptor ? [s.descriptor] : []);
    if (!list.length) return 'none';
    for (var i = 0; i < list.length; i++) {
      if (!list[i] || list[i].length !== 512) return 'legacy';
    }
    return 'ok';
  }

  function legacyStudents() {
    return store.listStudents().filter(function (s) { return faceState(s) === 'legacy'; });
  }

  /* A student enrolled by the old engine will never be recognised by the new
     one, and at the door that looks exactly like a stranger. So the count sits
     on the overview, where he cannot miss it, with the one action that fixes it. */
  function paintLegacyStrip() {
    var host = document.getElementById('viewOverview') || document.querySelector('.view[data-view="overview"]');
    var old = document.getElementById('legacyStrip');
    var list = legacyStudents();
    if (!list.length) { if (old) old.remove(); return; }
    if (!host) return;
    var el = old || document.createElement('div');
    el.id = 'legacyStrip';
    el.className = 'legacy-strip';
    el.innerHTML = '<b>' + list.length + (list.length === 1 ? ' طالب وشه محتاج يتسجل تاني' : ' طالب أوشهم محتاجة تتسجل تاني') + '</b>' +
      '<p>الأوش دي اتسجلت بمحرك التعرف القديم، والجديد مش بيقارنها خالص — يعني الكاميرا هتشوفهم غرباء كل يوم. ' +
      'سجّل وشهم تاني من شاشة الكاميرا (الترس → سجّل طالب)، وهيتعرفوا عادي.</p>' +
      '<button class="btn sm" type="button" id="legacyGo">شوف الطلاب</button>';
    if (!old) host.insertBefore(el, host.firstChild);
    var go = el.querySelector('#legacyGo');
    if (go) go.addEventListener('click', function () { setView('students'); });
  }

  function filtered() {
    var list = store.listStudents();
    if (noFaceOnly) list = list.filter(function (s) { return !hasFace(s); });
    if (!q) return list;
    return list.filter(function (s) {
      return (s.name + ' ' + s.code + ' ' + (s.phone || '') + ' ' + (s.group || ''))
        .toLowerCase().indexOf(q) >= 0;
    });
  }

  function statCard(k, v, unit, tone) {
    return '<div class="stat' + (tone ? ' ' + tone : '') + '">' +
      '<div class="k">' + esc(k) + '</div>' +
      '<div class="v">' + esc(v) + (unit ? '<small>' + esc(unit) + '</small>' : '') + '</div></div>';
  }

  // A WhatsApp link that carries the message the system already wrote, and
  // records the contact so the next screen can say when he last spoke to
  // this parent instead of asking him to remember.
  function contactBtn(student, kind, extra, label, cls) {
    var href = waLink(student.parentPhone, IN.draftMessage(kind, student, session.accountName, extra));
    if (!href) return '<span class="dim" style="font-size:11px">مفيش رقم</span>';
    return '<a class="btn sm ' + (cls || 'wa') + '" href="' + esc(href) + '" target="_blank" rel="noopener" ' +
      'data-contact="' + esc(student.id) + '" data-kind="' + esc(kind) + '">' + esc(label) + '</a>';
  }

  function monthLabelShort(mk) {
    var p = mk.split('-');
    return MONTHS[Number(p[1]) - 1];
  }

  function renderOverview() {
    paintLegacyStrip();
    var today = S.dayKey();
    var co = IN.closeOut(store, today);
    var drop = IN.dropping(store, today);
    var owed = 0;
    co.owes.forEach(function (o) { owed += Number((o.student.fee && o.student.fee.amount) || 0); });
    var present = store.presentOn(today);

    var n1 = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };
    /* Every number here names its own denominator. With no session today
       nobody was due, so nothing can be late: the bar says that instead of
       counting the whole centre as absent. */
    var head = co.scheduled
      ? '<b>' + n1(co.absent.length, 'غايب', 'غايبين') + ' النهاردة</b>' +
        (co.excused.length ? ' · ' + n1(co.excused.length, 'بعذر', 'بعذر') : '') +
        (co.notYet.length ? ' · ' + n1(co.notYet.length, 'لسه متأخرش', 'لسه متأخروش') : '')
      : '<b>مفيش حصص النهاردة</b>';
    $('#closeOut').innerHTML =
      '<div class="co-t">' + head + ' · ' +
        n1(co.owes.length, 'عليه', 'عليهم') + ' فلوس (' + money(owed) + ')' +
        (co.needsCall.length ? ' · ' + n1(co.needsCall.length, 'محتاج مكالمة', 'محتاجين مكالمة') : '') + '</div>' +
      '<div class="co-b">' +
        (co.needsCall.length
          ? contactBtn(co.needsCall[0].student, 'absence', null, 'اتكلم مع ' + co.needsCall[0].student.name.split(' ')[0], 'primary')
          : '<span class="tag ok">كله تمام النهاردة</span>') +
        '<button class="btn sm ghost" id="exportAbsent" type="button">تصدير الغياب</button>' +
      '</div>';

    $('#ovStats').innerHTML =
      statCard('الطلاب', store.listStudents().length, 'طالب') +
      statCard('حاضر النهاردة', co.scheduled ? present.length : '—',
        co.scheduled ? 'من ' + co.expected + ' متوقع' : 'مفيش حصص النهاردة', co.scheduled ? 'ok' : '') +
      statCard('غايب النهاردة', co.scheduled ? co.absent.length : '—',
        co.scheduled ? 'من ' + co.expected + ' متوقع' : 'مفيش حصص النهاردة',
        co.absent.length ? 'warn' : '') +
      statCard('فلوس متأخرة', money(owed), co.owes.length ? n1(co.owes.length, 'طالب', 'طلبة') : 'مفيش',
        owed ? 'warn' : '');

    $('#ovAbsentN').textContent = co.absent.length ? co.absent.length + ' طالب' : 'مفيش';
    $('#ovAbsent').innerHTML = co.absent.length
      ? '<table class="tbl"><tbody>' + co.absent.slice(0, 6).map(function (s) {
          return '<tr data-student="' + esc(s.id) + '"><td class="name">' + esc(s.name) + '</td>' +
            '<td class="num dim">' + esc(s.parentPhone || '—') + '</td>' +
            '<td style="white-space:nowrap;text-align:end">' + contactBtn(s, 'absence', null, 'واتساب') + '</td></tr>';
        }).join('') + '</tbody></table>'
      : '<p class="empty">' + (co.scheduled ? 'كل اللي عليهم حصة النهاردة حضروا.'
          : 'مفيش حصص النهاردة، فمفيش غياب.') + '</p>';

    $('#ovOwesN').textContent = co.owes.length ? money(owed) : 'مفيش';
    $('#ovOwes').innerHTML = co.owes.length
      ? '<table class="tbl"><tbody>' + co.owes.slice(0, 6).map(function (o) {
          var s = o.student;
          return '<tr data-student="' + esc(s.id) + '"><td class="name">' + esc(s.name) + '</td>' +
            '<td class="num">' + esc(money(s.fee && s.fee.amount)) + '</td>' +
            '<td class="dim" style="font-size:11px">' +
              o.months.map(monthLabelShort).join(' · ') + '</td>' +
            '<td style="white-space:nowrap;text-align:end">' +
              contactBtn(s, 'money', { monthLabel: monthLabelShort(o.months[0]), amount: (s.fee && s.fee.amount) }, 'فاتورة') +
            '</td></tr>';
        }).join('') + '</tbody></table>'
      : '<p class="empty">محدش عليه فلوس الشهر ده.</p>';

    $('#ovTodayDate').textContent = new Date().toLocaleDateString('ar-EG-u-nu-latn',
      { weekday: 'long', day: 'numeric', month: 'long' });

    var rows = present.map(function (a) {
      var s = store.studentById(a.studentId);
      if (!s) return '';
      return '<tr data-student="' + esc(s.id) + '">' +
        '<td class="name">' + esc(s.name) +
          (faceState(s) === 'legacy' ? ' <span class="tag warn" title="الوش متسجل بمحرك قديم ومش بيتقارن بالجديد">الوش محتاج يتسجل تاني</span>' : '') +
        '</td>' +
        '<td><span class="code">' + esc(s.code) + '</span></td>' +
        '<td class="dim">' + esc(s.group || '—') + '</td>' +
        '<td class="num">' + esc(timeOf(a.at)) + '</td></tr>';
    }).join('');

    $('#ovToday').innerHTML = rows
      ? '<table class="tbl"><thead><tr><th>الاسم</th><th>الكود</th><th>المجموعة</th><th>الوقت</th></tr></thead><tbody>' + rows + '</tbody></table>'
      : '<p class="empty">لسه محدش جه النهاردة.</p>';

    // The one thing he would never compute himself.
    $('#ovDropPanel').hidden = drop.length === 0;
    if (drop.length) {
      $('#ovDrop').innerHTML = '<table class="tbl"><tbody>' + drop.slice(0, 5).map(function (d) {
        return '<tr data-student="' + esc(d.student.id) + '"><td class="name">' + esc(d.student.name) + '</td>' +
          '<td class="dim" style="font-size:11.5px">كان ' + d.before + ' يوم الشهر اللي فات · ' + d.now + ' الشهر ده</td>' +
          '<td style="text-align:end">' + contactBtn(d.student, 'longAbsence', { days: 10 }, 'اتطمن عليه') + '</td></tr>';
      }).join('') + '</tbody></table>';
    }

    var open = store.openAlerts();
    $('#ovAlertsCount').textContent = open.length ? open.length + ' بلاغ مستني' : 'مفيش بلاغات';
    $('#ovAlerts').innerHTML = open.length
      ? open.slice(-4).reverse().map(alertRow).join('')
      : '<p class="empty">مفيش أوش غريبة على الكاميرا.</p>';
  }

  function renderStudents() {
    var list = filtered();
    var dupes = IN.duplicates(store, (face && face.duplicateThreshold) || null);

    /* A student whose face was skipped at the door is a stranger to the camera
       for ever, and his own page is the last place a teacher with two hundred
       students will look. So the gap is counted where the list is. */
    var noFace = store.listStudents().filter(function (s) { return !hasFace(s); }).length;
    var chips = $('#stChips');
    if (chips) {
      chips.innerHTML = '<button type="button" class="chip' + (noFaceOnly ? ' on' : '') +
        '" data-noface="1">ناقصين وش · ' + noFace + '</button>';
    }
    $('#stCount').textContent = list.length + ' طالب';
    var warn = $('#stDupes');
    if (warn) {
      warn.hidden = dupes.length === 0;
      if (dupes.length) {
        warn.innerHTML = '<b>' + dupes.length + ' وش متسجل مرتين</b>' +
          dupes.map(function (d) {
            return '<span class="dupe">' + esc(d.a.name) + ' · ' + esc(d.b.name) +
              ' <em>' + d.distance.toFixed(2) + '</em></span>';
          }).join('');
      }
    }
    if (!list.length) {
      $('#stTable').innerHTML = '<p class="empty">' + (q ? 'مفيش طالب بالاسم أو الكود ده.' : 'لسه مفيش طلاب. ابدأ بإضافة طالب.') + '</p>';
      return;
    }
    var rows = list.map(function (s) {
      var paid = store.paid(s.id, month);
      return '<tr data-student="' + esc(s.id) + '">' +
        '<td class="name">' + esc(s.name) + '</td>' +
        '<td><span class="code">' + esc(s.code) + '</span></td>' +
        '<td class="dim">' + esc(s.group || '—') + '</td>' +
        '<td class="num dim">' + esc(s.phone || '—') + '</td>' +
        '<td class="num dim">' + esc(s.parentPhone || '—') + '</td>' +
        '<td>' + (paid ? '<span class="tag ok">مدفوع</span>'
          : (s.fee && s.fee.amount ? '<span class="tag warn">مش مدفوع ' + esc(money(s.fee.amount)) + '</span>'
            : '<span class="tag">مش متحدد</span>')) + '</td></tr>';
    }).join('');
    $('#stTable').innerHTML =
      '<table class="tbl"><thead><tr>' +
      '<th>الاسم</th><th>الكود</th><th>المجموعة</th><th>تليفون</th><th>ولي الأمر</th><th>الشهر</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table>';
  }

  /* Days this student was expected in a month. A day with no session is not
     an absence, and the grid must not paint it as one. */
  function sessionDaysFor(studentId, month) {
    var last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    var out = {};
    store.studentSessions(studentId, month + '-01', month + '-' + String(last).padStart(2, '0'))
      .forEach(function (x) { out[Number(x.day.slice(8))] = x; });
    return out;
  }

  function renderAttendance() {
    var students = filtered();
    var n = daysInMonth(month);
    var pad = firstWeekday(month);
    var today = S.dayKey();

    var head = '<tr><th class="nm">الطالب</th>';
    for (var d = 1; d <= n; d++) head += '<th>' + d + '</th>';
    head += '</tr>';

    var body = students.map(function (s) {
      var state = {};
      store.db.attendance.forEach(function (a) {
        if (a.studentId === s.id && a.day.slice(0, 7) === month) {
          state[Number(a.day.slice(8))] = a.state === 'excused' ? 'ex' : 'on';
        }
      });
      var sess = sessionDaysFor(s.id, month);
      var cells = '';
      for (var d = 1; d <= n; d++) {
        var key = month + '-' + String(d).padStart(2, '0');
        var future = key > today;
        // no session that day and no record: nothing to judge, nothing drawn
        var cls = state[d] ? ' ' + state[d] : (future || !sess[d] ? ' off' : ' miss');
        cells += '<td class="' + (key === today ? 'today' : '') + (future ? ' fut' : '') + '"' +
          (future ? '' : ' data-att="' + esc(s.id) + '" data-day="' + esc(key) + '"') + '>' +
          (future ? '' : '<span class="d' + cls + '"></span>') + '</td>';
      }
      return '<tr data-student="' + esc(s.id) + '"><th>' + esc(s.name) +
        '<span class="c">' + esc(s.code) + '</span></th>' + cells + '</tr>';
    }).join('');

    $('#atGrid').innerHTML = students.length
      ? '<table class="grid"><thead>' + head + '</thead><tbody>' + body + '</tbody></table>'
      : '<p class="empty">مفيش طلاب تعرض حضورهم.</p>';

    var total = 0;
    students.forEach(function (s) { total += store.daysPresent(s.id, month).length; });
    var excusedTotal = 0;
    students.forEach(function (s) { excusedTotal += store.daysExcused(s.id, month).length; });
    /* The same rule as the overview: a figure says what it is counted against.
       Expected here is every session this month times the students in its
       group, which is the number of marks the month should hold. */
    /* Only this month, and only the days that have happened: a mark cannot be
       missing from a session that has not taken place yet. studentDays takes
       an "up to" day, so it is given the earlier of today and the month's end. */
    var todayKey = S.dayKey();
    var monthEnd = month + '-' + String(daysInMonth(month)).padStart(2, '0');
    var upto = todayKey < monthEnd ? todayKey : monthEnd;
    var expectedMarks = 0;
    students.forEach(function (s) {
      var days = (IN.studentDays(store, s.id, upto) || []).filter(function (d) {
        return d.slice(0, 7) === month;
      });
      expectedMarks += days.length;
    });
    /* The four numbers a teacher would otherwise subtract in his head, on the
       screen and adding up: present + absent + excused = expected. */
    var absentTotal = Math.max(0, expectedMarks - total - excusedTotal);
    $('#atSum').textContent = students.length
      ? total + ' حضور' + ' · ' + absentTotal + ' غياب' +
        (excusedTotal ? ' · ' + excusedTotal + ' بعذر' : '') +
        ' من ' + expectedMarks + ' متوقع لحد النهاردة'
      : '—';
    void pad;
  }

  /* ---------------- the schedule ----------------
     A week of sessions. Each session is its own object: cancelling one does
     not change the group's pattern, and a moved one keeps the original on the
     record so the reason is visible later. */
  var WEEK_FULL = ['السبت', 'الحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة'];
  // Columns are narrow, and a clipped word is worse than a short one.
  var WEEK_SHORT = ['سبت', 'حد', 'تنين', 'تلات', 'أربع', 'خميس', 'جمعة'];
  var weekOffset = 0;
  var movingId = null;

  function weekStart() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 1) % 7) + weekOffset * 7);
    return d;
  }

  function wkDay(key) {
    return Number(key.slice(8)) + ' ' + monthLabelShort(key.slice(0, 7));
  }

  // Times the centre actually uses, in the same shape the session chips show.
  function timeOptions(sel, current) {
    var out = '';
    for (var h = 8; h <= 23; h++) {
      for (var m = 0; m < 60; m += 30) {
        var v = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
        out += '<option value="' + v + '">' + v + '</option>';
      }
    }
    sel.innerHTML = out;
    sel.value = current || '17:00';
    if (!sel.value) sel.value = '17:00';
  }

  function renderSchedule() {
    var start = weekStart();
    var end = new Date(start.getTime());
    end.setDate(end.getDate() + 6);
    var from = S.dayKey(start), to = S.dayKey(end);
    var today = S.dayKey();
    var list = store.sessionsBetween(from, to);

    $('#wkLabel').textContent = wkDay(from) + ' — ' + wkDay(to);

    var byDay = {};
    list.forEach(function (x) { (byDay[x.day] = byDay[x.day] || []).push(x); });

    var html = '';
    for (var i = 0; i < 7; i++) {
      var d = new Date(start.getTime());
      d.setDate(d.getDate() + i);
      var key = S.dayKey(d);
      var items = byDay[key] || [];
      html += '<div class="wk-d' + (key === today ? ' today' : '') + '">' +
        '<div class="wk-h"><span>' + WEEK_SHORT[i] + '</span><b>' + Number(key.slice(8)) + '</b></div>' +
        items.map(sessionChip).join('') +
        '</div>';
    }
    $('#wkGrid').innerHTML = html;

    var groups = store.listGroups();
    var sel = $('#sxGroup');
    var keep = sel.value;
    sel.innerHTML = groups.length
      ? groups.map(function (g) { return '<option value="' + esc(g.id) + '">' + esc(g.name) + '</option>'; }).join('')
      : '<option value="">مفيش مجموعات لسه</option>';
    if (keep && groups.some(function (g) { return g.id === keep; })) sel.value = keep;

    // The day picker offers the week on screen, so the teacher never types a date.
    var dsel = $('#sxDate');
    var wasDay = dsel.value;
    var dayOpts = '';
    for (var k = 0; k < 7; k++) {
      var dd = new Date(start.getTime());
      dd.setDate(dd.getDate() + k);
      var kk = S.dayKey(dd);
      dayOpts += '<option value="' + kk + '">' + WEEK_FULL[k] + ' ' + Number(kk.slice(8)) + '</option>';
    }
    dsel.innerHTML = dayOpts;
    dsel.value = (wasDay && wasDay >= from && wasDay <= to) ? wasDay : today;
    if (!dsel.value) dsel.value = from;
    timeOptions($('#sxTime'), $('#sxTime').value);

    timeOptions($('#grTime'), $('#grTime').value);
    $('#grCount').textContent = groups.length ? groups.length + ' مجموعة' : 'لسه مفيش مجموعات';
    $('#grList').innerHTML = groups.length ? groups.map(function (g) {
      // g.days holds JS weekday numbers (0 = Sunday); WEEK_FULL starts at Saturday
      var days = (g.days || []).map(function (n) { return WEEK_FULL[(n + 1) % 7]; }).join(' · ');
      return '<div class="gr-row"><b>' + esc(g.name) + '</b>' +
        '<em>' + esc(days || 'من غير أيام') + (g.time ? ' · ' + esc(g.time) : '') + '</em>' +
        '<span class="dim" style="font-size:11.5px">' +
          store.listStudents().filter(function (x) { return x.groupId === g.id; }).length + ' طالب</span>' +
        '<button class="btn sm ghost" data-gredit="' + esc(g.id) + '">تعديل</button>' +
        '<button class="btn sm ghost" data-grdel="' + esc(g.id) + '">حذف</button></div>';
    }).join('') : '<p class="empty">اعمل مجموعة الأول، وبعدها المواعيد بتتكرر لوحدها في الجدول.</p>';

    renderGroupForm();
  }

  function sessionChip(x) {
    var g = store.groupById(x.groupId);
    var name = g ? g.name : 'حصة زيادة';
    var off = x.status === 'cancelled' || x.status === 'moved';
    var label = x.status === 'cancelled' ? 'ملغية'
      : x.status === 'moved' ? 'اتأجلت'
      : x.extra && x.movedFrom ? 'حصة متأخرة'
      : x.extra ? 'حصة زيادة' : '';
    var acts = '';
    if (x.status === 'open') {
      acts = '<div class="sx-a">' +
        '<button data-scancel="' + esc(x.id) + '">إلغاء</button>' +
        '<button data-smove="' + esc(x.id) + '">تأجيل</button>' +
        (x.extra ? '<button data-sdel="' + esc(x.id) + '">حذف</button>' : '') +
        '</div>';
      // The moment a session starts, the list the teacher actually wants.
      if (sessionStarted(x)) {
        var left = missingFor(x).length;
        acts = '<div class="sx-a">' +
          '<button class="rc-go" data-roll="' + esc(x.id) + '">' +
          (left === 0 ? 'الكل جه' : left === 1 ? 'لسه واحد مجاش' : 'لسه ' + left + ' مجابوش') +
          '</button></div>' + acts;
      }
    } else if (x.status === 'cancelled') {
      acts = '<div class="sx-a"><button data-sopen="' + esc(x.id) + '">رجّعها</button></div>';
    }
    // Where a postponed session actually went, so the empty slot is not a mystery.
    if (x.status === 'moved') {
      var to = store.db.sessions.filter(function (y) { return y.movedFrom === x.id; })[0];
      if (to) label = 'اتأجلت لـ ' + WEEK_SHORT[(new Date(to.day + 'T00:00:00').getDay() + 1) % 7] +
        ' ' + Number(to.day.slice(8)) + ' · ' + (to.time || '');
    }
    return '<div class="sx' + (off ? ' off' : '') + '">' +
      '<b>' + esc(x.time || '—') + '</b><span>' + esc(name) + (label ? ' · ' + label : '') + '</span>' +
      acts + '</div>';
  }

  function sessionStarted(x) {
    var today = S.dayKey();
    if (x.day < today) return true;
    if (x.day > today) return false;
    var now = new Date();
    var hm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    return String(x.time || '99:99') <= hm;
  }

  function missingFor(x) {
    return store.listStudents().filter(function (s) {
      return s.groupId === x.groupId && !store.attendanceOn(s.id, x.day);
    });
  }

  /* One session's roll call: who is still not here, with the three things a
     teacher does about it right there. */
  function openRollCall(sessionId) {
    var x = store.sessionById(sessionId);
    if (!x) return;
    var g = store.groupById(x.groupId);
    var away = missingFor(x);
    var here = store.listStudents().filter(function (s) {
      return s.groupId === x.groupId && store.attendanceOn(s.id, x.day);
    });

    var rows = away.map(function (s) {
      var tel = (s.parentPhone || s.phone || '').replace(/[^0-9+]/g, '');
      var wa = waLink(s.parentPhone, IN.draftMessage('absence', s, session.accountName));
      return '<div class="rc-row"><b>' + esc(s.name) + '</b>' +
        '<span class="code dim">' + esc(s.code) + '</span><span class="sp"></span>' +
        (tel ? '<a class="btn sm ghost" href="tel:' + esc(tel) + '" data-contact="' + esc(s.id) + '" data-kind="absence">اتصال</a>' : '') +
        (wa ? '<a class="btn sm wa" href="' + esc(wa) + '" target="_blank" rel="noopener" data-contact="' + esc(s.id) + '" data-kind="absence">واتساب</a>' : '') +
        '<button class="btn sm" data-rc-excuse="' + esc(s.id) + '" data-rc-day="' + esc(x.day) + '">بعذر</button>' +
        '</div>';
    }).join('');

    var cameRows = here.map(function (s) {
      var rec = store.attendanceOn(s.id, x.day);
      var t = rec ? timeOf(rec.at) : '';
      return '<div class="rc-row quiet"><b>' + esc(s.name) + '</b>' +
        '<span class="code dim">' + esc(s.code) + '</span><span class="sp"></span>' +
        '<span class="rc-when">' + (rec && rec.state === 'excused' ? 'بعذر' : t) + '</span></div>';
    }).join('');

    $('#sheet').innerHTML =
      '<div class="rc-h"><div><h2>' + esc(x.time || '') + ' · ' + esc(g ? g.name : 'حصة زيادة') + '</h2>' +
        '<p class="rc-sub">' + esc(wkDay(x.day)) + ' · ' +
        (away.length
          ? away.length + ' لسه مجابوش · ' + here.length + ' جم'
          : 'الكل جه · ' + here.length) + '</p></div>' +
        '<button class="x" id="sheetClose" type="button" aria-label="إغلاق">✕</button></div>' +
      (away.length ? rows
        : '<p class="rc-done">كل الطلاب جم الحصة دي.</p>') +
      (away.length ? '<p class="rc-done">«بعذر» مش بيتحسب غياب في أي حساب، ولا في الرسالة لولي الأمر.</p>' : '') +
      (here.length ? '<p class="sec-t">اللي جم</p><div class="rc-came">' + cameRows + '</div>' : '');

    lastOpenAt = Date.now();
    sheetWrap.hidden = false;
    $('#sheetClose').addEventListener('click', closeSheet);
    $$('#sheet [data-rc-excuse]').forEach(function (b) {
      b.addEventListener('click', function () {
        var who = store.studentById(b.dataset.rcExcuse);
        store.setAttendanceState(b.dataset.rcExcuse, b.dataset.rcDay, 'excused');
        toast('بعذر: ' + (who ? who.name : ''));
        openRollCall(sessionId);
        render();
      });
    });
  }

  function renderGroupForm() {
    var days = $('#grDays');
    if (!days.dataset.on) {
      days.innerHTML = WEEK_FULL.map(function (n, i) {
        var wd = (i + 6) % 7;                     // Saturday is 6
        return '<button type="button" data-day="' + wd + '" aria-pressed="false">' + n + '</button>';
      }).join('');
      days.dataset.on = '1';
    }
  }

  function groupFormState() {
    var picked = $$('#grDays button[aria-pressed="true"]').map(function (b) { return Number(b.dataset.day); });
    return {
      id: $('#grId').value || null,
      name: $('#grName').value.trim(),
      days: picked,
      time: $('#grTime').value || null
    };
  }

  function clearGroupForm() {
    $('#grId').value = '';
    $('#grName').value = '';
    $('#grTime').value = '17:00';
    $$('#grDays button').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
  }

  function renderMoney() {
    var students = filtered();
    var expected = 0, paidSum = 0;
    students.forEach(function (s) {
      var amt = Number((s.fee && s.fee.amount) || 0);
      expected += amt;
      if (store.paid(s.id, month)) paidSum += amt;
    });

    /* Same rule as everywhere else: a student with no fee set is not a debt.
       The denominator is the students who actually have a fee this month. */
    var withFee = students.filter(function (s) { return s.fee && s.fee.amount; });
    var unpaid = withFee.filter(function (s) { return !store.paid(s.id, month); });
    $('#moStats').innerHTML =
      statCard('المتوقع', money(expected), withFee.length + ' طالب', '') +
      statCard('اتحصل', money(paidSum), '', 'ok') +
      statCard('الباقي', money(Math.max(0, expected - paidSum)), '', 'warn') +
      statCard('مدفعوش', unpaid.length, 'من ' + withFee.length, unpaid.length ? 'warn' : '');

    var rows = students.map(function (s) {
      var paid = store.paid(s.id, month);
      var amt = s.fee && s.fee.amount;
      var wa = waLink(s.parentPhone, 'مساء الخير، تذكير بخصوص شهر ' + monthLabel(month) +
        ' للطالب ' + s.name + '. شكرًا.');
      return '<tr data-student="' + esc(s.id) + '">' +
        '<td class="name">' + esc(s.name) + '</td>' +
        '<td><span class="code">' + esc(s.code) + '</span></td>' +
        '<td class="num">' + esc(money(amt)) + '</td>' +
        '<td>' + (paid ? '<span class="tag ok">مدفوع</span>' : '<span class="tag warn">مش مدفوع</span>') + '</td>' +
        '<td class="num dim">' + esc(s.parentPhone || '—') + '</td>' +
        '<td style="white-space:nowrap">' +
        (paid
          ? '<button class="undo" data-pay="' + esc(s.id) + '" title="إلغاء الدفع">إلغاء الدفع</button>'
          : '<button class="btn sm primary" data-pay="' + esc(s.id) + '">سجّل دفع</button>') +
        (wa && !paid ? ' <a class="btn sm wa" href="' + esc(wa) + '" target="_blank" rel="noopener">واتساب</a>' : '') +
        '</td></tr>';
    }).join('');

    $('#moSum').textContent = monthLabel(month);
    $('#moTable').innerHTML = students.length
      ? '<table class="tbl"><thead><tr><th>الطالب</th><th>الكود</th><th>الشهرية</th><th>الحالة</th><th>ولي الأمر</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>'
      : '<p class="empty">مفيش طلاب.</p>';
  }

  function alertRow(a) {
    var open = a.status === 'new';
    var day = new Date(a.at).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });
    return '<div class="alert-row" data-alert="' + esc(a.id) + '">' +
      (photoUrl(a) ? '<img class="ph" src="' + esc(photoUrl(a)) + '" alt="وش مش متسجل">'
               : '<span class="ph ph-x" aria-hidden="true"></span>') +
      '<span class="al-t"><b>وش مش متسجل</b>' +
        '<em>' + esc(day) + ' · ' + esc(timeOf(a.at)) +
        (a.repeat > 1 ? ' · شافوه ' + a.repeat + ' مرات' : '') + '</em></span>' +
      (open ? '<span class="acts">' +
        '<button class="btn sm primary" data-enrol="' + esc(a.id) + '">سجّله طالب</button>' +
        '<button class="btn sm ghost" data-visitor="' + esc(a.id) + '">اعتبره دخيل</button></span>'
        : '<span class="tag ' + (a.status === 'enrolled' ? 'ok' : '') + '">' +
          (a.status === 'enrolled' ? 'اتسجل طالب' : 'دخيل') + '</span>') +
      '</div>';
  }

  /* One card per person, not per notification.

     The kiosk folds repeat sightings within fifteen minutes, but a stranger
     who comes back after that arrives as a second alert, and the teacher then
     looks at the same face twice and wonders if there are two people. So the
     queue is grouped by the face itself: alerts whose face numbers are close
     are the same person, and the card carries the first time, the last time
     and how many times in total. */
  /* Grouping uses the engine's scale, a little tighter than the recognition
     threshold: two alerts within this are the same person. */
  function sameFaceLimit() {
    var t = window.FaceGateFace && window.FaceGateFace.threshold;
    return t ? t * 0.85 : 0.45;
  }

  function faceGap(a, b) {
    if (!a || !b || a.length !== b.length) return 1;
    var sum = 0;
    for (var i = 0; i < a.length; i++) {
      var d = a[i] - b[i];
      sum += d * d;
    }
    return Math.sqrt(sum);
  }

  function groupAlerts(list) {
    var groups = [];
    list.forEach(function (a) {
      var hit = null;
      for (var i = 0; i < groups.length; i++) {
        if (a.descriptor && groups[i].descriptor &&
            faceGap(a.descriptor, groups[i].descriptor) < sameFaceLimit()) { hit = groups[i]; break; }
      }
      if (!hit) {
        hit = { ids: [], descriptor: a.descriptor || null, alerts: [] };
        groups.push(hit);
      }
      hit.ids.push(a.id);
      hit.alerts.push(a);
      if (!hit.descriptor && a.descriptor) hit.descriptor = a.descriptor;
    });

    groups.forEach(function (g) {
      g.alerts.sort(function (x, y) { return new Date(x.at) - new Date(y.at); });
      g.firstAt = g.alerts[0].at;
      g.lastAt = g.alerts[g.alerts.length - 1].at;
      g.count = g.alerts.reduce(function (n, a) { return n + (a.repeat || 1); }, 0);
      g.rep = g.alerts[0];                       // carries the face for enrolment
      // Prefer the newest alert that actually has a photo on it.
      var withPhoto = g.alerts.filter(photoUrl);
      g.photoFrom = withPhoto.length ? withPhoto[withPhoto.length - 1] : null;
      g.noPhotoWhy = withPhoto.length ? null : 'الصورة مش واضحة';
    });
    // a stranger the teacher can look at comes first
    groups.sort(function (a, b) { return (a.photoFrom ? 0 : 1) - (b.photoFrom ? 0 : 1); });
    return groups;
  }

  function whenText(iso) {
    var d = new Date(iso);
    var today = new Date();
    var sameDay = d.toDateString() === today.toDateString();
    var day = d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });
    return (sameDay ? '' : day + ' · ') + timeOf(iso);
  }

  function alertCard(g) {
    var url = g.photoFrom ? photoUrl(g.photoFrom) : '';
    var ids = g.ids.join(',');
    var many = g.count > 1;
    return '<article class="al-card" data-group="' + esc(ids) + '">' +
      '<div class="al-ph">' +
        (url ? '<img src="' + esc(url) + '" alt="وش مش متسجل على الكاميرا">'
             : '<span class="ph-x" aria-hidden="true"></span>' +
               '<em class="ph-why">الصورة مش واضحة</em>') +
      '</div>' +
      '<div class="al-meta"><b>' +
        (many ? 'شافوه ' + g.count + ' مرات' : 'أول مرة') + '</b>' +
        '<em>' + (many
          ? 'آخر مرة ' + esc(whenText(g.lastAt)) +
            (whenText(g.firstAt) === whenText(g.lastAt) ? '' : ' · أول مرة ' + esc(whenText(g.firstAt)))
          : esc(whenText(g.firstAt))) + '</em></div>' +
      '<div class="al-acts">' +
        '<button class="btn sm primary" data-enrol="' + esc(ids) + '">سجّله طالب</button>' +
        '<button class="btn sm ghost" data-visitor="' + esc(ids) + '">اعتبره دخيل</button>' +
      '</div>' +
      '</article>';
  }

  function renderAlerts() {
    var all = store.db.alerts.slice().reverse();
    var pending = all.filter(function (a) { return a.status === 'new'; });
    var done = all.filter(function (a) { return a.status !== 'new'; }).slice(0, 12);

    var groupsCount = groupAlerts(pending).length;
    $('#alSum').textContent = groupsCount
      ? (groupsCount === 1 ? 'وش واحد مستني قرارك' : groupsCount + ' أوش مستنية قرارك')
      : 'مفيش حد مستني';

    var groups = groupAlerts(pending);
    var html = '';
    if (groups.length) {
      html += '<div class="al-grid">' + groups.map(alertCard).join('') + '</div>';
    } else {
      html += '<p class="empty">مفيش حد مستني قرارك. أول ما الكاميرا تشوف وش مش متسجل هيوصل هنا لوحده، بصورته ووقته.</p>';
    }
    if (done.length) {
      html += '<p class="sec-t" style="margin:16px 16px 0">اتقرر قبل كده</p>' +
        '<div class="al-done-list">' + done.map(alertRow).join('') + '</div>';
    }
    $('#alList').innerHTML = html;
  }

  /* ---------------- the stranger decision ----------------
     One place for both halves: the decision is written first, so a failed
     image delete can never cost the teacher his decision. */
  function decide(alertIds, status, studentId) {
    var ids = String(alertIds).split(',');
    var photos = [];

    // The decision is written first, for every alert in the group, so a failed
    // image delete can never cost the teacher his decision.
    ids.forEach(function (id) {
      var a = store.db.alerts.filter(function (x) { return x.id === id; })[0];
      if (!a) return;
      if (a.photo) photos.push({ id: id, photo: a.photo });
      store.resolveAlert(id, status, studentId);
    });

    var P = window.FaceGatePhotos;
    photos.forEach(function (item) {
      // A photo with no delete URL never left this device: dropping the string
      // is the delete, and the same promise applies as for a hosted one.
      if (!item.photo || !item.photo.deleteUrl) { store.clearPhoto(item.id); return; }
      if (!P) return;
      P.remove(item.photo).then(function (ok) {
        if (ok) store.clearPhoto(item.id);
      }).catch(function () { /* the decision already stands */ });
    });
    render();
  }


  /* ---------------- the card ----------------
     The second leg: a QR carrying nothing but the student's own four-letter
     code. No name, no phone number, nothing that means anything to anyone
     who is not the kiosk. */
  function openCard(studentId) {
    var s = store.studentById(studentId);
    if (!s) return;
    var qr = '';
    try {
      var q = qrcode(0, 'M');
      q.addData(s.code);
      q.make();
      qr = q.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
    } catch (e) {
      qr = '<p class="empty">مش عارف أعمل الكود.</p>';
    }
    $('#sheet').innerHTML =
      '<div class="sheet-h"><div><h2>بطاقة ' + esc(s.name) + '</h2>' +
        '<p class="sub">اطبعها أو خلّيها على الموبايل، والكاميرا تقراها لو الوش مجابش.</p></div>' +
        '<button class="x" id="sheetClose" type="button" aria-label="إغلاق">✕</button></div>' +
      '<div class="idcard" id="idcard">' +
        '<div class="id-top"><b>' + esc(session.accountName) + '</b><em>بطاقة حضور</em></div>' +
        '<div class="id-mid">' +
          '<div class="id-qr">' + qr + '</div>' +
          '<div class="id-who"><b>' + esc(s.name) + '</b>' +
            '<em>' + esc(s.group || 'من غير مجموعة') + '</em>' +
            '<span class="id-code">' + esc(s.code) + '</span></div>' +
        '</div>' +
        '<div class="id-foot">قف قدام الكاميرا، أو قرّب البطاقة منها.</div>' +
      '</div>' +
      '<div class="sheet-actions">' +
        '<button class="btn primary" id="printCard" type="button">اطبع البطاقة</button>' +
        '<button class="btn ghost" id="closeCard" type="button">إغلاق</button>' +
      '</div>';

    lastOpenAt = Date.now();
    sheetWrap.hidden = false;
    $('#sheetClose').addEventListener('click', closeSheet);
    $('#closeCard').addEventListener('click', closeSheet);
    $('#printCard').addEventListener('click', function () {
      document.body.classList.add('printing-card');
      window.print();
      setTimeout(function () { document.body.classList.remove('printing-card'); }, 400);
    });
  }

  /* ---------------- student record ---------------- */

  var sheetWrap = $('#sheetWrap');

  function openStudent(id) {
    var s = store.studentById(id);
    if (!s) return;
    var n = daysInMonth(month);
    var pad = firstWeekday(month);
    var days = {};
    store.daysPresent(s.id, month).forEach(function (k) { days[Number(k.slice(8))] = 1; });
    var todayKey = S.dayKey();

    var sheetSessions = sessionDaysFor(s.id, month);
    var excusedDays = {};
    store.daysExcused(s.id, month).forEach(function (k) { excusedDays[Number(k.slice(8))] = 1; });
    var cal = '';
    for (var i = 0; i < pad; i++) cal += '<span class="d pad"></span>';
    for (var d = 1; d <= n; d++) {
      var key = month + '-' + String(d).padStart(2, '0');
      var future = key > todayKey;
      var hasSession = !!sheetSessions[d];
      cal += '<span class="d' + (days[d] ? ' on' : excusedDays[d] ? ' ex'
        : future ? ' fut' : hasSession ? ' miss' : ' off') +
        (key === todayKey ? ' today' : '') + '">' + d + '</span>';
    }

    var presentCount = Object.keys(days).length;
    var wa = waLink(s.parentPhone, 'مساء الخير، بخصوص ' + s.name + ' في ' + session.accountName + '.');

    $('#sheet').innerHTML =
      '<div class="sheet-h">' +
        '<div><h2>' + esc(s.name) + '</h2>' +
        '<p class="sub">' + esc(s.group || 'من غير مجموعة') + '</p></div>' +
        '<button class="x" id="sheetClose" type="button" aria-label="إغلاق">✕</button>' +
      '</div>' +

      '<div class="code-big">' +
        '<div><div class="k">كود الطالب</div><div class="v">' + esc(s.code) + '</div></div>' +
        '<div class="hint">كود قصير بدل رقم طويل، تقدر تقوله للطالب.</div>' +
      '</div>' +

      '<div class="ins">' + insightChips(s.id) + '</div>' +
      '<div class="rows">' +
        '<div class="row"><span class="k">تليفون الطالب</span><span class="v">' + esc(s.phone || '—') + '</span></div>' +
        '<div class="row"><span class="k">تليفون ولي الأمر</span><span class="v">' + esc(s.parentPhone || '—') + '</span></div>' +
        '<div class="row"><span class="k">مكان الإقامة</span><span class="v rtl">' + esc(s.address || '—') + '</span></div>' +
        '<div class="row"><span class="k">الشهرية</span><span class="v">' + esc(money(s.fee && s.fee.amount)) + '</span></div>' +
        '<div class="row"><span class="k">شهر ' + esc(monthLabel(month)) + '</span><span class="v">' +
          (store.paid(s.id, month) ? '<span class="tag ok">مدفوع</span>' : '<span class="tag warn">مش مدفوع</span>') + '</span></div>' +
        '<div class="row"><span class="k">حضور الشهر</span><span class="v">' + presentCount + ' يوم</span></div>' +
        /* How much of the head's range the five frames cover. A boy whose five
           shots are all one angle comes up as a stranger in bad light, and this
           is the number that says why, before he is re-shot. */
        '<div class="row"><span class="k">زوايا الوش</span><span class="v">' +
          (typeof s.poseSpread === 'number'
            ? (s.poseSpread < 0.12 ? '<span class="tag warn">' : '<span class="tag ok">') +
              esc(s.poseSpread.toFixed(2)) + ' · ' +
              (s.poseSpread < 0.12 ? 'ضيّقة، محتاج تصوير تاني' : s.poseSpread < 0.3 ? 'متوسطة' : 'كويسة') + '</span>'
            : '<span class="dim">مش متسجل</span>') +
        '</span></div>' +
        '<div class="row"><span class="k">موافقة الوش</span><span class="v">' +
          (s.consent && s.consent.by
            ? esc(s.consent.by) + (s.consent.relation ? ' · ' + esc(s.consent.relation) : '') +
              ' · ' + esc(new Date(s.consent.at).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' }))
            : '<span class="dim">مش متسجلة</span>') +
        '</span></div>' +
      '</div>' +

      '<p class="sec-t">حضور ' + esc(monthLabel(month)) + '</p>' +
      '<div class="cal">' +
        DAYS.map(function (d) { return '<span class="dh">' + d + '</span>'; }).join('') + cal +
      '</div>' +
      '<div class="cal-leg"><span><i style="background:rgba(198,242,78,.5)"></i>حاضر</span>' +
      '<span><i style="background:rgba(255,196,110,.6)"></i>بعذر</span>' +
      '<span><i style="background:rgba(255,122,107,.6)"></i>غايب</span></div>' +

      '<div class="sheet-actions">' +
        '<button class="btn" id="editStudent" type="button">تعديل البيانات</button>' +
        (wa ? '<a class="btn wa" href="' + esc(wa) + '" target="_blank" rel="noopener">واتساب ولي الأمر</a>' : '') +
        '<button class="btn" id="cardStudent" type="button">بطاقة الطالب</button>' +
        '<button class="btn danger" id="delStudent" type="button">حذف الطالب</button>' +
      '</div>';

    lastOpenAt = Date.now();
    sheetWrap.hidden = false;

    $('#sheetClose').addEventListener('click', closeSheet);
    $('#editStudent').addEventListener('click', function () { closeSheet(); openModal(s.id); });
    $('#cardStudent').addEventListener('click', function () { openCard(s.id); });
    $('#delStudent').addEventListener('click', function () {
      var days = store.db.attendance.filter(function (a) { return a.studentId === s.id; }).length;
      var pays = store.db.payments.filter(function (p) { return p.studentId === s.id; }).length;
      askConfirm({
        title: 'حذف ' + s.name,
        sub: 'ده مش بيترجع. اللي بيتشال معاه:',
        rows: [
          { k: 'الطالب', from: s.name + ' · ' + s.code },
          { k: 'حضور', from: days + ' يوم' },
          { k: 'مدفوعات', from: pays + ' دفعة' },
          { k: 'وشه', from: s.descriptor ? 'هيتشال من الكاميرا' : 'مش متسجل' }
        ],
        ok: 'أيوه، احذفه',
        tone: 'danger',
        run: function () {
          store.removeStudent(s.id);
          rebuildFaces();
          closeSheet();
          render();
          toast('اتحذف ' + s.name);
        }
      });
    });
  }

  // One line of what the system already knows about this student.
  function insightChips(studentId) {
    var r = IN.forStudent(store, studentId, S.dayKey());
    if (!r) return '';
    var out = [];
    r.notes.forEach(function (n) { out.push('<span class="i">' + esc(n) + '</span>'); });
    if (r.needsCall) out.push('<span class="i warn">محتاج مكالمة</span>');
    if (!r.notes.length) out.push('<span class="i ok">مفيش حاجة محتاجة انتباه</span>');
    return out.join('');
  }

  function closeSheet() { sheetWrap.hidden = true; }
  sheetWrap.addEventListener('click', function (e) {
    if (e.target === sheetWrap && !justOpened()) closeSheet();
  });

  /* ---------------- add / edit ---------------- */

  var modalWrap = $('#modalWrap');
  var cam = null;         // {stream, video}
  var shots = [];         // descriptors captured for this enrolment
  var modalEditing = false;  // is the open dialog editing an existing student
  var lastSpread = null;     // how much of the head's range the five frames cover

  var pending = null;     // {alertId, descriptor} when enrolling from a notification

  /* ---------------- saying what will change ----------------
     A dialog that says «متأكد؟» gets dismissed without reading, so it protects
     nothing. This one shows the change itself: the number going from one value
     to another, the fee, the group. It sits on the write, in one place, so no
     save can quietly skip it. Nothing goes on navigation or filters. */
  var cfWrap = $('#cfWrap');
  var cfRun = null;
  // A tap fires the mouse events a desktop browser would send, so a panel that
  // opens under the finger must not close on that same gesture.
  var lastOpenAt = 0;
  function justOpened() { return Date.now() - lastOpenAt < 400; }

  function askConfirm(o) {
    o = o || {};
    $('#cfTitle').textContent = o.title || 'قبل ما نحفظ';
    $('#cfSub').textContent = o.sub || '';
    $('#cfRows').innerHTML = (o.rows || []).map(function (r) {
      var from = r.from == null || r.from === '' ? null : String(r.from);
      var to = r.to == null || r.to === '' ? null : String(r.to);
      return '<div class="cf-row"><span class="k">' + esc(r.k) + '</span>' +
        '<span class="v">' + (from ? '<s>' + esc(from) + '</s>' : '') +
        (from && to ? '<span class="dim">←</span>' : '') +
        (to ? (from ? '<b>' + esc(to) + '</b>' : esc(to)) : '') + '</span></div>';
    }).join('');
    var note = $('#cfNote');
    note.hidden = !o.note;
    note.textContent = o.note || '';
    var ok = $('#cfOk');
    ok.textContent = o.ok || 'أيوه، اعملها';
    ok.className = 'btn ' + (o.tone === 'danger' ? 'danger' : 'primary');
    cfRun = o.run || null;
    lastOpenAt = Date.now();
    cfWrap.hidden = false;
  }

  function closeConfirm() {
    cfWrap.hidden = true;
    cfRun = null;
  }

  $('#cfOk').addEventListener('click', function () {
    var run = cfRun;
    closeConfirm();
    if (run) run();
  });
  $('#cfNo').addEventListener('click', closeConfirm);
  cfWrap.addEventListener('click', function (e) {
    if (e.target === cfWrap && !justOpened()) closeConfirm();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !cfWrap.hidden) closeConfirm();
  });

  function openModal(id, opts) {
    var s = id ? store.studentById(id) : null;
    shots = [];
    modalEditing = s != null;
    pending = opts || null;
    $('#modal').innerHTML =
      '<div class="mhead">' +
      '<h2>' + (s ? 'تعديل بيانات الطالب' : 'طالب جديد') + '</h2>' +
      '<p class="sub">' + (s ? 'الكود ' + esc(s.code) + ' بيفضل زي ما هو.' :
        'الكود بيتولد لوحده. والصورة بتتحفظ كأرقام على الجهاز، مش كصورة.') + '</p>' +
      '</div>' +

      '<div class="mbody">' +
      '<div class="fields">' +
        '<div class="f full"><label for="fName">الاسم</label>' +
          '<input id="fName" value="' + esc(s ? s.name : '') + '" placeholder="اسم الطالب" autocomplete="off"></div>' +
        '<div class="f"><label for="fGroup">المجموعة</label>' +
          '<input id="fGroup" value="' + esc(s ? s.group : '') + '" placeholder="مثال: فيزياء · 3 ثانوي"></div>' +
        '<div class="f"><label for="fFee">الشهرية (جنيه)</label>' +
          '<input id="fFee" inputmode="numeric" value="' + esc(s && s.fee && s.fee.amount != null ? s.fee.amount : '') + '" placeholder="مثال: 350"></div>' +
        '<div class="f"><label for="fPhone">تليفون الطالب</label>' +
          '<input id="fPhone" inputmode="tel" value="' + esc(s ? s.phone : '') + '" placeholder="01xxxxxxxxx"></div>' +
        '<div class="f"><label for="fParent">تليفون ولي الأمر</label>' +
          '<input id="fParent" inputmode="tel" value="' + esc(s ? s.parentPhone : '') + '" placeholder="01xxxxxxxxx"></div>' +
        '<div class="f full"><label for="fAddr">مكان الإقامة</label>' +
          '<input id="fAddr" value="' + esc(s ? s.address : '') + '"></div>' +
      '</div>' +

      '<p class="sec-t">موافقة ولي الأمر</p>' +
      '<div class="fields">' +
        '<div class="f"><label for="fConsent">مين وافق على تسجيل وشه</label>' +
          '<input id="fConsent" value="' + esc(s && s.consent ? s.consent.by : '') + '" placeholder="اسم ولي الأمر" autocomplete="off"></div>' +
        '<div class="f"><label for="fConsentRel">صفته</label>' +
          '<select id="fConsentRel">' +
            ['', 'الأب', 'الأم', 'الوصي', 'الجد', 'العم / الخال'].map(function (o) {
              var cur = s && s.consent ? (s.consent.relation || '') : '';
              var on = o === cur || (o === '' && !cur) ? ' selected' : '';
              return '<option value="' + esc(o) + '"' + on + '>' + (o || 'اختار') + '</option>';
            }).join('') +
          '</select></div>' +
      '</div>' +

      '<p class="sec-t">وش الطالب</p>' +
      /* The camera sits here from the start, but nothing is fetched and no
         camera is opened until the teacher asks for it. */
      '<div class="cam" id="cam" data-idle="' + (hasEngine ? '0' : '1') + '">' +
        '<video id="camV" playsinline muted autoplay></video>' +
        '<span class="cap" id="camCap">' +
          (hasEngine ? 'بنجهز الكاميرا…' : 'الكاميرا هتفتح لما تدوس «سجّل الوش».') +
        '</span>' +
        (hasEngine ? '' : '<button class="btn sm primary cam-go" id="camGo" type="button">سجّل الوش من هنا</button>') +
      '</div>' +
      /* empty slots carry no digit: a number in an empty box reads as a count
         that has already started. Only the frames that landed are numbered. */
      '<div class="shots" id="shots">' +
        '<div class="s"></div><div class="s"></div><div class="s"></div>' +
        '<div class="s"></div><div class="s"></div>' +
      '</div>' +
      '<p class="sec-t" id="enrolNote">' +
        (s ? 'لو مش عايز تغيّر الوش، سيب الكاميرا ومتكملش.' : 'خلّي وشه في النص، والإضاءة قدامه.') +
      '</p>' +
      '<div class="noengine" id="noEngine" hidden></div>' +

      '</div>' +                                   // .mbody: everything except the actions scrolls
      '<div class="modal-foot">' +
        '<button class="btn ghost" id="cancelBtn" type="button">إلغاء</button>' +
        '<button class="btn primary" id="saveBtn" type="button">' + (s ? 'حفظ' : 'حفظ وتسجيل الوش') + '</button>' +
      '</div>';

    lastOpenAt = Date.now();
    modalWrap.hidden = false;
    if (pending && pending.descriptor) {
      var noteEl = $('#enrolNote');
      if (noteEl) noteEl.textContent = 'الوش اللي الكاميرا شافته محفوظ. تقدر تحفظ على طول، أو تصوّره تاني من هنا.';
      var al = store.db.alerts.filter(function (a) { return a.id === pending.alertId; })[0];
      var first = $$('#shots .s')[0];
      if (al && al.photo && first) {
        var ph = document.createElement('img');
        ph.src = al.photo;
        first.innerHTML = '';
        first.appendChild(ph);
        first.style.borderStyle = 'solid';
      }
    }
    $('#cancelBtn').addEventListener('click', closeModal);
    $('#saveBtn').addEventListener('click', function () { save(id); });
    if (hasEngine) startCam(s != null);
    var go = $('#camGo');
    if (go) go.addEventListener('click', function () { goEnrol(s != null, go); });
  }

  /* The one moment the engine is fetched: a teacher pressing the button that
     says he wants to take the student's face. While it comes down the wire the
     sheet says it is preparing, so it never looks dead. */
  function goEnrol(editing, btn) {
    var cap = $('#camCap');
    if (btn) { btn.disabled = true; btn.textContent = 'بنجهز الكاميرا…'; }
    if (cap) cap.textContent = 'بنحمّل محرك التعرف… أول مرة بس، وبعدها بيبقى محفوظ على الجهاز.';
    loadEngine().then(function () {
      var camEl = $('#cam');
      if (camEl) camEl.dataset.idle = '0';
      if (btn) btn.remove();
      startCam(editing);
    }).catch(function (e) {
      console.warn('FaceGate admin engine:', e && e.message);
      engineUnavailable();
    });
  }

  /* No engine: say where the face is taken instead, in the place the camera
     was, and keep the rest of the sheet working. */
  function engineUnavailable() {
    var camEl = $('#cam');
    if (camEl) camEl.remove();
    var slots = $('#shots');
    if (slots) slots.remove();
    var box = $('#noEngine');
    if (box) {
      box.hidden = false;
      box.innerHTML = '<b>الوش بيتسجل من شاشة الكاميرا</b>' +
        '<p>محرك التعرف مش اتحمّل على الجهاز ده. سجّل وشه من الكاميرا: افتح شاشة الكاميرا، ' +
        'دوس على الترس، واختار «سجّل طالب». ولو الوش جه في بلاغ دخيل، تقدر تسجّله من البلاغ على طول.</p>';
    }
    var note = $('#enrolNote');
    if (note) note.textContent = 'البيانات بتتحفظ من هنا، والوش بيتسجل من الكاميرا.';
    var save = $('#saveBtn');
    if (save) save.textContent = 'حفظ';
  }

  function closeModal() {
    modalWrap.hidden = true;
    stopCam();
    pending = null;
  }

  modalWrap.addEventListener('click', function (e) {
    if (e.target === modalWrap && !justOpened()) closeModal();
  });

  function stopCam() {
    if (cam && cam.stream) {
      cam.stream.getTracks().forEach(function (t) { t.stop(); });
    }
    cam = null;
  }

  function startCam(editing) {
    var video = $('#camV');
    var cap = $('#camCap');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      cap.textContent = 'المتصفح مش بيسمح بالكاميرا هنا.';
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 1280, height: 960 }, audio: false })
      .then(function (stream) {
        cam = { stream: stream, video: video };
        video.srcObject = stream;
        video.play().catch(function () {});
        cap.textContent = 'بنجهز التعرف…';
        return face.load();
      })
      .then(function () {
        cap.textContent = editing
          ? 'بتصوّر من جديد؟ بناخد ٣ صور ونستبدل القديمة.'
          : 'استنى ثانية، بناخد ٣ صور…';
        return captureShots();
      })
      .catch(function (e) {
        console.warn('FaceGate admin camera:', e && (e.name + ': ' + e.message));
        cap.textContent = 'الكاميرا مش شغالة: ' + (e && e.name === 'NotAllowedError'
          ? 'الصلاحية مرفوضة.' : 'جرّب من متصفح تاني.');
      });
  }

  /* What the engine's refusal reasons mean to the person standing there. */
  var WHY_AR = {
    'no face': 'مفيش وش في الكادر',
    'blurred': 'الصورة مهزوزة',
    'too dark': 'الإضاءة قليلة',
    'too bright': 'الإضاءة زيادة',
    'glare': 'في لمعة على الوش',
    'turn your head to the camera': 'لف وشك ناحية الكاميرا',
    'come closer': 'قرّب من الكاميرا'
  };
  function whyAr(w) { return WHY_AR[w] || w; }

  /* Five good frames that are actually different from each other, or a refusal
     that says why. The engine grades each frame on blur, size, light and pose;
     this loop adds the one thing a grader of single frames cannot see: whether
     the frames are the same shot twice. Five copies of one pose give the
     matcher no more coverage than one, so a near-duplicate is refused and the
     student is asked for a small turn of the head instead. */
  var SHOTS_WANT = 5;

  /* The gate is the engine's and only the engine's: it refuses a frame that
     repeats a pose it already kept, and says 'move' when it does. One rule, one
     number, one instruction for the teacher. */
  function poseSpreadText(spread) {
    if (typeof spread !== 'number') return '';
    if (spread < 0.12) return 'زوايا قليلة (' + spread.toFixed(2) + ')';
    if (spread < 0.3) return 'زوايا متوسطة (' + spread.toFixed(2) + ')';
    return 'زوايا كويسة (' + spread.toFixed(2) + ')';
  }

  function paintSlot(i, url) {
    var slot = $$('#shots .s')[i];
    if (!slot || !url) return;
    var img = document.createElement('img');
    img.src = url;
    slot.innerHTML = '';
    slot.appendChild(img);
    slot.style.borderStyle = 'solid';
    // the number is the order the frame landed in, so a half-filled row reads
    // as "one, two, three" and not as a countdown from five
    slot.setAttribute('data-n', String(i + 1));
  }

  function captureShots() {
    var video = $('#camV');
    var cap = $('#camCap');
    var note = $('#enrolNote');
    // the engine samples the live camera as it goes, so the frames it grades are
    // the frames the student is actually making
    var inputs = new Array(110).fill(video);

    note.textContent = 'بناخد 5 صور. خلّيه يلف وشه شوية بين الصورة والتانية.';
    cap.textContent = 'بناخد صور…';

    /* The five pictures are for the teacher's eye, not for the gate: they are
       five moments of the run, and nothing is refused on their account. */
    var grabbing = true, shown = 0;
    (function grab() {
      if (!grabbing || shown >= SHOTS_WANT) return;
      var c = snapCanvas(video);
      if (c) { shown++; paintSlot(shown - 1, c.toDataURL('image/jpeg', 0.7)); }
      setTimeout(grab, 950);
    })();

    return face.enrol(inputs, { want: SHOTS_WANT, min: SHOTS_WANT }).then(function (r) {
      grabbing = false;
      shots = r.descriptors || [];
      lastSpread = typeof r.poseSpread === 'number' ? r.poseSpread : null;
      var moved = (r.hints || []).indexOf('move') >= 0;
      if (r.ok) {
        cap.textContent = 'تمام، خدنا ' + shots.length + ' صور.';
        note.textContent = 'الوش اتقرا من ' + shots.length + ' زوايا · ' + poseSpreadText(r.poseSpread) + '.';
      } else {
        cap.textContent = moved ? 'كان واقف في نفس الوضع. لف وشه شوية.'
          : 'مش عارفين ناخد 5 صور واضحة.';
        var seen = {}, why = [];
        (r.refused || []).forEach(function (w) { if (!seen[w]) { seen[w] = 1; why.push(whyAr(w)); } });
        var parts = [];
        if (why.length) parts.push('اللي اترفض: ' + why.slice(0, 3).join(' · '));
        if (moved) parts.push('صور كتير كانوا نفس الوضع');
        parts.push('خدنا ' + shots.length + ' من 5');
        note.textContent = parts.join('. ') + '. لف وشه شوية يمين وشمال بين الصور وجرّب تاني.';
        $$('#shots .s').forEach(function (sl) { if (sl.querySelector('img')) sl.classList.add('dim'); });
        // the primary button must not promise an enrolment that did not happen
        var sb = $('#saveBtn');
        if (sb) sb.textContent = 'احفظ من غير وش';
        if (!$('#retryBtn')) {
          var rb = document.createElement('button');
          rb.type = 'button';
          rb.className = 'btn ghost';
          rb.id = 'retryBtn';
          rb.textContent = 'جرب تاني';
          rb.addEventListener('click', function () { retryShots(); });
          var foot = $('#saveBtn') && $('#saveBtn').parentNode;
          if (foot) foot.insertBefore(rb, $('#saveBtn'));
        }
      }
      try { note.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      return shots;
    });
  }

  /* The frame the gate grades, at the camera's own size: the box the engine
     reports is in these coordinates. */
  function snapCanvas(video) {
    try {
      var w = video.videoWidth, h = video.videoHeight;
      if (!w || !h) return null;
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(video, 0, 0, w, h);
      return c;
    } catch (e) { return null; }
  }

  function snapshot(video, box) {
    var c = document.createElement('canvas');
    var w = video.videoWidth, h = video.videoHeight;
    var pad = 0.35;
    var bx = box ? Math.max(0, box.x - box.width * pad) : 0;
    var by = box ? Math.max(0, box.y - box.height * pad) : 0;
    var bw = box ? Math.min(w - bx, box.width * (1 + pad * 2)) : w;
    var bh = box ? Math.min(h - by, box.height * (1 + pad * 2)) : h;
    c.width = 200;
    c.height = Math.round(200 * (bh / bw));
    var cx = c.getContext('2d');
    cx.translate(c.width, 0);
    cx.scale(-1, 1);
    cx.drawImage(video, bx, by, bw, bh, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  }

  function feeText(v) { return v == null || v === '' ? 'مش متحدد' : v + ' ج'; }

  /* What the teacher is about to change, field by field. An empty list means
     nothing changed, and then there is nothing to save. */
  function studentDiff(s, data, descriptor, shotsCount) {
    var rows = [];
    if (!s) {
      rows.push({ k: 'الاسم', to: data.name });
      rows.push({ k: 'المجموعة', to: data.group || 'من غير مجموعة' });
      rows.push({ k: 'الشهرية', to: feeText(data.fee.amount) });
      if (data.parentPhone) rows.push({ k: 'ولي الأمر', to: data.parentPhone });
      rows.push({ k: 'وش الطالب', to: descriptor ? 'هيتسجل ويبقى على الكاميرا' : 'مش متسجل' });
      if (data.consent && data.consent.by) {
        rows.push({ k: 'موافقة ولي الأمر', to: data.consent.by +
          (data.consent.relation ? ' · ' + data.consent.relation : '') });
      }
      return rows;
    }
    if (s.name !== data.name) rows.push({ k: 'الاسم', from: s.name, to: data.name });
    if ((s.group || '') !== (data.group || '')) {
      rows.push({ k: 'المجموعة', from: s.group || 'من غير مجموعة', to: data.group || 'من غير مجموعة' });
    }
    if (Number((s.fee && s.fee.amount) || 0) !== Number(data.fee.amount || 0)) {
      rows.push({ k: 'الشهرية', from: feeText(s.fee && s.fee.amount), to: feeText(data.fee.amount) });
    }
    if ((s.phone || '') !== data.phone) rows.push({ k: 'تليفون الطالب', from: s.phone || 'مفيش', to: data.phone || 'مفيش' });
    if ((s.parentPhone || '') !== data.parentPhone) {
      rows.push({ k: 'تليفون ولي الأمر', from: s.parentPhone || 'مفيش', to: data.parentPhone || 'مفيش' });
    }
    if ((s.address || '') !== data.address) rows.push({ k: 'مكان الإقامة', from: s.address || 'مفيش', to: data.address || 'مفيش' });
    if (descriptor) {
      rows.push({ k: 'وش الطالب', from: s.descriptor ? 'متسجل قبل كده' : 'مش متسجل',
        to: shotsCount ? shotsCount + ' صور جديدة' : 'الصورة اللي الكاميرا شافتها' });
    }
    var hadConsent = s.consent && s.consent.by;
    var hasConsent = data.consent && data.consent.by;
    if (hadConsent !== hasConsent && hasConsent) {
      rows.push({ k: 'موافقة ولي الأمر', from: hadConsent || 'مش متسجلة',
        to: data.consent.by + (data.consent.relation ? ' · ' + data.consent.relation : '') });
    }
    return rows;
  }

  function applySave(id, data, descriptor, descriptors) {
    var student;
    if (id) {
      student = store.updateStudent(id, data);
      if (descriptors) store.updateStudent(id, { descriptor: descriptor, descriptors: descriptors });
    } else {
      student = store.addStudent(Object.assign({}, data, { descriptor: descriptor, descriptors: descriptors }));
    }

    if (pending && pending.alertId) decide(pending.alertId, 'enrolled', student.id);

    rebuildFaces();
    closeModal();
    pending = null;
    render();
    if (id) toast('اتحفظت بيانات ' + student.name);
    else toast('اتسجل ' + student.name, 'كوده ' + student.code);
  }

  function save(id) {
    var name = $('#fName').value.trim();
    if (!name) { toast('اكتب اسم الطالب'); return; }

    var feeRaw = $('#fFee').value.trim();
    var data = {
      name: name,
      group: $('#fGroup').value.trim(),
      phone: $('#fPhone').value.trim(),
      parentPhone: $('#fParent').value.trim(),
      address: $('#fAddr').value.trim(),
      fee: { amount: feeRaw ? Number(feeRaw) : null }
    };

    var descriptors = shots.length >= 5 ? shots.slice()
      : (pending && pending.descriptor ? [pending.descriptor] : null);
    var descriptor = descriptors ? descriptors[0] : null;

    var consentBy = $('#fConsent').value.trim();
    var consentRel = $('#fConsentRel').value.trim();
    var consent = consentBy ? {
      by: consentBy,
      relation: consentRel || null,
      at: (id && store.studentById(id) && store.studentById(id).consent && store.studentById(id).consent.at) || Date.now()
    } : (id && store.studentById(id) ? store.studentById(id).consent : null);

    data.consent = consent;

    // A face template of a minor needs a record of who agreed to it, taken at
    // the only moment the parent is actually in the room. A name with no
    // relation is a name a parent can dispute later, so both are required.
    if (descriptor && !consent) {
      toast('اكتب مين وافق على تسجيل الوش الأول');
      $('#fConsent').focus();
      return;
    }
    if (consent && !consent.relation) {
      toast('اختار صفته: الأب ولا الأم ولا الوصي');
      $('#fConsentRel').focus();
      return;
    }

    // Two students with the same face is a data problem, not a design choice.
    if (descriptor) {
      var clash = null;
      store.listStudents().forEach(function (s) {
        if (s.id === id) return;
        var theirs = (s.descriptors && s.descriptors.length) ? s.descriptors : (s.descriptor ? [s.descriptor] : []);
        theirs.forEach(function (d0) {
          var d = distance(descriptor, d0);
          if (d < ((face && face.threshold) || 0.45) && (!clash || d < clash.d)) clash = { s: s, d: d };
        });
      });
      if (clash) {
        toast('الوش ده قريب من ' + clash.s.name + ' (' + clash.s.code + '). مش هينفع يتسجل مرتين.');
        return;
      }
    }

    var s0 = id ? store.studentById(id) : null;

    /* The dialog and the save read the same object. Not the form, not a second
       read of the fields: this copy is what the teacher is approving and what
       applySave() writes, so a field cannot move between the two. */
    if (descriptor && lastSpread != null) data.poseSpread = lastSpread;
    var payload = JSON.parse(JSON.stringify(data));
    var rows = studentDiff(s0, payload, descriptor, shots.length);

    if (!rows.length) {
      toast('مفيش حاجة اتغيرت');
      closeModal();
      return;
    }

    var enrolling = !!descriptor && !(s0 && s0.descriptor);
    askConfirm({
      title: s0 ? 'هتتغير بيانات ' + s0.name : 'هيتسجل طالب جديد',
      sub: s0 ? 'دي الحاجات اللي هتتغير، ولو مش مظبوطة ارجع عدّلها.' : 'اتأكد من البيانات قبل ما نحفظ.',
      rows: rows,
      ok: enrolling ? 'تمام، سجّل الوش' : 'أيوه، احفظ',
      tone: enrolling ? 'primary' : 'primary',
      note: enrolling ? 'بعد كده الكاميرا هتعرفه من وشه.' : '',
      run: function () { applySave(id, payload, descriptor, descriptors); }
    });
  }

  /* ---------------- actions on rows ---------------- */

  document.addEventListener('click', function (e) {
    var t = e.target;

    var chip = t.closest('[data-noface]');
    if (chip) {
      noFaceOnly = !noFaceOnly;
      renderStudents();
      return;
    }

    var link = t.closest('[data-contact]');
    if (link) {
      // Tapping the WhatsApp button is the teacher's contact with the parent;
      // that is what the insight line reports later.
      store.noteContact(link.dataset.contact, link.dataset.kind);
      return;                       // let the link open WhatsApp
    }

    var row = t.closest('tr[data-student]');
    if (row && !t.closest('button') && !t.closest('a')) {
      openStudent(row.dataset.student);
      return;
    }

    var pay = t.closest('[data-pay]');
    if (pay) {
      e.stopPropagation();
      var sid = pay.dataset.pay;
      var s = store.studentById(sid);
      if (!s) return;
      var amt = (s.fee && s.fee.amount) || null;
      if (store.paid(sid, month)) {
        askConfirm({
          title: 'إلغاء دفع ' + s.name,
          sub: 'الدفعة هتتشال من حساب الشهر ده.',
          rows: [{ k: 'الشهر', from: monthLabel(month) }, { k: 'المبلغ', from: feeText(amt) }],
          ok: 'أيوه، شيلها',
          tone: 'danger',
          run: function () {
            store.db.payments = store.db.payments.filter(function (p) {
              return !(p.studentId === sid && p.month === month);
            });
            store._save();
            toast('اتشال دفع ' + s.name);
            render();
          }
        });
      } else {
        askConfirm({
          title: 'تسجيل دفع ' + s.name,
          sub: 'الدفع بيتحسب على الشهر ده بس، ومش مربوط بمواعيد المجموعة.',
          rows: [
            { k: 'الطالب', to: s.name + ' · ' + s.code },
            { k: 'الشهر', to: monthLabel(month) },
            { k: 'المبلغ', to: feeText(amt) }
          ],
          ok: 'أيوه، سجّل الدفع',
          run: function () {
            store.pay(sid, month, amt);
            toast('اتسجل دفع ' + s.name + ' لشهر ' + monthLabel(month));
            render();
          }
        });
      }
      return;
    }

    var cell = t.closest('[data-att]');
    if (cell) {
      e.stopPropagation();
      var sid2 = cell.dataset.att;
      var day = cell.dataset.day;
      var now = store.attendanceOn(sid2, day);
      var next = !now ? 'present' : (now.state === 'excused' ? null : 'excused');
      store.setAttendanceState(sid2, day, next);
      var who = store.studentById(sid2);
      toast(next === 'present' ? 'حاضر: ' + (who ? who.name : '')
        : next === 'excused' ? 'بعذر: ' + (who ? who.name : '')
        : 'اتشال التسجيل');
      render();
      return;
    }

    var roll = t.closest('[data-roll]');
    if (roll) {
      e.stopPropagation();
      openRollCall(roll.dataset.roll);
      return;
    }

    var sc = t.closest('[data-scancel]');
    if (sc) {
      e.stopPropagation();
      store.setSessionStatus(sc.dataset.scancel, 'cancelled');
      toast('الحصة اتلغت، ومش هتتحسب غياب لحد');
      render();
      return;
    }
    var so = t.closest('[data-sopen]');
    if (so) {
      e.stopPropagation();
      store.setSessionStatus(so.dataset.sopen, 'open');
      render();
      return;
    }
    var sd = t.closest('[data-sdel]');
    if (sd) {
      e.stopPropagation();
      store.removeSession(sd.dataset.sdel);
      render();
      return;
    }
    var sm = t.closest('[data-smove]');
    if (sm) {
      e.stopPropagation();
      var sess = store.sessionById(sm.dataset.smove);
      if (!sess) return;
      movingId = sess.id;
      $('#sxGroup').value = sess.groupId || '';
      $('#sxDate').value = sess.day;
      $('#sxTime').value = sess.time || '17:00';
      $('#sxAdd').textContent = 'انقل الحصة هنا';
      toast('اختار اليوم والوقت الجديد، وبعدها دوس انقل الحصة');
      return;
    }

    var gs = t.closest('#grSave');
    if (gs) {
      e.stopPropagation();
      var st = groupFormState();
      if (!st.name) { toast('اكتب اسم المجموعة الأول'); return; }
      if (st.id) store.updateGroup(st.id, { name: st.name, days: st.days, time: st.time });
      else store.addGroup(st);
      clearGroupForm();
      toast('المجموعة اتحفظت');
      render();
      return;
    }
    var gc = t.closest('#grClear');
    if (gc) { e.stopPropagation(); clearGroupForm(); return; }
    var ge = t.closest('[data-gredit]');
    if (ge) {
      e.stopPropagation();
      var g = store.groupById(ge.dataset.gredit);
      if (!g) return;
      $('#grId').value = g.id;
      $('#grName').value = g.name;
      $('#grTime').value = g.time || '17:00';
      $$('#grDays button').forEach(function (b) {
        b.setAttribute('aria-pressed', (g.days || []).indexOf(Number(b.dataset.day)) >= 0 ? 'true' : 'false');
      });
      return;
    }
    var gd = t.closest('[data-grdel]');
    if (gd) {
      e.stopPropagation();
      var gg = store.groupById(gd.dataset.grdel);
      if (!gg) return;
      var inGroup = store.listStudents().filter(function (x) { return x.groupId === gg.id; });
      askConfirm({
        title: 'حذف مجموعة ' + gg.name,
        sub: 'المواعيد المتكررة بتاعتها هتتشال من الجدول.',
        rows: [
          { k: 'المجموعة', from: gg.name },
          { k: 'الطلاب', from: inGroup.length ? inGroup.length + ' طالب هيرجعوا من غير مجموعة' : 'مفيش طلاب' },
          { k: 'مواعيدها', from: (gg.days || []).length + ' يوم في الأسبوع' }
        ],
        ok: 'أيوه، احذفها',
        tone: 'danger',
        run: function () {
          store.removeGroup(gg.id);
          toast('المجموعة اتشالت، والطلاب بقوا من غير مجموعة');
          render();
        }
      });
      return;
    }
    var dayBtn = t.closest('#grDays button');
    if (dayBtn) {
      e.stopPropagation();
      dayBtn.setAttribute('aria-pressed', dayBtn.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
      return;
    }
    var sa = t.closest('#sxAdd');
    if (sa) {
      e.stopPropagation();
      var day2 = $('#sxDate').value, time2 = $('#sxTime').value;
      if (!day2 || !time2) { toast('اختار اليوم والوقت'); return; }
      if (movingId) {
        store.moveSession(movingId, day2, time2);
        movingId = null;
        $('#sxAdd').textContent = 'ضيف حصة';
        toast('الحصة اتأجلت لليوم ده');
      } else {
        var gid = $('#sxGroup').value;
        if (!gid) { toast('اعمل مجموعة الأول'); return; }
        store.addSession({ groupId: gid, day: day2, time: time2 });
        toast('اتضافت حصة زيادة');
      }
      render();
      return;
    }

    var pres = t.closest('[data-present]');
    if (pres) {
      e.stopPropagation();
      var p = store.studentById(pres.dataset.present);
      store.markAttendance(pres.dataset.present);
      toast('اتسجل حضور ' + (p ? p.name : ''));
      render();
      return;
    }

    var enrol = t.closest('[data-enrol]');
    if (enrol) {
      e.stopPropagation();
      var aids = enrol.dataset.enrol.split(',');
      var alert = store.db.alerts.filter(function (a) { return a.id === aids[0]; })[0];
      // The face the camera already saw is a usable template, so the teacher
      // can enrol from the notification without the student standing there.
      openModal(null, alert ? { alertId: aids.join(','), descriptor: alert.descriptor || null } : null);
      return;
    }

    var vis = t.closest('[data-visitor]');
    if (vis) {
      e.stopPropagation();
      decide(vis.dataset.visitor, 'visitor');
      toast('اتحسب دخيل، وصورته اتشالت');
      return;
    }
  });

  /* ---------------- the backup ----------------
     Until Firestore is proven on the teacher's own project, this phone is the
     only copy of every lesson, every payment and every face. One tap writes the
     whole centre into one file and hands it to the phone's share sheet, so it
     can go to WhatsApp, Drive or Files; a browser without sharing downloads it
     the ordinary way. The file is plain JSON and holds everything the account
     holds, including the face numbers, so it is the teacher's own business and
     nobody else's. */
  function backupName() { return 'facegate-' + S.dayKey() + '.json'; }

  function backupJson() {
    return JSON.stringify({
      app: 'facegate',
      version: 1,
      exportedAt: new Date().toISOString(),
      account: store.db.account,
      db: store.db
    });
  }

  function saveToDevice(name, text) {
    var blob = new Blob([text], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  function counts(db) {
    return {
      students: (db.students || []).length,
      attendance: (db.attendance || []).length,
      payments: (db.payments || []).length,
      sessions: (db.sessions || []).length,
      alerts: (db.alerts || []).length
    };
  }

  $('#backupBtn').addEventListener('click', function () {
    var name = backupName();
    var text = backupJson();
    var file = null;
    try { file = new File([text], name, { type: 'application/json' }); } catch (e) { file = null; }
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: name }).then(function () {
        toast('النسخة اتبعتت · ' + name);
      }).catch(function () {
        // the share sheet was closed, or this browser will not take a file
        saveToDevice(name, text);
        toast('النسخة نزلت على الموبايل · ' + name);
      });
      return;
    }
    saveToDevice(name, text);
    toast('النسخة نزلت على الموبايل · ' + name);
  });

  $('#restoreBtn').addEventListener('click', function () { $('#restoreFile').click(); });

  $('#restoreFile').addEventListener('change', function () {
    var f = this.files && this.files[0];
    this.value = '';
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function () {
      var parsed = null;
      try { parsed = JSON.parse(String(reader.result)); } catch (e) { parsed = null; }
      var db = parsed && parsed.db;
      if (!db || !Array.isArray(db.students)) {
        toast('الملف ده مش نسخة من FaceGate', true);
        return;
      }
      var have = counts(store.db), got = counts(db);
      askConfirm({
        title: 'استرجاع نسخة',
        sub: 'النسخة دي هتحل مكان اللي على الجهاز. لو الجهاز فيه شغل أحدث، اعمله نسخة الأول.',
        rows: [
          { k: 'الطلاب', from: have.students, to: got.students },
          { k: 'الحضور', from: have.attendance, to: got.attendance },
          { k: 'المدفوعات', from: have.payments, to: got.payments },
          { k: 'الحصص', from: have.sessions, to: got.sessions }
        ],
        note: 'الملف متصدّر في ' + (parsed.exportedAt ? String(parsed.exportedAt).slice(0, 10) : 'تاريخ مش معروف') + '.',
        ok: 'استرجع',
        run: function () {
          ['students', 'groups', 'sessions', 'attendance', 'payments', 'alerts', 'contacts'].forEach(function (coll) {
            store.db[coll] = Array.isArray(db[coll]) ? db[coll] : [];
          });
          if (db.account && db.account.name) store.db.account = db.account;
          store._save();
          rebuildFaces();
          render();
          toast('النسخة اترجعت · ' + got.students + ' طالب');
        }
      });
    };
    reader.readAsText(f);
  });

  /* ---------------- excel (csv) export ---------------- */

  function download(filename, rows) {
    var body = rows.map(function (r) {
      return r.map(function (c) {
        var v = String(c == null ? '' : c);
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      }).join(',');
    }).join('\r\n');
    var blob = new Blob(['\ufeff' + body], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    toast('اتصدّر ' + filename);
  }

  $('#exportAtt').addEventListener('click', function () {
    var n = daysInMonth(month);
    var head = ['الاسم', 'الكود'];
    for (var d = 1; d <= n; d++) head.push(String(d));
    head.push('أيام الحضور');
    var rows = [head];
    store.listStudents().forEach(function (s) {
      var days = {};
      store.daysPresent(s.id, month).forEach(function (k) { days[Number(k.slice(8))] = 1; });
      var r = [s.name, s.code];
      for (var d = 1; d <= n; d++) r.push(days[d] ? 'حاضر' : '');
      r.push(Object.keys(days).length);
      rows.push(r);
    });
    download('حضور-' + month + '.csv', rows);
  });

  $('#exportMoney').addEventListener('click', function () {
    var rows = [['الاسم', 'الكود', 'الشهرية', 'الحالة', 'تليفون ولي الأمر']];
    store.listStudents().forEach(function (s) {
      rows.push([s.name, s.code, (s.fee && s.fee.amount) || '',
        store.paid(s.id, month) ? 'مدفوع' : 'مش مدفوع', s.parentPhone || '']);
    });
    download('فلوس-' + month + '.csv', rows);
  });

  // Who is absent today, out of the same rules the screen uses.
  document.addEventListener('click', function (e) {
    if (!e.target.closest('#exportAbsent')) return;
    var co = IN.closeOut(store, S.dayKey());
    var rows = [['الاسم', 'الكود', 'تليفون ولي الأمر', 'غاب من آخر 5', 'شهور مش مدفوعة']];
    co.absent.forEach(function (s) {
      var r = IN.attendanceRecord(store, s.id, S.dayKey(), 5);
      rows.push([s.name, s.code, s.parentPhone || '', r.missed, IN.unpaidMonths(store, s.id, 3).length]);
    });
    download('غياب-' + S.dayKey() + '.csv', rows);
  });

  /* ---------------- add button ---------------- */

  $('#addBtn').addEventListener('click', function () { openModal(null); });

  /* ---------------- the notification ----------------
     The popup is only an announcement: the stranger is already in the
     strangers page, so ignoring it loses nothing. */
  var popup = $('#popup');
  var popupTimer = null;
  var seen = {};

  function showStrangerPopup(alertId) {
    var a = store.db.alerts.filter(function (x) { return x.id === alertId; })[0];
    if (!a) return;
    var url = photoUrl(a);
    popup.innerHTML =
      '<div class="pp-ph">' + (url ? '<img src="' + esc(url) + '" alt="">' : '') + '</div>' +
      '<div class="pp-t"><b>في حد واقف على الكاميرا مش متسجل</b>' +
        '<em>' + esc(timeOf(a.at)) + ' · محفوظ في صفحة الغرباء</em></div>' +
      '<button class="btn sm primary" id="ppOpen" type="button">شوف الدخلاء</button>' +
      '<button class="x" id="ppClose" type="button" aria-label="إغلاق">✕</button>';
    popup.hidden = false;
    $('#ppOpen').addEventListener('click', function () {
      popup.hidden = true;
      setView('alerts');
    });
    $('#ppClose').addEventListener('click', function () { popup.hidden = true; });
    clearTimeout(popupTimer);
    popupTimer = setTimeout(function () { popup.hidden = true; }, 14000);
  }

  function watchStrangers() {
    store.openAlerts().forEach(function (a) {
      if (seen[a.id]) return;
      seen[a.id] = 1;
      if (a.id === bootStamp) return;          // already on screen when the page opened
      showStrangerPopup(a.id);
    });
    setTimeout(watchStrangers, 4000);
  }

  var bootStamp = null;

  /* ---------------- boot ---------------- */

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (!modalWrap.hidden) closeModal();
      else if (!sheetWrap.hidden) closeSheet();
    }
  });

  // Anything already waiting when the page opens belongs in the page, not
  // in a popup the teacher did not ask for.
  store.openAlerts().forEach(function (a) { seen[a.id] = 1; });
  rebuildFaces();
  setView('overview');
  bootSync();
  paintConnection();
  watchStrangers();

  /* Built without Firebase, this dashboard is one device's notebook. Say it at
     the top of the page: an empty centre with no explanation reads as lost
     data, and a teacher who thinks his students are gone will not trust the
     rest of the screen. */
  function paintConnection() {
    if (sync || syncProject) return;
    var main = document.querySelector('.main');
    if (!main || document.getElementById('notConnected')) return;
    var el = document.createElement('div');
    el.id = 'notConnected';
    el.className = 'notconn';
    el.innerHTML = '<b>الشاشة دي مش متوصلة بـ Firebase</b>' +
      '<p>اللي بتشوفه هنا محفوظ على الجهاز ده بس، ومش بيوصل للكاميرا ولا لجهاز تاني. ' +
      'البيانات مش ضايعة: هي على الجهاز اللي اتسجلت عليه. عشان تبقى في مكان واحد، ' +
      'حط مفاتيح Firebase في assets/js/config.js وانشر تاني.</p>';
    main.insertBefore(el, main.firstChild);
  }

  // A tiny surface for the screenshot harness, so frames show real data.
  /* The pill in the header says where today's work is: on this device, on its
     way, saved, or not saved with the reason. It never says saved unless the
     last upload actually came back. */
  function paintSync() {
    var dot = $('#syncDot'), txt = $('#syncText');
    if (!dot || !txt || !sync) return;
    var m = sync.state.mode;
    dot.dataset.mode = m;
    txt.textContent = m === 'synced' ? 'محفوظ على Firebase'
      : m === 'pending' ? 'بيتحفظ…'
      : m === 'error' ? 'مش بيتحفظ · على الجهاز'
      : m === 'off' ? 'على الجهاز'
      : 'بنتواصل…';
    dot.title = sync.state.error || txt.textContent;
  }

  function bootSync() {
    if (!sync) { paintSync(); return; }
    paintSync();
    // the token belongs to the Firebase SDK; the mirror only carries it
    var refreshToken = function () {
      if (!window.FaceGateAuth || !window.FaceGateAuth.fbToken) return;
      window.FaceGateAuth.fbToken().then(function (t) {
        if (t) { session.fbToken = t; session.uid = window.FaceGateAuth.uid(); sync.setToken(t); }
      });
    };
    refreshToken();
    setInterval(refreshToken, 25 * 60 * 1000);
    sync.start(function () {
      rebuildFaces();
      render();
      paintSync();
    }).then(paintSync);
    setInterval(paintSync, 1500);
  }

  window.FaceGateAdmin = {
    store: store,
    setView: setView,
    openRollCall: openRollCall,
    openCard: openCard,
    askConfirm: askConfirm,
    setMonth: function (mk) { month = mk; render(); },
    openStudent: openStudent,
    openModal: openModal,
    decide: decide,
    showStrangerPopup: showStrangerPopup,
    render: render,
    syncState: function () { return sync ? sync.state : null; },
    snapshot: function () {
      return { students: store.listStudents().length, view: view, month: month };
    }
  };
})();
