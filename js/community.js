/* 논현동 제보 게시판 — Supabase(DB + Storage) 위의 정적 프런트.
   흐름: 사진 → 브라우저에서 리사이즈·재인코딩(EXIF 제거) → 원본 업로드 → posts 행 삽입(pending)
        → 썸네일 업로드(실패해도 무방) → 스튜디오가 대시보드에서 승인·반영 상태 기록 → 공개 피드.
   보안: RLS가 '승인된 행만 읽기 / 익명은 pending만 쓰기 / 시간창 스로틀'을 강제 (supabase/schema.sql).
   설정: js/config.js (window.DAWNCALL_COMMUNITY) — 이 파일은 손대지 않아도 된다. */

const COMMUNITY_CONFIG = Object.assign(
  { url: '', anonKey: '', bucket: 'submissions', pageSize: 18 },
  window.DAWNCALL_COMMUNITY || {});

(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const form = $('#postForm'), closed = $('#closed'), failed = $('#failed'), msg = $('#formMsg');
  const cards = $('#cards'), feedMsg = $('#feedMsg'), feedLive = $('#feedLive'), more = $('#more');
  const drop = $('#drop'), fileInput = $('#photo'), preview = $('#preview'), prompt = $('#dropPrompt');
  const photoReq = $('#photoReq'), bodyEl = $('#body'), bodyCount = $('#bodyCount'), submitBtn = $('#submitBtn');
  const DEV = { review: '검토 중', planned: '반영 예정', done: '반영됨', hold: '보류' };
  const KIND = { photo: '사진 제보', request: '수정 요청' };
  const fmtDate = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const MAX_FILE = 20 * 1024 * 1024, MAX_PIXELS = 50e6, PAGE = COMMUNITY_CONFIG.pageSize;
  const openedAt = performance.now();

  /* ── 클라이언트 ────────────────────────────────────────────────────────── */
  const params = new URLSearchParams(location.search);
  const configured = !!(COMMUNITY_CONFIG.url && COMMUNITY_CONFIG.anonKey);
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  let client = null, mock = null;
  if (params.get('mock') === '1' && isLocal) mock = makeMock();            // 로컬 확인용 가짜 백엔드
  else if (configured && window.supabase) {
    client = window.supabase.createClient(COMMUNITY_CONFIG.url, COMMUNITY_CONFIG.anonKey,
      { auth: { persistSession: false, autoRefreshToken: false } });
  }
  const ready = !!(client || mock);
  form.hidden = !ready;
  closed.hidden = ready || configured;          // 키가 없을 때: 준비 중
  failed.hidden = ready || !configured;         // 키는 있는데 라이브러리를 못 불러왔을 때

  /* ── 피드 ──────────────────────────────────────────────────────────────── */
  let filter = 'all', offset = 0, seq = 0;
  async function fetchPosts(from, to, kind) {
    if (mock) return mock.list(from, to, kind);
    let q = client.from('posts')
      .select('id,created_at,kind,place,body,nickname,image_path,dev_status,dev_reply')
      .eq('status', 'approved').order('created_at', { ascending: false }).range(from, to);
    if (kind !== 'all') q = q.eq('kind', kind);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  }
  function publicUrl(path) {
    if (mock) return mock.url(path);
    return client.storage.from(COMMUNITY_CONFIG.bucket).getPublicUrl(path).data.publicUrl;
  }
  const thumbPath = p => p.replace(/\.jpg$/i, '_t.jpg');

  function card(p) {
    const li = document.createElement('li'); li.className = 'card';
    if (p.image_path) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'card-img';
      b.setAttribute('aria-label', `${p.place} 사진 크게 보기`);
      const img = document.createElement('img'); img.loading = 'lazy'; img.decoding = 'async';
      img.src = publicUrl(thumbPath(p.image_path)); img.alt = '';
      img.addEventListener('error', () => { img.src = publicUrl(p.image_path); }, { once: true });
      b.append(img); b.addEventListener('click', () => openLightbox(publicUrl(p.image_path), p.place));
      li.append(b);
    }
    const body = document.createElement('div'); body.className = 'card-body';
    const meta = document.createElement('div'); meta.className = 'card-meta';
    const kind = document.createElement('span'); kind.className = 'kind-tag'; kind.textContent = KIND[p.kind] || p.kind;
    const place = document.createElement('span'); place.className = 'place'; place.textContent = p.place;
    const time = document.createElement('time'); time.dateTime = p.created_at; time.textContent = fmtDate.format(new Date(p.created_at));
    meta.append(kind, place, time);
    const text = document.createElement('p'); text.className = 'text'; text.textContent = p.body;
    const foot = document.createElement('div'); foot.className = 'card-foot';
    const nick = document.createElement('span'); nick.className = 'nick'; nick.textContent = p.nickname || '익명';
    const dev = document.createElement('span'); dev.className = `dev dev-${DEV[p.dev_status] ? p.dev_status : 'review'}`;
    dev.textContent = DEV[p.dev_status] || DEV.review;
    foot.append(nick, dev);
    body.append(meta, text, foot);
    if (p.dev_reply) {
      const r = document.createElement('p'); r.className = 'reply';
      const b = document.createElement('b'); b.textContent = 'STUDIO'; b.lang = 'en';
      r.append(b, document.createTextNode(p.dev_reply)); body.append(r);
    }
    li.append(body);
    return li;
  }

  async function load(reset) {
    if (!ready) return;
    const my = ++seq;                                   // 늦게 도착한 응답은 버린다 (탭 경합)
    cards.setAttribute('aria-busy', 'true'); more.disabled = true;
    if (reset) { offset = 0; cards.replaceChildren(); more.hidden = true; }
    feedMsg.textContent = reset ? '불러오는 중…' : '';
    try {
      const rows = await fetchPosts(offset, offset + PAGE - 1, filter);
      if (my !== seq) return;
      const firstIdx = cards.children.length;
      rows.forEach(p => cards.append(card(p)));
      offset += rows.length;
      more.hidden = rows.length < PAGE;
      const n = cards.children.length;
      feedMsg.textContent = n ? (more.hidden ? `제보 ${n}건` : `불러온 제보 ${n}건`) :
        (filter === 'all' ? '아직 게시된 제보가 없습니다. 첫 번째 사진을 올려주세요.' : '이 종류의 제보가 아직 없습니다.');
      feedLive.textContent = rows.length ? `제보 ${rows.length}개를 불러왔습니다` : '더 불러올 제보가 없습니다';
      if (!reset && cards.children[firstIdx]) { const c = cards.children[firstIdx]; c.tabIndex = -1; c.focus(); }
    } catch (e) {
      if (my !== seq) return;
      console.error(e);
      feedMsg.textContent = '제보를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.';
    } finally {
      if (my === seq) { cards.setAttribute('aria-busy', 'false'); more.disabled = false; }
    }
  }
  document.querySelectorAll('.tabs [data-filter]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs [data-filter]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    filter = b.dataset.filter; load(true);
  }));
  more.addEventListener('click', () => load(false));
  if (ready) load(true);
  else feedMsg.textContent = configured ? '제보 목록을 불러오지 못했습니다. 새로고침해 주세요.' : '게시판이 열리면 여기에 제보가 표시됩니다.';

  /* ── 라이트박스 ────────────────────────────────────────────────────────── */
  const lb = $('#lightbox'), lbImg = $('#lbImg'), lbCap = $('#lbCap');
  function openLightbox(src, caption) {
    if (typeof lb.showModal !== 'function') { window.open(src, '_blank', 'noopener'); return; }
    lbImg.src = src; lbImg.alt = caption; lbCap.textContent = caption;
    lb.showModal();
  }
  lb.addEventListener('click', e => { if (e.target === lb) lb.close(); });
  lb.addEventListener('close', () => { lbImg.removeAttribute('src'); });

  /* ── 폼: 메시지·오류 표시 ──────────────────────────────────────────────── */
  function note(text, cls) { msg.textContent = text; msg.className = 'form-msg' + (cls ? ' ' + cls : ''); }
  function fail(text, field) {
    msg.setAttribute('aria-live', 'assertive');
    note(text, 'err');
    if (field.dataset.desc === undefined) field.dataset.desc = field.getAttribute('aria-describedby') || '';
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', (field.dataset.desc + ' formMsg').trim());
    field.focus();
  }
  form.addEventListener('input', e => {
    const f = e.target; if (!f.hasAttribute('aria-invalid')) return;
    f.removeAttribute('aria-invalid'); f.setAttribute('aria-describedby', f.dataset.desc || '');
    msg.setAttribute('aria-live', 'polite');
  });

  /* ── 폼: 사진 선택 · 미리보기 · 드래그 앤 드롭 ───────────────────────────── */
  let file = null, previewUrl = null;
  const DND_PROMPT = () => { prompt.replaceChildren(); const a = document.createElement('span'); a.className = 'dnd'; a.textContent = '여기에 사진을 끌어다 놓거나 ';
    const l = document.createElement('span'); l.className = 'link'; l.textContent = '파일을 선택'; prompt.append(a, l, document.createTextNode('하세요')); };
  function setFile(f) {
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
    file = null; drop.classList.remove('has-file'); preview.removeAttribute('src');
    if (!f) { DND_PROMPT(); return; }
    const okType = /^image\/(jpeg|png|webp)$/.test(f.type) || (!f.type && /\.(jpe?g|png|webp)$/i.test(f.name));
    if (!okType) { fail('JPG · PNG · WebP만 올릴 수 있습니다. 아이폰 HEIC 사진은 "사진 보관함"에서 고르면 자동으로 JPG로 바뀝니다.', fileInput); fileInput.value = ''; return; }
    if (f.size > MAX_FILE) { fail('사진이 20MB를 넘습니다. 더 작은 파일로 올려주세요.', fileInput); fileInput.value = ''; return; }
    file = f; previewUrl = URL.createObjectURL(f); preview.src = previewUrl;
    drop.classList.add('has-file'); prompt.textContent = `${f.name} — 다른 사진으로 바꾸려면 다시 선택하세요`;
    note(`${f.name} 선택됨`);
  }
  fileInput.addEventListener('change', () => setFile(fileInput.files[0] || null));
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('is-over'); }));
  drop.addEventListener('drop', e => { const f = e.dataTransfer.files && e.dataTransfer.files[0]; if (f) setFile(f); });
  bodyEl.addEventListener('input', () => { bodyCount.textContent = `${bodyEl.value.length} / 1000`; });
  function syncKind() {
    photoReq.textContent = form.kind.value === 'photo' ? 'JPG · PNG · WebP, 20MB까지' : '선택 — 요청만 남겨도 됩니다';
  }
  form.querySelectorAll('[name="kind"]').forEach(r => r.addEventListener('change', syncKind));
  form.addEventListener('reset', () => setTimeout(() => { syncKind(); bodyCount.textContent = '0 / 1000'; }));  // reset 이벤트는 값 초기화 전에 발생

  /* ── 이미지 처리: 리사이즈 + 재인코딩(EXIF·GPS 제거) ────────────────────── */
  function decodeViaImg(f) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(f), img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); res(img); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('decode')); };
      img.src = url;
    });
  }
  async function decode(f) {
    if ('createImageBitmap' in window) {
      try { return await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch (e) { /* 구형 브라우저 → img 경로 */ }
    }
    return decodeViaImg(f);
  }
  function draw(src, maxEdge) {
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    const s = Math.min(1, maxEdge / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.round(sw * s); c.height = Math.round(sh * s);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);   // 투명 영역 → 검정 대신 흰색
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }
  const toJpeg = (c, q) => new Promise(res => c.toBlob(res, 'image/jpeg', q));
  async function processImage(f) {
    const src = await decode(f);
    const sw = src.width || src.naturalWidth, sh = src.height || src.naturalHeight;
    if (sw * sh > MAX_PIXELS) { if (src.close) src.close(); throw new Error('too many pixels'); }
    const fullC = draw(src, 1920); if (src.close) src.close();       // 원본 비트맵 즉시 해제
    const thumbC = draw(fullC, 640);                                  // 1920 캔버스에서 2단계 축소
    const [full, thumb] = await Promise.all([toJpeg(fullC, .82), toJpeg(thumbC, .78)]);
    if (!full || !thumb) throw new Error('encode');
    return { full, thumb };
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;        // RFC 4122 v4
    const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  /* ── 제출 ─────────────────────────────────────────────────────────────── */
  let uploaded = null;   // { file, path, thumb } — 행 삽입 실패 후 재시도 시 원본 재업로드 방지
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (form.classList.contains('is-busy')) return;
    const kind = form.kind.value, place = form.place.value.trim(), body = form.body.value.trim();
    const nickname = form.nickname.value.trim();
    if (form.hp_note.value || performance.now() - openedAt < 2500) {        // 허니팟 · 초고속 제출
      form.hp_note.value = '';
      note('자동 입력된 값이 감지됐습니다. "제보 올리기"를 한 번 더 눌러주세요.', 'err'); return;
    }
    if (place.length < 2) return fail('장소를 적어주세요 (2자 이상).', form.place);
    if (body.length < 2) return fail('내용을 적어주세요 (2자 이상).', form.body);
    if (kind === 'photo' && !file) return fail('사진 제보에는 사진이 필요합니다. 사진 없이 남기려면 "수정 요청"을 선택하세요.', fileInput);
    if (!form.consent.checked) return fail('확인 사항에 동의해 주세요.', form.consent);

    form.classList.add('is-busy'); submitBtn.disabled = true;
    try {
      let image_path = null;
      if (file) {
        if (uploaded && uploaded.file === file) image_path = uploaded.path;
        else {
          note('사진을 줄이는 중…');
          const { full, thumb } = await processImage(file);
          image_path = `inbox/${uuid()}.jpg`;
          note('사진을 올리는 중…');
          await upload(image_path, full);                   // 원본 먼저 — 여기서 실패하면 아무것도 남지 않음
          uploaded = { file, path: image_path, thumb };
        }
      }
      note('접수하는 중…');
      await insertPost({ kind, place, body, nickname: nickname || null, image_path, consent: true });
      if (uploaded) { try { await upload(thumbPath(uploaded.path), uploaded.thumb); } catch (e2) { console.warn('thumb skipped', e2); } }
      uploaded = null;
      note('접수됐습니다 — 검토 후 게시되며, 반영 상태는 이 게시판에서 알려드립니다.', 'ok');
      form.reset(); setFile(null);
    } catch (err) {
      console.error(err);
      note(`올리지 못했습니다 (${friendly(err)}). 잠시 후 다시 시도하거나 메일로 보내주세요.`, 'err');
    } finally { form.classList.remove('is-busy'); submitBtn.disabled = false; }
  });
  async function upload(path, blob) {
    if (mock) return mock.upload(path, blob);
    const { error } = await client.storage.from(COMMUNITY_CONFIG.bucket)
      .upload(path, blob, { contentType: 'image/jpeg', upsert: false, cacheControl: '3600' });
    if (error) throw error;
  }
  async function insertPost(row) {
    if (mock) return mock.insert(row);
    const { error } = await client.from('posts').insert(row);   // .select() 금지 — pending 행은 읽기 정책에 막힘
    if (error) throw error;
  }
  function friendly(err) {
    const m = [err && err.message, err && err.error, err && err.statusCode, err && err.code].filter(Boolean).join(' ');
    if (/too many pixels/.test(m)) return '사진 해상도가 너무 큽니다 — 5천만 화소 이하';
    if (/payload|too large|exceeded|413/i.test(m)) return '파일이 너무 큽니다';
    if (/network|fetch/i.test(m)) return '네트워크 오류';
    if (/row-level|policy|403|401|42501/i.test(m)) return '지금은 제보를 받을 수 없습니다 — 잠시 후 다시 시도해주세요';
    return '오류';
  }

  /* ── 로컬 확인용 가짜 백엔드 (localhost + ?mock=1 에서만) ─────────────────── */
  function makeMock() {
    const now = Date.now(), day = 864e5;
    const rows = [
      { id: '1', created_at: new Date(now - day).toISOString(), kind: 'photo', place: '인천논현역 3번 출구 앞', body: '역 앞 횡단보도 신호등이 게임보다 훨씬 밝아요. 새벽엔 점멸로 바뀝니다.', nickname: '논현주민', image_path: 'img/street.jpg', dev_status: 'planned', dev_reply: '새벽 점멸 신호를 반영할 예정입니다. 감사합니다!' },
      { id: '2', created_at: new Date(now - 3 * day).toISOString(), kind: 'request', place: '소래포구 어시장 입구', body: '어시장 천막 조명이 주황색 백열등 느낌인데 게임에선 흰색이에요.', nickname: null, image_path: null, dev_status: 'review', dev_reply: null },
      { id: '3', created_at: new Date(now - 6 * day).toISOString(), kind: 'photo', place: '앵고개로 7단지 후문', body: '후문 앞 코너 상가 2층까지 불이 켜져 있어요.', nickname: 'RAMIC 팬', image_path: 'img/corner.jpg', dev_status: 'done', dev_reply: '코너 상가 창문 점등을 추가했습니다.' },
    ];
    return {
      list: async (from, to, kind) => rows.filter(r => kind === 'all' || r.kind === kind).slice(from, to + 1),
      url: p => p.replace(/_t\.jpg$/, '.jpg'), upload: async () => {},
      insert: async row => { rows.unshift({ ...row, id: String(rows.length + 1), created_at: new Date().toISOString(), dev_status: 'review', dev_reply: null, image_path: row.image_path ? 'img/hero.jpg' : null }); },
    };
  }
})();
