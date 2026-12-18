/* FaceGate — what the system knows on its own
   ------------------------------------------------------------------
   Every function here is a count over data the centre already holds:
   attendance, payments, and the last time the teacher contacted a parent.
   No model, no guessing, and every answer can be explained to a teacher in
   one sentence ("he came to 2 of the last 5 sessions, and this month is
   unpaid").

   Plain functions over a store, so they run in the browser and in a test.
*/

(function () {
  'use strict';

  var MONTH_NAMES = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  // '2026-12' -> 'ديسمبر'
  function monthName(mk) {
    var p = String(mk || '').split('-');
    return MONTH_NAMES[Number(p[1]) - 1] || mk;
  }

  function ymd(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  /* The days the student was expected somewhere, newest first.

     Sessions are the truth: a cancelled session was never an absence, and a
     moved one happened on the day it moved to. When a centre has not set up
     groups yet, we fall back to the days attendance was recorded, so the
     counts still work on a fresh account. */
  function sessionDays(store, upto, limit) {
    var seen = {};
    var from = ymd(new Date(Date.now() - 120 * 86400000));
    /* The days the centre runs are the days some group meets. There is no
       lesson list to read: the group's weekdays are the timetable. */
    if (typeof store.groupsMeetingOn === 'function') {
      var d = new Date(from + 'T00:00:00');
      var end = new Date((upto || ymd(new Date())) + 'T00:00:00');
      while (d <= end) {
        var k = ymd(d);
        if (store.groupsMeetingOn(k).length) seen[k] = 1;
        d.setDate(d.getDate() + 1);
      }
    }
    if (!Object.keys(seen).length) {
      ((store.db && store.db.attendance) || []).forEach(function (a) {
        if (!upto || a.day <= upto) seen[a.day] = 1;
      });
    }
    var days = Object.keys(seen).sort().reverse();
    return limit ? days.slice(0, limit) : days;
  }

  // One student's own expected days: his group's sessions when the schedule
  // exists, otherwise every day the centre ran.
  function studentDays(store, studentId, upto) {
    var s = store.studentById(studentId);
    var g = (s && s.groupId && typeof store.groupById === 'function')
      ? store.groupById(s.groupId) : null;
    if (g && (g.days || []).length) {
      var from = ymd(new Date(Date.now() - 120 * 86400000));
      var end = new Date((upto || ymd(new Date())) + 'T00:00:00');
      var out = [];
      var d = new Date(from + 'T00:00:00');
      while (d <= end) {
        if ((g.days || []).indexOf(d.getDay()) >= 0) out.push(ymd(d));
        d.setDate(d.getDate() + 1);
      }
      if (out.length) return out.sort().reverse();
    }
    return sessionDays(store, upto);
  }

  function rowOn(store, studentId, day) {
    if (typeof store.attendanceOn === 'function') return store.attendanceOn(studentId, day);
    var rows = ((store.db && store.db.attendance) || []).filter(function (a) {
      return a.studentId === studentId && a.day === day;
    });
    return rows[0] || null;
  }

  /* Was he there, was he away with an excuse, or was he simply away.
     An excused day is not a miss anywhere: not in the count, not in the drop
     warning, not in the message to his parent. */
  function attendanceRecord(store, studentId, upto, n) {
    n = n || 5;
    var days = studentDays(store, studentId, upto).slice(0, n);
    var present = [], excused = [], missed = [];
    days.forEach(function (d) {
      var rec = rowOn(store, studentId, d);
      if (!rec) { missed.push(d); return; }
      if (rec.state === 'excused') excused.push(d); else present.push(d);
    });
    return {
      window: days.length,
      present: present.length,
      excused: excused.length,
      missed: missed.length,
      days: days.map(function (d) {
        return { day: d, state: present.indexOf(d) >= 0 ? 'present'
          : excused.indexOf(d) >= 0 ? 'excused' : 'missed' };
      })
    };
  }

  function lastSeen(store, studentId) {
    var days = studentDays(store, studentId, null);
    for (var i = 0; i < days.length; i++) {
      var rec = rowOn(store, studentId, days[i]);
      if (rec && rec.state !== 'excused') return days[i];
    }
    return null;
  }

  function unpaidMonths(store, studentId, monthsBack) {
    monthsBack = monthsBack || 3;
    var s = store.studentById(studentId);
    if (!s || !s.fee || !s.fee.amount) return [];
    var out = [];
    var now = new Date();
    for (var i = 0; i < monthsBack; i++) {
      var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      var mk = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
      if (store.paid(studentId, mk)) continue;
      // a month before the student joined is not a debt
      var joined = s.createdAt ? new Date(s.createdAt) : null;
      if (joined && new Date(d.getFullYear(), d.getMonth() + 1, 0) < joined) continue;
      out.push(mk);
    }
    return out;
  }

  function lastContact(store, studentId) {
    var log = (store.db.contacts || []).filter(function (c) { return c.studentId === studentId; });
    if (!log.length) return null;
    return log.sort(function (a, b) { return b.at - a.at; })[0];
  }

  function daysBetween(a, b) {
    var d1 = new Date(a + 'T00:00:00'), d2 = new Date(b + 'T00:00:00');
    return Math.round((d2 - d1) / 86400000);
  }

  /* Everything the teacher should see about one student, in one object. */
  function forStudent(store, studentId, today) {
    today = today || ymd(new Date());
    var s = store.studentById(studentId);
    if (!s) return null;
    var rec = attendanceRecord(store, studentId, today, 5);
    var unpaid = unpaidMonths(store, studentId, 3);
    var last = lastSeen(store, studentId);
    var contact = lastContact(store, studentId);
    var notes = [];

    if (rec.window >= 3 && rec.missed >= 3) {
      notes.push('غاب ' + rec.missed + ' من آخر ' + rec.window + ' حصص');
    } else if (rec.window >= 3 && rec.missed === 0) {
      notes.push('حضر آخر ' + rec.window + ' حصص');
    }
    if (rec.excused) {
      notes.push(rec.excused === 1 ? 'غاب مرة بعذر' : 'غاب ' + rec.excused + ' مرات بعذر');
    }
    if (unpaid.length) {
      notes.push(unpaid.length === 1 ? 'شهر ' + monthName(unpaid[0]) + ' مش مدفوع'
        : unpaid.length + ' شهور مش مدفوعة');
    }
    if (last && daysBetween(last, today) >= 14) {
      notes.push('آخر مرة جه ' + daysBetween(last, today) + ' يوم فاتوا');
    }
    if (contact && daysBetween(ymd(new Date(contact.at)), today) <= 2) {
      notes.push('اتكلمت مع ولي الأمر ' + (daysBetween(ymd(new Date(contact.at)), today) === 0
        ? 'النهاردة' : 'امبارح'));
    }

    return {
      student: s,
      record: rec,
      unpaidMonths: unpaid,
      lastSeen: last,
      lastContact: contact,
      needsCall: rec.missed >= 2 || unpaid.length > 0,
      notes: notes
    };
  }

  /* The same face under two names. Real in centres, and it quietly corrupts
     every report after it, so it is worth finding before it matters. */
  function duplicates(store, threshold) {
    // The same face under two names is a different question from "is this the
    // same person at the door", so it has its own, tighter threshold.
    if (!threshold && window.FaceGateFace && window.FaceGateFace.duplicateThreshold) {
      threshold = window.FaceGateFace.duplicateThreshold;
    }
    var list = store.listStudents().filter(function (s) { return s.descriptor; });
    var out = [];
    for (var i = 0; i < list.length; i++) {
      for (var j = i + 1; j < list.length; j++) {
        var a = list[i].descriptor, b = list[j].descriptor;
        if (!a || !b || a.length !== b.length) continue;
        var sum = 0;
        for (var k = 0; k < a.length; k++) { var d = a[k] - b[k]; sum += d * d; }
        var dist = Math.sqrt(sum);
        if (dist < (threshold || 0.52)) out.push({ a: list[i], b: list[j], distance: dist });
      }
    }
    return out.sort(function (x, y) { return x.distance - y.distance; });
  }

  /* The evening answer: who was not here, who owes, who needs a call.

     Who was expected today comes from the schedule. With no schedule set up,
     everyone is expected, which is what a fresh account wants. An excused
     student is not absent and never lands in the call list. */
  /* What today's numbers mean, and what they are counted against.

     Every figure here answers one question with one denominator:
       expected  the students who have a session today, in a group that meets
                 today. Nobody else can be absent, because nobody else was due.
       present   of those, the ones who came.
       absent    of those, the ones whose session has already ended without
                 them. A session still running cannot produce an absence: the
                 boy may be in the queue at the door.
       excused   of those, the ones the teacher marked as away with a reason.
       owes      students whose fee for the current month is unpaid, and who
                 have a fee at all.
       needsCall a student worth ringing: absent today, a repeat absentee or
                 owing money, and reachable, because a call to nobody is not a
                 task. */
  var SESSION_MINUTES = 90;   // how long a session runs, for "has it ended yet"

  function minutesOf(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  function endedOn(day, time, now) {
    var start = minutesOf(time);
    if (start === null) return true;                 // no time set: treat as done
    var today = ymd(now || new Date());
    if (day < today) return true;
    if (day > today) return false;
    var nowMin = now.getHours() * 60 + now.getMinutes();
    return nowMin >= start + SESSION_MINUTES;
  }

  function closeOut(store, day, now) {
    day = day || ymd(new Date());
    now = now || new Date();
    var students = store.listStudents();
    var here = {}, excused = {};
    store.presentOn(day).forEach(function (a) { here[a.studentId] = 1; });
    if (typeof store.excusedOn === 'function') {
      store.excusedOn(day).forEach(function (a) { excused[a.studentId] = 1; });
    }

    /* Which groups meet today, and whether their session has finished. With no
       session today nobody is expected, so there is nothing to be absent from. */
    var today = (typeof store.groupsMeetingOn === 'function')
      ? store.groupsMeetingOn(day) : [];
    var groupToday = {}, groupEnded = {};
    var nowMin = now.getHours() * 60 + now.getMinutes();
    var todayKey = ymd(now);
    /* A group's lesson is over when the teacher closed its session, or when the
       day itself is in the past. Until then a missing student is late, not
       absent, and nothing counts against him. */
    var closed = {};
    if (typeof store.sessionsOn === 'function') {
      store.sessionsOn(day).forEach(function (x) { if (x.status === 'closed') closed[x.groupId] = 1; });
    }
    today.forEach(function (g) {
      groupToday[g.id] = 1;
      groupEnded[g.id] = !!closed[g.id] || day < todayKey;
    });
    void nowMin;

    var absent = [], away = [], owes = [], call = [], notYet = [];
    var expected = 0;

    students.forEach(function (s) {
      var rec = attendanceRecord(store, s.id, day, 5);
      var unpaid = unpaidMonths(store, s.id, 3);
      var dueToday = !!(s.groupId && groupToday[s.groupId]);
      if (dueToday) expected++;

      if (dueToday && !here[s.id]) {
        if (excused[s.id]) away.push(s);
        else if (groupEnded[s.groupId]) absent.push(s);
        else notYet.push(s);                          // session has not finished
      }
      if (unpaid.length && s.fee && s.fee.amount) owes.push({ student: s, months: unpaid });
      var reachable = !!(s.parentPhone || s.phone);
      if (absent.indexOf(s) >= 0 && reachable && (rec.missed >= 2 || unpaid.length)) {
        call.push({ student: s, missed: rec.missed, unpaid: unpaid });
      }
    });

    return { day: day, absent: absent, excused: away, owes: owes, needsCall: call,
      notYet: notYet, total: students.length, expected: expected,
      scheduled: today.length > 0 };
  }

  function dropping(store, today) {
    today = today || ymd(new Date());
    var t = new Date(today + 'T00:00:00');
    var thisM = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0');
    var prev = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    var lastM = prev.getFullYear() + '-' + String(prev.getMonth() + 1).padStart(2, '0');

    var out = [];
    store.listStudents().forEach(function (s) {
      var a = store.daysPresent(s.id, lastM).length;
      var b = store.daysPresent(s.id, thisM).length;
      // Only judge a student who was actually coming last month.
      if (a >= 4 && b <= a / 2) out.push({ student: s, before: a, now: b });
    });
    return out.sort(function (x, y) { return (x.now / x.before) - (y.now / y.before); });
  }

  /* The message writes itself; the teacher only taps send. */
  function draftMessage(kind, student, accountName, extra) {
    var name = student.name;
    var centre = accountName || 'السنتر';
    extra = extra || {};
    if (kind === 'absence') {
      return 'مساء الخير، ' + name + ' لسه مجاش النهاردة في ' + centre +
        '. حبيت أطمن حضرتك عليه.';
    }
    if (kind === 'money') {
      var m = extra.monthLabel || extra.month || 'الشهر';
      var amt = extra.amount ? ' (' + extra.amount + ' جنيه)' : '';
      return 'مساء الخير، تذكير بخصوص شهر ' + m + ' لـ ' + name + amt + ' في ' + centre +
        '. شكرًا لحضرتك.';
    }
    if (kind === 'longAbsence') {
      var n = extra.days || '';
      return 'مساء الخير، ' + name + ' بقاله ' + n + ' يوم مجاش ' + centre +
        '. حبيت أعرف لو في حاجة أقدر أساعد بيها.';
    }
    return 'مساء الخير، بخصوص ' + name + ' في ' + centre + '.';
  }

  window.FaceGateInsights = {
    ymd: ymd,
    monthName: monthName,
    sessionDays: sessionDays,
    studentDays: studentDays,
    attendanceRecord: attendanceRecord,
    lastSeen: lastSeen,
    unpaidMonths: unpaidMonths,
    lastContact: lastContact,
    forStudent: forStudent,
    duplicates: duplicates,
    closeOut: closeOut,
    dropping: dropping,
    draftMessage: draftMessage
  };
})();
