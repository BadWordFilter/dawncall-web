// ── 제보 게시판 연결 설정 — 이 파일만 고치면 게시판이 열립니다 ─────────────────
// 따옴표 안에 값을 붙여넣고 저장(커밋)하세요. GitHub 웹에서 연필 아이콘으로 편집해도 됩니다.
//
//   url     : Supabase → Project Settings → Data API → Project URL   (예: https://abcdefghijklmnop.supabase.co)
//   anonKey : Supabase → Project Settings → API Keys → Publishable key (sb_publishable_…)  ← 공개용 키
//
// 절대 넣지 말 것: Secret keys(sb_secret_…), Legacy 탭의 service_role, DB 비밀번호.
// 이 키들은 접근 정책(RLS)을 우회해 검토 전 사진·모든 데이터가 노출됩니다.
window.DAWNCALL_COMMUNITY = {
  url: 'https://tbwjtxpdwcrjkbvyeqbx.supabase.co',
  anonKey: 'sb_publishable_k_y6MKwxZtt2mL_bCvJjMQ_MDvMZAFs',
};
