-- [적용 완료] 칭량_원료재고 "실사 재고 반영" 기능용 이력 테이블 plm_raw_material_stock_adjustment_log를 만든다.
-- 운영 DB 적용 2026-12-11 (사용자가 직접 적용, 아래 "적용 후 확인" 쿼리로 재조회 완료).
--
-- 배경: 현장에서 실사한 원료 재고량을 CSV로 내려받아 기입한 뒤 업로드하면 최종재고량에 자동 반영되게 해 달라는
-- 요청. plm_raw_material_stock_ledger는 (원료, 날짜)당 1행만 upsert로 유지되는 스냅샷 테이블이라, 실사값으로
-- 최종재고량을 덮어쓰면 원래 시스템 계산값이 남지 않는다. 저장할 때마다 조정 전(시스템값)/조정 후(실사값)를
-- 이 테이블에 기록해 사용량 이력 화면의 "실사 조정 이력"에서 조회한다
-- (services/sprint2/rawMaterialStockAdjustmentLogService.ts).
--
-- 구조/RLS는 plm_raw_material_incoming_stock_log(입고재고량 반영 이력)와 같다:
--   조회는 5개 역할 전부, 쓰기는 원장(plm_raw_material_stock_ledger) 쓰기와 같은 Admin/Researcher/Production.

create table public.plm_raw_material_stock_adjustment_log (
  id uuid primary key default gen_random_uuid(),
  raw_code text not null,
  ledger_date date not null,
  old_closing_stock numeric not null,
  new_closing_stock numeric not null,
  created_by text,
  created_at timestamptz not null default now()
);

create index idx_plm_raw_material_stock_adjustment_log_date
  on public.plm_raw_material_stock_adjustment_log using btree (ledger_date desc);

alter table public.plm_raw_material_stock_adjustment_log enable row level security;

create policy plm_raw_material_stock_adjustment_log_read on public.plm_raw_material_stock_adjustment_log
  for select using (plm_has_role(array['Admin','Researcher','QA','Viewer','Production']));

create policy plm_raw_material_stock_adjustment_log_write on public.plm_raw_material_stock_adjustment_log
  for all using (plm_has_role(array['Admin','Researcher','Production']))
  with check (plm_has_role(array['Admin','Researcher','Production']));

-- 적용 후 확인 (2026-12-11 재조회 결과):
-- select relrowsecurity, has_table_privilege('anon', oid, 'SELECT') anon_select,
--        has_table_privilege('authenticated', oid, 'SELECT') auth_select,
--        has_table_privilege('authenticated', oid, 'INSERT') auth_insert
-- from pg_class where oid = 'public.plm_raw_material_stock_adjustment_log'::regclass;
--   -> relrowsecurity true, anon_select false, auth_select true, auth_insert true
-- select policyname, cmd, qual, with_check from pg_policies where tablename = 'plm_raw_material_stock_adjustment_log';
--   -> _read(SELECT, 5개 역할), _write(ALL, Admin/Researcher/Production) 2개.
--      plm_raw_material_incoming_stock_log의 정책 2개와 조건이 같다.
-- select indexdef from pg_indexes where tablename = 'plm_raw_material_stock_adjustment_log';
--   -> pkey(id), idx_plm_raw_material_stock_adjustment_log_date(ledger_date desc)
--
-- 되돌리기 (앱 코드의 실사 재고 반영/실사 조정 이력을 먼저 되돌린 뒤):
--   drop table public.plm_raw_material_stock_adjustment_log;  -- 쌓인 조정 이력도 함께 삭제되므로 필요하면 먼저 백업
