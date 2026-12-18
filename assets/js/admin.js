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
  /* The face engine is the kiosk's and only the kiosk's. This project is built
     without it: no engine, no models, no camera, and no way to take a face
     here. A face is taken on the camera screen by the student, and the only
     thing this page needs from that world is the distance scale, so the two
     numbers it uses are written down here. The scale is the engine's: 0 is the
     same face, 2 is opposite, a stranger sits near 1.35. */
  var FACE_THRESHOLD = 1.12;                 // must equal face-engine.js matchThreshold
  var SAME_FACE = 0.89;                      // duplicateThreshold: one face, two names
  var SAME_ALERT = FACE_THRESHOLD * 0.85;    // two sightings of one stranger
  var IN = window.FaceGateInsights;

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var YEARS = ['أول إعدادي', 'تاني إعدادي', 'تالت إعدادي',
               'أول ثانوي', 'تاني ثانوي', 'تالت ثانوي'];
  var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
                'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  var DAYS = ['سبت', 'حد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة'];

  var view = 'overview';
  var month = S.monthKey();
  var q = '';
  /* studentId -> when his mark landed on this screen, so a row that arrived
     while the teacher was looking can say so. Declared here because the first
     render runs before the live loop is even set up. */
  var fresh = {};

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

  // A photo is either a local data URL or a hosted link from Imgbb.
  function photoUrl(a) {
    if (!a || !a.photo) return null;
    return typeof a.photo === 'string' ? a.photo : (a.photo.url || null);
  }

  /* The picture the teacher opens is the whole frame the camera saw, not a
     crop of the face: he asked for the room, and he knows who else can be in
     it. `frame` is that picture; `photo` is the same one on records filed
     before it existed, so one helper answers both. */
  function frameUrl(a) {
    if (!a) return null;
    if (a.frame) return typeof a.frame === 'string' ? a.frame : (a.frame.url || null);
    return photoUrl(a);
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
    groups: ['المجاميع', 'اسم وميعاد وأيام، بتنظّم الطلاب والحسابات'],
    group: ['مجموعة', 'طلابها وحضورها وفلوسها وامتحاناتها'],
    exams: ['الامتحانات', 'درجات الطلاب في كل امتحان، ومتوسط كل واحد'],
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

  var gpQEl = $('#gpQ');
  if (gpQEl) {
    gpQEl.addEventListener('input', function (e) {
      gq = e.target.value.trim().toLowerCase();
      renderGroups();
    });
  }

  var gToggle = $('#gToggle');
  if (gToggle) {
    gToggle.addEventListener('click', function () {
      var side = $('#gside');
      if (side) side.dataset.open = side.dataset.open === '1' ? '0' : '1';
    });
  }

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

  /* The engine's own measurements, filed from measure.html on the kiosk. They
     are the teacher's own data: he sees them here and deletes them here, with
     no console and no request to anybody. */
  var engineRuns = null;          // null: not asked yet, []: asked, none
  function loadEngineRuns() {
    if (!sync || !sync.diagnostics) { engineRuns = []; paintEngineRuns(); return; }
    sync.diagnostics.list().then(function (rows) {
      engineRuns = rows || [];
      paintEngineRuns();
    }).catch(function (e) {
      console.warn('FaceGate diagnostics:', e && e.message);
      engineRuns = [];
      paintEngineRuns();
    });
  }

  function runWhen(r) {
    var t = r.at ? new Date(r.at) : (r.atServer ? new Date(r.atServer) : null);
    if (!t || isNaN(t)) return '—';
    return t.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' }) + ' · ' + timeOf(t);
  }

  function paintEngineRuns() {
    var box = $('#engineRuns');
    if (!box) return;
    if (!engineRuns || !engineRuns.length) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = '<b>قياسات المحرك</b>' +
      '<span>كل مرة تتشغّل صفحة القياس وتتبعت، بتتسجل هنا. دي بياناتك، وتقدر تمسحها.</span>' +
      '<div class="runs">' + engineRuns.map(function (r) {
        var worst = (r.worst == null) ? '—' : (Math.round(r.worst * 100) / 100).toFixed(2);
        var best = (r.best == null) ? '—' : (Math.round(r.best * 100) / 100).toFixed(2);
        return '<div class="run" data-run="' + esc(r.id) + '">' +
          '<span class="when">' + esc(runWhen(r)) + '</span>' +
          '<span class="what">' + esc(r.modelId || '—') + ' · الحد ' + esc(String(r.threshold == null ? '—' : r.threshold)) +
            ' · أقرب ' + best + ' · أبعد ' + worst + '</span>' +
          '<button class="btn sm ghost" type="button" data-run-del="' + esc(r.id) + '">امسح</button>' +
          '</div>';
      }).join('') + '</div>';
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
    paintEngineRuns();
    if (view === 'overview') renderOverview();
    if (view === 'students') renderStudents();
    if (view === 'attendance') renderAttendance();
    if (view === 'groups') renderGroups();
    if (view === 'group') renderGroupPage();
    paintGroupSide();
    if (view === 'exams') renderExams();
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

  var onlyGroup = '';      // set when a section is opened from a group page

  function filtered() {
    var list = store.listStudents();
    if (onlyGroup) list = list.filter(function (s) { return s.groupId === onlyGroup; });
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
      return '<tr data-student="' + esc(s.id) + '"' + (isFresh(s.id) ? ' class="is-new"' : '') + '>' +
        '<td class="name">' + esc(s.name) +
          (faceState(s) === 'legacy' ? ' <span class="tag warn" title="الوش متسجل بمحرك قديم ومش بيتقارن بالجديد">الوش محتاج يتسجل تاني</span>' : '') +
        '</td>' +
        '<td><span class="code">' + esc(s.code) + '</span></td>' +
        '<td class="dim">' + esc((a.groupId && store.groupById(a.groupId) ? store.groupById(a.groupId).name : s.group) || '—') + '</td>' +
        '<td class="num">' + esc(timeOf(a.at)) +
          (a.state === 'late' ? ' <span class="tag warn">متأخر</span>' : '') + '</td></tr>';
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
    var dupes = IN.duplicates(store, SAME_FACE);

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
    var s = store.studentById(studentId);
    var g = s && s.groupId ? store.groupById(s.groupId) : null;
    var out = {};
    if (!g || !(g.days || []).length) return out;
    var last = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
    for (var d = 1; d <= last; d++) {
      var key = month + '-' + String(d).padStart(2, '0');
      var wd = new Date(key + 'T00:00:00').getDay();
      if (g.days.indexOf(wd) >= 0) out[d] = { day: key, groupId: g.id };
    }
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
          state[Number(a.day.slice(8))] = a.state === 'excused' ? 'ex'
            : a.state === 'late' ? 'late' : 'on';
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

  /* ---------------- the groups ----------------
     A group is a name, a start time and the days it meets. That is the whole
     timetable: there are no lessons to create, and nothing for the teacher to
     choose at the door. When the clock reaches a group's time on a day it
     meets, that group is the one being taken, and the kiosk files the mark
     under it by itself.

     Which group that is comes from the store, not from this file: the kiosk
     asks the same function, so the two screens cannot disagree about who is
     due now. */
  var WEEK_FULL = ['السبت', 'الحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة'];
  var WEEK_SHORT = ['سبت', 'حد', 'تنين', 'تلات', 'أربع', 'خميس', 'جمعة'];

  // getDay() puts Sunday at 0; the centre's week starts on Saturday.
  function dayWord(n) { return WEEK_FULL[(Number(n) + 1) % 7]; }
  function dayShort(n) { return WEEK_SHORT[(Number(n) + 1) % 7]; }

  // 1050 -> «٥:٣٠ م». The same clock the rest of the page speaks.
  function minsClock(n) {
    var h = Math.floor(Number(n) / 60) % 24;
    var m = Number(n) % 60;
    return (h % 12 || 12) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' ص' : ' م');
  }

  function clockText(v) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ''));
    if (!m) return '—';
    return minsClock(Number(m[1]) * 60 + Number(m[2]));
  }

  function groupDaysText(g) {
    var days = (g && g.days) || [];
    if (!days.length) return 'من غير أيام';
    return days.slice().sort(function (x, y) { return ((x + 1) % 7) - ((y + 1) % 7); })
      .map(dayShort).join(' · ');
  }

  function studentsIn(groupId) {
    return store.listStudents().filter(function (s) { return s.groupId === groupId; });
  }

  function cameOn(groupId, day) {
    return studentsIn(groupId).filter(function (s) { return !!store.attendanceOn(s.id, day); });
  }

  /* The one thing on this screen the teacher acts on: whose lesson is open.
     He opens it when the group starts, presses «انتهى» when it ends, and the
     next group opens by itself. Closing is what finalises absence for the
     students who never came; the door never waits for any of it, because a
     recognised student is marked the moment he is recognised. */
  var lastClose = null;      // { closedId, groupId, openedId } for the undo

  function groupName(id) {
    var g = store.groupById(id);
    return g ? g.name : 'مجموعة محذوفة';
  }

  function minsOf(v) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  function undoHtml() {
    if (!lastClose) return '';
    var closed = store.sessionById(lastClose.closedId);
    if (!closed || closed.status !== 'closed') return '';
    if (Date.now() - (closed.closedAt || 0) > 10 * 60000) return '';
    return '<p class="sess-undo">اتقفلت ' + esc(groupName(closed.groupId)) +
      ' · <button type="button" data-sess-undo="' + esc(closed.id) + '">رجّعها</button></p>';
  }

  function paintSession(now, hostSel) {
    var box = $(hostSel || '#gpToday');
    if (!box) return;
    var today = S.dayKey(now);
    var open = store.openSessionNow();

    if (open) {
      var g = store.groupById(open.groupId);
      if (!g) { box.innerHTML = ''; return; }
      var here = studentsIn(g.id);
      var came = cameOn(g.id, today);
      var left = Math.max(0, here.length - came.length);
      var pct = here.length ? Math.round(came.length * 100 / here.length) : 0;
      box.innerHTML =
        '<div class="sess" data-open="1">' +
          '<div class="sess-h"><span class="sess-k"><i></i>مفتوح دلوقتي</span>' +
            '<b>' + esc(g.name) + '</b>' +
            '<em>' + esc(clockText(g.time)) + ' · ' + esc(groupDaysText(g)) + '</em></div>' +
          '<div class="sess-n"><b>' + came.length + '</b>' +
            '<span>من ' + here.length + ' حضروا' + (left ? ' · ' + left + ' لسه' : ' · الكل جه') + '</span></div>' +
          '<div class="sess-bar"><i style="width:' + pct + '%"></i></div>' +
          '<button class="sess-end" type="button" data-sess-end="' + esc(open.id) + '">انتهى</button>' +
          '<div class="sess-mini">' +
            '<button class="btn sm ghost" type="button" data-sess-roll="' + esc(g.id) + '">شوف اللي لسه</button>' +
            '<span class="sess-hint">لما تدوس «انتهى» الغياب بيتقفل على المجموعة دي، واللي بعدها بتفتح لوحدها.</span>' +
          '</div>' +
          undoHtml() +
        '</div>';
      return;
    }

    var next = store.nextGroupToOpen(today);
    var meeting = store.groupsMeetingOn(today);
    box.innerHTML =
      '<div class="sess" data-open="0">' +
        '<div class="sess-h"><span class="sess-k">مفيش حصة مفتوحة</span>' +
          '<b>' + (next ? esc(next.name) : (meeting.length ? 'كل حصص النهاردة اتقفلت' : 'مفيش مجموعات النهاردة')) + '</b>' +
          '<em>' + (next ? esc(clockText(next.time)) + ' · ' + esc(groupDaysText(next)) : '') + '</em></div>' +
        (next ? '<button class="sess-open" type="button" data-sess-open="' + esc(next.id) + '">افتح حصة ' + esc(next.name) + '</button>' : '') +
        '<p class="sess-p">الحضور بيتسجل لكل طالب أول ما الكاميرا تعرفه، في أي وقت. اللي بتعمله هنا إنك تقفل الغياب على المجموعة اللي خلصت.</p>' +
        undoHtml() +
      '</div>';
  }

  /* Closing a session and opening the next one is one action, because that is
     what happens in the room: the group leaves, the next one sits down. */
  function endSession(id, by) {
    var x = store.sessionById(id);
    if (!x) return null;
    var g = store.groupById(x.groupId);
    var after = g ? minsOf(g.time) : null;
    store.closeSession(id, by);
    var next = store.nextGroupToOpen(x.day, after);
    var opened = next ? store.openSession(next.id, x.day) : null;
    lastClose = { closedId: id, groupId: x.groupId, openedId: opened ? opened.id : null };
    return { closed: x, next: next, opened: opened };
  }

  /* If he forgets, the lesson closes itself a while after the group's time and
     the next one opens: the centre never stops because nobody pressed a button.
     Ninety minutes is the length the rest of the app already assumes. */
  var LESSON_MINUTES = 90;

  function autoClose() {
    var open = store.openSessionNow();
    if (!open) return;
    var g = store.groupById(open.groupId);
    if (!g) return;
    var start = minsOf(g.time);
    if (start == null) return;
    var now = new Date();
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var overdue = open.day < S.dayKey(now) || (open.day === S.dayKey(now) && nowMin >= start + LESSON_MINUTES);
    if (!overdue) return;
    var res = endSession(open.id, 'auto');
    if (res && res.next) toast('اتقفلت ' + groupName(res.closed.groupId) + ' لوحدها · فتحت ' + res.next.name);
    else if (res) toast('اتقفلت ' + groupName(res.closed.groupId) + ' لوحدها');
    render();
  }

  /* ---------------- one group's own page ----------------
     Bo moves around by group, not by section: the sidebar lists every group and
     each one has its own page with its students, its attendance, its money and
     its exams. The session card rides on top of it, unchanged, so «انتهى» is
     where he is standing. */
  var gview = { id: null, tab: 'students' };

  function byTime(a, b) {
    var ta = minsOf(a.time), tb = minsOf(b.time);
    return ((ta == null ? 9999 : ta) - (tb == null ? 9999 : tb)) ||
      String(a.name).localeCompare(String(b.name), 'ar');
  }

  function paintGroupSide() {
    var box = $('#gside');
    if (!box) return;
    var groups = store.listGroups().slice().sort(byTime);
    box.innerHTML = '<div class="gh">المجاميع</div>' +
      '<button class="gt" type="button" data-gall="1"' +
        (view === 'groups' ? ' aria-current="true"' : '') + '>' +
        '<b>كل المجاميع</b><em>' + groups.length + '</em></button>' +
      groups.map(function (g) {
        return '<button class="gt" type="button" data-gpage="' + esc(g.id) + '"' +
          (view === 'group' && gview.id === g.id ? ' aria-current="true"' : '') + '>' +
          '<b>' + esc(g.name) + '</b><em>' + esc(clockText(g.time)) + '</em></button>';
      }).join('');
  }

  function openGroupPage(id) {
    gview.id = id;
    if (!gview.tab) gview.tab = 'students';
    setView('group');
    var side = $('#gside');
    if (side) side.dataset.open = '0';
  }

  function studentRows(list, withFee) {
    return list.map(function (s) {
      var rec = store.attendanceOn(s.id, S.dayKey());
      var paid = store.paid(s.id, month);
      return '<tr data-student="' + esc(s.id) + '">' +
        '<td class="name">' + esc(s.name) + '</td>' +
        '<td><span class="code">' + esc(s.code) + '</span></td>' +
        '<td class="dim">' + esc(s.year || '—') + '</td>' +
        (withFee
          ? '<td class="num">' + esc(money(s.fee && s.fee.amount)) + '</td>' +
            '<td>' + (paid ? '<span class="tag ok">مدفوع</span>' : '<span class="tag warn">مش مدفوع</span>') + '</td>'
          : '<td>' + (rec ? (rec.state === 'late' ? '<span class="tag warn">متأخر</span>'
              : rec.state === 'excused' ? '<span class="tag">بعذر</span>' : '<span class="tag ok">حاضر</span>')
            : '<span class="dim">لسه</span>') + '</td>') +
        '</tr>';
    }).join('');
  }

  function renderGroupPage() {
    var host = $('#gpPage');
    if (!host) return;
    var g = gview.id ? store.groupById(gview.id) : null;
    if (!g) {
      host.innerHTML = '<p class="gp-empty">اختار مجموعة من القايمة على الجنب.</p>';
      return;
    }
    var today = S.dayKey();
    var here = studentsIn(g.id);
    var came = cameOn(g.id, today);
    var tabs = [['students', 'الطلاب'], ['attendance', 'الحضور'], ['money', 'الفلوس'], ['exams', 'الامتحانات']];

    host.innerHTML =
      '<div class="gp-h"><div><h2>' + esc(g.name) + '</h2>' +
        '<p>' + esc(groupDaysText(g)) + ' · ' + esc(clockText(g.time)) + ' · ' +
        here.length + ' طالب · حضروا النهاردة ' + came.length + '</p></div></div>' +
      '<div id="gpSession"></div>' +
      '<div class="gp-tabs">' + tabs.map(function (t) {
        return '<button type="button" data-gtab="' + t[0] + '" aria-pressed="' +
          (gview.tab === t[0] ? 'true' : 'false') + '">' + t[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="panel" id="gpBody"></div>';

    paintSession(new Date(), '#gpSession');

    var body = $('#gpBody');
    if (gview.tab === 'students') {
      body.innerHTML = '<div class="panel-h"><b>طلاب المجموعة</b>' +
        '<button class="btn sm ghost" type="button" data-gadd="' + esc(g.id) + '">+ طالب</button></div>' +
        (here.length
          ? '<table class="tbl"><thead><tr><th>الاسم</th><th>الكود</th><th>السنة</th><th>النهاردة</th></tr></thead><tbody>' +
            studentRows(here, false) + '</tbody></table>'
          : '<p class="empty">مفيش طلاب في المجموعة دي. ضيفهم من هنا أو من صفحة الطلاب.</p>');
      return;
    }
    if (gview.tab === 'attendance') {
      var away = here.filter(function (s) { return !store.attendanceOn(s.id, today); });
      body.innerHTML = '<div class="panel-h"><b>حضور النهاردة</b>' +
        '<button class="btn sm ghost" type="button" data-gmonth="' + esc(g.id) + '">حضور الشهر</button></div>' +
        '<div class="gp-roll">' +
          (here.length
            ? here.map(function (s) {
                var rec = store.attendanceOn(s.id, today);
                return '<div class="rc-row"><b>' + esc(s.name) + '</b>' +
                  '<span class="code dim">' + esc(s.code) + '</span><span class="sp"></span>' +
                  (rec
                    ? '<span class="rc-when">' + (rec.state === 'late' ? 'متأخر · ' : rec.state === 'excused' ? 'بعذر · ' : '') +
                      esc(timeOf(rec.at)) + '</span>'
                    : '<button class="btn sm primary" type="button" data-gmark="' + esc(s.id) + '">حضّره</button>' +
                      '<button class="btn sm ghost" type="button" data-glate="' + esc(s.id) + '">متأخر</button>') +
                  '</div>';
              }).join('')
            : '<p class="empty">مفيش طلاب في المجموعة دي.</p>') +
        '</div>' +
        (away.length ? '<p class="mk-note">' + away.length + ' لسه مجابوش. اللي بييجي متأخر بتدوس «حضّره» وبيتسجل بحضوره.</p>' : '');
      return;
    }
    if (gview.tab === 'money') {
      var withFee = here.filter(function (s) { return s.fee && s.fee.amount; });
      var unpaid = withFee.filter(function (s) { return !store.paid(s.id, month); });
      var due = 0, got = 0;
      withFee.forEach(function (s) {
        due += Number(s.fee.amount) || 0;
        if (store.paid(s.id, month)) got += Number(s.fee.amount) || 0;
      });
      body.innerHTML = '<div class="panel-h"><b>فلوس ' + esc(monthLabel(month)) + '</b>' +
        '<span>' + esc(money(got)) + ' من ' + esc(money(due)) + (unpaid.length ? ' · ' + unpaid.length + ' مش مدفوع' : '') + '</span></div>' +
        (here.length
          ? '<table class="tbl"><thead><tr><th>الاسم</th><th>الكود</th><th>السنة</th><th>الشهرية</th><th>الحالة</th></tr></thead><tbody>' +
            studentRows(here, true) + '</tbody></table>'
          : '<p class="empty">مفيش طلاب في المجموعة دي.</p>');
      return;
    }
    var exams = store.listExams(g.id);
    body.innerHTML = '<div class="panel-h"><b>امتحانات المجموعة</b>' +
      '<button class="btn sm ghost" type="button" data-gexam="' + esc(g.id) + '">+ امتحان</button></div>' +
      (exams.length ? exams.map(examCard).join('')
        : '<p class="empty">مفيش امتحانات للمجموعة دي لسه.</p>');
  }

  /* One line per group.  /* One line per group. A centre with thirty of them cannot scroll a page of
     cards, so the row carries the three things that identify a group - time,
     name, days - and nothing else. Tapping it opens the group with its actions,
     which is why no row spends its width on two icons. */
  function groupRow(g, today) {
    var here = studentsIn(g.id);
    var came = cameOn(g.id, today);
    var meetsToday = store.groupsMeetingOn(today).some(function (x) { return x.id === g.id; });
    return '<button class="grow" type="button" data-gopen="' + esc(g.id) + '">' +
      '<span class="grow-t">' + esc(clockText(g.time)) + '</span>' +
      '<span class="grow-n">' + esc(g.name) +
        '<em>' + esc(groupDaysText(g)) + '</em></span>' +
      '<span class="grow-c">' + here.length +
        (meetsToday ? '<i>' + came.length + ' اليوم</i>' : '') + '</span>' +
      '</button>';
  }

  var gq = '';             // the name search
  var gday = '';           // '' = every day, otherwise a getDay() number

  function renderFilter() {
    var box = $('#gpFilter');
    if (!box) return;
    var chips = [{ v: '', label: 'الكل' }].concat(WEEK_FULL.map(function (n, i) {
      return { v: String((i + 6) % 7), label: n };
    }));
    box.innerHTML = chips.map(function (c) {
      return '<button type="button" data-gday="' + c.v + '" aria-pressed="' +
        (String(gday) === c.v ? 'true' : 'false') + '">' + c.label + '</button>';
    }).join('');
  }

  /* The list a teacher with many groups needs: narrowed by a day and by a name,
     and always in clock order rather than in the order the groups were made. */
  function filteredGroups() {
    var list = store.listGroups();
    if (gday !== '') {
      list = list.filter(function (g) { return (g.days || []).indexOf(Number(gday)) >= 0; });
    }
    if (gq) list = list.filter(function (g) { return g.name.toLowerCase().indexOf(gq) >= 0; });
    return list.sort(function (x, y) {
      var tx = /^(\d{1,2}):(\d{2})$/.exec(String(x.time || ''));
      var ty = /^(\d{1,2}):(\d{2})$/.exec(String(y.time || ''));
      var mx = tx ? Number(tx[1]) * 60 + Number(tx[2]) : 9999;
      var my = ty ? Number(ty[1]) * 60 + Number(ty[2]) : 9999;
      return (mx - my) || String(x.name).localeCompare(String(y.name), 'ar');
    });
  }

  function paintGroups(now) {
    var today = S.dayKey(now);
    var all = store.listGroups();
    var list = filteredGroups();
    $('#gpCount').textContent = !all.length
      ? 'لسه مفيش مجموعات'
      : (list.length === all.length ? all.length + ' مجموعة' : list.length + ' من ' + all.length);
    renderFilter();

    $('#gpList').innerHTML = list.length
      ? list.map(function (g) { return groupRow(g, today); }).join('')
      : '<p class="empty">' + (all.length
          ? 'مفيش مجموعة بالاسم أو اليوم ده.'
          : 'لسه مفيش مجموعات. اكتب اسم المجموعة وميعادها وأيامها تحت.') + '</p>';
  }

  /* The group's own sheet: what it is, who is in it, and the three things the
     teacher does with it. One tap from the row, nothing on the row. */
  function openGroupSheet(groupId) {
    var g = store.groupById(groupId);
    if (!g) return;
    var today = S.dayKey();
    var here = studentsIn(g.id);
    var came = cameOn(g.id, today);
    $('#sheet').innerHTML =
      '<div class="sheet-h"><div><h2>' + esc(g.name) + '</h2>' +
        '<p class="sub">' + esc(groupDaysText(g)) + ' · ' + esc(clockText(g.time)) + '</p></div>' +
        '<button class="x" id="sheetClose" type="button" aria-label="إغلاق">✕</button></div>' +
      '<div class="rows">' +
        '<div class="row"><span class="k">الطلاب</span><span class="v">' + here.length + ' طالب</span></div>' +
        '<div class="row"><span class="k">حضروا النهاردة</span><span class="v">' + came.length + ' من ' + here.length + '</span></div>' +
        '<div class="row"><span class="k">الأيام</span><span class="v">' + esc(groupDaysText(g)) + '</span></div>' +
        '<div class="row"><span class="k">الميعاد</span><span class="v">' + esc(clockText(g.time)) + '</span></div>' +
      '</div>' +
      '<div class="sheet-actions">' +
        '<button class="btn" id="gRoll" type="button">حضور النهاردة</button>' +
        '<button class="btn" id="gEdit" type="button">تعديل المجموعة</button>' +
        '<button class="btn danger" id="gDel" type="button">حذف المجموعة</button>' +
      '</div>';
    lastOpenAt = Date.now();
    sheetWrap.hidden = false;
    $('#sheetClose').addEventListener('click', closeSheet);
    $('#gRoll').addEventListener('click', function () { closeSheet(); openGroupRoll(g.id); });
    $('#gEdit').addEventListener('click', function () {
      closeSheet();
      $('#gpId').value = g.id;
      $('#gpName').value = g.name;
      setGroupTime(g.time);
      $('#gpFormTitle').textContent = 'تعديل ' + g.name;
      $$('#gpDays button').forEach(function (b) {
        b.setAttribute('aria-pressed', (g.days || []).indexOf(Number(b.dataset.gpday)) >= 0 ? 'true' : 'false');
      });
      var panel = $('#gpFormPanel');
      if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var nm = $('#gpName');
      if (nm) nm.focus();
    });
    $('#gDel').addEventListener('click', function () {
      closeSheet();
      askConfirm({
        title: 'حذف مجموعة ' + g.name,
        sub: 'المجموعة هتتشال، والطلاب بيرجعوا من غير مجموعة.',
        rows: [{ k: 'المجموعة', from: g.name },
          { k: 'طلابها', from: here.length ? here.length + ' طالب' : 'مفيش طلاب' }],
        ok: 'أيوه، احذفها',
        tone: 'danger',
        run: function () {
          store.removeGroup(g.id);
          if ($('#gpId').value === g.id) clearGroupForm();
          toast('المجموعة اتشالت');
          render();
        }
      });
    });
  }

  var gpTimePicker = null;

  function paintGroupForm() {
    var days = $('#gpDays');
    if (days && !days.dataset.on) {
      days.innerHTML = WEEK_FULL.map(function (n, i) {
        var wd = (i + 6) % 7;                 // Saturday is 6 in getDay()
        return '<button type="button" data-gpday="' + wd + '" aria-pressed="false">' + n + '</button>';
      }).join('');
      days.dataset.on = '1';
    }
    if (!gpTimePicker && window.FaceGatePicker && $('#gpTimeHost')) {
      var opts = [];
      for (var h = 8; h <= 23; h++) {
        for (var m = 0; m < 60; m += 30) {
          var v = String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
          opts.push({ value: v, label: clockText(v) });
        }
      }
      gpTimePicker = window.FaceGatePicker.mount('#gpTimeHost', {
        id: 'gpTime', title: 'ميعاد البداية', value: '17:00', options: opts
      });
    }
  }

  function setGroupTime(v) {
    if (gpTimePicker) gpTimePicker.set(v || '17:00', true);
    else if ($('#gpTime')) $('#gpTime').value = v || '17:00';
  }

  function groupFormState() {
    return {
      id: $('#gpId').value || null,
      name: $('#gpName').value.trim(),
      time: $('#gpTime').value || null,
      days: $$('#gpDays button[aria-pressed="true"]').map(function (b) { return Number(b.dataset.gpday); })
    };
  }

  function clearGroupForm() {
    $('#gpId').value = '';
    $('#gpName').value = '';
    setGroupTime('17:00');
    $('#gpFormTitle').textContent = 'مجموعة جديدة';
    $$('#gpDays button').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); });
  }

  function renderGroups() {
    var now = new Date();
    paintSession(now);
    paintGroups(now);
    paintGroupForm();
  }

  /* One group's evening: who has not come yet, and the three things the
     teacher does about it. Same shape as the old roll call, because it is the
     same job: it just knows a group and a day instead of a lesson. */
  function openGroupRoll(groupId, day) {
    var g = store.groupById(groupId);
    if (!g) return;
    day = day || S.dayKey();
    var all = studentsIn(g.id);
    var away = all.filter(function (s) { return !store.attendanceOn(s.id, day); });
    var here = all.filter(function (s) { return !!store.attendanceOn(s.id, day); });

    var rows = away.map(function (s) {
      var tel = (s.parentPhone || s.phone || '').replace(/[^0-9+]/g, '');
      var wa = waLink(s.parentPhone, IN.draftMessage('absence', s, session.accountName));
      return '<div class="rc-row"><b>' + esc(s.name) + '</b>' +
        '<span class="code dim">' + esc(s.code) + '</span><span class="sp"></span>' +
        (tel ? '<a class="btn sm ghost" href="tel:' + esc(tel) + '" data-contact="' + esc(s.id) + '" data-kind="absence">اتصال</a>' : '') +
        (wa ? '<a class="btn sm wa" href="' + esc(wa) + '" target="_blank" rel="noopener" data-contact="' + esc(s.id) + '" data-kind="absence">واتساب</a>' : '') +
        '<button class="btn sm primary" data-rc-present="' + esc(s.id) + '" data-rc-day="' + esc(day) + '">حضّره</button>' +
        '<button class="btn sm" data-rc-excuse="' + esc(s.id) + '" data-rc-day="' + esc(day) + '">بعذر</button>' +
        '</div>';
    }).join('');

    var cameRows = here.map(function (s) {
      var rec = store.attendanceOn(s.id, day);
      return '<div class="rc-row quiet"><b>' + esc(s.name) + '</b>' +
        '<span class="code dim">' + esc(s.code) + '</span><span class="sp"></span>' +
        '<span class="rc-when">' + (rec && rec.state === 'excused' ? 'بعذر'
          : (rec ? timeOf(rec.at) : '')) +
          '</span></div>';
    }).join('');

    $('#sheet').innerHTML =
      '<div class="rc-h"><div><h2>' + esc(g.name) + '</h2>' +
        '<p class="rc-sub">' + esc(clockText(g.time)) + ' · ' + esc(groupDaysText(g)) + ' · ' +
        (away.length ? away.length + ' لسه مجابوش · ' + here.length + ' جم'
          : 'الكل جه · ' + here.length) + '</p></div>' +
        '<div class="rc-tools">' +
          '<button class="btn sm ghost" type="button" data-export-group="' + esc(g.id) + '">تصدير الشهر</button>' +
          '<button class="x" id="sheetClose" type="button" aria-label="إغلاق">✕</button></div></div>' +
      (away.length ? rows : '<p class="rc-done">كل طلاب المجموعة جم النهاردة.</p>') +
      (away.length ? '<p class="rc-done">«بعذر» مش بيتحسب غياب في أي حساب، ولا في الرسالة لولي الأمر.</p>' : '') +
      (here.length ? '<p class="sec-t">اللي جم</p><div class="rc-came">' + cameRows + '</div>' : '');

    lastOpenAt = Date.now();
    sheetWrap.hidden = false;
    $('#sheetClose').addEventListener('click', closeSheet);
    $$('#sheet [data-rc-present]').forEach(function (b) {
      b.addEventListener('click', function () {
        var who = store.studentById(b.dataset.rcPresent);
        store.markAttendance(b.dataset.rcPresent, { via: 'teacher', state: 'present', day: b.dataset.rcDay });
        toast('حاضر: ' + (who ? who.name : ''));
        openGroupRoll(groupId, day);
        render();
      });
    });
    $$('#sheet [data-rc-excuse]').forEach(function (b) {
      b.addEventListener('click', function () {
        var who = store.studentById(b.dataset.rcExcuse);
        store.setAttendanceState(b.dataset.rcExcuse, b.dataset.rcDay, 'excused');
        toast('بعذر: ' + (who ? who.name : ''));
        openGroupRoll(groupId, day);
        render();
      });
    });
  }

  /* ---------------- the exams ----------------
     An exam is a name, a date, a group and the mark it is out of. The marks
     are entered for the whole group on one grid, because a teacher with a
     marked paper in front of him types thirty numbers in a row, not thirty
     students one screen at a time. A past exam is the same object, so history
     comes in through the same door. */

  var exGroupPicker = null;
  var exDatePicker = null;

  // '٤٢' typed on an Arabic keyboard is a 42. Numbers must not break.
  function toLatin(s) {
    return String(s == null ? '' : s)
      .replace(/[٠-٩]/g, function (d) { return String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)); })
      .replace(/[۰-۹]/g, function (d) { return String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)); })
      .replace(/[^\d.]/g, '');
  }

  function examDateOptions() {
    var out = [];
    var today = new Date();
    for (var i = -420; i <= 0; i++) {
      var d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
      var key = S.dayKey(d);
      out.push({
        value: key,
        label: d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' }),
        note: (i === 0 ? 'النهاردة · ' : i === -1 ? 'امبارح · ' : '') + dayWord(d.getDay())
      });
    }
    return out;
  }

  function examStats(list) {
    var marks = store.db.marks || [];
    var sum = 0, n = 0;
    list.forEach(function (e) {
      marks.forEach(function (m) {
        if (m.examId === e.id && e.max) { sum += (m.value / e.max) * 100; n++; }
      });
    });
    return { count: list.length, avg: n ? sum / n : null, marks: n };
  }

  function examCard(e) {
    var g = e.groupId ? store.groupById(e.groupId) : null;
    var inGroup = g ? studentsIn(g.id) : store.listStudents();
    var marks = store.marksFor(e.id);
    var done = Object.keys(marks).length;
    var sum = 0, n = 0;
    Object.keys(marks).forEach(function (k) { sum += marks[k]; n++; });
    var avg = n ? (sum / n) : null;
    var pct = (avg != null && e.max) ? Math.round(avg * 100 / e.max) : 0;
    var d = new Date(String(e.date) + 'T00:00:00');
    return '<article class="ex-card" data-exam="' + esc(e.id) + '">' +
      '<div class="ex-top"><b>' + esc(e.name) + '</b>' +
        (avg != null ? '<span class="ex-avg">متوسط ' + Math.round(avg * 10) / 10 + ' من ' + e.max + '</span>' : '') +
        '<button class="ex-x" type="button" data-exdel="' + esc(e.id) + '" aria-label="حذف الامتحان">✕</button>' +
      '</div>' +
      '<div class="ex-meta">' + esc(g ? g.name : 'كل الطلاب') + ' · ' +
        esc(d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'long' })) +
        ' · من ' + esc(String(e.max)) + '</div>' +
      (avg != null ? '<div class="ex-bar"><i style="width:' + pct + '%"></i></div>' : '') +
      '<div class="ex-foot">' +
        '<span class="ex-done">' + (done ? done + ' من ' + inGroup.length + ' اتسجلوا' : 'لسه مفيش درجات') + '</span>' +
        '<button class="btn sm primary" type="button" data-marks="' + esc(e.id) + '">' +
          (done ? 'افتح الدرجات' : 'ادخل الدرجات') + '</button>' +
      '</div>' +
      '</article>';
  }

  function renderExams() {
    var list = store.listExams();
    var st = examStats(list);
    $('#exCount').textContent = list.length
      ? list.length + (list.length === 1 ? ' امتحان' : ' امتحان') : 'لسه مفيش امتحانات';

    $('#exStats').innerHTML = list.length
      ? statCard('امتحانات مسجلة', st.count, 'امتحان', '') +
        statCard('متوسط عام', st.avg == null ? '—' : Math.round(st.avg) + '٪', st.marks + ' درجة', st.avg != null ? 'ok' : '')
      : '';

    $('#exList').innerHTML = list.length
      ? list.map(examCard).join('')
      : '<p class="empty">لسه مفيش امتحانات. اكتب اسم الامتحان وميعاده والمجموعة اللي امتحنته، وبعدها تدخل الدرجات كلها في جدول واحد.</p>';

    if (!exGroupPicker && window.FaceGatePicker && $('#exGroupHost')) {
      var groups = store.listGroups();
      exGroupPicker = window.FaceGatePicker.mount('#exGroupHost', {
        id: 'exGroup',
        title: 'اختار المجموعة',
        value: groups.length ? groups[0].id : '',
        placeholder: 'اختار المجموعة',
        empty: 'مفيش مجموعات لسه. اعملها من «المجاميع» الأول.',
        options: groups.map(function (g) {
          return { value: g.id, label: g.name, note: groupDaysText(g) + ' · ' + clockText(g.time) };
        })
      });
    }
    if (!exDatePicker && window.FaceGatePicker && $('#exDateHost')) {
      exDatePicker = window.FaceGatePicker.mount('#exDateHost', {
        id: 'exDate', title: 'تاريخ الامتحان', value: S.dayKey(), options: examDateOptions()
      });
    }
  }

  function clearExamForm() {
    $('#exId').value = '';
    $('#exName').value = '';
    $('#exMax').value = '100';
    $('#exFormTitle').textContent = 'امتحان جديد';
    if (exDatePicker) exDatePicker.set(S.dayKey(), true);
  }

  /* The grid. One row per student of the group, one number each, and the next
     row is one Enter away: that is the whole interaction, because the teacher
     is reading from a pile of papers and typing with one thumb. */
  function openMarks(examId) {
    var e = store.examById(examId);
    if (!e) return;
    var g = e.groupId ? store.groupById(e.groupId) : null;
    var list = g ? studentsIn(g.id) : store.listStudents();
    var marks = store.marksFor(e.id);

    var rows = list.map(function (s) {
      var v = marks[s.id];
      return '<label class="mk-row" data-row="' + esc(s.id) + '">' +
        '<span class="mk-n"><b>' + esc(s.name) + '</b><em>' + esc(s.code) + '</em></span>' +
        '<span class="mk-v">' +
          '<input class="mk-in" type="text" inputmode="decimal" enterkeyhint="next" ' +
            'data-mk="' + esc(s.id) + '" value="' + (v == null ? '' : esc(String(v))) + '" ' +
            'aria-label="درجة ' + esc(s.name) + '">' +
          '<em class="mk-of">من ' + esc(String(e.max)) + '</em>' +
        '</span>' +
        '</label>';
    }).join('');

    function head() {
      var m = store.marksFor(e.id);
      var n = Object.keys(m).length;
      return '<div class="mk-h"><div><h2>' + esc(e.name) + '</h2>' +
        '<p class="mk-sub">' + esc(g ? g.name : 'كل الطلاب') + ' · من ' + esc(String(e.max)) +
        ' · <span id="mkDone">' + n + '</span> من ' + list.length + ' اتسجلوا</p></div>' +
        '<button class="x" id="sheetClose" type="button" aria-label="إغلاق">✕</button></div>';
    }

    $('#sheet').innerHTML = head() +
      '<div class="mk-list">' + (list.length ? rows
        : '<p class="rc-done">مفيش طلاب في المجموعة دي.</p>') + '</div>' +
      '<p class="mk-note">اكتب الدرجة والتالي بيتفتح لوحده. الدرجة اللي أكبر من ' + esc(String(e.max)) + ' مش بتتحسب.</p>';

    lastOpenAt = Date.now();
    sheetWrap.hidden = false;
    $('#sheetClose').addEventListener('click', closeSheet);

    var inputs = $$('#sheet .mk-in');
    inputs.forEach(function (inp, i) {
      inp.addEventListener('input', function () {
        var raw = toLatin(inp.value);
        var v = raw === '' ? null : Number(raw);
        if (v != null && v > Number(e.max)) {
          v = Number(e.max);
          raw = String(v);
        }
        inp.value = raw;
        inp.dataset.ok = (v == null) ? '0' : '1';
        store.setMark(e.id, inp.dataset.mk, v);
        var done = document.getElementById('mkDone');
        if (done) done.textContent = Object.keys(store.marksFor(e.id)).length;
      });
      inp.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          var next = inputs[i + 1];
          if (next) { next.focus(); next.select(); }
          else inp.blur();
        }
      });
      inp.addEventListener('focus', function () { inp.select(); });
    });

    // The first row with no mark is where the typing starts.
    var first = inputs.filter(function (inp) { return !inp.value; })[0] || inputs[0];
    if (first) setTimeout(function () { first.focus(); }, 220);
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
      (frameUrl(a) ? '<img class="ph" src="' + esc(frameUrl(a)) + '" alt="وش مش متسجل">'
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
  /* Grouping uses the same scale as recognition, a little tighter than it: two
     alerts within this are the same person. */
  function sameFaceLimit() { return SAME_ALERT; }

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
    var url = g.photoFrom ? frameUrl(g.photoFrom) : '';
    var ids = g.ids.join(',');
    var many = g.count > 1;
    return '<article class="al-card" data-group="' + esc(ids) + '">' +
      '<div class="al-ph">' +
        (url ? '<button class="al-open" type="button" data-frame="' + esc(g.photoFrom.id) + '" ' +
                 'aria-label="افتح الصورة كاملة">' +
                 '<img src="' + esc(url) + '" alt="الكادر اللي الكاميرا شافته">' +
                 '<span class="al-zoom">' +
                   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
                   '<circle cx="11" cy="11" r="6.5"></circle><path d="M16 16l4 4M11 8.5v5M8.5 11h5"></path></svg>' +
                   'الصورة كاملة' +
                 '</span></button>'
             : '<span class="ph-x" aria-hidden="true"></span>' +
               '<em class="ph-why">' + (g.photoFrom && g.photoFrom.frameDropped ? 'الصورة القديمة اتشالت' : 'لسه مفيش صورة') + '</em>') +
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

  /* ---------------- the whole frame ----------------
     One tap on a stranger's picture opens the frame the camera actually saw:
     the room, not a crop of the face. It is fitted inside the screen so
     nothing is cut off, and the link opens the file itself, which is what the
     phone's own pinch-zoom and save work on. */
  function openFrame(alertId) {
    var a = store.db.alerts.filter(function (x) { return x.id === alertId; })[0];
    var url = a ? frameUrl(a) : null;
    if (!url) return;
    var at = a.frameAt || a.at;
    var box = document.getElementById('frameView');
    if (!box) {
      box = document.createElement('div');
      box.id = 'frameView';
      box.className = 'fv';
      box.hidden = true;
      document.body.appendChild(box);
      box.addEventListener('click', function (e) {
        if (e.target === box) box.hidden = true;
      });
    }
    box.innerHTML =
      '<div class="fv-bar">' +
        '<div><b>الكادر كامل</b>' +
        '<em>' + esc(new Date(at).toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' })) +
          ' · ' + esc(timeOf(at)) + '</em></div>' +
        '<a class="fv-open" href="' + esc(url) + '" target="_blank" rel="noopener">افتحها لوحدها</a>' +
        '<button class="x" type="button" id="fvClose" aria-label="إغلاق">✕</button>' +
      '</div>' +
      '<div class="fv-pic"><img src="' + esc(url) + '" alt="الكادر اللي الكاميرا شافته"></div>' +
      '<p class="fv-note">دي الصورة زي ما الكاميرا شافتها، من غير أي قص.</p>';
    box.hidden = false;
    document.getElementById('fvClose').addEventListener('click', function () { box.hidden = true; });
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
      if (a.frame) photos.push({ id: id, photo: a.frame });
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

  /* Every mark this student has, newest first, with the average that answers
     the parent's question in one number. Nothing is stored as a percentage:
     the mark and the maximum are, so correcting a maximum corrects the rest. */
  function marksBlock(s) {
    var rows = store.studentMarks(s.id);
    if (!rows.length) return '';
    var avg = store.studentAverage(s.id);
    return '<p class="sec-t">الدرجات · ' + rows.length + (rows.length === 1 ? ' امتحان' : ' امتحان') + '</p>' +
      '<div class="mk-hist">' + rows.slice(0, 8).map(function (r) {
        var d = new Date(String(r.exam.date) + 'T00:00:00');
        return '<div class="mk-hr"><b>' + esc(r.exam.name) + '</b>' +
          '<em>' + esc(d.toLocaleDateString('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' })) + '</em>' +
          '<span class="mk-val">' + esc(String(r.value)) + ' <i>/ ' + esc(String(r.exam.max)) + '</i></span>' +
          '<span class="mk-pct">' + (r.pct == null ? '—' : Math.round(r.pct) + '٪') + '</span></div>';
      }).join('') + '</div>' +
      (avg ? '<p class="mk-avg">المتوسط ' + Math.round(avg.pct) + '٪ في ' + avg.count +
        (avg.count === 1 ? ' امتحان' : ' امتحانات') + '</p>' : '');
  }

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
        '<div class="row"><span class="k">السنة الدراسية</span><span class="v">' + esc(s.year || 'مش محددة') + '</span></div>' +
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

      marksBlock(s) +
      '<p class="sec-t">حضور ' + esc(monthLabel(month)) + '</p>' +
      '<div class="cal">' +
        DAYS.map(function (d) { return '<span class="dh">' + d + '</span>'; }).join('') + cal +
      '</div>' +
      '<div class="cal-leg"><span><i style="background:rgba(198,242,78,.5)"></i>حاضر</span>' +
      '<span><i style="background:rgba(255,196,110,.6)"></i>بعذر</span>' +
      '<span><i style="background:rgba(120,190,255,.7)"></i>متأخر</span>' +
      '<span><i style="background:rgba(255,122,107,.6)"></i>غايب</span></div>' +

      '<div class="sheet-actions">' +
        '<button class="btn" id="editStudent" type="button">تعديل البيانات</button>' +
        '<div class="move-w"><span>المجموعة</span><div id="moveHost"></div></div>' +
        (wa ? '<a class="btn wa" href="' + esc(wa) + '" target="_blank" rel="noopener">واتساب ولي الأمر</a>' : '') +
        '<button class="btn" id="cardStudent" type="button">بطاقة الطالب</button>' +
        '<button class="btn" id="exportStudent" type="button" data-export-student="' + esc(s.id) + '">تصدير حضوره</button>' +
        '<button class="btn danger" id="delStudent" type="button">حذف الطالب</button>' +
      '</div>';

    lastOpenAt = Date.now();
    sheetWrap.hidden = false;

    $('#sheetClose').addEventListener('click', closeSheet);
    /* Moving him is one tap here, and it does not rewrite his history: every
       mark already carries the group it was taken under. */
    if (window.FaceGatePicker) {
      var groups = store.listGroups();
      window.FaceGatePicker.mount('#moveHost', {
        id: 'moveGroup',
        title: 'انقله لمجموعة',
        value: s.groupId || '',
        placeholder: 'من غير مجموعة',
        empty: 'مفيش مجموعات لسه.',
        options: [{ value: '', label: 'من غير مجموعة' }].concat(groups.map(function (g) {
          return { value: g.id, label: g.name, note: groupDaysText(g) + ' · ' + clockText(g.time) };
        })),
        onChange: function (v) {
          store.moveStudent(s.id, v || null);
          toast('اتنقل ' + s.name + ' لـ ' + (v ? groupName(v) : 'من غير مجموعة'));
          openStudent(s.id);
          render();
        }
      });
    }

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
  var pending = null;     // {alertId} when the sheet is opened from a notification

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
    pending = opts || null;
    $('#modal').innerHTML =
      '<div class="mhead">' +
      '<h2>' + (s ? 'تعديل بيانات الطالب' : 'طالب جديد') + '</h2>' +
      '<p class="sub">' + (s ? 'الكود ' + esc(s.code) + ' بيفضل زي ما هو.' :
        'الكود بيتولد لوحده.') + '</p>' +
      '</div>' +

      '<div class="mbody">' +
      '<div class="fields">' +
        '<div class="f full"><label for="fName">الاسم</label>' +
          '<input id="fName" value="' + esc(s ? s.name : '') + '" placeholder="اسم الطالب" autocomplete="off"></div>' +
        '<div class="f"><label for="fGroup">المجموعة</label>' +
          groupSelect(s) + '</div>' +
        '<div class="f"><label>السنة الدراسية</label><div id="fYearHost"></div></div>' +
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
        '<div class="f"><label>صفته</label><div id="fRelHost"></div></div>' +
      '</div>' +

      '<p class="sec-t">وش الطالب</p>' +
      /* One line, in the place the camera used to be, and nothing else: the
         face is not taken here any more, and a button for it would promise
         something this project cannot do. */
      '<p class="face-where" id="faceWhere">' + faceWhereText(s) + '</p>' +

      '</div>' +                                   // .mbody: everything except the actions scrolls
      '<div class="modal-foot">' +
        '<button class="btn ghost" id="cancelBtn" type="button">إلغاء</button>' +
        '<button class="btn primary" id="saveBtn" type="button">حفظ</button>' +
      '</div>';

    /* Every choice in this sheet is ours: no native select anywhere. */
    mountGroupPicker(s);
    if (window.FaceGatePicker) {
      window.FaceGatePicker.mount('#fYearHost', {
        id: 'fYear',
        title: 'السنة الدراسية',
        value: (s && s.year) || '',
        placeholder: 'اختار السنة',
        empty: 'اختار السنة الدراسية',
        options: [{ value: '', label: 'مش محددة' }].concat(YEARS.map(function (y) {
          return { value: y, label: y };
        }))
      });
    }
    if (window.FaceGatePicker) {
      var curRel = s && s.consent ? (s.consent.relation || '') : '';
      window.FaceGatePicker.mount('#fRelHost', {
        id: 'fConsentRel',
        title: 'صفة ولي الأمر',
        value: curRel,
        placeholder: 'اختار',
        empty: 'اختار صفة ولي الأمر',
        options: ['', 'الأب', 'الأم', 'الوصي', 'الجد', 'العم / الخال'].map(function (o) {
          return { value: o, label: o || 'اختار' };
        })
      });
    }

    lastOpenAt = Date.now();
    modalWrap.hidden = false;
    $('#cancelBtn').addEventListener('click', closeModal);
    $('#saveBtn').addEventListener('click', function () { save(id); });
  }

  /* A student belongs to a group that exists, not to a name typed twice with
     two spellings: the timetable counts a group by its id, and a typo would
     quietly leave him expected nowhere. Groups are made in the groups view,
     and this list is the same list. */
  function groupSelect(s) {
    return '<div id="fGroupHost"></div>';
  }

  /* The picker's own list: every group that exists, with the days and time on
     the row so the teacher recognises it without opening another screen. */
  function groupPickerOptions() {
    var opts = [{ value: '', label: 'من غير مجموعة', note: 'مش بيتحسب في ميعاد أي مجموعة' }];
    store.listGroups().forEach(function (g) {
      opts.push({ value: g.id, label: g.name, note: groupDaysText(g) + ' · ' + clockText(g.time) });
    });
    return opts;
  }

  function mountGroupPicker(s) {
    if (!window.FaceGatePicker) return null;
    return window.FaceGatePicker.mount('#fGroupHost', {
      id: 'fGroup',
      title: 'اختار المجموعة',
      value: s && s.groupId ? s.groupId : '',
      placeholder: 'من غير مجموعة',
      empty: 'مفيش مجموعات لسه. اعملها من «المجاميع» الأول.',
      options: groupPickerOptions()
    });
  }

  /* Where a face gets taken, said once, in the sheet's own voice. */
  function faceWhereText(s) {
    if (s && ((s.descriptors && s.descriptors.length) || s.descriptor)) {
      return 'وشه متسجل على الكاميرا. ولو عايز تغيّره، بيتغيّر من شاشة الكاميرا كمان.';
    }
    return 'وشه بيتسجل من شاشة الكاميرا. هنا بتكتب بياناته، وبس.';
  }

  function closeModal() {
    modalWrap.hidden = true;
    pending = null;
  }

  modalWrap.addEventListener('click', function (e) {
    if (e.target === modalWrap && !justOpened()) closeModal();
  });

  function feeText(v) { return v == null || v === '' ? 'مش متحدد' : v + ' ج'; }

  /* What the teacher is about to change, field by field. An empty list means
     nothing changed, and then there is nothing to save. */
  function studentDiff(s, data) {
    var rows = [];
    if (!s) {
      rows.push({ k: 'الاسم', to: data.name });
      rows.push({ k: 'المجموعة', to: data.group || 'من غير مجموعة' });
      rows.push({ k: 'الشهرية', to: feeText(data.fee.amount) });
      if (data.parentPhone) rows.push({ k: 'ولي الأمر', to: data.parentPhone });
      rows.push({ k: 'الوش', to: 'بيتسجل من شاشة الكاميرا' });
      if (data.consent && data.consent.by) {
        rows.push({ k: 'موافقة ولي الأمر', to: data.consent.by +
          (data.consent.relation ? ' · ' + data.consent.relation : '') });
      }
      return rows;
    }
    if (s.name !== data.name) rows.push({ k: 'الاسم', from: s.name, to: data.name });
    if ((s.year || '') !== (data.year || '')) {
      rows.push({ k: 'السنة الدراسية', from: s.year || 'مش محددة', to: data.year || 'مش محددة' });
    }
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
    var hadConsent = s.consent && s.consent.by;
    var hasConsent = data.consent && data.consent.by;
    if (hadConsent !== hasConsent && hasConsent) {
      rows.push({ k: 'موافقة ولي الأمر', from: hadConsent || 'مش متسجلة',
        to: data.consent.by + (data.consent.relation ? ' · ' + data.consent.relation : '') });
    }
    return rows;
  }

  function applySave(id, data) {
    var student;
    if (id) {
      student = store.updateStudent(id, data);
    } else {
      student = store.addStudent(data);
    }

    if (pending && pending.alertId) decide(pending.alertId, 'enrolled', student.id);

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
    var gid = $('#fGroup').value || '';
    var grp = gid ? store.groupById(gid) : null;
    var data = {
      name: name,
      groupId: grp ? grp.id : null,
      group: grp ? grp.name : '',
      year: $('#fYear') ? ($('#fYear').value || null) : null,
      phone: $('#fPhone').value.trim(),
      parentPhone: $('#fParent').value.trim(),
      address: $('#fAddr').value.trim(),
      fee: { amount: feeRaw ? Number(feeRaw) : null }
    };

    var consentBy = $('#fConsent').value.trim();
    var consentRel = $('#fConsentRel').value.trim();
    var consent = consentBy ? {
      by: consentBy,
      relation: consentRel || null,
      at: (id && store.studentById(id) && store.studentById(id).consent && store.studentById(id).consent.at) || Date.now()
    } : (id && store.studentById(id) ? store.studentById(id).consent : null);

    data.consent = consent;

    // The face itself is taken at the camera, and the camera asks who agreed
    // before it shoots. This sheet keeps the same record in one place, so a
    // name with no relation is still refused: a name a parent can dispute.
    if (consent && !consent.relation) {
      toast('اختار صفته: الأب ولا الأم ولا الوصي');
      $('#fConsentRel').focus();
      return;
    }

    var s0 = id ? store.studentById(id) : null;

    /* The dialog and the save read the same object. Not the form, not a second
       read of the fields: this copy is what the teacher is approving and what
       applySave() writes, so a field cannot move between the two. */
    var payload = JSON.parse(JSON.stringify(data));
    var rows = studentDiff(s0, payload);

    if (!rows.length) {
      toast('مفيش حاجة اتغيرت');
      closeModal();
      return;
    }

    askConfirm({
      title: s0 ? 'هتتغير بيانات ' + s0.name : 'هيتسجل طالب جديد',
      sub: s0 ? 'دي الحاجات اللي هتتغير، ولو مش مظبوطة ارجع عدّلها.' : 'اتأكد من البيانات قبل ما نحفظ.',
      rows: rows,
      ok: 'أيوه، احفظ',
      tone: 'primary',
      note: s0 ? '' : 'وشه بيتسجل بعد كده من شاشة الكاميرا.',
      run: function () { applySave(id, payload); }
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

    var gpage = t.closest('[data-gpage]');
    if (gpage) {
      e.stopPropagation();
      openGroupPage(gpage.dataset.gpage);
      return;
    }

    var gall = t.closest('[data-gall]');
    if (gall) {
      e.stopPropagation();
      onlyGroup = '';
      setView('groups');
      return;
    }

    var gtab = t.closest('[data-gtab]');
    if (gtab) {
      e.stopPropagation();
      gview.tab = gtab.dataset.gtab;
      renderGroupPage();
      return;
    }

    var gmark = t.closest('[data-gmark]');
    if (gmark) {
      e.stopPropagation();
      var who2 = store.studentById(gmark.dataset.gmark);
      store.markAttendance(gmark.dataset.gmark, { via: 'teacher', state: 'present' });
      toast('حاضر: ' + (who2 ? who2.name : ''));
      render();
      return;
    }

    var glate = t.closest('[data-glate]');
    if (glate) {
      e.stopPropagation();
      var whoLate = store.studentById(glate.dataset.glate);
      store.markAttendance(glate.dataset.glate, { via: 'teacher', state: 'late' });
      toast('متأخر: ' + (whoLate ? whoLate.name : ''));
      render();
      return;
    }

    var gmonth = t.closest('[data-gmonth]');
    if (gmonth) {
      e.stopPropagation();
      onlyGroup = gmonth.dataset.gmonth;
      setView('attendance');
      return;
    }

    var gexam = t.closest('[data-gexam]');
    if (gexam) {
      e.stopPropagation();
      setView('exams');
      if (exGroupPicker) exGroupPicker.set(gexam.dataset.gexam, true);
      var exPanel = $('#exFormPanel');
      if (exPanel && exPanel.scrollIntoView) exPanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var exName = $('#exName');
      if (exName) exName.focus();
      return;
    }

    var gadd = t.closest('[data-gadd]');
    if (gadd) {
      e.stopPropagation();
      openModal(null);
      if (window.FaceGatePicker) {
        var gp = window.FaceGatePicker.mount('#fGroupHost', {
          id: 'fGroup',
          title: 'اختار المجموعة',
          value: gadd.dataset.gadd,
          placeholder: 'من غير مجموعة',
          empty: 'مفيش مجموعات لسه.',
          options: groupPickerOptions()
        });
        void gp;
      }
      return;
    }

    var sOpen = t.closest('[data-sess-open]');
    if (sOpen) {
      e.stopPropagation();
      store.openSession(sOpen.dataset.sessOpen);
      toast('الحصة مفتوحة');
      render();
      return;
    }

    var sEnd = t.closest('[data-sess-end]');
    if (sEnd) {
      e.stopPropagation();
      var sx = store.sessionById(sEnd.dataset.sessEnd);
      if (!sx) return;
      var sg = store.groupById(sx.groupId);
      var sHere = studentsIn(sx.groupId);
      var sCame = cameOn(sx.groupId, S.dayKey());
      askConfirm({
        title: 'انتهت حصة ' + (sg ? sg.name : ''),
        sub: 'هيتقفل غياب المجموعة دي، واللي بعدها هتفتح لوحدها.',
        rows: [
          { k: 'المجموعة', from: sg ? sg.name : '' },
          { k: 'حضروا', from: sCame.length + ' من ' + sHere.length },
          { k: 'هيتحسبوا غايبين', from: String(Math.max(0, sHere.length - sCame.length)) }
        ],
        ok: 'أيوه، انتهت',
        run: function () {
          var res = endSession(sx.id, 'teacher');
          if (res && res.next) toast('اتقفلت ' + groupName(sx.groupId) + ' · فتحت ' + res.next.name);
          else toast('اتقفلت ' + groupName(sx.groupId));
          render();
        }
      });
      return;
    }

    var sUndo = t.closest('[data-sess-undo]');
    if (sUndo) {
      e.stopPropagation();
      var closed = store.sessionById(sUndo.dataset.sessUndo);
      if (lastClose && lastClose.openedId) store.closeSession(lastClose.openedId, 'undo');
      if (closed) store.openSession(closed.groupId, closed.day);
      lastClose = null;
      toast('رجّعتها مفتوحة');
      render();
      return;
    }

    var sRoll = t.closest('[data-sess-roll]');
    if (sRoll) {
      e.stopPropagation();
      openGroupRoll(sRoll.dataset.sessRoll);
      return;
    }

    var gopen = t.closest('[data-gopen]');
    if (gopen) {
      e.stopPropagation();
      openGroupSheet(gopen.dataset.gopen);
      return;
    }

    var gdayBtn = t.closest('[data-gday]');
    if (gdayBtn) {
      e.stopPropagation();
      gday = gdayBtn.dataset.gday;
      renderGroups();
      return;
    }

    var gpNew = t.closest('#gpNew');
    if (gpNew) {
      e.stopPropagation();
      clearGroupForm();
      var panel0 = $('#gpFormPanel');
      if (panel0 && panel0.scrollIntoView) panel0.scrollIntoView({ behavior: 'smooth', block: 'center' });
      var nm0 = $('#gpName');
      if (nm0) nm0.focus();
      return;
    }

    var groll = t.closest('[data-gproll]');
    if (groll) {
      e.stopPropagation();
      openGroupRoll(groll.dataset.gproll);
      return;
    }

    var gpedit = t.closest('[data-gpedit]');
    if (gpedit) {
      e.stopPropagation();
      var eg = store.groupById(gpedit.dataset.gpedit);
      if (!eg) return;
      $('#gpId').value = eg.id;
      $('#gpName').value = eg.name;
      setGroupTime(eg.time);
      $('#gpFormTitle').textContent = 'تعديل ' + eg.name;
      $$('#gpDays button').forEach(function (b) {
        b.setAttribute('aria-pressed', (eg.days || []).indexOf(Number(b.dataset.gpday)) >= 0 ? 'true' : 'false');
      });
      var panel = $('#gpFormPanel');
      if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    var gpdel = t.closest('[data-gpdel]');
    if (gpdel) {
      e.stopPropagation();
      var dg = store.groupById(gpdel.dataset.gpdel);
      if (!dg) return;
      var members = studentsIn(dg.id);
      askConfirm({
        title: 'حذف مجموعة ' + dg.name,
        sub: 'المجموعة هتتشال، ومواعيدها مش هتاخد حضور تاني.',
        rows: [
          { k: 'المجموعة', from: dg.name },
          { k: 'أيامها', from: groupDaysText(dg) },
          { k: 'طلابها', from: members.length ? members.length + ' طالب هيرجعوا من غير مجموعة' : 'مفيش طلاب' }
        ],
        ok: 'أيوه، احذفها',
        tone: 'danger',
        run: function () {
          store.removeGroup(dg.id);
          if ($('#gpId').value === dg.id) clearGroupForm();
          toast('المجموعة اتشالت');
          render();
        }
      });
      return;
    }

    var gpday = t.closest('#gpDays button');
    if (gpday) {
      e.stopPropagation();
      gpday.setAttribute('aria-pressed', gpday.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
      return;
    }

    var gpsave = t.closest('#gpSave');
    if (gpsave) {
      e.stopPropagation();
      var st = groupFormState();
      if (!st.name) { toast('اكتب اسم المجموعة الأول'); $('#gpName').focus(); return; }
      if (!st.days.length) { toast('اختار يوم واحد على الأقل'); return; }
      var clash = store.listGroups().filter(function (g) {
        return g.id !== st.id && g.time === st.time &&
          (g.days || []).some(function (d) { return st.days.indexOf(d) >= 0; });
      });
      if (st.id) store.updateGroup(st.id, { name: st.name, days: st.days, time: st.time });
      else store.addGroup(st);
      clearGroupForm();
      toast(clash.length
        ? 'اتحفظت · فيه ' + clash.length + ' مجموعة معاها في نفس الميعاد'
        : 'المجموعة اتحفظت');
      render();
      return;
    }

    var gpclear = t.closest('#gpClear');
    if (gpclear) { e.stopPropagation(); clearGroupForm(); return; }

    var mkBtn = t.closest('[data-marks]');
    if (mkBtn) {
      e.stopPropagation();
      openMarks(mkBtn.dataset.marks);
      return;
    }

    var exDel = t.closest('[data-exdel]');
    if (exDel) {
      e.stopPropagation();
      var xe = store.examById(exDel.dataset.exdel);
      if (!xe) return;
      var nMarks = Object.keys(store.marksFor(xe.id)).length;
      askConfirm({
        title: 'حذف ' + xe.name,
        sub: 'الامتحان ودرجاته هيتشالوا خالص.',
        rows: [{ k: 'الامتحان', from: xe.name }, { k: 'الدرجات', from: nMarks ? nMarks + ' درجة' : 'مفيش درجات' }],
        ok: 'أيوه، احذفه',
        tone: 'danger',
        run: function () { store.removeExam(xe.id); toast('الامتحان اتشال'); render(); }
      });
      return;
    }

    var exSave = t.closest('#exSave');
    if (exSave) {
      e.stopPropagation();
      var nm = $('#exName').value.trim();
      var gid = $('#exGroup') ? $('#exGroup').value : '';
      var mx = toLatin($('#exMax').value);
      if (!nm) { toast('اكتب اسم الامتحان'); $('#exName').focus(); return; }
      if (!gid) { toast('اختار المجموعة الأول'); return; }
      if (!mx || Number(mx) <= 0) { toast('اكتب الدرجة من كام'); return; }
      var made = store.addExam({
        name: nm,
        groupId: gid,
        date: $('#exDate') ? $('#exDate').value : S.dayKey(),
        max: Number(mx)
      });
      clearExamForm();
      render();
      toast('الامتحان اتحفظ', 'ادخل الدرجات');
      if (made) openMarks(made.id);
      return;
    }

    var exClear = t.closest('#exClear');
    if (exClear) { e.stopPropagation(); clearExamForm(); return; }

    var exG = t.closest('[data-export-group]');
    if (exG) { e.stopPropagation(); exportGroup(exG.dataset.exportGroup); return; }

    var exS = t.closest('[data-export-student]');
    if (exS) { e.stopPropagation(); exportStudent(exS.dataset.exportStudent); return; }

    var pres = t.closest('[data-present]');
    if (pres) {
      e.stopPropagation();
      var p = store.studentById(pres.dataset.present);
      store.markAttendance(pres.dataset.present);
      toast('اتسجل حضور ' + (p ? p.name : ''));
      render();
      return;
    }

    var frameBtn = t.closest('[data-frame]');
    if (frameBtn) {
      e.stopPropagation();
      openFrame(frameBtn.dataset.frame);
      return;
    }

    var enrol = t.closest('[data-enrol]');
    if (enrol) {
      e.stopPropagation();
      var aids = enrol.dataset.enrol.split(',');
      var alert = store.db.alerts.filter(function (a) { return a.id === aids[0]; })[0];
      // The name and the record are made here; the face is taken at the camera,
      // the next time the student stands in front of it.
      openModal(null, alert ? { alertId: aids.join(',') } : null);
      return;
    }

    var runDel = t.closest('[data-run-del]');
    if (runDel) {
      e.stopPropagation();
      var runId = runDel.dataset.runDel;
      if (!sync || !sync.diagnostics) return;
      runDel.disabled = true;
      sync.diagnostics.remove(runId).then(function () {
        engineRuns = (engineRuns || []).filter(function (r) { return r.id !== runId; });
        paintEngineRuns();
        toast('اتمسح القياس');
      }).catch(function (err) {
        runDel.disabled = false;
        toast('مش قادرين نمسح: ' + ((err && err.message) || '').slice(0, 60));
      });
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

  /* The same way out on this side: wipe the device's copy and take the cloud's
     roster as the truth, without a browser menu. Two taps, like the kiosk. */
  var wipeArm = 0;
  $('#wipeBtn').addEventListener('click', function () {
    var btn = this;
    if (Date.now() - wipeArm > 5000) {
      wipeArm = Date.now();
      btn.textContent = 'متأكد؟ هتمسح نسخة الجهاز';
      return;
    }
    wipeArm = 0;
    btn.textContent = 'امسح نسخة الجهاز';
    store.reset();
    render();
    if (sync && sync.start) {
      sync.start(function () { render(); toast('اتمسحت، واللي على السحابة رجع'); });
    } else {
      toast('اتمسحت. الجهاز مش متوصل بـ Firebase، فمفيش حاجة ترجع.');
    }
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
          render();
          toast('النسخة اترجعت · ' + got.students + ' طالب');
        }
      });
    };
    reader.readAsText(f);
  });

  /* ---------------- excel (csv) export ----------------
     A parent who disputes an absence wants a sheet, not a screen. Three
     ranges, one format: a group for a month, one student for a month, and the
     whole centre for a month (the attendance view's own button). UTF-8 with a
     BOM and CRLF line endings is what makes Excel open the Arabic names and
     the numbers correctly instead of showing mojibake. */
  function attendanceRows(students, from, to) {
    var rows = [['الاسم', 'الكود', 'المجموعة', 'اليوم', 'الحالة', 'الوقت', 'الطريقة']];
    var day = new Date(from + 'T00:00:00');
    var end = new Date(to + 'T00:00:00');
    students.forEach(function (s) {
      var g = s.groupId ? store.groupById(s.groupId) : null;
      while (day <= end) {
        var key = S.dayKey(day);
        var rec = store.attendanceOn(s.id, key);
        var meets = g && (g.days || []).indexOf(day.getDay()) >= 0;
        if (rec) {
          rows.push([s.name, s.code, (g && g.name) || s.group || '',
            key, rec.state === 'excused' ? 'بعذر' : rec.state === 'late' ? 'متأخر' : 'حاضر',
            timeOf(rec.at), rec.via === 'face' ? 'الكاميرا' : rec.via === 'teacher' ? 'المستر' : (rec.via || '')]);
        } else if (meets && key <= S.dayKey()) {
          rows.push([s.name, s.code, (g && g.name) || s.group || '', key, 'غايب', '', '']);
        }
        day.setDate(day.getDate() + 1);
      }
      day = new Date(from + 'T00:00:00');
    });
    return rows;
  }

  function monthRange(mk) {
    var last = daysInMonth(mk);
    return { from: mk + '-01', to: mk + '-' + String(last).padStart(2, '0') };
  }

  function exportGroup(groupId) {
    var g = store.groupById(groupId);
    var r = monthRange(month);
    var rows = attendanceRows(studentsIn(groupId), r.from, r.to);
    download('حضور-' + (g ? g.name : 'مجموعة') + '-' + month + '.csv', rows);
  }

  function exportStudent(studentId) {
    var s = store.studentById(studentId);
    if (!s) return;
    var r = monthRange(month);
    download('حضور-' + s.name + '-' + month + '.csv', attendanceRows([s], r.from, r.to));
  }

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
    var url = frameUrl(a);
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
  setView('overview');
  loadEngineRuns();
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

  /* A mark that arrived on this screen a moment ago, so the row can say so
     instead of looking like it was always there. */
  function isFresh(studentId) {
    return !!fresh[studentId] && (Date.now() - fresh[studentId] < 12000);
  }

  function onLive(addedRows, added, changed) {
    var now = Date.now();
    (addedRows || []).forEach(function (r) {
      if (r && r.studentId) fresh[r.studentId] = now;
      if (r && r.id && r.status === 'new') fresh['alert_' + r.id] = now;
    });
    if (!added && !changed) return;
    var dot = $('#syncDot');
    if (dot) {
      dot.dataset.live = '1';
      setTimeout(function () { dot.dataset.live = '0'; }, 3500);
    }
    render();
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
      render();
      paintSync();
    }).then(paintSync);
    setInterval(paintSync, 1500);
    /* While this screen is open it asks for today's marks and the strangers
       still waiting, every three seconds. That is the difference between a
       student being marked and a teacher seeing that he was: without it the
       dashboard only learns about the door when somebody reloads it. */
    setInterval(function () { if (sync && sync.live) sync.live(onLive); }, 3000);
    /* A lesson nobody closed closes itself, so the centre never stops. */
    setInterval(autoClose, 30000);
    /* The watch only asks for the last minute and a half, so a tab that was in
       the background (a phone in a pocket) catches up properly when it comes
       back instead of waiting for the next arrival to bring the rest with it. */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (sync && sync.refresh) sync.refresh(function () { render(); }).catch(function () {});
    });
  }

  window.FaceGateAdmin = {
    store: store,
    setView: setView,
    openGroupRoll: openGroupRoll,
    openMarks: openMarks,
    openGroupPage: openGroupPage,
    __openFrame: openFrame,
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
