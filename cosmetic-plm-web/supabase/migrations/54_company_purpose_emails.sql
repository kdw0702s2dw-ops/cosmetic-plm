-- [적용 완료] plm_companies의 단일 email을 용도별 3종으로 분리
-- 원료관리는 샘플 의뢰용, 원료 발주관리는 발주용/세금계산서용 이메일이 각각 필요한데 기존에는 email
-- 하나를 돌려쓰고 있어 매번 따로 찾아야 했음. 기존 email 컬럼은 그대로 두고(다른 화면 호환), 새 컬럼
-- 3개를 추가한 뒤 기존 값을 시작점으로 복사함(98개 업체 전부 확인 완료).
alter table public.plm_companies
  add column if not exists email_sample text,
  add column if not exists email_order text,
  add column if not exists email_tax_invoice text;

update public.plm_companies
set email_sample = coalesce(email_sample, email),
    email_order = coalesce(email_order, email),
    email_tax_invoice = coalesce(email_tax_invoice, email)
where email is not null;
