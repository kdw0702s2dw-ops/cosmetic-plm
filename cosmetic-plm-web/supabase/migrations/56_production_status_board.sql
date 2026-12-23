-- [적용 완료] 생산관리 "생산 현황판" - 확정 처방별 9단계(컨펌/원료입고/부자재입고/칭량/제조/코팅/숙성/
-- 절단/포장) 진행 상황. 컨펌은 별도 컬럼 없이 행 존재(=확정코드 있음)로 완료 처리하고 created_at을 표시한다.
-- 나머지 8단계는 완료 시각(timestamptz, null = 미완료). 재생산 시에는 8단계만 null로 되돌린다(이력 없음).
-- aging_skipped는 제형 특성(숙성 불필요)이라 재생산해도 유지된다.
create table if not exists public.plm_production_status_board (
  id uuid primary key default gen_random_uuid(),
  formula_code text not null,
  revision text not null,
  raw_material_received_at timestamptz,
  packaging_received_at timestamptz,
  weighing_at timestamptz,
  manufacturing_at timestamptz,
  coating_at timestamptz,
  aging_skipped boolean not null default false,
  aging_at timestamptz,
  cutting_at timestamptz,
  packaging_done_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (formula_code, revision)
);
create index if not exists plm_production_status_board_formula_idx
  on public.plm_production_status_board (formula_code, revision);
alter table public.plm_production_status_board enable row level security;
create policy plm_production_status_board_read on public.plm_production_status_board
  for select using (plm_has_role(array['Admin','Researcher','QA','Viewer','Production']));
create policy plm_production_status_board_write on public.plm_production_status_board
  for all using (plm_has_role(array['Admin','Researcher','Production']))
  with check (plm_has_role(array['Admin','Researcher','Production']));
