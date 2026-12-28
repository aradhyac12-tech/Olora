// Photo check, age check and identity review: consent, live camera, document pictures. Loaded only when someone opens a check.
// This screen decides nothing: it takes pictures and shows what the server answered. Pictures are never saved on the device.
(function (O) {
  'use strict';
  var esc = O.esc, call = O.call, state = O.state, val = O.val;
  var C = { kind: '', phase: 'intro', gen: 0, err: '', stream: null, live: null, front: '', back: '', type: '', country: '', only: false, timer: 0, count: 0, busy: false, appeal: false, phone: false, side: 'front', back2: false, lastL: null, pic: {}, guide: null, why: '', chip: null, tilts: [], tilting: false };
  var STEP = { straight: 'Look straight at the camera', left: 'Turn your head a little to your left', right: 'Turn your head a little to your right', closer: 'Move closer to the camera' };
  // The same view of the face, for someone who cannot turn the head: the phone goes round it instead.
  var PHONE = { straight: 'Hold the phone straight in front of you', left: 'Keep still. Move the phone to your right, pointing at your face', right: 'Keep still. Move the phone to your left, pointing at your face', closer: 'Bring the phone closer to your face' };
  var WHY = O.CHECK_WHY;
  function data() { return O.res('checks', '/v1/checks', 'checks'); }
  function fresh() { if (O.stale) O.stale('checks'); O.staleLike('trust'); }
  function btn(label, act, cls, off) { return '<button type="button"' + (cls ? ' class="' + cls + '"' : '') + ' data-do="' + act + '"' + (off ? ' disabled' : '') + '>' + esc(label) + '</button>'; }
  function stopCamera() { clearTimeout(C.timer); C.guide = null; C.help = ''; if (C.stream) { C.stream.getTracks().forEach(function (t) { t.stop(); }); C.stream = null; } var v = document.getElementById('ckVideo'); if (v) v.srcObject = null; }
  function reset(kind) { C.why = ''; C.base = null; C.phone = false; delete state.checks.ckYes; delete state.draft.ckName; stopCamera(); C.gen++; C.kind = kind; C.phase = 'intro'; C.err = ''; C.live = null; C.front = C.back = ''; C.busy = false; C.appeal = false; C.back2 = false; C.only = false; C.lastL = null; dropPictures(); C.tilts = []; C.tilting = false; chipStop(); C.chip = null; }
  function isDoc() { return C.kind !== 'photo'; }
  function named() { return C.kind === 'identity' && !C.only; }
  // Which documents each country has. The server knows; this page only shows it.
  function docs() { return O.res('cdocs', '/v1/checks/documents', 'documents'); }
  function chosen() { var d = docs(), c = d && d.countries[C.country]; return c && c.documents.filter(function (x) { return x.type === C.type; })[0] || null; }
  function page() { return C.type === 'passport' || C.type === 'travel_document'; }
  function sideName(k) { return k === 'back' ? 'Back of the ' + (C.type === 'driving_licence' ? 'licence' : 'card') : page() ? 'Page with your photo' : 'Front of the ' + (C.type === 'driving_licence' ? 'licence' : 'card'); }
  var landNames = null;
  function lands(d) { if (landNames) return landNames; var n; try { n = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) { n = null; } landNames = Object.keys(d.countries).map(function (c) { var t = c; try { t = n && n.of(c) || c; } catch (e) { /* the code stays */ } return [c, t]; }).sort(function (a, b) { return a[1].localeCompare(b[1]); }); return landNames; }
  function picker() {
    var d = docs(); if (!d) return O.skeleton(); var c = d.countries[C.country], one = chosen();
    return '<label for="ckLand">Which country issued your document?</label><select id="ckLand"><option value="">Choose a country</option>' + lands(d).map(function (l) { return '<option value="' + l[0] + '"' + (l[0] === C.country ? ' selected' : '') + '>' + esc(l[1]) + '</option>'; }).join('') + '</select>' +
      (c ? '<label for="ckType">Government document</label><select id="ckType"><option value="">Choose a document</option>' + c.documents.map(function (x) { return '<option value="' + x.type + '"' + (x.type === C.type ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select>' + (c.note ? '<p class="meta">' + esc(c.note) + '</p>' : '') + (one ? '' : '<p class="meta">Only documents that Olora can look at are listed. You do not need a passport if another one is there.</p>') : '') +
      (one ? '' : '<div class="actions">' + btn('I have no document', 'ckNone', 'link') + '</div>');
  }
  /** No document is not suspicious. What is left is trust from people, and it is never called identity or age. */
  function without() {
    return '<div class="card"><h2>That is all right</h2><p class="sub">Your account keeps working without this check, and nobody sees that you have not done it.</p><ul class="ck-facts"><li><strong>Lost it, or waiting for a new one?</strong> Do you have a photo of it in your gallery? You can import that. A receipt or a PDF cannot be checked.</li><li><strong>A refugee or stateless travel document</strong> works too. Choose the country that issued it.</li><li><strong>People who know you</strong> can confirm it: connect with them, and join your communities. That shows that real people know you.</li></ul><p class="meta">People who know you cannot confirm your legal name or that you are 18 or older. Those two stay open until there is a document.</p><div class="actions">' + btn('Connect with people I know', 'ckPeople') + btn('Choose a document', 'ckPick', 'link') + '</div></div>';
  }
  O.CHECK_RESET = reset;

  function consent(rows, id) { return '<div class="card inset"><h3>Before you start</h3><ul class="ck-facts">' + rows.map(function (r) { return '<li>' + r + '</li>'; }).join('') + '</ul><label class="switch"><input type="checkbox" id="' + id + '"> <span>I agree to this check.</span></label></div>'; }
  function intro(d) {
    if (!isDoc()) {
      return '<p class="sub">' + (d.photo.hasPhoto ? 'Shows that a real person is here, and that your profile photo shows the same person.' : 'Shows that a real person is here. You have no profile photo, and you do not need one.') + ' It takes about a minute.</p>' +
        consent(['Five pictures from the front camera, while you follow short instructions.', 'Olora’s own server looks at them. No other company is involved.', 'The pictures are never saved. They are gone when the check ends, or after 10 minutes at most.',
        'Others see “Live person confirmed”' + (d.photo.hasPhoto ? ' and “Profile photo matched”' : '') + '. This does not confirm your name, and never shows the live pictures.'], 'ckYes') +
        tips() + '<p class="meta">If you cannot take off dark glasses or a mask, finish the check and ask a person to look.</p>' +
        '<div class="actions ck-act">' + btn(C.busy ? 'Starting…' : 'Open the camera', 'ckStart', '', C.busy) + '</div>' + (d.photo.hasPhoto ? '' : '<div class="actions">' + '<button type="button" class="link" data-do="go" data-to="editProfile">Add a profile photo first</button></div>');
    }
    var id = named(), one = chosen();
    var auto = d.available.auto === 'on', part = d.available.auto === 'chip';
    return '<ol class="ck-way"><li>Your document</li><li>Your face, live</li><li>' + (auto ? 'The result' : 'A person at Olora decides') + '</li></ol><p class="sub">' + (auto ? 'Olora reads your ' + (id ? 'name, ' : '') + 'birth date and expiry date from the document and compares the photo with your face. If everything is clear, you are confirmed within a few minutes, without waiting for a person. If anything is not, a person looks.' + (id ? '' : ' Your name is not checked.') : id ? 'A person at Olora compares your document, your face and your name, and checks that you are 18 or older.' : 'A person at Olora checks that you are 18 or older. Your name is not checked.') + '</p>' +
      (C.appeal ? '<label for="ckAppeal">Why should it be looked at again?</label><textarea id="ckAppeal" rows="3" minlength="10" maxlength="500"></textarea>' : '') + picker() + (!one ? '' :
      
      consent(['Pictures of your document, also while you tilt it, and of your face' + (id ? ', and your name' : '') + '.', 'A photo from your gallery is opened on our server. The place and time in it are dropped, and Olora never sees your other photos.', auto ? 'Software reads the document, compares the faces and may confirm you by itself. It never refuses anyone: when something is unclear, a reviewer at Olora looks and decides. Only reviewers can see the pictures, and each time is recorded.' : part ? 'If you read the chip of your document, software may confirm you by itself. Otherwise a reviewer at Olora looks and decides. Only reviewers can see the pictures, and each time is recorded.' : 'Software reads what is printed. A reviewer at Olora then looks and decides. Only reviewers can see the pictures, and each time is recorded.', 'The pictures are encrypted, and deleted as soon as there is a decision, after 14 days at most.',
        'Kept: the result, the date, and a scrambled code of the document so one document cannot confirm two accounts. Not kept: your birth date or document number.', id ? 'Others see “Identity checked” only if you show it. It is not proof that a document is genuine.' : 'Others see “Age checked”, never your age.', 'Other members never see which document or country it was.'], 'ckYes') +
      (id ? '<label for="ckName">Your full name on the document</label><input id="ckName" maxlength="120" autocomplete="name" required value="' + esc(state.draft.ckName || (state.profile && state.profile.displayName) || '') + '"><p class="meta">Filled in from your profile. Your profile name must be on the document; middle names may be missing.</p>' : '') + shot('front', sideName('front')) + (one.back ? shot('back', sideName('back')) : '') +
      '<p class="meta">' + (one.barcode ? 'The wide barcode on the back must be sharp.' : page() ? 'The two printed lines at the bottom must be readable.' : 'Everything printed must be readable.') + ' All corners must be visible. You do not need the document in your hand if you have a good photo of it. ' + (auto ? 'For a result right away, use the camera: a photo from the gallery is looked at by a person.' : 'The reviewer sees that it came from your gallery.') + '</p>' +
      (C.kind === 'identity' ? '<label class="switch"><input type="checkbox" id="ckOnly"' + (C.only ? ' checked' : '') + '> <span>Only confirm that I am 18 or older, not my name</span></label>' : '') + '<div class="actions ck-act">' + btn(C.busy ? 'Sending…' : 'Continue to the camera', 'ckSend', '', C.busy) + '</div>');
  }
  // One side of the document. A picture comes from Olora's camera or from the gallery; the server notes which, and this page cannot change that.
  var PIC = { unsupported: 'This kind of file cannot be used. Choose a JPEG, PNG, WebP or HEIC photo.', corrupt: 'This photo is damaged and could not be opened. Choose another one.', too_small: 'This photo is too small to read. Choose a larger one, or the original instead of a forwarded copy.', too_large: 'This photo is too large. Choose a smaller copy, or take a photo.', busy: 'Many people are sending pictures right now. Try again in a moment.', offline: 'The photo was not sent. Check your connection.' };
  var LOOK = { small: 'It is quite small. The text may be hard to read.', blurry: 'It looks blurred.', dark: 'It looks dark.', glare: 'There may be a bright reflection.' };
  function P(k) { return C.pic[k] || (C.pic[k] = { n: 0, busy: false, err: '', src: '', turns: 0, cut: null, issues: [], proof: '', ticket: '', wait: null, swap: false, crop: null, gallery: false, small: false }); }
  function dropPictures() { Object.keys(C.pic).forEach(function (k) { C.pic[k].n++; }); C.pic = {}; C.front = C.back = ''; C.tilts = []; }
  function pickers(k, label, again) {
    var sr = '<span class="sr-only">: ' + esc(label) + '</span>';
    return '<div class="ck-from"><button type="button" class="sec" data-do="ckDocCam" data-k="' + k + '">' + (again ? 'Take new photo' : 'Take photo') + sr + '</button>' + (gallery() ? '<button type="button" class="sec" data-do="ckGallery" data-k="' + k + '">Import from gallery' + sr + '</button>' : '<label class="button sec ck-file"><input type="file" accept="image/*" id="ck-' + k + '">Import from gallery' + sr + '</label>') + '</div>';
  }
  // What helps before the camera opens. The same for both checks.
  function tips() {
    return '<div class="ck-tips"><h3>So that it works the first time</h3><ul class="ck-facts"><li><strong>Light in front of you.</strong> Face a window or a lamp. Do not stand with the light behind you.</li><li><strong>Phone at eye level,</strong> about 40 cm away, held upright. Your whole face is in the oval.</li><li><strong>Face free.</strong> No mask, dark glasses or hand. Clear glasses are fine. Nobody else in the picture.</li><li><strong>Small movements.</strong> Turn only a little and keep your face in the oval.</li><li><strong>You do not press anything.</strong> When the ring is green, hold still: the picture is taken by itself. Five pictures, about 30 seconds.</li></ul><label class="switch"><input type="checkbox" id="ckPhone"' + (C.phone ? ' checked' : '') + '> <span>I cannot turn my head: I move the phone instead</span></label></div>';
  }
  /** Between the document and the camera: what comes next, and after a failed try, why it failed. */
  function ready() { return (C.why ? '<div class="card" role="status"><h2>The live pictures did not work</h2><p class="sub">' + esc(C.why) + '</p><p class="meta">Your document pictures are kept for an hour. You do not need to take them again.</p></div>' : '<h2>Now your face</h2><p class="sub">This shows that you are here, and that the document is yours.</p>') + tips() + '<div class="actions ck-act">' + btn(C.busy ? 'Starting…' : 'Open the camera', 'ckReady', '', C.busy) + btn('Later', 'ckDone', 'link') + '</div>'; }
  function shot(k, label) {
    var has = C[k], p = P(k), src = 'src="data:image/jpeg;base64,' + has + '"', b = function (t, d) { return '<button type="button" class="link" data-do="' + d + '" data-k="' + k + '">' + t + '<span class="sr-only">: ' + esc(label) + '</span></button>'; };
    var err = p.err ? '<p class="notice" role="alert">' + esc(PIC[p.err] || PIC.corrupt) + (p.src && /busy|offline/.test(p.err) ? ' ' + b('Try again', 'ckRetry') : '') + '</p>' : '';
    if (p.busy) return '<div class="ck-shot"><h3>' + esc(label) + '</h3><div role="status"><p class="meta">Checking the photo…</p><div class="ck-bar" aria-hidden="true"><i></i></div></div></div>';
    if (!has) return '<div class="ck-shot"><h3>' + esc(label) + '</h3>' + err + pickers(k, label) + '</div>';
    if (p.crop) return '<div class="ck-shot"><h3>' + esc(label) + '</h3><p class="meta">Move the corners so that only the document is inside.</p><div class="ck-crop" data-k="' + k + '"><img alt="' + esc(label) + '" ' + src + '><div class="ck-box">' + [['nw', 'Top left'], ['ne', 'Top right'], ['sw', 'Bottom left'], ['se', 'Bottom right']].map(function (h) { return '<button type="button" class="ck-h ' + h[0] + '" data-h="' + h[0] + '" aria-label="' + h[1] + ' corner. Use the arrow keys to move it."></button>'; }).join('') + '</div></div><div class="actions ck-act"><button type="button" data-do="ckCropUse" data-k="' + k + '">Use this part</button>' + (p.cut ? b('Whole photo', 'ckCropAll') : '') + b('Cancel', 'ckCropNo') + '</div></div>';
    return '<div class="ck-shot"><h3>' + esc(label) + '</h3><img alt="' + esc(label) + '" ' + src + '>' + err + (p.issues.length ? '<p class="ck-look" role="status">' + p.issues.map(function (i) { return esc(LOOK[i]); }).join(' ') + ' You can still use it.</p>' : p.gallery ? '<p class="meta">Is everything sharp, with all four corners visible?</p>' : '') +
      (p.swap ? pickers(k, label, true) + '<div class="actions">' + b('Keep this photo', 'ckKeep') + '</div>' : '<div class="actions ck-tools">' + (p.gallery ? b('Rotate', 'ckTurn') + b('Crop', 'ckCrop') : '') + b('Replace', 'ckSwap') + '</div>') + '</div>';
  }
  // The document camera: an outline, one short hint at a time, and a picture taken by itself when it looks sharp. The hints only help: the button always works.
  function docCamera() { return '<div class="ck-cam"><p class="ck-say" role="status" aria-live="polite" id="ckHint">' + (C.tilting ? 'Now tilt the document slowly' : sideName(C.side)) + '</p><div class="ck-frame"><video id="ckVideo" autoplay muted playsinline></video><i></i></div><p class="meta">' + (C.tilting ? 'The picture is taken. Tilting shows shiny security marks to the reviewer.' : 'Fill the outline. All corners and the printed lines must be visible.') + '</p><div class="actions ck-act">' + (C.tilting ? btn('Skip', 'ckTiltEnd', 'sec') : btn('Take the picture', 'ckShoot') + btn('Back', 'ckDocStop', 'sec')) + '</div></div>'; }
  function crop(v) { var w = v.videoWidth, h = v.videoHeight, k = Math.min(w / 3, h / 2) * 0.98; return [(w - k * 3) / 2, (h - k * 2) / 2, k * 3, k * 2]; } // what the outline shows, with a little margin
  function watch(g, good) {
    clearTimeout(C.timer); if (g !== C.gen || C.phase !== 'doccam' || C.tilting) return; attach(); var v = document.getElementById('ckVideo'), hint = document.getElementById('ckHint'), say = '';
    if (v && v.videoWidth && v.readyState >= 2) {
      var c = document.createElement('canvas'), b = crop(v), x, d, n = 0, sum = 0, hot = 0, edge = 0; c.width = 240; c.height = 160; x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(v, b[0], b[1], b[2], b[3], 0, 0, 240, 160); d = x.getImageData(0, 0, 240, 160).data;
      var L = new Float32Array(240 * 160); for (var i = 0; i < L.length; i++) { L[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]; sum += L[i]; if (L[i] > 250) hot++; }
      for (var y = 1; y < 159; y++) for (var X = 1; X < 239; X++) { var o = y * 240 + X; edge += Math.abs(4 * L[o] - L[o - 1] - L[o + 1] - L[o - 240] - L[o + 240]); n++; } edge /= n; sum /= L.length;
      var still = C.lastL ? L.reduce(function (a, q, j) { return a + Math.abs(q - C.lastL[j]); }, 0) / L.length : 99; C.lastL = L;
      say = sum < 50 ? 'More light, please' : hot / L.length > 0.06 ? 'Tilt it a little to remove the reflection' : edge < 7 ? 'Move closer' : still > 9 ? 'Hold the phone steady' : 'Good, hold still'; good = say === 'Good, hold still' ? good + 1 : 0;
      if (hint && hint.textContent !== say) hint.textContent = say; if (good >= 5) return shoot();
    }
    C.timer = setTimeout(function () { watch(g, good); }, 260);
  }
  function shoot() {
    var v = document.getElementById('ckVideo'); if (!v || !v.videoWidth || C.tilting) return; var b = crop(v), c = document.createElement('canvas'), k = Math.min(1, 1800 / b[2]), q = 0.92, d; c.width = Math.round(b[2] * k); c.height = Math.round(b[3] * k);
    if (c.height < 500) { stopCamera(); C.gen++; C.phase = C.back2 ? 'result' : 'intro'; C.err = 'This camera is not sharp enough here. Take the photo with your camera app and import it from your gallery.'; return O.render(); }
    c.getContext('2d').drawImage(v, b[0], b[1], b[2], b[3], 0, 0, c.width, c.height); do { d = c.toDataURL('image/jpeg', q).split(',')[1]; q -= 0.08; } while (d.length > 1800000 && q > 0.4); if (O.haptic) O.haptic(); took(C.side, d); C.err = ''; if (C.side === 'back') return docDone(); clearTimeout(C.timer); C.tilts = []; C.tilting = true; O.render(); attach(); tilt(C.gen);
  }
  function docDone() { stopCamera(); C.gen++; C.tilting = false; C.phase = C.back2 ? 'result' : 'intro'; O.render(); }
  // Three smaller pictures while the document moves. A shiny mark changes, a flat copy or a screen looks different. A person judges that, not the computer. It can always be skipped.
  function tilt(g) {
    C.timer = setTimeout(function () {
      if (g !== C.gen || !C.tilting) return; attach(); var v = document.getElementById('ckVideo'); if (!v || !v.videoWidth || v.readyState < 2) return tilt(g);
      var b = crop(v), k = Math.min(1, 1000 / b[2]), c = document.createElement('canvas'), q = 0.8, d; c.width = Math.round(b[2] * k); c.height = Math.round(b[3] * k); c.getContext('2d').drawImage(v, b[0], b[1], b[2], b[3], 0, 0, c.width, c.height);
      do { d = c.toDataURL('image/jpeg', q).split(',')[1]; q -= 0.1; } while (d.length > 340000 && q > 0.3); if (d.length <= 340000 && Math.min(c.width, c.height) >= 300) C.tilts.push(d); if (O.haptic) O.haptic();
      if (C.tilts.length >= 3 || c.height < 300) return docDone(); var h = document.getElementById('ckHint'); if (h) h.textContent = C.tilts.length === 1 ? 'Now tilt it the other way' : 'A little more'; tilt(g);
    }, 1400);
  }
  function camera() {
    var l = C.live, s = l && l.step, dots = '';
    if (l) for (var i = 1; i <= l.of; i++) dots += '<i' + (i < l.n ? ' class="on"' : i === l.n ? ' class="now"' : '') + '></i>';
    return '<div class="ck-cam"><p class="ck-say" role="status" aria-live="assertive">' + esc(s ? (C.phone ? PHONE : STEP)[s] : 'Getting ready…') + '</p><div class="ck-oval" id="ckOval"><video id="ckVideo" autoplay muted playsinline></video><b id="ckCount" aria-hidden="true"></b>' + (!C.phone && (s === 'left' || s === 'right') ? '<i class="ck-arrow ' + s + '" aria-hidden="true"></i>' : '') + '</div><p class="ck-help" id="ckHelp" role="status" aria-live="polite">' + esc(C.help || '') + '</p><div class="ck-dots" aria-hidden="true">' + dots + '</div>' +
      '<div class="actions ck-act"><button type="button" id="ckNow" class="sec" data-do="ckNow"' + (C.guide && C.guide.offer ? '' : ' hidden') + '>Take it now</button>' + btn('Stop', 'ckStop', 'sec') + '</div></div>';
  }
  function working() { return '<div class="card ck-wait" role="status"><h2>' + (isDoc() ? 'Reading your pictures' : 'Comparing') + '</h2><p class="sub">This can take a minute. You can leave this page; the result will be in Verification.</p><div class="ck-bar" aria-hidden="true"><i></i></div></div>'; }
  // Why it did not go by itself, where the member can change something. "A person looks" never means "refused".
  var TIP = { name_differs: 'The name on your profile is not the name on the document.', not_camera: 'The picture came from a gallery, so it cannot be confirmed automatically.', page_unclear: 'Not everything printed on the page could be read.', lines_unclear: 'The name, dates or number could not be read for certain.', face_unclear: 'The photo on the document could not be compared for certain.' };
  /** What was read and compared, as facts without the values. "Not certain" never means "refused". */
  function readList(x) {
    var r = x.read; if (!r) return '';
    return '<ul class="ck-two ck-read">' + [['Name fits your profile', r.name, x.wantsIdentity], ['Birth date read', r.birth, true], ['Still valid', r.expiry, true], ['Your live picture and the document', r.face, true]].filter(function (f) { return f[2]; }).map(function (f) { return '<li class="' + (f[1] ? 'ok' : '') + '">' + f[0] + '<strong>' + (f[1] ? 'Yes' : 'Not certain') + '</strong></li>'; }).join('') + '</ul>';
  }
  function result(d) {
    var x = d.document, st = x ? x.status : 'needs_action', why = x && x.reason ? WHY[x.reason] || 'It could not be confirmed.' : '';
    if (!isDoc()) {
      var L = d.live, photo = d.photo, list = '<ul class="ck-two"><li class="' + (L.status === 'verified' ? 'ok' : '') + '">Live person<strong>' + (L.status === 'verified' ? 'Confirmed' : L.status === 'under_review' ? 'In review' : 'Not confirmed') + '</strong></li><li class="' + (photo.status === 'verified' ? 'ok' : '') + '">Profile photo<strong>' + (!photo.hasPhoto ? 'No photo' : photo.status === 'verified' ? 'Matched' : photo.status === 'under_review' ? 'In review' : 'Not matched') + '</strong></li></ul>';
      if (L.status === 'under_review' || photo.status === 'under_review') return card('Waiting for a reviewer', 'A person at Olora will look at the pictures. You will get an email.', btn('Done', 'ckDone'), '', list);
      if (L.status === 'verified' && (photo.status === 'verified' || !photo.hasPhoto)) return card(photo.hasPhoto ? 'All confirmed' : 'Live person confirmed', photo.hasPhoto ? 'If you change your photo, only the photo part needs to be done again.' : 'You can add a profile photo and compare it whenever you want.', btn('Done', 'ckDone'), '', list);
      var x1 = L.status === 'verified' ? photo : L, odd = /^profile_/.test(x1.reason || '');
      return card(L.status === 'verified' ? 'Live person confirmed, photo not matched' : 'Not confirmed yet', (WHY[x1.reason] || 'It could not be confirmed.') + (odd ? ' ' + O.CHECK_KEEP : ''), (odd ? '<button type="button" data-do="go" data-to="editProfile">Choose or zoom a photo</button>' : btn('Try again', 'ckAgain')) + btn(odd ? 'Keep my photo' : 'Later', 'ckDone', 'link'), '', list) +
        (photo.canAskReview ? '<div class="card"><h3>Ask a person to look</h3><p class="sub">For example if you cannot do a movement, or cannot take something off.</p><label for="ckNote">What should they know? (optional)</label><textarea id="ckNote" rows="2" maxlength="300"></textarea><p class="meta">Up to three of the live pictures are saved, encrypted, until they decide, 14 days at most.</p><div class="actions">' + btn('Send to a person', 'ckAsk', 'sec') + '</div></div>' : '');
    }
    if (st === 'approved') return card('Confirmed', 'Everything on your document agreed. The pictures were deleted.', btn('Done', 'ckDone'), '', '<ul class="ck-two"><li class="ok">18 or older<strong>Confirmed</strong></li>' + (x.wantsIdentity ? '<li class="' + (d.identity.status === 'verified' ? 'ok' : '') + '">Your name<strong>' + (d.identity.status === 'verified' ? 'Confirmed' : 'Not confirmed') + '</strong></li>' : '') + '</ul>');
    if (st === 'under_review') return card('A person will look at it', (x.tips.length ? x.tips.map(function (t) { return TIP[t]; }).join(' ') + ' ' : '') + 'You do not need to do anything. You will get an email when there is a result.', btn('Done', 'ckDone'), '', readList(x)) + chipOffer(x);
    if (st === 'capturing' && x.livePassed) { // only the document needs a better picture; the face part is done
      C.back2 = true; C.type = x.docType; C.country = x.country || ''; if (!docs()) return O.skeleton(); var two = chosen() && chosen().back, sides = x.reason === 'wrong_side' && two ? ['front', 'back'] : [(x.reason === 'lines_unreadable' || x.reason === 'barcode_unreadable') && two ? 'back' : 'front'], full = sides.every(function (k) { return C[k] && !P(k).busy && !P(k).crop; });
      return '<div class="card" role="status"><h2>' + (sides.length > 1 ? 'Both sides again' : 'One more picture') + '</h2><p class="sub">' + esc(why || 'Please take a clearer picture of your document.') + '</p><p class="meta">Everything else is kept. You do not need to show your face again.</p>' + sides.map(function (k) { return shot(k, sideName(k)); }).join('') + '<div class="actions">' + btn(C.busy ? 'Sending…' : 'Send', 'ckSendAgain', '', C.busy || !full) + btn('Later', 'ckDone', 'link') + '</div></div>';
    }
    if (st === 'capturing') { C.why = why; return ready(); }
    return card('Not accepted yet', why, btn('Start again', 'ckAgain') + btn('Later', 'ckDone', 'link'));
  }
  // ------------------------------------------------------------ the passport chip: optional, only in the Android app. The phone carries the bytes; the server judges them.
  var CHIP = { genuine: 'The chip is genuine: its data was signed by the country that issued it.', trust_list_missing: 'The chip was read. Olora cannot check it yet, so the reviewer uses your pictures.', trust_list_outdated: 'The chip was read. Olora cannot check it at the moment, so the reviewer uses your pictures.', unknown_issuer: 'The chip was read, but Olora does not have the certificate of this country. The reviewer uses your pictures.', unsupported_algorithm: 'This kind of chip is not supported yet. The reviewer uses your pictures.', chip_unreadable: 'The chip could not be understood. You can try again.' };
  function plug() { var c = O.cap(); return c && c.OloraChip || null; }
  function chipStop() { var P = plug(); if (P && C.chip && C.chip.on) { C.chip.on = false; try { P.stop(); } catch (e) { /* closed already */ } } }
  // No browser can read a passport chip. The check belongs to the account, so it can go on in the Android app.
  function chipElsewhere(w) {
    if (O.cap()) return ''; var ua = navigator.userAgent || '', android = /Android/i.test(ua), base = O.apiBase ? O.apiBase() : '';
    return '<details class="card"><summary>Optional: read the chip</summary><p class="sub">It is the strongest proof that a ' + w + ' is real, but a browser cannot read it. ' + (android ? 'Get the Olora app, sign in with this account and open Verification.' : 'If you also have an Android phone, open the Olora app there, sign in with this account and open Verification.') + ' You do not need it: a person looks at your pictures either way.</p>' + (android && base ? '<div class="actions"><a class="button" href="' + esc(base) + '/v1/app/download" rel="noopener">Get the Android app</a></div>' : '') + '</details>';
  }
  function chipDecides() { var d = state.data.checks; return !!d && /^(on|chip)$/.test(d.available.auto) && !(d.document && d.document.tips.indexOf('name_differs') >= 0); }
  function chipOffer(x) {
    if (!x.hasChip) return ''; var w = /^(passport|travel_document)$/.test(x.docType) ? 'passport' : 'card'; if (x.chip === 'genuine') return '<div class="card"><h3>Chip read</h3><p class="sub">' + esc(CHIP.genuine) + '</p></div>'; if (!plug()) return chipElsewhere(w);
    var k = C.chip; if (!k) return '<div class="card"><h3>' + (chipDecides() ? 'Finish now: read the chip' : 'Read the chip') + '</h3><p class="sub">' + (chipDecides() ? 'Hold your phone to your ' + w + '. If the chip is genuine and everything agrees, you are confirmed at once, without waiting for a person.' : 'Optional. It is the strongest proof that a ' + w + ' is real, and helps the reviewer.') + '</p>' + (x.chip ? '<p class="meta">' + esc(CHIP[x.chip] || 'The reviewer will look at it.') + '</p>' : '') + '<p class="meta">Olora reads the printed lines, the photo and the signatures, never fingerprints. The data is checked once and not saved.</p><div class="actions">' + btn('Read the chip', 'ckChip', 'sec') + '</div></div>';
    if (k.on) return '<div class="card" role="status" aria-live="polite"><h3>' + (k.found ? 'Reading, do not move' : 'Place the phone on the ' + w) + '</h3><p class="sub">' + (k.sending ? 'Checking…' : k.found ? 'This takes about 20 seconds.' : (w === 'passport' ? 'Close the passport. ' : '') + 'Hold the top of the phone’s back flat on it, without a case. Move it slowly if nothing happens.') + '</p>' + (k.found ? '<progress class="ck-prog" max="100" value="' + k.done + '" id="ckProg"></progress>' : '') + (k.sending ? '' : '<div class="actions">' + btn('Stop', 'ckChipStop', 'sec') + '</div>') + '</div>';
    if (k.busy && !k.typed) return '<div class="card" role="status"><h3>Getting ready…</h3></div>';
    if (k.off) return '<div class="card"><h3>NFC is off</h3><p class="sub">Turn it on in your phone’s settings, then come back.</p><div class="actions">' + btn('Open settings', 'ckChipSet') + btn('Try again', 'ckChip', 'sec') + '</div></div>';
    return '<div class="card"><h3>Read the chip</h3>' + (k.err ? '<p class="notice" role="alert">' + esc(k.err) + '</p>' : '') + '<p class="sub">These three open the chip. They must be exactly as printed. They stay on your phone.</p><label for="ckNo">Document number</label><input id="ckNo" maxlength="20" autocomplete="off" autocapitalize="characters"><label for="ckBorn">Date of birth</label><input id="ckBorn" type="date"><label for="ckEnds">Expiry date</label><input id="ckEnds" type="date"><div class="actions">' + btn(k.busy ? 'Starting…' : 'Start', 'ckChipGo', '', k.busy) + btn('Not now', 'ckChipNo', 'link') + '</div></div>';
  }
  var six = function (d) { return /^\d{4}-\d\d-\d\d$/.test(d || '') ? d.slice(2, 4) + d.slice(5, 7) + d.slice(8, 10) : ''; };
  function chipRead(key) { // the one-time number is asked for each time: an answer counts once
    var P = plug(), g = C.gen, k = C.chip; if (!P || !k || k.busy || k.on) return; k.busy = true; k.err = ''; O.render();
    P.status().then(function (s) {
      if (s.state !== 'ready') { k.busy = false; if (s.state === 'missing') { C.chip = null; O.toast('This phone cannot read chips.'); } else k.off = true; return O.render(); }
      k.off = false; return call('POST', '/v1/checks/chip/start', {}).then(function (j) {
        if (g !== C.gen || C.chip !== k) return; k.busy = false; key = key || j.chip.key; if (!key) return O.render(); // the page was read too long ago: type the three values
        k.on = true; k.found = k.sending = false; k.done = 0; O.render(); if (!C.heard) { C.heard = true; P.addListener('chip', function (e) { var c = C.chip, bar; if (!c || !c.on) return; c.done = e.done; if (!c.found) { c.found = true; O.haptic(); O.render(); } else if ((bar = document.getElementById('ckProg'))) bar.value = e.done; }); }
        return P.read({ number: key.number, dob: key.dob, expiry: key.expiry, challenge: j.chip.challenge }).then(function (f) {
          if (g !== C.gen || C.chip !== k) return; k.sending = true; O.render(); var b = { sod: f.sod, dg1: f.dg1, dg2: f.dg2 }; ['dg14', 'dg15', 'answer'].forEach(function (n) { if (f[n]) b[n] = f[n]; });
          return call('POST', '/v1/checks/chip', b).then(function () { ['ckNo', 'ckBorn', 'ckEnds'].forEach(function (n) { delete state.draft[n]; }); C.chip = null; O.haptic(); fresh(); O.render(); });
        });
      });
    }).catch(function (e) {
      if (g !== C.gen || C.chip !== k) return; k.on = k.busy = k.sending = false; var c = e && e.code; if (c === 'stopped') { C.chip = null; return O.render(); }
      k.err = c === 'wrong_key' ? 'The chip did not open. Compare the three values with your document.' : c === 'moved' ? 'It moved. Keep it still and start again.' : c === 'nfc_off' ? 'Turn on NFC first.' : c === 'failed' ? 'This chip could not be read. Try again, or leave it: the reviewer has your pictures.' : O.explain(e); O.render();
    });
  }
  Object.assign(O.DO, {
    ckChip: function () { C.chip = { on: false, busy: false, off: false, found: false, sending: false, done: 0, err: '' }; chipRead(null); },
    ckChipGo: function () { var n = (val('ckNo') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), b = six(val('ckBorn')), e = six(val('ckEnds')); if (n.length < 5 || !b || !e) return O.toast('Fill in all three.'); C.chip.typed = true; chipRead({ number: n, dob: b, expiry: e }); },
    ckChipStop: function () { chipStop(); C.chip = null; O.render(); }, ckChipNo: function () { C.chip = null; O.render(); },
    ckChipSet: function () { var P = plug(); if (P) P.openSettings().catch(function () {}); }
  });
  function card(h, p, b, note, list) { return '<div class="card" role="status"><h2>' + esc(h) + '</h2><p class="sub">' + esc(p) + '</p>' + (list || '') + (note ? '<p class="meta">' + esc(note) + '</p>' : '') + '<div class="actions">' + b + '</div></div>'; }

  O.views.checks = function (kind) {
    if (kind && kind !== C.kind) reset(kind);
    var title = C.kind === 'photo' ? 'Live check' : 'Verify identity', d = data();
    if (!d) return O.subHeader('', title) + O.skeleton();
    var off = O.cameraOff(), ses = d.session, mine = ses && ses.status === 'processing' && (ses.purpose === 'photo') === !isDoc();
    if (C.phase === 'intro' && (mine || (isDoc() && d.document && d.document.status === 'processing'))) { C.phase = 'working'; poll(); }
    if (C.phase === 'intro' && isDoc() && !C.appeal && !C.front && d.document && d.document.status === 'capturing') C.phase = 'result'; // reopened in the middle: go on from there
    return O.subHeader('', title) + (C.err ? '<p class="notice" role="alert">' + esc(C.err) + '</p>' + (C.err === off.text && off.settings ? '<div class="actions">' + btn('Open settings', 'ckSettings', 'sec') + '</div>' : '') : '') + (C.phase === 'camera' ? camera() : C.phase === 'doccam' ? docCamera() : C.phase === 'working' ? working() : C.phase === 'result' ? result(d) : C.phase === 'none' ? without() : C.phase === 'ready' ? ready() : intro(d));
  };

  // ------------------------------------------------------------ the camera
  function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { C.err = 'This device cannot open the camera here.'; C.busy = false; return O.render(); }
    var g = C.gen; C.busy = true; C.err = ''; O.render();
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false }).then(function (s) {
      if (g !== C.gen) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
      C.stream = s; C.phase = 'camera'; C.live = null; O.render(); attach();
      return call('POST', '/v1/checks/live', { purpose: isDoc() ? 'document' : 'photo', consent: true }).then(function (j) { if (g !== C.gen) return; C.busy = false; C.live = j.live; O.render(); attach(); guide(g); });
    }).catch(function (e) { if (g !== C.gen) return; stopCamera(); C.busy = false; C.phase = isDoc() ? 'result' : 'intro'; C.err = e && e.name === 'NotAllowedError' ? O.cameraOff().text : e && /NotFound|NotReadable/.test(e.name || '') ? 'The camera is not available. Close other apps that use it.' : e && e.status === 429 ? 'That is enough for today. Please try again tomorrow.' : O.explain(e); fresh(); O.render(); });
  }
  function attach() { var v = document.getElementById('ckVideo'); if (v && C.stream && v.srcObject !== C.stream) { v.srcObject = C.stream; v.muted = true; v.play().catch(function () {}); } }
  // ------------------------------------------------------------ the guide: this phone looks for the face (face.js), says what to do, and takes the picture when it is right. It never decides; without it the old countdown is used.
  var eye = null, eyeState = '', eyeWait = null;
  function openEye() { if (eye || eyeState === 'no') return; try { eye = new Worker('face.js'); } catch (e) { eyeState = 'no'; return; } eye.onerror = function () { eyeState = 'no'; eye = null; if (eyeWait) eyeWait(null); }; eye.onmessage = function (ev) { var m = ev.data; if ('ready' in m) { eyeState = m.ready ? 'yes' : 'no'; if (!m.ready) eye = null; return; } if (eyeWait) eyeWait(m.faces); }; eye.postMessage({}); }
  function help(t, tone) { var h = document.getElementById('ckHelp'), o = document.getElementById('ckOval'); C.help = t; if (h && h.textContent !== t) h.textContent = t; if (o) { o.classList.toggle('good', tone === 'good'); o.classList.toggle('seen', tone === 'seen'); } }
  /** What the phone sees, in the same measures as the server: eye distance in a 480 wide picture, and how far the nose is off the middle. */
  function facts(list, px) {
    var f = list[0], l = f.points[0], r = f.points[1], n = f.points[2], dx = r[0] - l[0], dy = r[1] - l[1], e = Math.sqrt(dx * dx + dy * dy) || 1, s = 0, c = 0;
    for (var y = Math.max(0, Math.round(f.y)); y < Math.min(320, f.y + f.h); y += 4) for (var x = Math.max(0, Math.round(f.x)); x < Math.min(240, f.x + f.w); x += 4) { var o = (y * 256 + x) * 4; s += 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2]; c++; }
    return { yaw: ((n[0] - (l[0] + r[0]) / 2) * dx + (n[1] - (l[1] + r[1]) / 2) * dy) / (e * e), eyes: e * 2, light: c ? s / c : 0, x: (f.x + f.w / 2) / 240, y: (f.y + f.h / 2) / 320, nx: n[0], ny: n[1], more: list.slice(1).some(function (g) { return g.w * g.h > f.w * f.h * 0.12; }) };
  }
  /** One short hint, or '' when this is the picture we need. `soft`: a face is there and the server may see it differently, so after a while the picture is taken anyway. */
  function hint(step, m, b) {
    if (m.more) return { t: 'Only you in the picture, please' }; if (m.light < 50) return { t: 'Too dark. Face a lamp or a window' }; if (m.light > 228) return { t: 'Too bright. Turn away from the light' };
    if (m.x < 0.2 || m.x > 0.8 || m.y < 0.2 || m.y > 0.82) return { t: 'Move your face to the middle' };
    if (step !== 'closer') { if (m.eyes < 52) return { t: 'Come a little closer' }; if (m.eyes > 150 && step === 'straight') return { t: 'Move back a little' }; }
    if (step === 'straight') return Math.abs(m.yaw) > 0.12 ? { t: 'Look straight at the camera', soft: true } : { t: '' };
    if (step === 'closer') return m.eyes < b.eyes * 1.4 ? { t: m.eyes > b.eyes * 1.12 ? 'A little closer' : 'Bring your face and the phone closer together', soft: true } : { t: '' };
    var turn = (m.yaw - b.yaw) * (step === 'left' ? 1 : -1); if (turn < -0.08) return { t: 'The other way', soft: true }; if (turn < 0.18) return { t: turn > 0.07 ? 'A little more' : (C.phone ? PHONE : STEP)[step], soft: true }; return Math.abs(m.yaw) > 0.55 ? { t: 'Too far. Turn back a little' } : { t: '' };
  }
  function guide(g) {
    clearTimeout(C.timer); openEye(); var G = C.guide = { t0: Date.now(), good: 0, last: null, turned: false, sent: false, offer: false, late: 0 }, step = C.live.step, base = C.live.n === 1 ? null : C.base; help(C.phone ? 'Keep your face in the oval' : 'Looking for your face…', '');
    function next(ms) { C.timer = setTimeout(tick, ms); }
    function tick() {
      if (g !== C.gen || C.guide !== G || G.sent || C.phase !== 'camera') return; attach(); var v = document.getElementById('ckVideo'), age = Date.now() - G.t0;
      if (eyeState === 'no' || (eyeState !== 'yes' && age > 6000)) { help('', ''); return countdown(g, 3); } // this phone cannot help: count down as before
      if (eyeState !== 'yes' || !v || !v.videoWidth || v.readyState < 2) { if (age > 20000) return lost('picture_black'); return next(150); }
      var c = document.createElement('canvas'), w = v.videoWidth, h = v.videoHeight, k = Math.min(w / 3, h / 4), sm = document.createElement('canvas'), x, px; c.width = 480; c.height = 640; c.getContext('2d').drawImage(v, (w - k * 3) / 2, (h - k * 4) / 2, k * 3, k * 4, 0, 0, 480, 640);
      sm.width = 256; sm.height = 320; x = sm.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#000'; x.fillRect(0, 0, 256, 320); x.drawImage(c, 0, 0, 240, 320); px = x.getImageData(0, 0, 256, 320).data; // as the server does it: half the size, black beside it, so both measure the same
      var over = setTimeout(function () { eyeState = 'no'; if (eyeWait) eyeWait(null); }, 5000);
      eyeWait = function (list) {
        clearTimeout(over); eyeWait = null; if (g !== C.gen || C.guide !== G || G.sent) return; if (!list) return next(100);
        if (!list.length) { G.good = 0; G.last = null; var s = 0; for (var i = 0; i < px.length; i += 388) s += px[i] + px[i + 1] + px[i + 2]; var black = s / (px.length / 388) / 3 < 12; help(black ? 'The picture is black. Is something covering the camera?' : G.turned ? 'Too far. Turn back a little' : step === 'closer' ? 'Too close, or out of the picture. Move back a little' : 'I cannot see your face. Look at the phone', ''); if (age > 32000) return lost(black ? 'picture_black' : 'no_face'); return next(60); }
        var m = facts(list, px), a = hint(step, m, base || m), still = G.last && Math.abs(m.nx - G.last.nx) + Math.abs(m.ny - G.last.ny) < m.eyes * 0.06; G.turned = (step === 'left' || step === 'right') && base && Math.abs(m.yaw - base.yaw) > 0.1; G.last = m;
        if (!a.t) { help('Hold still', 'good'); G.good = still ? G.good + 1 : 1; if (G.good >= 3) return go(m); return next(90); }
        G.good = 0; help(a.t, 'seen'); if (age > 9000 && !G.offer) { G.offer = true; var b = document.getElementById('ckNow'); if (b) b.hidden = false; } if (a.soft && age > 18000) return go(m); if (age > 34000) return go(m); next(60); // the server has its own eyes and decides
        function go(q) { G.sent = true; if (C.live.n === 1) C.base = q; snap(g, c); }
      };
      eye.postMessage({ n: 1, w: 256, h: 320, px: px.buffer }, [px.buffer]);
    }
    tick();
  }
  /** No face for a long time: stop here and say why, instead of sending pictures that cannot work. */
  function lost(code) { var id = C.live && C.live.id; stopCamera(); C.gen++; C.guide = null; C.busy = false; C.err = isDoc() ? '' : WHY[code]; C.why = WHY[code]; C.phase = isDoc() ? 'ready' : 'intro'; if (id) call('POST', '/v1/checks/live/' + id + '/cancel', {}).catch(function () {}); fresh(); O.render(); }
  function countdown(g, n) {
    clearTimeout(C.timer); if (g !== C.gen || C.phase !== 'camera') return; attach(); C.count = n; var b = document.getElementById('ckCount'); if (b) b.textContent = n || '';
    C.timer = setTimeout(function () { if (n > 1) countdown(g, n - 1); else snap(g); }, 850);
  }
  function snap(g, ready) {
    var v = document.getElementById('ckVideo'); if (g !== C.gen || !v) return; if (!v.videoWidth || v.readyState < 2) { C.timer = setTimeout(function () { snap(g, ready); }, 200); return; }
    var c = document.createElement('canvas'), w = v.videoWidth, h = v.videoHeight, k = Math.min(w / 3, h / 4), sw = k * 3, sh = k * 4; if (ready) c = ready; else { c.width = 480; c.height = 640; c.getContext('2d').drawImage(v, (w - sw) / 2, (h - sh) / 2, sw, sh, 0, 0, 480, 640); } help('Good', 'good'); if (O.haptic) O.haptic();
    var q = 0.88, img; do { img = c.toDataURL('image/jpeg', q).split(',')[1]; q -= 0.12; } while (img.length > 330000 && q > 0.3);
    var t = C.stream && C.stream.getVideoTracks()[0], odd = !!(t && /virtual|obs|manycam|droidcam|snap camera|xsplit|iriun/i.test(t.label || '')), b = document.getElementById('ckCount'); if (b) b.textContent = '✓';
    var body = { n: C.live.n, image: img }; if (odd) body.virtualCamera = true;
    var send = function (left) { return call('POST', '/v1/checks/live/' + C.live.id + '/frame', body).catch(function (e) { if (left && g === C.gen && e && (e.code === 'NETWORK' || e.status >= 500)) return new Promise(function (ok) { setTimeout(ok, 1200); }).then(function () { return send(left - 1); }); throw e; }); };
    send(3).then(function (j) {
      if (g !== C.gen) return; C.live = j.live; if (j.live.status === 'open') { O.render(); attach(); guide(g); } else { stopCamera(); C.phase = 'working'; O.render(); poll(); }
    }, function (e) { if (g !== C.gen) return; stopCamera(); C.phase = 'result'; C.err = e && e.code === 'NETWORK' ? 'The connection was lost. Please try again.' : ''; fresh(); O.render(); });
  }
  function poll() {
    var g = C.gen; clearTimeout(C.timer);
    C.timer = setTimeout(function () { if (g !== C.gen || C.phase !== 'working') return;
      call('GET', '/v1/checks').then(function (j) { if (g !== C.gen) return; if (j.checks && ((j.checks.session && j.checks.session.status === 'processing') || (isDoc() && j.checks.document && j.checks.document.status === 'processing'))) return poll(); C.phase = 'result'; fresh(); O.render(); }, poll); }, 2500);
  }
  O.afterRender.push(function () { if (!(state.sub && state.sub.name === 'checks')) { if (C.stream || C.chip || C.phase !== 'intro' || Object.keys(C.pic).length) { var id = C.phase === 'camera' && C.live && C.live.id; reset(C.kind); if (id) call('POST', '/v1/checks/live/' + id + '/cancel', {}).catch(function () {}); } } else if (C.phase === 'camera' || C.phase === 'doccam') attach(); });
  document.addEventListener('visibilitychange', function () { if (document.hidden && C.phase === 'doccam') { stopCamera(); C.gen++; C.tilting = false; C.phase = C.back2 ? 'result' : 'intro'; O.render(); }
    if (document.hidden && C.phase === 'camera') { stopCamera(); C.gen++; C.busy = false; C.phase = isDoc() ? 'result' : 'intro'; C.err = 'The camera stopped because Olora was in the background.'; fresh(); O.render(); } });

  // ------------------------------------------------------------ a photo from the gallery: only the one that was chosen, opened and checked by the server, never saved on the device
  function gallery() { var c = O.cap(); return c && c.OloraGallery || null; }
  document.addEventListener('click', function (ev) { if (ev.target && /^ck-(front|back)$/.test(ev.target.id || '') && !C.back2 && !agreed()) ev.preventDefault(); }, true); // consent comes before the first picture
  document.addEventListener('change', function (ev) {
    var m = /^ck-(front|back)$/.exec(ev.target && ev.target.id || ''), f = m && ev.target.files && ev.target.files[0]; if (!f) return; // closed without choosing: everything stays as it was
    delete state.draft[ev.target.id]; keep(); var k = m[1], p = P(k), n = ++p.n; p.busy = true; p.err = ''; p.small = false; O.render();
    (f.size > 7900000 ? smaller(f) : base64(f)).then(function (d) { if (n !== p.n) return; bring(k, d); p.file = f; }, function () { if (n !== p.n) return; p.busy = false; p.err = f.size > 7900000 ? 'too_large' : 'corrupt'; O.render(); });
    ev.target.value = ''; // the same file can be chosen again
  });
  function base64(f) { return new Promise(function (ok, no) { var r = new FileReader(); r.onerror = no; r.onload = function () { ok(String(r.result).split(',')[1] || ''); }; r.readAsDataURL(f); }); }
  function asFile(d) { var s = atob(d), u = new Uint8Array(s.length); for (var i = 0; i < u.length; i++) u[i] = s.charCodeAt(i); return new Blob([u]); }
  // Only for very large files, or when the server says that a photo needs too much memory: smaller before it is sent.
  function smaller(f) { return openPicture(f).then(function (i) { var k = Math.min(1, 3200 / Math.max(i.width, i.height)), c = document.createElement('canvas'), d; c.width = Math.round(i.width * k); c.height = Math.round(i.height * k); c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); if (i.close) i.close(); d = c.toDataURL('image/jpeg', 0.92).split(',')[1]; if (!d) throw new Error('empty'); return d; }); }
  // Older iPhones do not know createImageBitmap, or not for every kind of photo: then an ordinary image opens it.
  function openPicture(f) {
    var old = function () { return new Promise(function (ok, no) { var r = new FileReader(); r.onerror = no; r.onload = function () { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = no; i.src = r.result; }; r.readAsDataURL(f); }); };
    return window.createImageBitmap ? new Promise(function (ok) { ok(createImageBitmap(f, { imageOrientation: 'from-image' })); }).catch(old) : old();
  }
  /** Sends the photo and shows what came back. A photo that cannot be used leaves the one before it alone. `turns` and `cut` always start from the original. */
  function bring(k, d, turns, cut) {
    var p = P(k), n = ++p.n, b = { side: k, file: d, consent: true }; if (turns) b.turns = turns; if (cut) b.cut = cut; p.busy = true; p.err = ''; p.crop = null; p.next = { d: d, turns: turns || 0, cut: cut || null }; O.render();
    call('POST', '/v1/checks/document/import', b).then(function (j) {
      if (n !== p.n) return; p.busy = false; var x = j.picture, f = p.file; p.file = null; if (x.problem === 'too_large' && !p.small) { p.small = p.busy = true; return new Promise(function (ok) { ok(smaller(f || asFile(d))); }).then(function (s) { if (n === p.n) bring(k, s, turns, cut); }, function () { if (n !== p.n) return; p.busy = false; p.err = 'too_large'; O.render(); }); } if (x.problem) { p.err = x.problem; if (!/busy/.test(x.problem)) p.src = p.gallery ? p.src : ''; else p.src = d; return O.render(); }
      var other = k === 'front' ? C.back : C.front; if (other && other === x.image) { p.err = ''; O.toast('This is the same photo as the other side. Choose the ' + (k === 'back' ? 'back' : 'front') + '.'); return O.render(); }
      C[k] = x.image; p.src = d; p.turns = turns || 0; p.cut = cut || null; p.proof = x.proof; p.issues = x.issues; p.gallery = true; p.swap = false; p.wait = null; if (k === 'front') C.tilts = []; C.err = ''; O.render();
    }, function (e) { if (n !== p.n) return; p.busy = false; if (e && e.code === 'NETWORK') { p.err = 'offline'; p.src = p.src || d; } else C.err = e && e.status === 429 ? 'That is enough for today. Please try again tomorrow.' : O.explain(e); O.render(); });
  }
  /** A picture from Olora's camera. Its SHA-256 goes to the server at once, which is what makes it count as a camera picture. */
  function took(k, d) {
    var p = P(k), n = ++p.n, t = p.ticket; C[k] = d; p.src = ''; p.gallery = p.swap = p.busy = false; p.issues = []; p.err = p.proof = p.ticket = ''; p.crop = null; if (!t || !(window.crypto && crypto.subtle)) return;
    var bin = atob(d), u = new Uint8Array(bin.length); for (var i = 0; i < u.length; i++) u[i] = bin.charCodeAt(i);
    p.wait = crypto.subtle.digest('SHA-256', u).then(function (h) { var hex = Array.prototype.map.call(new Uint8Array(h), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''), go = function () { return call('POST', '/v1/checks/document/camera/taken', { side: k, ticket: t, sha256: hex }); }; return go().catch(function (e) { if (e && e.code === 'NETWORK') return go(); throw e; }); }).then(function (j) { if (n === p.n) p.proof = j.camera.proof; }, function () { /* then the reviewer sees that the way it came is not known */ });
  }
  function proofs(b) { return Promise.all(['front', 'back'].map(function (k) { return P(k).wait; })).then(function () { ['front', 'back'].forEach(function (k) { if (b[k] && P(k).proof) b[k + 'Proof'] = P(k).proof; }); return b; }); }
  // ---- cutting: four corners that a finger, a mouse or the arrow keys can move. Shares of the picture, so the screen size does not matter.
  function boxNow(k) { var b = P(k).crop, e = document.querySelector('.ck-crop[data-k=' + k + '] .ck-box'); if (!b || !e) return; e.style.left = b.x * 100 + '%'; e.style.top = b.y * 100 + '%'; e.style.width = b.w * 100 + '%'; e.style.height = b.h * 100 + '%'; }
  function corner(k, h, x, y) { var b = P(k).crop, r = b.x + b.w, d = b.y + b.h, m = 0.12; if (h[1] === 'w') { x = Math.max(0, Math.min(x, r - m)); b.w = r - x; b.x = x; } else b.w = Math.max(m, Math.min(1, x) - b.x); if (h[0] === 'n') { y = Math.max(0, Math.min(y, d - m)); b.h = d - y; b.y = y; } else b.h = Math.max(m, Math.min(1, y) - b.y); boxNow(k); }
  document.addEventListener('pointerdown', function (ev) {
    var h = ev.target && ev.target.closest && ev.target.closest('.ck-h'); if (!h) return; ev.preventDefault(); h.focus(); var w = h.closest('.ck-crop'), k = w.getAttribute('data-k'), at = h.getAttribute('data-h'), q = w.getBoundingClientRect();
    var move = function (e) { corner(k, at, (e.clientX - q.left) / q.width, (e.clientY - q.top) / q.height); }, end = function () { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', end); h.removeEventListener('pointercancel', end); }; try { h.setPointerCapture(ev.pointerId); } catch (e) { /* it still follows inside the button */ } h.addEventListener('pointermove', move); h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
  });
  document.addEventListener('keydown', function (ev) { var h = ev.target && ev.target.classList && ev.target.classList.contains('ck-h') && ev.target, d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key]; if (!h || !d) return; ev.preventDefault(); var k = h.closest('.ck-crop').getAttribute('data-k'), b = P(k).crop, at = h.getAttribute('data-h'); corner(k, at, (at[1] === 'w' ? b.x : b.x + b.w) + d[0] * 0.02, (at[0] === 'n' ? b.y : b.y + b.h) + d[1] * 0.02); });
  O.afterRender.push(function () { ['front', 'back'].forEach(function (k) { if (C.pic[k] && C.pic[k].crop) boxNow(k); }); });
  function keep() { ['ckName', 'ckAppeal'].forEach(function (id) { var e = document.getElementById(id); if (e) state.draft[id] = e.value; }); }
  O.changeHooks.push(function (e) { if (e.id === 'ckType') { keep(); C.type = e.value; dropPictures(); O.render(); } if (e.id === 'ckLand') { keep(); C.country = e.value; var c = docs() && docs().countries[C.country]; C.type = c && c.documents.some(function (x) { return x.type === C.type; }) ? C.type : ''; delete state.draft.ckType; dropPictures(); O.render(); } if (e.id === 'ckOnly') { keep(); C.only = e.checked; O.render(); } });
  function agreed() { var e = document.getElementById('ckYes'); if (e && e.checked) return true; O.toast('Tick “I agree to this check” first.'); return false; }
  Object.assign(O.DO, {
    ckStart: function () { if (!agreed()) return; var ph = document.getElementById('ckPhone'); C.phone = !!(ph && ph.checked); openCamera(); },
    ckReady: function () { var ph = document.getElementById('ckPhone'); C.phone = !!(ph && ph.checked); openCamera(); }, ckNow: function () { if (C.guide && !C.guide.sent) { C.guide.sent = true; snap(C.gen); } },
    ckSend: function () {
      var name = (val('ckName') || '').trim(), why = (val('ckAppeal') || '').trim();
      var one = chosen(); if (!one) return O.toast('Choose your document first.'); if (named() && !name) return O.toast('Type your name as it is on the document.'); if (!C.front || (one.back && !C.back)) return O.toast(C.front ? 'Add the back too.' : 'Add a photo of your document first.'); if (['front', 'back'].some(function (k) { return P(k).busy || P(k).crop; })) return O.toast('Finish the photo first.'); if (C.appeal && why.length < 10) return O.toast('Write a few words about why.'); if (!agreed()) return;
      var b = { docType: C.type, country: C.country, front: C.front, consent: true }, g = C.gen; if (C.tilts.length) b.tilts = C.tilts; if (one.back) b.back = C.back; if (named()) b.legalName = name; if (C.appeal) b.appeal = why; C.busy = true; C.err = ''; O.render();
      proofs(b).then(function () { return call('POST', '/v1/checks/document', b); }).then(function () { if (g !== C.gen) return; dropPictures(); delete state.draft.ckName; delete state.draft.ckAppeal; fresh(); C.busy = false; C.why = ''; C.phase = 'ready'; O.render(); window.scrollTo(0, 0); }, function (e) { if (g !== C.gen) return; C.busy = false; C.err = e && e.code === 'COOLDOWN' ? 'You can send another document 24 hours after a decision, or ask for another look from Verification.' : e && e.code === 'DUPLICATE_OPEN' ? 'A check is already waiting for a reviewer.' : e && e.code === 'SAME_PICTURE' ? 'Front and back are the same photo. Replace one of them.' : O.explain(e); O.render(); });
    },
    ckDocCam: function (el) {
      if (!C.back2 && !agreed()) return; keep(); C.side = el.getAttribute('data-k'); var k = C.side; if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { C.err = 'This device cannot open the camera here. Import a photo from your gallery instead.'; return O.render(); }
      var g = ++C.gen; call('POST', '/v1/checks/document/camera', { side: k }).then(function (j) { P(k).ticket = j.camera.ticket; }, function () { /* the camera still works; the reviewer then sees that the way is not known */ });
      navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false }).then(function (s) { if (g !== C.gen) { s.getTracks().forEach(function (t) { t.stop(); }); return; } C.stream = s; C.lastL = null; C.tilting = false; C.phase = 'doccam'; C.err = ''; O.render(); attach(); watch(g, 0); }, function (e) { if (g !== C.gen) return; C.err = e && e.name === 'NotAllowedError' ? O.cameraOff().text : 'The camera could not be opened. Close other apps that use it, or import a photo from your gallery.'; O.render(); });
    },
    ckGallery: function (el) {
      if (!C.back2 && !agreed()) return; keep(); var k = el.getAttribute('data-k'), G = gallery(), p = P(k), n = ++p.n; if (!G) return;
      G.pick().then(function (f) { if (n !== p.n) return; p.small = false; bring(k, f.data); }, function (e) { if (n !== p.n || (e && e.code === 'cancelled')) return; p.err = e && e.code === 'too_large' ? 'too_large' : 'corrupt'; O.render(); });
    },
    ckRetry: function (el) { var k = el.getAttribute('data-k'), x = P(k).next; if (x) { keep(); bring(k, x.d, x.turns, x.cut); } },
    ckSwap: function (el) { keep(); P(el.getAttribute('data-k')).swap = true; O.render(); }, ckKeep: function (el) { keep(); var p = P(el.getAttribute('data-k')); p.swap = false; p.err = ''; O.render(); },
    ckTurn: function (el) { keep(); var k = el.getAttribute('data-k'), p = P(k), c = p.cut; bring(k, p.src, (p.turns + 1) % 4, c && { x: Math.max(0, 1 - c.y - c.h), y: c.x, w: c.h, h: c.w }); },
    ckCrop: function (el) { keep(); P(el.getAttribute('data-k')).crop = { x: 0.06, y: 0.06, w: 0.88, h: 0.88 }; O.render(); }, ckCropNo: function (el) { keep(); P(el.getAttribute('data-k')).crop = null; O.render(); },
    ckCropAll: function (el) { keep(); var k = el.getAttribute('data-k'), p = P(k); bring(k, p.src, p.turns, null); },
    ckCropUse: function (el) { keep(); var k = el.getAttribute('data-k'), p = P(k), b = p.crop, c = p.cut || { x: 0, y: 0, w: 1, h: 1 }, one = function (v) { return Math.min(1, Math.max(0, v)); }; bring(k, p.src, p.turns, { x: one(c.x + b.x * c.w), y: one(c.y + b.y * c.h), w: Math.max(0.05, one(b.w * c.w)), h: Math.max(0.05, one(b.h * c.h)) }); },
    ckSettings: function () { gallery().openSettings().catch(function () { O.toast('Open your phone’s settings, then Apps, Olora, Permissions.'); }); },
    ckNone: function () { keep(); C.phase = 'none'; O.render(); }, ckPick: function () { C.phase = 'intro'; O.render(); }, ckPeople: function () { O.go('invites'); },
    ckShoot: shoot, ckTiltEnd: docDone,
    ckDocStop: function () { stopCamera(); C.gen++; C.tilting = false; C.phase = C.back2 ? 'result' : 'intro'; O.render(); },
    ckSendAgain: function () { var b = {}, g = C.gen; if (C.front) b.front = C.front; if (C.back) b.back = C.back; if (C.front && C.tilts.length) b.tilts = C.tilts; C.busy = true; C.err = ''; O.render(); proofs(b).then(function () { return call('POST', '/v1/checks/document/again', b); }).then(function () { if (g !== C.gen) return; C.busy = false; dropPictures(); C.phase = 'working'; fresh(); O.render(); poll(); }, function (e) { if (g !== C.gen) return; C.busy = false; C.err = e && e.code === 'SAME_PICTURE' ? 'Front and back are the same photo. Replace one of them.' : O.explain(e); fresh(); O.render(); }); },
    ckStop: function () { var id = C.live && C.live.id; stopCamera(); C.gen++; C.busy = false; C.phase = isDoc() ? 'ready' : 'intro'; C.err = C.why = ''; if (id) call('POST', '/v1/checks/live/' + id + '/cancel', {}).catch(function () {}); fresh(); O.render(); },
    ckAgain: function () { var a = C.appeal; reset(C.kind); C.appeal = a; O.render(); },
    ckAsk: function () { O.act(function () { var n = (val('ckNote') || '').trim(), b = { consent: true }; if (n) b.note = n; return call('POST', '/v1/checks/photo/review', b).then(function () { delete state.draft.ckNote; fresh(); }); }, 'Sent to a reviewer', [], 'ckAsk'); },
    ckDone: function () { reset(C.kind); fresh(); if (O.DO.back) O.DO.back(); }
  });
  O.CHECK_APPEAL = function () { C.appeal = true; };
}(window.Olora));
