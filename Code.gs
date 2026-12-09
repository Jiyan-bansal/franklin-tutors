/**
 * FRANKLIN TUTORS CLEARANCE  (prototype)
 * ------------------------------------------------------------
 * Google Apps Script backend. One web app serves two pages:
 *   <web app URL>               -> student clearance form   (Submit.html)
 *   <web app URL>?page=admin    -> staff portal             (Admin.html, username + password)
 * Everything is stored in the Google Sheet this script is attached to.
 *
 * Flow:
 *   1. Student fills the form -> row added, Status: Pending review (their school email is recorded automatically)
 *   2. Staff member logs in and opens the submission
 *        Approve and clear      -> Status: Cleared   (student emailed)
 *        Return + reason        -> Status: Returned  (student emailed the reason, resubmits)
 *
 * Staff accounts live in the "Admin Accounts" tab. Passwords are never stored, only a salted hash.
 * The first time you open the staff portal you create the Owner account; the Owner adds everyone else.
 */

// ===== SETTINGS — change these =====
const CONFIG = {
  SCHOOL_DOMAIN: '',          // e.g. 'franklinschool.org'. Leave blank while testing.
  ALLOW_TYPED_EMAIL: true,    // if Google doesn't share the student's email (personal Gmail testing), let them type it.
                              // Set to false once the app runs on the school's Google account.
  SEND_EMAILS: true,          // receipt + decision emails to students
  MAX_FILE_MB: 8,             // max screenshot size
  SESSION_HOURS: 6,           // staff stay logged in this long (max 6)
  MAX_LOGIN_TRIES: 5,         // wrong passwords allowed per 15 minutes before a username is locked
  PROOF_FOLDER_NAME: 'Tutors Clearance - Proof Screenshots',
  FROM_NAME: 'Franklin Tutors',
};
// ===================================

const SHEETS = { SUBS: 'Submissions', ACCOUNTS: 'Admin Accounts', LOG: 'Log' };
const HEADERS = [
  'ID', 'Submitted At', 'Student Email', 'Student Name', 'Class', 'Assignment',
  'Links', 'Screenshot', 'Student Note', 'Status', 'Reviewed At', 'Reviewed By', 'Review Note',
];
const ACCOUNT_HEADERS = ['Username', 'Display Name', 'Role', 'Active', 'Salt', 'Password Hash', 'Created', 'Last Login'];
const STATUS = { PENDING: 'Pending review', CLEARED: 'Cleared', RETURNED: 'Returned' };
const ROLE = { OWNER: 'Owner', REVIEWER: 'Reviewer' };
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------------- Pages ----------------

function doGet(e) {
  const page = (e && e.parameter && e.parameter.page) || '';
  return HtmlService.createHtmlOutputFromFile(page === 'admin' ? 'Admin' : 'Submit')
    .setTitle(page === 'admin' ? 'Tutors Clearance — Staff' : 'Tutors Clearance Form')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL); // lets the project site embed it
}

// ---------------- Student API (Submit.html) ----------------

function getMySubmissions() {
  const email = currentUser_();
  if (!email) {
    if (!CONFIG.ALLOW_TYPED_EMAIL) throw new Error('Sign in with your school Google account to continue.');
    return { email: '', needsEmail: true, lastName: '', submissions: [] };
  }
  checkDomain_(email);
  const mine = readSubs_().filter(s => s['Student Email'] === email).map(toClient_)
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  return { email: email, needsEmail: false, lastName: mine.length ? mine[0].name : '', submissions: mine };
}

function submitProof(p) {
  p = p || {};
  let email = currentUser_();
  const typed = !email;
  if (typed) {
    if (!CONFIG.ALLOW_TYPED_EMAIL) throw new Error('Sign in with your school Google account to continue.');
    email = String(p.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  }
  checkDomain_(email);
  const name = clean_(p.name, 100);
  const assignment = clean_(p.assignment, 200);
  const cls = clean_(p.cls, 100);
  const note = clean_(p.note, 500);
  const links = String(p.links || '').split(/\s+/).map(s => s.trim()).filter(Boolean);
  if (!name) throw new Error('Enter your full name.');
  if (!assignment) throw new Error('Enter the name of the assignment.');
  if (links.some(l => !/^https?:\/\/\S+$/i.test(l))) throw new Error('Each link should start with http:// or https://');
  if (!p.file || !p.file.data) throw new Error('Attach a screenshot showing the assignment was submitted.');
  const mime = String(p.file.mimeType || '');
  if (!/^image\//.test(mime) && mime !== 'application/pdf') throw new Error('The screenshot must be an image or a PDF.');
  const bytes = Utilities.base64Decode(p.file.data);
  if (bytes.length > CONFIG.MAX_FILE_MB * 1024 * 1024) throw new Error('That file is too large (max ' + CONFIG.MAX_FILE_MB + ' MB).');

  const id = 'TC-' + Utilities.getUuid().slice(0, 6).toUpperCase();
  const fileName = (id + ' - ' + name + ' - ' + assignment).replace(/[\\/:*?"<>|]/g, '').slice(0, 120);
  const file = proofFolder_().createFile(Utilities.newBlob(bytes, mime, fileName));

  const row = {
    'ID': id, 'Submitted At': new Date(), 'Student Email': email, 'Student Name': name, 'Class': cls,
    'Assignment': assignment, 'Links': links.join('\n'), 'Screenshot': file.getUrl(), 'Student Note': note,
    'Status': STATUS.PENDING,
  };
  appendSub_(row);

  log_(email, typed ? 'submitted (email typed, not verified by Google)' : 'submitted', id);
  notify_(email, 'Received: ' + assignment + ' (' + id + ')',
    'Hi ' + firstName_(name) + ',\n\nYour Tutors clearance proof for "' + assignment + '" was received.\n' +
    'Reference: ' + id + '\nYou will get another email once it has been reviewed.\n\n' + CONFIG.FROM_NAME);
  if (typed) {
    const mine = readSubs_().filter(s => s['ID'] === id).map(toClient_);
    return { email: email, needsEmail: true, lastName: name, submissions: mine, receiptId: id };
  }
  const out = getMySubmissions();
  out.receiptId = id;
  return out;
}

// ---------------- Staff login ----------------

/** Tells the staff page whether to show "create owner account" or the normal login. */
function getAuthStatus() {
  const hasAccounts = readAccounts_().length > 0;
  return { needsOwner: !hasAccounts, canCreateOwner: !hasAccounts && isScriptOwner_() };
}

/** First-time only: the person who owns the script creates the Owner account. */
function createOwner(username, displayName, password) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (readAccounts_().length) throw new Error('The Owner account already exists. Log in instead.');
    if (!isScriptOwner_()) throw new Error('Only the Google account that owns this app can create the Owner account.');
    addAccount_(username, displayName, ROLE.OWNER, password);
    log_(username, 'owner-created', '');
  } finally {
    lock.releaseLock();
  }
  return login(username, password);
}

function login(username, password) {
  username = String(username || '').trim().toLowerCase();
  const cache = CacheService.getScriptCache();
  const triesKey = 'tries_' + username;
  const tries = Number(cache.get(triesKey) || 0);
  if (tries >= CONFIG.MAX_LOGIN_TRIES) throw new Error('Too many wrong attempts. Try again in 15 minutes.');

  const acc = readAccounts_().find(a => a.username === username);
  if (!acc || !acc.active || hash_(acc.salt, password) !== acc.hash) {
    cache.put(triesKey, String(tries + 1), 15 * 60);
    log_(username || '(blank)', 'login-failed', '');
    throw new Error('Wrong username or password.');
  }
  cache.remove(triesKey);
  const token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('sess_' + token, username, sessionSeconds_());
  setAccountFields_(username, { 'Last Login': new Date() });
  log_(username, 'login', '');
  return { token: token, user: publicAccount_(acc) };
}

function logout(token) {
  CacheService.getScriptCache().remove('sess_' + token);
  return true;
}

function changeMyPassword(token, current, next) {
  const me = auth_(token);
  if (hash_(me.salt, current) !== me.hash) throw new Error('Your current password is wrong.');
  checkPassword_(next);
  const salt = Utilities.getUuid();
  setAccountFields_(me.username, { 'Salt': salt, 'Password Hash': hash_(salt, next) });
  log_(me.username, 'password-changed', '');
  return true;
}

// ---------------- Staff API (Admin.html) — every call needs a login token ----------------

function getAdminData(token) {
  const me = auth_(token);
  const subs = readSubs_().map(toClient_);
  const now = Date.now();
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const hours = subs.filter(s => s.reviewedAt && s.submittedAt)
    .map(s => (Date.parse(s.reviewedAt) - Date.parse(s.submittedAt)) / 36e5).filter(h => h >= 0);
  return {
    user: publicAccount_(me),
    sheetUrl: me.role === ROLE.OWNER ? ss_().getUrl() : '',
    submissions: subs,
    stats: {
      pending: subs.filter(s => s.status === STATUS.PENDING).length,
      clearedToday: subs.filter(s => s.status === STATUS.CLEARED && Date.parse(s.reviewedAt) >= startOfDay.getTime()).length,
      clearedWeek: subs.filter(s => s.status === STATUS.CLEARED && Date.parse(s.reviewedAt) >= now - 7 * DAY_MS).length,
      avgReviewHours: hours.length ? Math.round(10 * hours.reduce((a, b) => a + b, 0) / hours.length) / 10 : null,
    },
  };
}

/** decision: 'approve' or 'return'. A return needs a reason (it is emailed to the student). */
function reviewSubmission(token, id, decision, reason) {
  const me = auth_(token);
  if (decision !== 'approve' && decision !== 'return') throw new Error('Unknown decision.');
  reason = clean_(reason, 600);
  if (decision === 'return' && !reason) throw new Error('Pick a reason so the student knows what to fix.');

  let emailed = false, to = '';
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const s = readSubs_().find(x => x['ID'] === id);
    if (!s) throw new Error('Submission not found. Refresh and try again.');
    if (s['Status'] !== STATUS.PENDING) throw new Error('This submission was already reviewed (' + s['Status'] + ').');
    const approve = decision === 'approve';
    update_(s._row, {
      'Status': approve ? STATUS.CLEARED : STATUS.RETURNED,
      'Reviewed At': new Date(),
      'Reviewed By': me.name + ' (' + me.username + ')',
      'Review Note': approve ? '' : reason,
    });
    log_(me.username, approve ? 'approved' : 'returned', id + (approve ? '' : ' — ' + reason));
    to = s['Student Email'];
    const hi = 'Hi ' + firstName_(s['Student Name']) + ',\n\n';
    emailed = approve
      ? notify_(to, 'Cleared: ' + s['Assignment'],
          hi + 'Your proof for "' + s['Assignment'] + '" was approved by ' + me.name + '.\n' +
          'You are cleared from Tutors for this assignment.\n\nReference: ' + id + '\n\n' + CONFIG.FROM_NAME)
      : notify_(to, 'Returned: ' + s['Assignment'] + ' — action needed',
          hi + 'Your proof for "' + s['Assignment'] + '" was returned by ' + me.name + '.\n\n' +
          'Reason: ' + reason + '\n\nPlease fix this and submit the form again: ' + portalUrl_() +
          '\n\nReference: ' + id + '\n\n' + CONFIG.FROM_NAME);
  } finally {
    lock.releaseLock();
  }
  const out = getAdminData(token);
  out.email = { sent: emailed, to: to };
  return out;
}

/** Sends a submission's screenshot to a logged-in staff member, whatever Google account they use. */
function getScreenshot(token, id) {
  auth_(token);
  const sub = readSubs_().find(x => x['ID'] === id);
  if (!sub) throw new Error('Submission not found.');
  const fid = fileId_(sub['Screenshot']);
  if (!fid) throw new Error('This submission has no screenshot.');
  let file;
  try { file = DriveApp.getFileById(fid); } catch (err) { throw new Error('The screenshot file was deleted or moved out of Drive.'); }
  const blob = file.getBlob();
  const bytes = blob.getBytes();
  if (bytes.length > 12 * 1024 * 1024) throw new Error('Screenshot is too large to show here. Open it from the Drive folder instead.');
  const mime = blob.getContentType() || 'image/png';
  const out = { mime: mime, data: Utilities.base64Encode(bytes), name: file.getName(), thumb: '', thumbMime: '' };
  if (mime.indexOf('image/') !== 0) {
    // PDFs: also send Drive's picture of the first page so the portal can show a preview
    try {
      const t = file.getThumbnail();
      if (t) { out.thumb = Utilities.base64Encode(t.getBytes()); out.thumbMime = t.getContentType() || 'image/png'; }
    } catch (err) { /* no preview available — the "Open" button still works */ }
  }
  return out;
}

// ---------------- Owner-only: manage staff accounts ----------------

function listAccounts(token) {
  requireOwner_(token);
  return readAccounts_().map(publicAccount_);
}

/** Creates a staff account (Reviewer by default). The Owner gives the person their username and password. */
function createAccount(token, username, displayName, role, password) {
  const me = requireOwner_(token);
  addAccount_(username, displayName, role === ROLE.OWNER ? ROLE.OWNER : ROLE.REVIEWER, password);
  log_(me.username, 'account-created', username);
  return listAccounts(token);
}

function resetPassword(token, username, password) {
  const me = requireOwner_(token);
  username = String(username || '').toLowerCase();
  if (!readAccounts_().some(a => a.username === username)) throw new Error('Account not found.');
  checkPassword_(password);
  const salt = Utilities.getUuid();
  setAccountFields_(username, { 'Salt': salt, 'Password Hash': hash_(salt, password) });
  log_(me.username, 'password-reset', username);
  return listAccounts(token);
}

function setAccountActive(token, username, active) {
  const me = requireOwner_(token);
  username = String(username || '').toLowerCase();
  if (username === me.username) throw new Error('You can’t turn off your own account.');
  setAccountFields_(username, { 'Active': active ? 'Yes' : 'No' });
  log_(me.username, active ? 'account-enabled' : 'account-disabled', username);
  return listAccounts(token);
}

// ---------------- Tools you run from the editor ----------------

/** Run once: creates the tabs and the screenshot folder. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());

  const subs = ss.getSheetByName(SHEETS.SUBS) || ss.insertSheet(SHEETS.SUBS);
  if (subs.getLastRow() === 0) {
    subs.appendRow(HEADERS);
    subs.setFrozenRows(1);
    subs.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#1b1b1b').setFontColor('#ffffff');
    const rng = subs.getRange(2, HEADERS.indexOf('Status') + 1, subs.getMaxRows() - 1, 1);
    subs.setConditionalFormatRules([
      [STATUS.PENDING, '#fff1c2'], [STATUS.CLEARED, '#d7f0dc'], [STATUS.RETURNED, '#f9d7d3'],
    ].map(([t, c]) => SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo(t).setBackground(c).setRanges([rng]).build()));
  }

  // Older sheets: add any new columns to the end of the header row
  const head = subs.getRange(1, 1, 1, subs.getLastColumn()).getValues()[0];
  HEADERS.filter(h => head.indexOf(h) === -1).forEach(h => {
    const c = subs.getLastColumn() + 1;
    subs.getRange(1, c).setValue(h).setFontWeight('bold').setBackground('#1b1b1b').setFontColor('#ffffff');
  });

  const acc = ss.getSheetByName(SHEETS.ACCOUNTS) || ss.insertSheet(SHEETS.ACCOUNTS);
  if (acc.getLastRow() === 0) {
    acc.appendRow(ACCOUNT_HEADERS);
    acc.setFrozenRows(1);
    acc.getRange(1, 1, 1, ACCOUNT_HEADERS.length).setFontWeight('bold').setBackground('#1b1b1b').setFontColor('#ffffff');
  }
  const old = ss.getSheetByName('Admins');          // from the earlier version — no longer used
  if (old) old.setName('Admins (old, unused)');

  const log = ss.getSheetByName(SHEETS.LOG) || ss.insertSheet(SHEETS.LOG);
  if (log.getLastRow() === 0) log.appendRow(['Time', 'User', 'Action', 'Detail']);

  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  proofFolder_();
  Logger.log('Setup complete. Next: Deploy > New deployment > Web app, then open the link with ?page=admin to create your Owner login.');
}

/** Sends you a sample "Cleared" email so you can see what students receive. */
function sendTestEmail() {
  const me = Session.getEffectiveUser().getEmail();
  const ok = notify_(me, 'Cleared: Sample Assignment (test)',
    'Hi there,\n\nThis is a TEST of the email students get when their proof is approved.\n\n' +
    'Your proof for "Sample Assignment" was approved by Tutors Lead.\nYou are cleared from Tutors for this assignment.\n\n' +
    'Reference: TC-TEST01\n\n' + CONFIG.FROM_NAME);
  Logger.log(ok ? 'Test email sent to ' + me + '. Check your inbox (and Spam).' : 'Email NOT sent — check the Log tab, and that SEND_EMAILS is true.');
}

/** Adds fake submissions so the staff portal has something to show. */
function seedDemoData() {
  const me = Session.getEffectiveUser().getEmail();
  const now = Date.now();
  const demo = [
    ['maya.chen@example.com', 'Maya Chen', 'Honors Chemistry', 'Stoichiometry Lab Report', 2, STATUS.PENDING],
    ['ethan.brooks@example.com', 'Ethan Brooks', 'AP Calculus', 'Unit 4 Practice Set', 5, STATUS.PENDING],
    ['priya.nair@example.com', 'Priya Nair', 'Honors Spanish', 'Vocab Quiz Corrections', 20, STATUS.PENDING],
    ['noah.kim@example.com', 'Noah Kim', 'Honors English', 'Annotated Bibliography', 30, STATUS.CLEARED],
    [me, 'Demo Student', 'Honors English', 'Sweat Reading Response', 50, STATUS.CLEARED],
  ];
  demo.forEach((d, i) => {
    const submitted = new Date(now - d[4] * 36e5);
    const row = {
      'ID': 'TC-DEMO' + (i + 1), 'Submitted At': submitted, 'Student Email': d[0], 'Student Name': d[1],
      'Class': d[2], 'Assignment': d[3], 'Links': 'https://docs.google.com/document/d/demo',
      'Status': d[5], 'Student Note': i === 0 ? 'Submitted on Canvas last night.' : '',
    };
    if (d[5] === STATUS.CLEARED) { row['Reviewed At'] = new Date(submitted.getTime() + 3 * 36e5); row['Reviewed By'] = 'Demo'; }
    appendSub_(row);
  });
  Logger.log('Demo data added. (Emails to @example.com addresses are skipped on purpose.)');
}

// ---------------- Helpers ----------------

function auth_(token) {
  const cache = CacheService.getScriptCache();
  const username = token ? cache.get('sess_' + token) : null;
  if (!username) throw new Error('SESSION_EXPIRED: Please log in again.');
  const acc = readAccounts_().find(a => a.username === username);
  if (!acc || !acc.active) { cache.remove('sess_' + token); throw new Error('SESSION_EXPIRED: This account is turned off.'); }
  cache.put('sess_' + token, username, sessionSeconds_()); // stay logged in while active
  return acc;
}

function requireOwner_(token) {
  const me = auth_(token);
  if (me.role !== ROLE.OWNER) throw new Error('Only the Owner can manage staff accounts.');
  return me;
}

function readAccounts_() {
  const sh = ss_().getSheetByName(SHEETS.ACCOUNTS);
  if (!sh) throw new Error('Missing "' + SHEETS.ACCOUNTS + '" tab. Run setup() first.');
  const values = sh.getDataRange().getValues();
  const head = values.shift() || [];
  const col = h => head.indexOf(h);
  return values.filter(r => r[col('Username')]).map((r, i) => ({
    _row: i + 2,
    username: String(r[col('Username')]).trim().toLowerCase(),
    name: String(r[col('Display Name')] || r[col('Username')]),
    role: String(r[col('Role')] || ROLE.REVIEWER),
    active: String(r[col('Active')]).toLowerCase() !== 'no',
    salt: String(r[col('Salt')] || ''),
    hash: String(r[col('Password Hash')] || ''),
    lastLogin: iso_(r[col('Last Login')]),
  }));
}

function addAccount_(username, displayName, role, password) {
  username = String(username || '').trim().toLowerCase();
  displayName = clean_(displayName, 60);
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) throw new Error('Username: 3–30 characters, letters, numbers, dots, dashes or underscores.');
  if (!displayName) throw new Error('Enter the person’s name (for example: Mr. Lopez).');
  if (readAccounts_().some(a => a.username === username)) throw new Error('That username is taken.');
  checkPassword_(password);
  const salt = Utilities.getUuid();
  const row = { 'Username': username, 'Display Name': displayName, 'Role': role, 'Active': 'Yes', 'Salt': salt,
    'Password Hash': hash_(salt, password), 'Created': new Date(), 'Last Login': '' };
  ss_().getSheetByName(SHEETS.ACCOUNTS).appendRow(ACCOUNT_HEADERS.map(h => row[h]));
}

function setAccountFields_(username, updates) {
  const acc = readAccounts_().find(a => a.username === username);
  if (!acc) throw new Error('Account not found.');
  const sh = ss_().getSheetByName(SHEETS.ACCOUNTS);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(updates).forEach(k => sh.getRange(acc._row, head.indexOf(k) + 1).setValue(updates[k]));
}

function publicAccount_(a) {
  return { username: a.username, name: a.name, role: a.role, active: a.active, lastLogin: a.lastLogin || '' };
}

function checkPassword_(pw) {
  if (String(pw || '').length < 8) throw new Error('Password must be at least 8 characters.');
}

function hash_(salt, password) {
  let h = salt + ':' + String(password || '');
  for (let i = 0; i < 300; i++) {
    h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8)
      .map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
  }
  return h;
}

function sessionSeconds_() { return Math.min(6, Math.max(1, CONFIG.SESSION_HOURS)) * 3600; }

function isScriptOwner_() {
  const active = currentUser_();
  return !!active && active === String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
}

function ss_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActive();
}

function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Missing "' + name + '" tab. Run setup() first.');
  return sh;
}

function readSubs_() {
  const values = sheet_(SHEETS.SUBS).getDataRange().getValues();
  const head = values.shift() || [];
  return values.map((row, i) => {
    const o = { _row: i + 2 };
    head.forEach((h, j) => { o[h] = row[j]; });
    o['Student Email'] = String(o['Student Email'] || '').trim().toLowerCase();
    o['Status'] = String(o['Status'] || STATUS.PENDING);
    return o;
  }).filter(o => o['ID']);
}

/** Appends a submission using the sheet's own header order. Returns the new row number. */
function appendSub_(row) {
  const sh = sheet_(SHEETS.SUBS);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.appendRow(head.map(h => row[h] !== undefined ? row[h] : ''));
  return sh.getLastRow();
}

function update_(rowNum, updates) {
  const sh = sheet_(SHEETS.SUBS);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(updates).forEach(k => {
    const col = head.indexOf(k);
    if (col === -1) throw new Error('Missing column: ' + k);
    sh.getRange(rowNum, col + 1).setValue(updates[k]);
  });
}

function toClient_(s) {
  return {
    id: s['ID'], submittedAt: iso_(s['Submitted At']), email: s['Student Email'], name: String(s['Student Name'] || ''),
    cls: String(s['Class'] || ''), assignment: String(s['Assignment'] || ''),
    links: String(s['Links'] || '').split(/\s+/).filter(Boolean),
    screenshot: String(s['Screenshot'] || ''), screenshotId: fileId_(s['Screenshot']),
    note: String(s['Student Note'] || ''), status: s['Status'],
    reviewedAt: iso_(s['Reviewed At']), reviewedBy: String(s['Reviewed By'] || ''), reviewNote: String(s['Review Note'] || ''),
  };
}

function currentUser_() {
  return String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
}

function checkDomain_(e) {
  if (CONFIG.SCHOOL_DOMAIN && !e.endsWith('@' + CONFIG.SCHOOL_DOMAIN.toLowerCase())) {
    throw new Error('Please use your school email (@' + CONFIG.SCHOOL_DOMAIN + ').');
  }
  return e;
}

function proofFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (err) { /* deleted — recreate */ } }
  const folder = DriveApp.createFolder(CONFIG.PROOF_FOLDER_NAME);
  props.setProperty('FOLDER_ID', folder.getId());
  return folder;
}

/** Returns true if the email was actually sent. Addresses ending in @example.com are demo data and are skipped. */
function notify_(to, subject, body) {
  if (!CONFIG.SEND_EMAILS || !to || /@example\.(com|org)$/i.test(to)) return false;
  try {
    MailApp.sendEmail({ to: to, subject: subject, body: body, name: CONFIG.FROM_NAME });
    log_('system', 'email-sent', to + ' — ' + subject);
    return true;
  } catch (err) {
    log_('system', 'email-failed', to + ': ' + err.message);
    return false;
  }
}

function log_(who, action, detail) {
  try { sheet_(SHEETS.LOG).appendRow([new Date(), who, action, detail || '']); } catch (err) { /* never block on logging */ }
}

function portalUrl_() {
  try { return ScriptApp.getService().getUrl() || ''; } catch (err) { return ''; }
}

function clean_(v, max) { return String(v || '').trim().slice(0, max); }
function iso_(v) { return v instanceof Date ? v.toISOString() : (v ? String(v) : ''); }
function fileId_(url) { const m = String(url || '').match(/[-\w]{25,}/); return m ? m[0] : ''; }
function firstName_(name) { return String(name || 'there').trim().split(/\s+/)[0] || 'there'; }
