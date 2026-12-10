-- [적용 완료] 원료 목록 뷰 v_plm_raw_material_list에 제조사 국문/영문명 컬럼을 추가한다 (작업 #54 제조사 검색 개선).
-- 운영 DB 반영 2026-12-10 (사용자가 직접 적용, 아래 "적용 후 확인" 쿼리로 재조회 완료).
--
-- 배경: 뷰의 manufacturer 컬럼은 coalesce(name_kr, name_en, 원료 테이블 manufacturer)라서 국문명이 있는
-- 제조사는 영문명으로 검색해도 잡히지 않았다. 실제 사례: 원료코드 1ACA039A는 manufacturer = "㈜신아비티"
-- (국문)이고 plm_companies.name_en = "SINA BT Co., Ltd."라서 "SINA BT"로 검색해도 나오지 않았다.
-- 이 영문명은 쉼표/마침표를 포함하고 있어, 앱의 PostgREST .or() 필터 이스케이프 문제(lib/postgrestEscape.ts)의
-- 실제 사례이기도 하다.
--
-- 변경: 기존 18개 컬럼의 순서/타입은 그대로 두고 맨 뒤에 manufacturer_name_kr, manufacturer_name_en 추가.
-- create or replace view는 맨 뒤 컬럼 추가만 허용되므로 기존 조회 코드(select *)에 영향 없음.
-- security_invoker = true(51번)는 with 절로 유지, 권한(ACL)은 create or replace라 그대로 유지된다.

create or replace view public.v_plm_raw_material_list
with (security_invoker = true) as
select
  rm.id, rm.raw_code, rm.raw_name, rm.trade_name,
  coalesce(mc.name_kr, mc.name_en, rm.manufacturer) as manufacturer,
  coalesce(sc.name_kr, sc.name_en, rm.supplier) as supplier,
  rm.unit_price, rm.currency, rm.raw_type, rm.inci_kr, rm.inci_en,
  rm.is_active, rm.created_at, rm.updated_at,
  coalesce(
    (select string_agg(c.inci_kr, ', ' order by c.composition_percent desc nulls last, c.component_no)
     from plm_raw_material_components c where c.raw_code = rm.raw_code),
    rm.inci_kr
  ) as inci_display,
  rm.is_caution, rm.caution_note, rm.note,
  mc.name_kr as manufacturer_name_kr,
  mc.name_en as manufacturer_name_en
from plm_raw_materials rm
left join plm_companies mc on mc.id = rm.manufacturer_company_id
left join plm_companies sc on sc.id = rm.supplier_company_id
where rm.is_active = true;

-- 적용 후 확인 (2026-12-10 재조회 결과):
-- select c.reloptions, has_table_privilege('anon', c.oid, 'SELECT') anon_select,
--        has_table_privilege('authenticated', c.oid, 'SELECT') auth_select,
--        (select string_agg(attname, ', ' order by attnum) from pg_attribute
--          where attrelid = c.oid and attnum > 0 and not attisdropped) cols
-- from pg_class c where c.oid = 'public.v_plm_raw_material_list'::regclass;
--   -> reloptions {security_invoker=true}, anon_select false, auth_select true,
--      컬럼 20개(기존 18개 ... note, manufacturer_name_kr, manufacturer_name_en)
-- select raw_code, manufacturer, manufacturer_name_en from public.v_plm_raw_material_list where raw_code = '1ACA039A';
--   -> ㈜신아비티 / SINA BT Co., Ltd.
--
-- 되돌리기: create or replace view로는 컬럼을 뺄 수 없으므로 drop 후 기존 18개 컬럼 정의로 다시 만든다.
-- drop하면 권한이 사라지므로 적용 전 ACL(postgres/authenticated/service_role 모두 arwdDxtm, anon 없음)로 다시 부여.
-- 앱 코드(rawMaterialService.ts의 manufacturer_name_kr/en 검색)를 먼저 되돌려야 검색 시 컬럼 없음 에러가 나지 않는다.
--   begin;
--   drop view public.v_plm_raw_material_list;
--   create view public.v_plm_raw_material_list with (security_invoker = true) as
--     select ... (위 정의에서 마지막 두 컬럼 manufacturer_name_kr, manufacturer_name_en만 뺀 것)
--   revoke all on public.v_plm_raw_material_list from anon;
--   grant all on public.v_plm_raw_material_list to authenticated, service_role;
--   commit;
