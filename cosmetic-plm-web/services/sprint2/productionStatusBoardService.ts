"use client";

import { supabaseProductionFinal } from "@/lib/supabaseProductionFinalClient";
import { orIlike } from "@/lib/postgrestEscape";

// 생산 현황판 - 확정코드+확정 제품명이 모두 입력된 처방이 컨펌 → 원료입고 → 부자재입고 → 칭량 → 제조 →
// 코팅 → 숙성 → 절단 → 포장 9단계 중 어디까지 진행됐는지 보여준다. 컨펌은 별도 컬럼 없이 "확정코드가
// 있어 이 화면에 뜬다"는 것 자체로 항상 완료이고, 나머지 8단계는 plm_production_status_board에 완료
// 시각(timestamptz)으로 기록한다(null = 미완료). 같은 처방을 재생산하면 행을 지우지 않고 8단계만 null로
// 되돌린다(이력은 남기지 않음 - 사용자 확인된 설계).
export const STATUS_BOARD_STAGES = [
  { key: "raw_material_received_at", label: "원료 입고" },
  { key: "packaging_received_at", label: "부자재 입고" },
  { key: "weighing_at", label: "칭량" },
  { key: "manufacturing_at", label: "제조" },
  { key: "coating_at", label: "코팅" },
  { key: "aging_at", label: "숙성" },
  { key: "cutting_at", label: "절단" },
  { key: "packaging_done_at", label: "포장" },
] as const;

export type StatusBoardStageKey = (typeof STATUS_BOARD_STAGES)[number]["key"];

export type StatusBoardRow = {
  id?: string;
  formula_code: string;
  revision: string;
  raw_material_received_at?: string | null;
  packaging_received_at?: string | null;
  weighing_at?: string | null;
  manufacturing_at?: string | null;
  coating_at?: string | null;
  // 제형 특성상 숙성이 필요 없는 처방 - true면 숙성 단계는 완료 판정에서 제외된다. 재생산해도 유지.
  aging_skipped: boolean;
  aging_at?: string | null;
  cutting_at?: string | null;
  packaging_done_at?: string | null;
  created_at?: string;
  updated_at?: string;
};

export type ConfirmedFormula = {
  formula_code: string;
  revision: string;
  formula_name?: string | null;
  product_name?: string | null;
  confirmed_code?: string | null;
  customer?: string | null;
  assigned_researcher?: string | null;
  updated_at?: string | null;
};

const TABLE = "plm_production_status_board";

// 확정코드와 확정 제품명이 둘 다 입력된(null도 빈 문자열도 아닌) 사용 중 처방만 가져온다.
export async function fetchConfirmedFormulas(keyword = ""): Promise<ConfirmedFormula[]> {
  let q = supabaseProductionFinal
    .from("plm_formulas")
    .select("formula_code, revision, formula_name, product_name, confirmed_code, customer, assigned_researcher, updated_at")
    .eq("is_active", true)
    .not("confirmed_code", "is", null)
    .neq("confirmed_code", "")
    .not("product_name", "is", null)
    .neq("product_name", "")
    .order("updated_at", { ascending: false })
    .limit(300);
  const k = keyword.trim();
  if (k) {
    q = q.or([
      orIlike("confirmed_code", k), orIlike("product_name", k), orIlike("formula_code", k),
      orIlike("formula_name", k), orIlike("customer", k),
    ].join(","));
  }
  const { data, error } = await q;
  if (error) throw error;
  return (data || []) as ConfirmedFormula[];
}

// formula_code IN (...)으로 가져온 뒤, 같은 처방코드의 다른 Revision 행이 섞이지 않도록
// formula_code+revision 조합이 정확히 일치하는 것만 한 번 더 거른다.
export async function fetchStatusBoardRows(formulaKeys: { formula_code: string; revision: string }[]): Promise<StatusBoardRow[]> {
  if (formulaKeys.length === 0) return [];
  const codes = Array.from(new Set(formulaKeys.map((f) => f.formula_code)));
  const { data, error } = await supabaseProductionFinal.from(TABLE).select("*").in("formula_code", codes);
  if (error) throw error;
  const wanted = new Set(formulaKeys.map((f) => `${f.formula_code}|${f.revision}`));
  return ((data || []) as StatusBoardRow[]).filter((r) => wanted.has(`${r.formula_code}|${r.revision}`));
}

async function findRowId(formulaCode: string, revision: string): Promise<string | null> {
  const { data, error } = await supabaseProductionFinal
    .from(TABLE)
    .select("id")
    .eq("formula_code", formulaCode)
    .eq("revision", revision)
    .maybeSingle();
  if (error) throw error;
  return (data?.id as string | undefined) ?? null;
}

// upsert()로 한 번에 처리하지 않는다 - 행 전체를 덮어쓰는 형태가 되면 다른 단계 값까지 같이 바뀔 수
// 있으므로, 먼저 행이 있는지 확인하고 있으면 그 id로 "바꾸려는 컬럼만" update, 없으면 insert 한다.
// 반환값은 DB에 반영된 행 전체(화면 로컬 상태를 이 값으로 맞춘다).
async function patchRow(formulaCode: string, revision: string, patch: Partial<StatusBoardRow>): Promise<StatusBoardRow> {
  const id = await findRowId(formulaCode, revision);
  if (id) {
    const { data, error } = await supabaseProductionFinal
      .from(TABLE)
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", id)
      .select("*")
      .single();
    if (error) throw error;
    return data as StatusBoardRow;
  }
  const { data, error } = await supabaseProductionFinal
    .from(TABLE)
    .insert({ formula_code: formulaCode, revision, ...patch })
    .select("*")
    .single();
  if (error) throw error;
  return data as StatusBoardRow;
}

export async function toggleStage(formulaCode: string, revision: string, stageKey: StatusBoardStageKey, done: boolean): Promise<StatusBoardRow> {
  return patchRow(formulaCode, revision, { [stageKey]: done ? new Date().toISOString() : null });
}

export async function toggleAgingSkipped(formulaCode: string, revision: string, skipped: boolean): Promise<StatusBoardRow> {
  return patchRow(formulaCode, revision, { aging_skipped: skipped });
}

// 재생산 시작 - 이미 있는 행의 8개 단계만 null로 되돌린다. aging_skipped는 제형 특성이라 그대로 둔다.
// 행이 없으면(아직 아무 단계도 체크 안 함) 되돌릴 것이 없으므로 아무것도 하지 않는다.
export async function resetProductionRun(formulaCode: string, revision: string): Promise<StatusBoardRow | null> {
  const cleared = Object.fromEntries(STATUS_BOARD_STAGES.map((s) => [s.key, null])) as Partial<StatusBoardRow>;
  const { data, error } = await supabaseProductionFinal
    .from(TABLE)
    .update({ ...cleared, updated_at: new Date().toISOString() })
    .eq("formula_code", formulaCode)
    .eq("revision", revision)
    .select("*")
    .maybeSingle();
  if (error) throw error;
  return (data as StatusBoardRow | null) ?? null;
}
