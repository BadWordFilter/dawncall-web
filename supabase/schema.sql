-- 새벽콜 논현동 제보 게시판 — Supabase 스키마 (SQL Editor에 통째로 붙여넣고 Run)
-- 모델: 익명 방문자는 'pending' 행만 쓸 수 있고 'approved' 행만 읽을 수 있다.
--       승인·반영 상태·답글은 스튜디오가 대시보드에서 직접 편집한다.
-- 모든 문장은 다시 실행해도 안전(idempotent). 오류가 나면 고친 뒤 파일 전체를 다시 Run.

create extension if not exists pgcrypto with schema extensions;

-- ── 테이블 ───────────────────────────────────────────────────────────────────
create table if not exists public.posts (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  kind        text not null check (kind in ('photo', 'request')),
  place       text not null check (char_length(place) between 2 and 80),
  body        text not null check (char_length(body) between 2 and 1000),
  nickname    text check (nickname is null or char_length(nickname) between 1 and 24),
  image_path  text check (image_path is null or image_path ~ '^inbox/[0-9a-f-]{36}\.jpg$'),
  consent     boolean not null check (consent = true),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  dev_status  text not null default 'review'  check (dev_status in ('review', 'planned', 'done', 'hold')),
  dev_reply   text check (dev_reply is null or char_length(dev_reply) <= 600),
  constraint photo_needs_image check (kind = 'request' or image_path is not null)
);
comment on table public.posts is '제보 게시판 — status=approved만 공개, dev_status/dev_reply는 스튜디오 기록';

create index if not exists posts_public_idx on public.posts (status, created_at desc);
create index if not exists posts_kind_idx on public.posts (status, kind, created_at desc);

-- ── 권한: 익명은 사용자 입력 컬럼만 INSERT 가능 (id·created_at·status·dev_* 는 기본값으로만) ──
-- Supabase는 새 테이블에 anon/authenticated 전체 권한을 기본 부여하므로 명시적으로 줄인다.
-- 테이블을 지우고 다시 만들면 기본 권한이 되살아나니 이 블록은 반드시 유지.
revoke insert, update, delete on public.posts from anon, authenticated;
grant select on public.posts to anon, authenticated;
grant insert (kind, place, body, nickname, image_path, consent) on public.posts to anon;

-- ── 스로틀: 전역 시간창 (IP를 모르는 정적 사이트에서 쓸 수 있는 유일한 레버) ───────
create or replace function public.post_insert_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) < 30 from public.posts where created_at > now() - interval '1 hour';
$$;
create or replace function public.inbox_upload_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) < 40 from storage.objects
  where bucket_id = 'submissions' and created_at > now() - interval '10 minutes';
$$;
revoke all on function public.post_insert_allowed(), public.inbox_upload_allowed() from public;
grant execute on function public.post_insert_allowed(), public.inbox_upload_allowed() to anon;

-- ── RLS ──────────────────────────────────────────────────────────────────────
alter table public.posts enable row level security;

-- 읽기: 승인된 행만 (익명·로그인 모두)
drop policy if exists "public read approved" on public.posts;
create policy "public read approved" on public.posts
  for select to anon, authenticated
  using (status = 'approved');

-- 쓰기: 익명은 pending·review·답글 없음 상태로만, 시간당 30건 이내
drop policy if exists "anon insert pending" on public.posts;
create policy "anon insert pending" on public.posts
  for insert to anon
  with check (status = 'pending' and dev_status = 'review' and dev_reply is null and consent = true
              and (select public.post_insert_allowed()));

-- 수정·삭제 정책 없음 → 익명은 불가. 스튜디오는 대시보드(service role)로 편집.

-- ── Storage: 공개 버킷 'submissions' ─────────────────────────────────────────
-- 경로는 inbox/<uuid>.jpg (+ _t.jpg 썸네일). 객체 목록(select) 정책은 일부러 두지 않는다:
-- 공개 URL로는 열람되지만 목록을 긁을 수 없어 승인 전 사진은 사실상 비공개(추측 불가 UUID).
-- 파일 상한 2MB = 클라이언트 출력(1920px, q.82 ≈ 1MB 이하)에 맞춘 값 — 직접 API로 8MB 덤핑 차단.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('submissions', 'submissions', true, 2097152, array['image/jpeg'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- storage.objects 는 RLS가 이미 켜져 있다. `alter table storage.objects …` 는 권한 오류가 나므로 추가하지 말 것.
-- (아래 create policy가 'must be owner of table objects' 오류를 내면 COMMUNITY_SETUP.md §1-3 의 대시보드 방법으로 만든다.)
drop policy if exists "anon upload inbox" on storage.objects;
create policy "anon upload inbox" on storage.objects
  for insert to anon
  with check (
    bucket_id = 'submissions'
    and name ~ '^inbox/[0-9a-f-]{36}(_t)?\.jpg$'
    and (select public.inbox_upload_allowed())
  );
-- (update/delete/select 정책 없음 → 덮어쓰기·삭제·목록 조회 불가)

-- ── 운영 메모 (SQL Editor에 스니펫으로 저장해 두면 편함) ─────────────────────────
-- [검토 대기]  photo 열의 URL을 클릭하면 새 탭에서 열림 (<project-ref> 는 본인 값)
--   select id, created_at, kind, place, body, nickname,
--          'https://<project-ref>.supabase.co/storage/v1/object/public/submissions/' || image_path as photo
--   from public.posts where status = 'pending' order by created_at;
-- [승인 / 거절]  id 붙여넣기, 여러 개는 쉼표
--   update public.posts set status = 'approved' where id in ('…');
--   update public.posts set status = 'rejected' where id in ('…');
-- [반영 상태·답글]  Table Editor → posts → Filter status = approved → 셀 더블클릭 (또는)
--   update public.posts set dev_status = 'done', dev_reply = '코너 상가 점등 추가했습니다.' where id = '…';
-- [긴급 차단]  업로드·제보 즉시 중단 (피드는 계속 보임). 복구는 위의 두 policy 블록만 다시 실행
--   drop policy if exists "anon upload inbox" on storage.objects;
--   drop policy if exists "anon insert pending" on public.posts;
-- [고아 파일]  posts에 연결되지 않은 업로드 (이름을 Storage 탐색기에서 찾아 삭제 — SQL delete 금지)
--   select o.name, o.created_at, (o.metadata->>'size')::bigint as bytes
--   from storage.objects o
--   where o.bucket_id = 'submissions' and o.created_at < now() - interval '1 day'
--     and not exists (select 1 from public.posts p
--                     where p.image_path = o.name or replace(p.image_path, '.jpg', '_t.jpg') = o.name)
--   order by o.created_at desc;
-- [주의]  검토용 VIEW를 만들 때는 반드시
--   create view public.posts_review with (security_invoker = true) as …;
--   revoke all on public.posts_review from anon, authenticated;
--   — 그냥 만들면 Data API로 pending 행이 전부 공개된다.
