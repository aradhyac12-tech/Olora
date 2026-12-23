// Photo check, age check and identity review: consent, live camera, document pictures. Loaded only when someone opens a check.
// This screen decides nothing: it takes pictures and shows what the server answered. Pictures are never saved on the device.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, val = O.val;
  var C = { kind: '', phase: 'intro', gen: 0, err: '', stream: null, live: null, front: '', back: '', type: 'passport', timer: 0, count: 0, busy: false, failures: 0, appeal: false };
  var STEP = { straight: 'Look straight at the camera', left: 'Turn your head to your left', right: 'Turn your head to your right', closer: 'Move closer to the camera' };
  var WHY = O.CHECK_WHY;
  function data() { return O.res('checks', '/v1/checks', 'checks'); }
  function fresh() { if (O.stale) O.stale('checks'); O.staleLike('trust'); }
  function btn(label, act, cls, off) { return '<button type="button"' + (cls ? ' class="' + cls + '"' : '') + ' data-do="' + act + '"' + (off ? ' disabled' : '') + '>' + esc(label) + '</button>'; }
  function stopCamera() { clearTimeout(C.timer); if (C.stream) { C.stream.getTracks().forEach(function (t) { t.stop(); }); C.stream = null; } var v = document.getElementById('ckVideo'); if (v) v.srcObject = null; }
  function reset(kind) { delete state.checks.ckYes; delete state.draft.ckName; stopCamera(); C.gen++; C.kind = kind; C.phase = 'intro'; C.err = ''; C.live = null; C.front = C.back = ''; C.busy = false; C.appeal = false; }
  function isDoc() { return C.kind !== 'photo'; }
  O.CHECK_RESET = reset;

  function consent(rows, id) { return '<div class="card inset"><h3>Before you start</h3><ul class="ck-facts">' + rows.map(function (r) { return '<li>' + r + '</li>'; }).join('') + '</ul><label class="switch"><input type="checkbox" id="' + id + '"> <span>I agree to this check.</span></label></div>'; }
  function intro(d) {
    if (!isDoc()) {
      if (!d.photo.hasPhoto) return '<div class="card"><p>Add a profile photo that shows your face, then come back.</p><div class="actions">' + '<button type="button" data-do="go" data-to="editProfile">Add a photo</button></div></div>';
      return '<p class="sub">Olora compares your face, live, with your profile photo. It takes about a minute.</p>' + consent(['Five pictures from the front camera, while you follow short instructions.', 'Olora’s own server compares them with your profile photo. No other company is involved.', 'The pictures are never saved. They are gone when the comparison ends, or after 10 minutes at most.',
        'Others see “Photo confirmed”. It means the photo is really you. It does not confirm your name.'], 'ckYes') + '<div class="actions ck-act">' + btn(C.busy ? 'Starting…' : 'Open the camera', 'ckStart', '', C.busy) + '</div>';
    }
    var id = C.kind === 'identity';
    return '<p class="sub">' + (id ? 'A person at Olora compares your document, your face and your name.' : 'A person at Olora checks that you are 18 or older.') + '</p>' +
      (C.appeal ? '<label for="ckAppeal">Why should it be looked at again?</label><textarea id="ckAppeal" rows="3" minlength="10" maxlength="500"></textarea>' : '') +
      '<label for="ckType">Document</label><select id="ckType"><option value="passport"' + (C.type === 'passport' ? ' selected' : '') + '>Passport</option><option value="national_id"' + (C.type === 'national_id' ? ' selected' : '') + '>National identity card</option></select>' +
      (id ? '<label for="ckName">Your full name on the document</label><input id="ckName" maxlength="120" autocomplete="name" required>' : '') +
      shot('front', C.type === 'passport' ? 'Photo page of the passport' : 'Front of the card') + (C.type === 'national_id' ? shot('back', 'Back of the card') : '') +
      '<p class="meta">Place it flat, in good light, and fill the picture. All printed lines must be readable.</p>' +
      consent(['Pictures of your document and of your face' + (id ? ', and the name you type' : '') + '.', 'Software reads the printed lines. A reviewer at Olora then looks and decides. Only reviewers can see the pictures, and each time is recorded.', 'The pictures are encrypted, and deleted as soon as there is a decision, after 14 days at most.',
        'Kept: the result, the date, and a scrambled code of the document so one document cannot confirm two accounts. Not kept: your birth date or document number.', id ? 'Others see “Identity reviewed” only if you show it. It is a person’s judgement, not proof that a document is genuine.' : 'Others see “Age checked”, never your age.'], 'ckYes') +
      '<div class="actions ck-act">' + btn(C.busy ? 'Sending…' : 'Continue to the camera', 'ckSend', '', C.busy) + '</div>';
  }
  function shot(k, label) { var has = C[k]; return '<div class="ck-shot">' + (has ? '<img alt="' + esc(label) + '" src="data:image/jpeg;base64,' + has + '">' : '') + '<label class="ck-pick"><input type="file" accept="image/*" capture="environment" id="ck-' + k + '"><span>' + (has ? 'Take it again: ' : 'Take a picture: ') + esc(label) + '</span></label></div>'; }
  function camera() {
    var l = C.live, s = l && l.step, dots = '';
    if (l) for (var i = 1; i <= l.of; i++) dots += '<i' + (i < l.n ? ' class="on"' : i === l.n ? ' class="now"' : '') + '></i>';
    return '<div class="ck-cam"><p class="ck-say" role="status" aria-live="assertive">' + esc(s ? STEP[s] : 'Getting ready…') + '</p><div class="ck-oval"><video id="ckVideo" autoplay muted playsinline></video><b id="ckCount" aria-hidden="true"></b></div><div class="ck-dots" aria-hidden="true">' + dots + '</div>' +
      '<p class="meta">Only your face in the picture. Take off sunglasses or a mask.</p><div class="actions ck-act">' + btn('Stop', 'ckStop', 'sec') + '</div></div>';
  }
  function working() { return '<div class="card ck-wait" role="status"><h2>' + (isDoc() ? 'Reading your pictures' : 'Comparing') + '</h2><p class="sub">This can take a minute. You can leave this page; the result will be in Verification.</p><div class="ck-bar" aria-hidden="true"><i></i></div></div>'; }
  function result(d) {
    var x = isDoc() ? d.document : d.photo, st = x ? x.status : 'needs_action', why = x && x.reason ? WHY[x.reason] || 'It could not be confirmed.' : '';
    if (!isDoc()) {
      if (st === 'verified') return card('Photo confirmed', 'Your profile photo is really you. If you change the photo, you will be asked to do this again.', btn('Done', 'ckDone'));
      if (st === 'under_review') return card('Waiting for a reviewer', 'A person at Olora will compare the pictures. You will get an email.', btn('Done', 'ckDone'));
      return card('Not confirmed yet', why, btn('Try again', 'ckAgain') + (d.photo.canAskReview ? btn('Ask a person to look', 'ckAsk', 'sec') : '') + btn('Later', 'ckDone', 'link'), d.photo.canAskReview ? 'If you ask a person, one of the live pictures is saved, encrypted, until they decide.' : '');
    }
    if (st === 'under_review') return card('Waiting for a reviewer', 'A person at Olora will look at it. You will get an email when there is a result.', btn('Done', 'ckDone'));
    if (st === 'capturing') return card('The live pictures did not work', why || 'Please take them again.', btn('Try the camera again', 'ckStartDoc') + btn('Later', 'ckDone', 'link'), 'Your document pictures are kept for an hour, so you do not need to take them again.');
    return card('Not accepted yet', why, btn('Start again', 'ckAgain') + btn('Later', 'ckDone', 'link'));
  }
  function card(h, p, b, note) { return '<div class="card" role="status"><h2>' + esc(h) + '</h2><p class="sub">' + esc(p) + '</p>' + (note ? '<p class="meta">' + esc(note) + '</p>' : '') + '<div class="actions">' + b + '</div></div>'; }

  O.views.checks = function (kind) {
    if (kind && kind !== C.kind) reset(kind);
    var title = C.kind === 'photo' ? 'Confirm your photo' : C.kind === 'age' ? 'Check your age' : 'Review your identity', d = data();
    if (!d) return O.subHeader('', title) + O.skeleton();
    var ses = d.session, mine = ses && ses.status === 'processing' && (ses.purpose === 'photo') === !isDoc();
    if (C.phase === 'intro' && mine) { C.phase = 'working'; poll(); }
    return O.subHeader('', title) + (C.err ? '<p class="notice" role="alert">' + esc(C.err) + '</p>' : '') + (C.phase === 'camera' ? camera() : C.phase === 'working' ? working() : C.phase === 'result' ? result(d) : intro(d));
  };

  // ------------------------------------------------------------ the camera
  function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { C.err = 'This device cannot open the camera here.'; C.busy = false; return O.render(); }
    var g = C.gen; C.busy = true; C.err = ''; O.render();
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false }).then(function (s) {
      if (g !== C.gen) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      C.stream = s; C.phase = 'camera'; C.live = null; O.render(); attach();
      return call('POST', '/v1/checks/live', { purpose: isDoc() ? 'document' : 'photo', consent: true }).then(function (j) { if (g !== C.gen) return; C.busy = false; C.live = j.live; O.render(); attach(); countdown(g, 3); });
    }).catch(function (e) { if (g !== C.gen) return; stopCamera(); C.busy = false; C.phase = isDoc() ? 'result' : 'intro'; C.err = e && e.name === 'NotAllowedError' ? 'Allow the camera for Olora in your phone’s settings, then try again.' : e && /NotFound|NotReadable/.test(e.name || '') ? 'The camera is not available. Close other apps that use it.' : e && e.status === 429 ? 'That is enough for today. Please try again tomorrow.' : O.explain(e); fresh(); O.render(); });
  }
  function attach() { var v = document.getElementById('ckVideo'); if (v && C.stream && v.srcObject !== C.stream) { v.srcObject = C.stream; v.muted = true; v.play().catch(function () {}); } }
  function countdown(g, n) {
    clearTimeout(C.timer); if (g !== C.gen || C.phase !== 'camera') return; attach(); C.count = n; var b = document.getElementById('ckCount'); if (b) b.textContent = n || '';
    C.timer = setTimeout(function () { if (n > 1) countdown(g, n - 1); else snap(g); }, 850);
  }
  function snap(g) {
    var v = document.getElementById('ckVideo'); if (g !== C.gen || !v) return; if (!v.videoWidth || v.readyState < 2) { C.timer = setTimeout(function () { snap(g); }, 200); return; }
    var c = document.createElement('canvas'), w = v.videoWidth, h = v.videoHeight, k = Math.min(w / 3, h / 4), sw = k * 3, sh = k * 4; c.width = 480; c.height = 640; c.getContext('2d').drawImage(v, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 480, 640);
    var q = 0.88, img; do { img = c.toDataURL('image/jpeg', q).split(',')[1]; q -= 0.12; } while (img.length > 330000 && q > 0.3);
    var t = C.stream && C.stream.getVideoTracks()[0], odd = !!(t && /virtual|obs|manycam|droidcam|snap camera|xsplit|iriun/i.test(t.label || '')), b = document.getElementById('ckCount'); if (b) b.textContent = '✓';
    var body = { n: C.live.n, image: img }; if (odd) body.virtualCamera = true;
    call('POST', '/v1/checks/live/' + C.live.id + '/frame', body).then(function (j) {
      if (g !== C.gen) return; C.live = j.live; if (j.live.status === 'open') { O.render(); attach(); countdown(g, 3); } else { stopCamera(); C.phase = 'working'; O.render(); poll(); }
    }, function (e) { if (g !== C.gen) return; stopCamera(); C.phase = 'result'; C.err = e && e.code === 'NETWORK' ? 'The connection was lost. Please try again.' : ''; fresh(); O.render(); });
  }
  function poll() {
    var g = C.gen; clearTimeout(C.timer);
    C.timer = setTimeout(function () { if (g !== C.gen || C.phase !== 'working') return;
      call('GET', '/v1/checks').then(function (j) { if (g !== C.gen) return; if (j.checks && j.checks.session && j.checks.session.status === 'processing') return poll(); C.phase = 'result'; fresh(); O.render(); }, poll); }, 2500);
  }
  O.afterRender.push(function () { if (!(state.sub && state.sub.name === 'checks')) { if (C.stream || C.phase !== 'intro') { var id = C.phase === 'camera' && C.live && C.live.id; reset(C.kind); if (id) call('POST', '/v1/checks/live/' + id + '/cancel', {}).catch(function () {}); } } else if (C.phase === 'camera') attach(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden && C.phase === 'camera') { stopCamera(); C.gen++; C.busy = false; C.phase = isDoc() ? 'result' : 'intro'; C.err = 'The camera stopped because Olora was in the background.'; fresh(); O.render(); } });

  // ------------------------------------------------------------ document pictures: made smaller here, which also removes the place and time a phone writes into them
  document.addEventListener('change', function (ev) {
    var m = /^ck-(front|back)$/.exec(ev.target && ev.target.id || ''), f = m && ev.target.files && ev.target.files[0]; if (!f) return;
    delete state.draft[ev.target.id]; keep(); createImageBitmap(f, { imageOrientation: 'from-image' }).then(function (i) {
      var k = Math.min(1, 1700 / Math.max(i.width, i.height)), c = document.createElement('canvas'), q = 0.88, d; c.width = Math.round(i.width * k); c.height = Math.round(i.height * k); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); i.close();
      if (Math.min(c.width, c.height) < 500) { C.err = 'This picture is too small. Take a new one, closer to the document.'; return O.render(); }
      do { d = c.toDataURL('image/jpeg', q).split(',')[1]; q -= 0.1; } while (d.length > 1800000 && q > 0.4); C[m[1]] = d; C.err = ''; O.render();
    }).catch(function () { C.err = 'This picture could not be opened. Take a new one.'; O.render(); });
  });
  function keep() { ['ckName', 'ckAppeal'].forEach(function (id) { var e = document.getElementById(id); if (e) state.draft[id] = e.value; }); }
  O.changeHooks.push(function (e) { if (e.id === 'ckType') { keep(); C.type = e.value; C.back = ''; O.render(); } });
  function agreed() { var e = document.getElementById('ckYes'); if (e && e.checked) return true; O.toast('Tick “I agree to this check” first.'); return false; }
  Object.assign(O.DO, {
    ckStart: function () { if (agreed()) openCamera(); },
    ckStartDoc: openCamera,
    ckSend: function () {
      var name = (val('ckName') || '').trim(), why = (val('ckAppeal') || '').trim();
      if (C.kind === 'identity' && !name) return O.toast('Type your name as it is on the document.'); if (!C.front || (C.type === 'national_id' && !C.back)) return O.toast('Take the picture of your document first.'); if (C.appeal && why.length < 10) return O.toast('Write a few words about why.'); if (!agreed()) return;
      var b = { docType: C.type, front: C.front, consent: true }, g = C.gen; if (C.type === 'national_id') b.back = C.back; if (C.kind === 'identity') b.legalName = name; if (C.appeal) b.appeal = why; C.busy = true; C.err = ''; O.render();
      call('POST', '/v1/checks/document', b).then(function () { if (g !== C.gen) return; C.front = C.back = ''; delete state.draft.ckName; delete state.draft.ckAppeal; fresh(); openCamera(); }, function (e) { if (g !== C.gen) return; C.busy = false; C.err = e && e.code === 'COOLDOWN' ? 'You can send another document 24 hours after a decision, or ask for another look from Verification.' : e && e.code === 'DUPLICATE_OPEN' ? 'A check is already waiting for a reviewer.' : O.explain(e); O.render(); });
    },
    ckStop: function () { var id = C.live && C.live.id; stopCamera(); C.gen++; C.busy = false; C.phase = isDoc() ? 'result' : 'intro'; C.err = ''; if (id) call('POST', '/v1/checks/live/' + id + '/cancel', {}).catch(function () {}); fresh(); O.render(); },
    ckAgain: function () { var a = C.appeal; reset(C.kind); C.appeal = a; O.render(); },
    ckAsk: function () { O.act(function () { return call('POST', '/v1/checks/photo/review', { consent: true }).then(function () { fresh(); }); }, 'Sent to a reviewer', [], 'ckAsk'); },
    ckDone: function () { reset(C.kind); fresh(); if (O.DO.back) O.DO.back(); }
  });
  O.CHECK_APPEAL = function () { C.appeal = true; };
}(window.Olora));
