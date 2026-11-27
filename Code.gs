/**
 * 파트너스 전산 매뉴얼 — 로그인/권한 백엔드 (Google Apps Script)
 *
 * 1) 새 구글 시트를 만들고  확장 프로그램 > Apps Script  에 이 코드를 붙여넣기
 * 2) 아래 ADMIN_ID 에 김세인님 사번 입력 후 저장
 * 3) 배포 > 새 배포 > 유형: 웹 앱 / 실행: 나 / 액세스: 모든 사용자  → 웹앱 URL 복사
 * 4) index.html 의 API_URL 에 그 URL 붙여넣기
 *
 * 시트 'users' 는 첫 호출 때 자동 생성되고, 관리자 계정(비번 aa1234)이 자동 등록됩니다.
 */

const ADMIN_ID   = '';          // ← 김세인님 사번 (예: '123456789')
const ADMIN_NAME = '김세인';
const ADMIN_PW   = 'aa1234';
const DEFAULT_PW = '1234';
const SALT       = 'meritz-partners-manual-v1';
const TOKEN_TTL  = 21600;       // 6시간 (CacheService 최대값)

const HEAD = ['사번', '이름', '센터', '권한', 'pwHash', '상태', '비번변경여부', '등록일', '최근접속'];
const C = { id: 0, name: 1, center: 2, role: 3, hash: 4, status: 5, changed: 6, created: 7, last: 8 };

function doGet() {
  return json_({ ok: true, msg: '파트너스 전산 매뉴얼 API 동작 중' });
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents || '{}');
    const fn = ACTIONS[req.action];
    if (!fn) return json_({ ok: false, msg: '알 수 없는 요청입니다.' });
    return json_(fn(req));
  } catch (err) {
    return json_({ ok: false, msg: '서버 오류: ' + err.message });
  }
}

const ACTIONS = {
  login(req) {
    const id = clean_(req.id), pw = String(req.pw || '');
    if (!id || !pw) return { ok: false, msg: '사번과 비밀번호를 입력해주세요.' };
    const { sh, rows } = users_();
    const i = rows.findIndex(r => clean_(r[C.id]) === id);
    if (i < 0) return { ok: false, msg: '접근 권한이 없는 사번입니다. 관리자에게 문의해주세요.' };
    const r = rows[i];
    if (r[C.status] === '중지') return { ok: false, msg: '사용이 중지된 계정입니다. 관리자에게 문의해주세요.' };
    if (r[C.hash] !== hash_(pw)) return { ok: false, msg: '비밀번호가 맞지 않습니다.' };
    sh.getRange(i + 2, C.last + 1).setValue(new Date());
    const token = Utilities.getUuid();
    CacheService.getScriptCache().put('t_' + token, id, TOKEN_TTL);
    return { ok: true, token, user: pub_(r) };
  },

  me(req) {
    const u = auth_(req.token);
    return u ? { ok: true, user: pub_(u.row) } : { ok: false, expired: true, msg: '다시 로그인해주세요.' };
  },

  changePw(req) {
    const u = auth_(req.token);
    if (!u) return { ok: false, expired: true, msg: '다시 로그인해주세요.' };
    if (u.row[C.hash] !== hash_(String(req.oldPw || ''))) return { ok: false, msg: '현재 비밀번호가 맞지 않습니다.' };
    const np = String(req.newPw || '');
    if (np.length < 4) return { ok: false, msg: '새 비밀번호는 4자 이상으로 해주세요.' };
    if (np === DEFAULT_PW) return { ok: false, msg: '초기 비밀번호(1234)와 다른 비밀번호로 해주세요.' };
    u.sh.getRange(u.idx + 2, C.hash + 1).setValue(hash_(np));
    u.sh.getRange(u.idx + 2, C.changed + 1).setValue('Y');
    return { ok: true };
  },

  logout(req) {
    if (req.token) CacheService.getScriptCache().remove('t_' + req.token);
    return { ok: true };
  },

  // ───── 관리자 전용 ─────
  adminList(req) {
    if (!admin_(req.token)) return deny_();
    const { rows } = users_();
    return { ok: true, users: rows.map(r => ({
      id: String(r[C.id]), name: r[C.name], center: r[C.center], role: r[C.role],
      status: r[C.status], changed: r[C.changed] === 'Y',
      last: r[C.last] ? Utilities.formatDate(new Date(r[C.last]), 'Asia/Seoul', 'yyyy-MM-dd HH:mm') : ''
    })) };
  },

  // users: [{id,name,center}] / replace: true 면 명단에 없는 지점장은 삭제(관리자는 유지)
  adminUpload(req) {
    if (!admin_(req.token)) return deny_();
    const list = (req.users || []).map(u => ({ id: clean_(u.id), name: String(u.name || '').trim(), center: String(u.center || '').trim() }))
                                  .filter(u => u.id);
    if (!list.length) return { ok: false, msg: '등록할 명단이 없습니다.' };
    const lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      const { sh, rows } = users_();
      const map = {}; rows.forEach((r, i) => map[clean_(r[C.id])] = i);
      let added = 0, updated = 0, removed = 0;
      const keep = {};
      list.forEach(u => {
        keep[u.id] = true;
        if (u.id in map) {
          const r = rows[map[u.id]];
          if (u.name) r[C.name] = u.name;
          if (u.center) r[C.center] = u.center;
          updated++;
        } else {
          rows.push([u.id, u.name, u.center, '지점장', hash_(DEFAULT_PW), '사용', 'N', new Date(), '']);
          map[u.id] = rows.length - 1; added++;
        }
      });
      let out = rows;
      if (req.replace) {
        out = rows.filter(r => r[C.role] === '관리자' || keep[clean_(r[C.id])]);
        removed = rows.length - out.length;
      }
      write_(sh, out);
      return { ok: true, added, updated, removed };
    } finally { lock.releaseLock(); }
  },

  adminReset(req)  { return edit_(req, r => { r[C.hash] = hash_(DEFAULT_PW); r[C.changed] = 'N'; }); },
  adminToggle(req) { return edit_(req, r => { r[C.status] = r[C.status] === '중지' ? '사용' : '중지'; }); },
  adminDelete(req) {
    const a = admin_(req.token); if (!a) return deny_();
    const id = clean_(req.id);
    if (id === clean_(a.row[C.id])) return { ok: false, msg: '본인 계정은 삭제할 수 없습니다.' };
    const { sh, rows } = users_();
    const out = rows.filter(r => clean_(r[C.id]) !== id);
    write_(sh, out);
    return { ok: true };
  }
};

// ───── 내부 함수 ─────
function users_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('users');
  if (!sh) {
    sh = ss.insertSheet('users');
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold').setBackground('#FFE3D3');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
  }
  const n = sh.getLastRow() - 1;
  let rows = n > 0 ? sh.getRange(2, 1, n, HEAD.length).getValues() : [];
  if (!rows.some(r => r[C.role] === '관리자')) {
    if (!ADMIN_ID) throw new Error('Code.gs 의 ADMIN_ID 에 관리자 사번을 먼저 입력해주세요.');
    rows.unshift([ADMIN_ID, ADMIN_NAME, '관리자', '관리자', hash_(ADMIN_PW), '사용', 'Y', new Date(), '']);
    write_(sh, rows);
  }
  return { sh, rows };
}

function write_(sh, rows) {
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, HEAD.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, HEAD.length).setValues(rows);
}

function edit_(req, fn) {
  if (!admin_(req.token)) return deny_();
  const { sh, rows } = users_();
  const i = rows.findIndex(r => clean_(r[C.id]) === clean_(req.id));
  if (i < 0) return { ok: false, msg: '해당 사번이 없습니다.' };
  if (rows[i][C.role] === '관리자' && req.action === 'adminToggle') return { ok: false, msg: '관리자 계정은 중지할 수 없습니다.' };
  fn(rows[i]);
  sh.getRange(i + 2, 1, 1, HEAD.length).setValues([rows[i]]);
  return { ok: true };
}

function auth_(token) {
  if (!token) return null;
  const id = CacheService.getScriptCache().get('t_' + token);
  if (!id) return null;
  const { sh, rows } = users_();
  const idx = rows.findIndex(r => clean_(r[C.id]) === id);
  if (idx < 0 || rows[idx][C.status] === '중지') return null;
  return { sh, rows, idx, row: rows[idx] };
}
function admin_(token) { const u = auth_(token); return u && u.row[C.role] === '관리자' ? u : null; }
function deny_() { return { ok: false, msg: '관리자만 사용할 수 있습니다.' }; }
function pub_(r) { return { id: String(r[C.id]), name: r[C.name], center: r[C.center], role: r[C.role], mustChange: r[C.changed] !== 'Y' }; }
function clean_(v) { return String(v == null ? '' : v).replace(/\s/g, '').replace(/\.0$/, ''); }
function hash_(pw) {
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, SALT + '|' + pw, Utilities.Charset.UTF_8);
  return b.map(x => ('0' + (x & 255).toString(16)).slice(-2)).join('');
}
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
