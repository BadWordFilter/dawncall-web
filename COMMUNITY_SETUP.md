# 제보 게시판(community.html) 연결·운영 가이드

정적 GitHub Pages에는 서버가 없어서 **Supabase**(무료: Postgres + 파일 저장소 + 행 단위 접근 정책)를 백엔드로 씁니다.
브라우저가 Supabase에 직접 쓰고 읽으며, 무엇을 읽고 쓸 수 있는지는 DB의 RLS 정책이 강제합니다.
키를 넣기 전에는 `community.html`이 "게시판 준비 중"으로 표시됩니다. 로컬에서 모양만 보려면 `community.html?mock=1` (localhost에서만 동작).

## 1. Supabase 프로젝트 만들기 (5분, 본인 계정 필요)
1. https://supabase.com → Start your project → GitHub 또는 이메일로 가입
2. **New project** — Name `dawncall`, Region **Northeast Asia (Seoul)**, Database Password는 비밀번호 관리자에 보관
3. 생성이 끝나면 왼쪽 **SQL Editor** → New query → 이 리포의 `supabase/schema.sql` 내용을 통째로 붙여넣고 **Run**
   - `posts` 테이블, 권한, 스로틀 함수, RLS 정책, `submissions` 공개 버킷이 한 번에 만들어집니다
   - 붙여넣은 스크립트는 전체가 한 번에 실행됩니다 — 오류가 나면 고친 뒤 **파일 전체를 다시 Run** (모든 문장이 재실행 안전)
   - `must be owner of table objects` 오류가 나면: **Storage → Policies → submissions → New policy → For full customization** → 이름 `anon upload inbox`, Operation **INSERT**, Target roles **anon**, WITH CHECK 칸에 `schema.sql`의 storage 정책 `with check ( … )` 안쪽 식을 붙여넣고 저장. 그 다음 `schema.sql`에서 Storage 정책 블록만 지우고 나머지를 다시 Run
4. (선택) **Authentication → Sign In / Providers** 에서 "Allow new users to sign up" 끄기 — 이 사이트는 로그인을 쓰지 않습니다

## 2. 사이트에 키 넣기
1. **Project Settings → Data API** 에서 `Project URL` 복사
2. **Project Settings → API Keys** 에서 **Publishable key** (`sb_publishable_…`) 복사 — 공개용 키라 사이트에 넣어도 됩니다(권한은 RLS가 막음). 구형 `anon` JWT(Legacy 탭)도 동작하지만 2026년 말 폐기 예정이라 publishable 권장
3. `js/config.js` 의 `url` / `anonKey` 에 붙여넣기 → 커밋·푸시 (GitHub 웹에서 연필 아이콘으로 편집 → Commit changes 해도 됩니다)

**절대 사이트·깃에 넣지 말 것**: `Secret keys`(`sb_secret_…`), Legacy 탭의 `service_role`, DB 비밀번호, JWT secret.
이 키들은 RLS를 우회하므로 유출 시 검토 전 사진·모든 행이 노출되고 삭제·변조가 가능합니다.

## 3. 운영 (검토 · 반영 상태 · 답글)
- 새 제보는 `status = pending` 으로 들어오며 **공개되지 않습니다**
- 빠른 검토: **SQL Editor → New snippet** 으로 아래 두 개를 저장해 두면 30초면 처리됩니다 (`<project-ref>`는 Project URL의 `https://` 다음 부분)
  ```sql
  -- 검토 대기 (photo 열의 URL을 클릭하면 새 탭에서 열림)
  select id, created_at, kind, place, body, nickname,
         'https://<project-ref>.supabase.co/storage/v1/object/public/submissions/' || image_path as photo
  from public.posts where status = 'pending' order by created_at;
  -- 승인 / 거절 (id 붙여넣기, 여러 개는 쉼표)
  update public.posts set status = 'approved' where id in ('…');
  update public.posts set status = 'rejected' where id in ('…');
  ```
- 반영 상태·답글: **Table Editor → posts** → Filter `status = approved` → 셀 더블클릭
  - `dev_status` → `review`(검토 중) · `planned`(반영 예정) · `done`(반영됨) · `hold`(보류)
  - `dev_reply` → 제보자에게 보이는 한 줄 답글 (선택)
- 사진은 **Storage → submissions → inbox/** 에 `<uuid>.jpg`(1920px) + `<uuid>_t.jpg`(640px 썸네일)로 저장됩니다.
  거절한 제보는 `image_path`의 uuid 앞 8자리를 Storage 검색창에 넣고 **두 파일을 모두 체크 → Delete**.
  `delete from storage.objects …` SQL로 지우면 파일은 남고 기록만 사라지니(고아) **SQL로 지우지 마세요**.
  지운 뒤에도 브라우저·CDN 캐시에 최대 1시간 남을 수 있습니다.
- 검토용 VIEW를 만들 거면 반드시 `create view … with (security_invoker = true)` + `revoke all … from anon, authenticated` — 그냥 만들면 API로 pending 행이 전부 공개됩니다

## 4. 새 제보 알림 (선택, 10분)
Supabase의 기본 Database Webhooks는 본문을 바꿀 수 없어 Discord가 400을 돌려줍니다. 대신 `pg_net` 트리거를 씁니다:
`supabase/notify_discord.sql.example` 의 순서대로 (Discord 웹후크 URL 발급 → Database → Extensions → `pg_net` Enable → 템플릿의 값 바꿔 SQL Editor에서 실행). 웹후크 URL이 들어간 SQL은 깃에 올리지 마세요.

## 5. 한도 · 일시정지 · 긴급 차단
- 무료 플랜: DB 500MB, 저장소 1GB, 전송 5GB/월 + CDN 캐시 전송 5GB 별도, API 요청 무제한, 조직당 **활성 프로젝트 2개**. 사진 1장 ≈ 250KB + 썸네일 60KB → 약 3,000장. 한도를 넘으면 차단될 뿐 과금은 없고, 필요하면 Pro $25/월
- 사용량: 대시보드 조직 페이지 → **Usage**
- **일시정지**: 무료 프로젝트는 1주일간 DB 요청이 거의 없으면 일시정지됩니다 (대시보드 방문은 활동으로 안 침). 1주 전에 경고 메일이 오고, 복구는 대시보드 → 조직 → 해당 프로젝트 → **Resume project** (1년 안에 가능, 몇 분 소요).
  방문자가 적은 초기엔 리포의 `.github/workflows/keepalive.yml`이 하루 1회 읽기 요청을 보냅니다 — 리포 **Settings → Secrets and variables → Actions** 에 `SUPABASE_URL`, `SUPABASE_KEY`(publishable key)를 넣으면 켜집니다. 공개 리포는 60일간 커밋이 없으면 예약 워크플로가 꺼지니 가끔 커밋하세요.
- **스팸·덤핑 방어**: 업로드는 2MB/장, 10분당 40파일, 제보는 시간당 30건으로 DB에서 제한됩니다. 그래도 이상하면 SQL Editor에서 **긴급 차단**:
  ```sql
  drop policy if exists "anon upload inbox" on storage.objects;   -- 업로드 중단
  drop policy if exists "anon insert pending" on public.posts;    -- 제보 중단 (피드는 계속 보임)
  ```
  복구는 `schema.sql`의 두 `create policy` 블록만 다시 실행. 고아 파일(제보 행 없는 업로드) 찾는 쿼리는 `schema.sql` 맨 아래 운영 메모에 있습니다.
- 더 강한 방어가 필요해지면(2단계): Cloudflare Turnstile(무료 캡차) + Supabase Edge Function에서 검증·IP별 제한 후 대신 업로드 — 그때는 익명 쓰기 정책을 아예 내릴 수 있습니다

## 6. 백업 (월 1회)
무료 플랜은 자동 백업이 없고, DB 백업에는 Storage 파일이 포함되지 않습니다.
1. **SQL Editor** 에서 `select * from public.posts order by created_at;` → 결과 위 **Download CSV** → 리포 밖 폴더에 날짜 붙여 보관 (크레딧 제보자 명단도 여기서 뽑습니다)
2. 승인한 사진은 승인할 때 Storage 탐색기에서 **Download** 눌러 로컬 `reference/<yyyy-mm>/` 에 저장

## 7. 개인정보
- 올리기 전에 브라우저가 사진을 긴 변 1920px로 줄여 **JPEG로 다시 인코딩**하므로 EXIF(촬영 위치·기기 정보)는 제거되고 원본은 전송되지 않습니다
- 수집 항목: 장소, 내용, 닉네임(선택), 사진. 이메일·IP는 저장하지 않습니다 (Supabase 기본 로그 제외). 서버 위치: 서울
- 삭제 요청은 메일로 받아 `status = rejected` + Storage 파일 삭제로 처리합니다
