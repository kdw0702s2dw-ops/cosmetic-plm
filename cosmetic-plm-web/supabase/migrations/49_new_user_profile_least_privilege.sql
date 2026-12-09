-- [적용 완료] 신규 Auth 계정의 PLM 프로필 기본값을 "비활성 + 최소 권한"으로 바꾼다.
-- 작성 2026-11-26, 운영 DB 반영 확인 2026-12-10 (a/b/c 모두 아래 "적용 후 확인" 쿼리로 재조회:
-- 트리거 함수 'Viewer', false / 컬럼 기본값 Viewer, false / INSERT 정책 0행).
--
-- 배경: 작성 당시 Supabase Auth 공개 가입이 열려 있었고(disable_signup=false, 이메일 확인 생략)
-- auth.users INSERT 트리거 on_auth_user_created_plm_profile(plm_handle_new_user)가 신규 계정을
-- "활성 Researcher"로 만들고 있었다. 공개 가입은 현재 대시보드에서 이미 차단되어 있다. 이 파일은
-- 가입이 다시 열리거나 다른 경로로 Auth 계정이 생겨도 자동으로 권한을 갖지 못하도록 하는 이중 방어다.
--
-- 영향 분석:
--   - 정상 계정 생성 경로(app/api/admin/users POST)는 service_role로 createUser 직후 plm_user_profiles를
--     upsert해서 role/is_active=true를 직접 지정하므로, 트리거 기본값이 바뀌어도 결과가 같다.
--   - 기존 계정 9개(Admin 2, Researcher 5, Production 2)의 프로필은 바뀌지 않는다.
--   - 프로필이 없는 계정의 첫 로그인 시 클라이언트에서 Researcher 프로필을 insert하던
--     ensureMyProfile() 폴백은 커밋 3e70a1c에서 이미 제거되었다(함수 이름만 남아 getMyProfile()을
--     반환하고, 등록되지 않은 계정은 안내 후 로그아웃).
--     따라서 아래 c)로 insert_self 정책을 지워도 이 정책에 의존하는 코드 경로는 없다.

-- a) 트리거 함수: 신규 프로필을 비활성 Viewer로 생성 (Admin이 사용자 권한관리에서 역할/활성화 지정)
create or replace function public.plm_handle_new_user()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  insert into public.plm_user_profiles (id, email, display_name, role, is_active)
  values (new.id, new.email, split_part(new.email, '@', 1), 'Viewer', false)
  on conflict (id) do nothing;
  return new;
end;
$function$;

-- b) 컬럼 기본값도 같은 기준으로 (role/is_active를 빠뜨린 insert가 권한을 갖지 않도록)
alter table public.plm_user_profiles alter column role set default 'Viewer';
alter table public.plm_user_profiles alter column is_active set default false;

-- c) 본인 프로필을 직접 만드는 정책 제거 (기존: id = auth.uid() and role = 'Researcher')
--    프로필 생성은 트리거와 service_role(관리자 API)만 한다.
drop policy if exists plm_user_profiles_insert_self on public.plm_user_profiles;

-- 적용 후 확인:
-- select prosrc ~ '''Viewer'', false' as new_default from pg_proc where proname = 'plm_handle_new_user';
-- select column_name, column_default from information_schema.columns
--  where table_schema = 'public' and table_name = 'plm_user_profiles' and column_name in ('role', 'is_active');
-- select policyname from pg_policies where tablename = 'plm_user_profiles' and cmd = 'INSERT';  -> 0행
--
-- 되돌리기: 트리거 함수의 'Viewer', false -> 'Researcher', true / 기본값 'Researcher', true /
-- create policy plm_user_profiles_insert_self on public.plm_user_profiles for insert to authenticated
--   with check (id = auth.uid() and role = 'Researcher');
