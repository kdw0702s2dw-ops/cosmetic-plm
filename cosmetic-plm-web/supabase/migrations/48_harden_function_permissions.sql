-- [적용 완료] SECURITY DEFINER 쓰기 함수 2개의 권한 검사를 보완하고, 새 함수의 EXECUTE
-- 기본 권한에서 PUBLIC을 제외한다.
-- 작성 2026-11-25, 운영 DB 적용 2026-12-11 (a/b/c 모두 운영 DB 직접 조회로 반영 확인):
--   a) plm_recalc_formula: prosrc에 plm_has_role(array['Admin','Researcher']) 검사 포함 확인.
--   b) plm_save_components: apply 도구가 타임아웃되어 사용자가 대시보드 SQL Editor에서 직접 실행.
--      재조회로 같은 역할 검사 포함, 기존 plm_is_active_user() 검사는 빠진 것 확인.
--   c) 기본 권한: 적용 전/후로 public 스키마에 테스트 함수를 만들어 비교 검증.
--      적용 전 새 함수는 anon도 실행 가능(has_function_privilege = true), 적용 후 anon 실행 불가(false),
--      authenticated는 그대로 실행 가능(true). 테스트 함수 2개는 검증 후 모두 DROP.
--      pg_default_acl(postgres, 전역, 함수) = {postgres=X/postgres} - PUBLIC('=X/postgres') 없음.
--
-- 배경: 47번(기본 권한에서 anon 제외) 검토 중 anon이 실행 가능한 함수를 점검하다 발견했다.
-- 두 함수 모두 SECURITY DEFINER라 테이블 RLS를 우회하므로, 함수 안의 검사가 유일한 방어선이다.
--   a) plm_recalc_formula: 권한 검사가 전혀 없어 비로그인도 REST(rpc)로 실행할 수 있다. 앱 코드,
--      다른 함수, 트리거 어디에서도 호출하지 않는다. 처방 쓰기 RLS와 같은 Admin/Researcher로 제한한다.
--   b) plm_save_components: plm_is_active_user()만 검사해서, RLS(plm_raw_components_write)상
--      Admin/Researcher만 쓸 수 있는 원료 구성성분을 QA/Viewer/Production도 RPC 직접 호출로 덮어쓸 수
--      있다. 앱에서는 RawMaterialManager의 저장(canWriteMaterials = Admin/Researcher)만 호출한다.
--   c) 함수 EXECUTE는 PostgreSQL이 PUBLIC에 전역 기본값으로 부여하므로, 47번의
--      "in schema public ... on functions from anon"만으로는 새 함수가 막히지 않는다.
--
-- 아래 함수 본문은 2026-11-25 운영 DB의 pg_get_functiondef 결과에서 권한 검사만 바꾼 것이다.
-- 변경 전 md5(prosrc): plm_recalc_formula 6637145b70dabb6f3c1085d8c15bc4d4,
--                      plm_save_components cea35ee37b4424100552dd1635eadb99
-- 적용 직전에 값이 같은지 다시 확인하고, 다르면 그 사이 함수가 바뀐 것이므로 적용하지 말 것.
-- (plm_recalc_formula는 운영 DB 본문이 CRLF로 저장돼 있어, 적용하면 LF로 바뀐다. 동작 차이는 없다.)
--
-- create or replace는 소유자와 기존 EXECUTE 권한을 유지하므로, anon/PUBLIC의 실행 권한 자체는 남고
-- 호출하면 함수 안에서 'permission denied'로 거부된다.
-- plm_calculate_allergen_alerts는 처방 저장 흐름에서 호출되는 함수라 현행 유지로 확정해 제외했다.

-- a) plm_recalc_formula: Admin/Researcher 역할 검사 추가 - plm_formulas/plm_formula_lines의 쓰기 RLS
--    (Admin/Researcher)와 같은 기준. 활성 계정 검사만 두면 Viewer/Production도 원가·합계를 다시 쓸 수 있다.
create or replace function public.plm_recalc_formula(p_formula_code text, p_revision text)
 returns table(total_percent numeric, estimated_cost_per_kg numeric)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not public.plm_has_role(array['Admin','Researcher']) then
    raise exception 'permission denied';
  end if;

  update public.plm_formula_lines
  set cost_per_kg = round((coalesce(percentage,0) / 100) * coalesce(unit_price,0), 4),
      updated_at = now()
  where formula_code = p_formula_code and revision = p_revision;

  update public.plm_formulas f
  set total_percent = coalesce(x.total_percent,0),
      estimated_cost_per_kg = coalesce(x.estimated_cost_per_kg,0),
      updated_at = now()
  from (
    select
      formula_code,
      revision,
      round(sum(coalesce(percentage,0)), 4) as total_percent,
      round(sum(coalesce(cost_per_kg,0)), 4) as estimated_cost_per_kg
    from public.plm_formula_lines
    where formula_code = p_formula_code and revision = p_revision
    group by formula_code, revision
  ) x
  where f.formula_code = x.formula_code and f.revision = x.revision;

  return query
  select f.total_percent, f.estimated_cost_per_kg
  from public.plm_formulas f
  where f.formula_code = p_formula_code and f.revision = p_revision;
end;
$function$;

-- b) plm_save_components: 활성 계정 검사 -> Admin/Researcher 역할 검사
create or replace function public.plm_save_components(p_raw_code text, p_components jsonb)
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_total integer;
  v_invalid integer;
  v_count integer;
begin
  if not public.plm_has_role(array['Admin','Researcher']) then
    raise exception 'permission denied';
  end if;

  v_total := jsonb_array_length(p_components);

  -- parent_component_no 유효성 검증: 배치 내 다른 행 번호여야 하고(자기참조 금지),
  -- 범위(1..v_total) 안이어야 하며, 부모로 지정된 행 자체는 또 다른 부모를 가질 수 없음(다단계 체인 금지)
  with rows as (
    select
      (row_number() over ())::int as rn,
      nullif(c->>'parent_component_no','')::int as parent_no
    from jsonb_array_elements(p_components) as c
  )
  select count(*) into v_invalid
  from rows r
  where r.parent_no is not null
    and (
      r.parent_no < 1 or r.parent_no > v_total or r.parent_no = r.rn
      or exists (select 1 from rows p where p.rn = r.parent_no and p.parent_no is not null)
    );

  if v_invalid > 0 then
    raise exception '상위 성분 지정이 올바르지 않습니다 (본인 참조, 범위 초과, 또는 다단계 지정은 허용되지 않습니다).';
  end if;

  delete from plm_raw_material_components where raw_code = p_raw_code;

  insert into plm_raw_material_components
    (raw_code, component_no, inci_en, inci_kr, inci_cn, inci_jp,
     cas_no, ec_no, composition_percent, function_kr, function_en,
     is_allergen, allergen_id, parent_component_no)
  select
    p_raw_code,
    (row_number() over ())::int,
    nullif(c->>'inci_en',''),
    nullif(c->>'inci_kr',''),
    nullif(c->>'inci_cn',''),
    nullif(c->>'inci_jp',''),
    nullif(c->>'cas_no',''),
    nullif(c->>'ec_no',''),
    nullif(c->>'composition_percent','')::numeric,
    nullif(c->>'function_kr',''),
    nullif(c->>'function_en',''),
    coalesce((c->>'is_allergen')::boolean, false),
    nullif(c->>'allergen_id','')::uuid,
    nullif(c->>'parent_component_no','')::int
  from jsonb_array_elements(p_components) as c;

  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

-- c) postgres 역할이 앞으로 만드는 함수의 EXECUTE 기본 권한에서 PUBLIC 제외.
--    "in schema"를 붙이면 전역 기본값을 뺄 수 없어 효과가 없으므로 붙이지 않는다.
--    public 스키마에서는 authenticated/service_role에 스키마 단위 기본 권한이 남아 있어 새 함수도 그대로
--    실행된다. 다른 스키마의 새 함수는 명시적 grant가 필요해진다. 기존 함수에는 영향이 없다.
alter default privileges for role postgres revoke execute on functions from public;

-- 적용 후 확인:
-- select proname, prosrc ~ 'plm_has_role\(array\[''Admin'',''Researcher''\]\)' as role_check,
--        prosecdef, proconfig, proacl
-- from pg_proc
-- where pronamespace = 'public'::regnamespace
--   and proname in ('plm_recalc_formula', 'plm_save_components');
--
-- select defaclacl from pg_default_acl
-- where defaclrole = 'postgres'::regrole and defaclnamespace = 0 and defaclobjtype = 'f';
--   -> 1행이 나오고 '=X/postgres'(PUBLIC)가 없어야 정상.
