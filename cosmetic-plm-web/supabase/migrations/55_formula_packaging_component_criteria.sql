-- [적용 완료] plm_formulas에 부자재 관리기준 3개(관리기준1 필름1 / 관리기준2 원단 / 관리기준3 필름2) 추가
-- 처방관리에서 처방별 관리기준 부자재코드/10x10cm 중량을 등록해두면, 생산관리의 "연구_수용성 HG"/
-- "연구_불용성 HG" 화면에서 처방을 선택할 때 이 값이 초기값으로 자동 채워진다(매번 수동 재입력 방지).
alter table public.plm_formulas
  add column if not exists component1_material_code text,
  add column if not exists component1_material_weight numeric,
  add column if not exists component2_material_code text,
  add column if not exists component2_material_weight numeric,
  add column if not exists component3_material_code text,
  add column if not exists component3_material_weight numeric;
