-- [적용 완료] 원료관리에 REACH 등록번호(EU 화학물질 규정)와 NMPA Code(중국 화장품 원료 등록코드) 필드 추가.
-- 둘 다 단순 텍스트 식별자이고, 특정 시장 규제 대응 시 참고용으로만 쓰이므로 nullable text로 둔다.
alter table public.plm_raw_materials
  add column if not exists reach_no text,
  add column if not exists nmpa_code text;
