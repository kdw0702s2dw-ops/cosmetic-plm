"use client";

import { supabaseProductionFinal } from "@/lib/supabaseProductionFinalClient";
import { findRawCodesByComponentKeyword } from "@/services/sprint2/rawMaterialService";

export type Sprint1Formula = {
  formula_code: string;
  revision: string;
  confirmed_code?: string;
  formula_name: string;
  // 처방 컨펌 후 확정된 제품명 - 원료발주가처방 문서는 이 값을 우선 사용한다(미입력 시 처방명으로 대체).
  // 실험일지/전성분표/복합성분표/단일성분표는 기존대로 처방명(formula_name)을 사용한다.
  product_name?: string;
  status?: string;
  product_type?: string;
  customer?: string;
  target_country?: string;
  assigned_researcher?: string;
  development_type?: string;
  progress_status?: string;
  exposure_type?: string;
  target_market?: string;
  claim?: string;
  measured_moisture_percent?: number | null;
  coating_thickness_mm?: number | null;
  // 칼선(다이컷) 정보 - 예: "칼판(연구)-0006". 코팅두께 옆에 자유 입력으로 받는다(규격화된 체계가
  // 없어 숫자/문자 혼용 가능해서 DecimalInput이 아닌 일반 텍스트).
  cutting_line_info?: string;
  // 공개처방(일반)/공개처방(건조)를 원처방과 독립적으로 저장한 적이 있는지 - 자세한 내용은
  // services/sprint2/formulaDisclosureService.ts 참고. false면 지금까지와 동일하게 동작한다.
  public_bom_customized?: boolean;
  dry_bom_customized?: boolean;
  // Revision별로 전달받은 실물 샘플 사진(여러 장 가능) - Supabase Storage(formula-sample-photos 버킷)
  // 공개 URL 목록. 부자재관리의 image_urls(plm_materials)와 동일한 패턴.
  image_urls?: string[] | null;
  // 부자재 관리기준 3개(관리기준1 필름1 / 관리기준2 원단 / 관리기준3 필름2) - 부자재코드와 10x10cm 중량.
  // 생산관리 "연구_수용성 HG"/"연구_불용성 HG"에서 처방 선택 시 초기값으로 자동 채워진다.
  component1_material_code?: string | null;
  component1_material_weight?: number | null;
  component2_material_code?: string | null;
  component2_material_weight?: number | null;
  component3_material_code?: string | null;
  component3_material_weight?: number | null;
};

const FORMULA_SAMPLE_PHOTO_BUCKET = "formula-sample-photos";

// 처방(Revision)별 샘플 사진 업로드 - "신규 처방" 작성 중(아직 저장 전)에도 첨부할 수 있어야 하므로
// material-photos와 동일하게 crypto.randomUUID() 폴더명을 쓴다(formula_code/revision처럼 사용자가
// 직접 입력하는 값은 한글 등 비-ASCII가 섞일 수 있어 Storage 경로로 쓰면 Invalid key 오류가 날 수 있음 -
// 부자재 사진 기능에서 실제로 확인된 문제).
export async function uploadFormulaSamplePhoto(file: File): Promise<string> {
  const ext = file.name.split(".").pop() || "jpg";
  const folder = crypto.randomUUID();
  const path = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const { error } = await supabaseProductionFinal.storage.from(FORMULA_SAMPLE_PHOTO_BUCKET).upload(path, file);
  if (error) throw new Error(`사진 업로드 실패: ${error.message}`);
  const { data } = supabaseProductionFinal.storage.from(FORMULA_SAMPLE_PHOTO_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

// 생산 BOM 전개(부자재 3칸 고정, ProductionBomRow/plm_production_bom)는 통합 BOM 화면의 직접 입력
// 표로 대체되었다 - services/sprint2/unifiedBomRowsService.ts 참고. plm_production_bom 테이블 자체는
// 저장된 데이터가 없는 채로 DB에 남아있으며, 삭제하지 않았다(사용하지 않는 테이블을 남기는 것은
// 안전하지만, DROP은 되돌릴 수 없는 작업이라 별도 확인 없이는 하지 않음).

export type Sprint1FormulaLine = {
  id?: string;
  formula_code: string;
  revision: string;
  line_no: number;
  phase: string;
  phase_seq?: number | string; // Phase 내 표시 순서 (자유 입력, line_no와 무관 - 정렬 전용)
  raw_code?: string;
  raw_name?: string;
  inci_kr?: string;
  inci_en?: string;
  percentage: number | string; // 입력 중 "0.0005" 같은 문자열을 그대로 유지 (계산 시 Number()로 변환)
  function_kr?: string;
  function_en?: string;
  cas_no?: string;
  ec_no?: string;
  unit_price?: number;
  cost_per_kg?: number;
  moq?: string;
  note?: string;
  is_new_material?: boolean; // 신규 원료 수동 체크 - 원료발주가처방의 "신규 체크" 자동판정에 반영됨
  doc_verified?: boolean; // 공개처방(일반/건조) BOM 편집 전용 - 서류와 원료 대조 확인 체크
};

// BOM 라인에 저장된 스냅샷과 원료관리의 현재 값을 비교해서 달라진 필드 목록을 반환한다.
// 값이 하나도 다르지 않으면 빈 배열 - 호출부에서 length===0이면 배지를 숨긴다.
export type RawMaterialDiffField = { key: string; label: string; saved: string; latest: string };

// 비교/반영 대상 필드 목록 - computeRawMaterialDiff와 buildRawMaterialSyncPatch가 이 하나의 목록을 함께 쓴다
// (필드를 늘릴 때 두 곳에 따로 추가하다가 서로 어긋나는 실수를 막기 위함).
const RAW_DIFF_FIELDS: { key: string; label: string }[] = [
  { key: "raw_name", label: "원료명" },
  { key: "unit_price", label: "단가" },
  { key: "inci_kr", label: "INCI(국문)" },
  { key: "inci_en", label: "INCI(영문)" },
  { key: "function_kr", label: "효능(국문)" },
  { key: "function_en", label: "효능(영문)" },
  { key: "cas_no", label: "CAS No" },
  { key: "ec_no", label: "EC No" },
  { key: "moq", label: "MOQ" },
];

export function computeRawMaterialDiff(line: Sprint1FormulaLine, latest: any | undefined): RawMaterialDiffField[] {
  if (!latest) return [];
  const diffs: RawMaterialDiffField[] = [];
  for (const f of RAW_DIFF_FIELDS) {
    const savedRaw = (line as any)[f.key];
    const latestRaw = latest[f.key];
    if (f.key === "unit_price") {
      const savedNum = Number(savedRaw || 0);
      const latestNum = Number(latestRaw || 0);
      if (savedNum !== latestNum) {
        diffs.push({ key: f.key, label: f.label, saved: savedNum.toLocaleString(), latest: latestNum.toLocaleString() });
      }
      continue;
    }
    const savedText = (savedRaw || "").toString().trim();
    const latestText = (latestRaw || "").toString().trim();
    if (savedText !== latestText) {
      diffs.push({ key: f.key, label: f.label, saved: savedText || "-", latest: latestText || "-" });
    }
  }
  return diffs;
}

// "적용" 버튼(단건/일괄)이 BOM 라인에 그대로 patch 로 넘길 수 있는 객체를 만든다 - 원료관리의 최신 값으로
// 스냅샷 필드를 전부 채운다. unit_price는 숫자로, 나머지는 원본 그대로(빈 값이면 빈 문자열)를 넣는다.
export function buildRawMaterialSyncPatch(latest: any): Partial<Sprint1FormulaLine> {
  const patch: Partial<Sprint1FormulaLine> = {};
  for (const f of RAW_DIFF_FIELDS) {
    if (f.key === "unit_price") {
      patch.unit_price = Number(latest.unit_price || 0);
    } else {
      (patch as any)[f.key] = latest[f.key] || "";
    }
  }
  return patch;
}

// 처방 목록 조회 상한 - 예전에는 100으로 캡을 걸어뒀는데, 활성 처방(revision 단위) 총 개수가 100을
// 넘어가면서 최근에 수정되지 않은(updated_at 기준 100위 밖) 처방이 처방 목록에서 통째로 사라지는
// 버그가 있었다(방금 등록한 처방조차 다른 처방들의 updated_at이 더 최신이면 밀려날 수 있었음). 당장은
// 처방 수가 수천 건 단위로 가는 상황은 아니라고 보고 상한을 크게 올려서 사실상 전체가 다 나오게 했다 -
// 나중에 처방 수가 이 상한에 다시 가까워지면 그때는 진짜 페이지네이션(더 보기/무한 스크롤)으로 바꿔야 한다.
const FORMULA_LIST_MAX_ROWS = 5000;

export async function fetchSprint1Formulas(keyword = "") {
  let query = supabaseProductionFinal
    .from("plm_formulas")
    .select("*")
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .limit(FORMULA_LIST_MAX_ROWS);

  if (keyword.trim()) {
    const k = keyword.trim();
    query = query.or(`formula_code.ilike.%${k}%,formula_name.ilike.%${k}%,customer.ilike.%${k}%,product_type.ilike.%${k}%,confirmed_code.ilike.%${k}%`);
  }

  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

// 확정코드는 처방(formula_code+revision) 하나를 유일하게 가리켜야 하므로, 저장 직전에 같은 확정코드를
// 이미 쓰고 있는 다른 처방(자기 자신 제외)이 있는지 확인한다. DB에도 부분 유니크 인덱스가 있어
// 동시 저장 경합(같은 확정코드를 동시에 입력하는 경우)도 최종적으로 막힌다.
export async function findFormulaByConfirmedCode(confirmedCode: string, excludeFormulaCode: string, excludeRevision: string) {
  const code = confirmedCode.trim();
  if (!code) return null;
  // 필터 문자열에 코드값을 직접 조립하지 않고 클라이언트에서 자기 자신(formula_code+revision)만
  // 걸러내서, 처방코드/Revision 값에 특수문자가 있어도 안전하게 동작한다.
  const { data, error } = await supabaseProductionFinal
    .from("plm_formulas")
    .select("formula_code, revision, formula_name")
    .eq("is_active", true)
    .eq("confirmed_code", code);
  if (error) throw error;
  return (data || []).find((row) => !(row.formula_code === excludeFormulaCode && row.revision === excludeRevision)) || null;
}

export type RawUsageRow = {
  formula_code: string;
  revision: string;
  formula_name: string;
  confirmed_code?: string;
  assigned_researcher?: string;
  percentage: number;
  line_no: number;
};

// 원료코드(+선택적으로 함량)로 그 원료가 쓰인 처방을 검색한다. 소프트삭제(is_active=false)된 처방은
// 결과에서 제외한다. 함량은 사용자가 입력한 값과 저장된 값의 부동소수점 오차를 감안해 소수 4자리로
// 반올림한 값이 완전히 같을 때만 매칭으로 본다(범위/근사 검색이 아니라 "그 함량 그대로"를 찾는 용도).
export async function searchFormulasByRawCode(rawCode: string, percentage?: number | null): Promise<RawUsageRow[]> {
  const code = rawCode.trim();
  if (!code) return [];

  const { data: lineRows, error: lineErr } = await supabaseProductionFinal
    .from("plm_formula_lines")
    .select("formula_code, revision, line_no, percentage")
    .eq("raw_code", code);
  if (lineErr) throw lineErr;

  let rows = lineRows || [];
  if (percentage != null && !Number.isNaN(percentage)) {
    const target = Math.round(percentage * 10000) / 10000;
    rows = rows.filter((r) => Math.round(Number(r.percentage) * 10000) / 10000 === target);
  }
  if (rows.length === 0) return [];

  const codes = Array.from(new Set(rows.map((r) => r.formula_code)));
  const { data: formulaRows, error: fErr } = await supabaseProductionFinal
    .from("plm_formulas")
    .select("formula_code, revision, formula_name, confirmed_code, assigned_researcher")
    .in("formula_code", codes)
    .eq("is_active", true);
  if (fErr) throw fErr;

  const formulaMap = new Map((formulaRows || []).map((f) => [`${f.formula_code}|${f.revision}`, f]));

  return rows
    .map((r) => {
      const f = formulaMap.get(`${r.formula_code}|${r.revision}`);
      if (!f) return null;
      return {
        formula_code: r.formula_code,
        revision: r.revision,
        formula_name: f.formula_name,
        confirmed_code: f.confirmed_code,
        assigned_researcher: f.assigned_researcher,
        percentage: Number(r.percentage),
        line_no: r.line_no,
      } as RawUsageRow;
    })
    .filter((x): x is RawUsageRow => x != null)
    .sort((a, b) => b.percentage - a.percentage);
}

// 원료 사용처 검색 결과에서 처방을 열 때 사용 - fetchSprint1Formulas는 FORMULA_LIST_MAX_ROWS로 캡핑되어
// 있어(지금은 넉넉하지만 이론상) 검색된 처방이 그 안에 없을 수 있으므로, formula_code+revision으로
// 정확히 한 건만 조회한다.
export async function fetchSprint1FormulaByKey(formulaCode: string, revision: string) {
  const { data, error } = await supabaseProductionFinal
    .from("plm_formulas")
    .select("*")
    .eq("formula_code", formulaCode)
    .eq("revision", revision)
    .eq("is_active", true)
    .single();
  if (error) throw error;
  return data;
}

export async function fetchSprint1FormulaLines(formulaCode: string, revision: string) {
  const { data, error } = await supabaseProductionFinal
    .from("plm_formula_lines")
    .select("*")
    .eq("formula_code", formulaCode)
    .eq("revision", revision)
    .order("line_no", { ascending: true });

  if (error) throw error;
  return data || [];
}

export async function fetchSprint1RawOptions(keyword = "") {
  const k = keyword.trim();
  let query = supabaseProductionFinal
    .from("plm_raw_materials")
    .select("*")
    .eq("is_active", true)
    .order("raw_code", { ascending: true })
    .limit(100);

  if (k) {
    query = query.or(`raw_code.ilike.%${k}%,raw_name.ilike.%${k}%,trade_name.ilike.%${k}%,inci_en.ilike.%${k}%,inci_kr.ilike.%${k}%`);
  }

  const { data, error } = await query;
  if (error) throw error;
  let results = data || [];

  // 원료 자체 필드로는 못 찾았지만(예: 복합원료의 두 번째 이후 구성성분으로만 등록된 INCI)
  // 구성성분에 등록된 전성분/CAS로는 걸리는 원료를 보완해서 함께 보여준다.
  if (k) {
    const already = new Set(results.map((r) => r.raw_code));
    const extraCodes = Array.from(await findRawCodesByComponentKeyword(k)).filter((c) => !already.has(c));
    if (extraCodes.length > 0) {
      const { data: extraData, error: extraError } = await supabaseProductionFinal
        .from("plm_raw_materials")
        .select("*")
        .eq("is_active", true)
        .in("raw_code", extraCodes)
        .order("raw_code", { ascending: true });
      if (!extraError && extraData) results = [...results, ...extraData];
    }
  }

  return results;
}

export async function upsertSprint1Formula(formula: Sprint1Formula) {
  // formula 상태는 openFormula()에서 DB row 전체(select("*"))를 그대로 spread해서 만들어지기 때문에,
  // Sprint1Formula 타입엔 id가 없어도 런타임엔 원래 열었던 행의 id가 실려 있을 수 있다.
  // formula_code/revision을 바꿔서 저장하면 이 낡은 id가 새 INSERT에 그대로 끼어들어
  // plm_formulas_pkey(PRIMARY KEY, id)를 위반하므로(23505), upsert 직전에 반드시 제거한다.
  const { id, ...payload } = formula as Sprint1Formula & { id?: string };

  const { data, error } = await supabaseProductionFinal
    .from("plm_formulas")
    .upsert({
      ...payload,
      status: payload.status || "DRAFT",
      revision: payload.revision || "R0",
      // exposure_type/target_market은 DB에 CHECK IN (...) 제약이 있어서 빈 문자열은 위반됨 - 미선택이면 null로 저장
      exposure_type: payload.exposure_type || null,
      target_market: payload.target_market || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: "formula_code,revision" })
    .select()
    .single();

  if (error) throw error;
  return data;
}

export async function upsertSprint1FormulaLines(lines: Sprint1FormulaLine[]) {
  if (lines.length === 0) return [];

  // id는 payload에 절대 포함하지 않는다. (formula_code,revision,line_no) 고유키가 충돌 감지를
  // 전담하므로, 매칭되는 기존 행이 있으면 그 행의 id가 그대로 유지된 채 UPDATE되고 없으면
  // DB의 gen_random_uuid() 기본값이 채운다. id를 실어 보내면 리비전을 바꿔 저장할 때 예전 id가
  // 새 INSERT에 그대로 끼어들어 plm_formula_lines_pkey를 위반한다(23505) - 기존/신규 라인을
  // 배치로 나눌 필요도 없어짐(어차피 전부 id 없이 보내므로 컬럼 구성이 항상 동일).
  const payload = lines.map((line) => {
    const { id, ...rest } = line as Sprint1FormulaLine & { id?: string };
    return {
      ...rest,
      phase: rest.phase || "A",
      // "+ 라인 추가"로 새로 만든 라인은 is_new_material 키 자체가 없다(addLine()이 안 채움). 배치의
      // 각 행마다 키 구성이 다르면 PostgREST가 없는 컬럼을 NULL로 채워 보내서 NOT NULL 제약을
      // 위반한다(is_new_material은 DEFAULT false NOT NULL) - 여기서 항상 값을 명시해 방지한다.
      is_new_material: rest.is_new_material ?? false,
      cost_per_kg: Number(((Number(rest.percentage || 0) / 100) * Number(rest.unit_price || 0)).toFixed(4)),
      updated_at: new Date().toISOString(),
    };
  });

  const { data, error } = await supabaseProductionFinal
    .from("plm_formula_lines")
    .upsert(payload, { onConflict: "formula_code,revision,line_no" })
    .select();

  if (error) throw error;
  return data;
}

export async function deleteSprint1FormulaLines(formulaCode: string, revision: string, lineNos: number[]) {
  if (lineNos.length === 0) return;

  const { error } = await supabaseProductionFinal
    .from("plm_formula_lines")
    .delete()
    .eq("formula_code", formulaCode)
    .eq("revision", revision)
    .in("line_no", lineNos);

  if (error) throw error;
}

export async function softDeleteSprint1Formula(formulaCode: string, revision: string) {
  const { error } = await supabaseProductionFinal
    .from("plm_formulas")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("formula_code", formulaCode)
    .eq("revision", revision);

  if (error) throw error;
}

export async function recalcSprint1Formula(formulaCode: string, revision: string) {
  const lines = await fetchSprint1FormulaLines(formulaCode, revision);

  const total = Number(lines.reduce((sum: number, x: any) => sum + Number(x.percentage || 0), 0).toFixed(4));
  const cost = Number(lines.reduce((sum: number, x: any) => sum + Number(x.cost_per_kg || 0), 0).toFixed(4));

  const { error } = await supabaseProductionFinal
    .from("plm_formulas")
    .update({
      total_percent: total,
      estimated_cost_per_kg: cost,
      updated_at: new Date().toISOString(),
    })
    .eq("formula_code", formulaCode)
    .eq("revision", revision);

  if (error) throw error;

  return { total_percent: total, estimated_cost_per_kg: cost };
}

export function buildSprint1InciList(lines: Sprint1FormulaLine[]) {
  return lines
    .slice()
    .sort((a, b) => Number(b.percentage || 0) - Number(a.percentage || 0))
    .map((x) => x.inci_kr || x.inci_en || x.raw_name)
    .filter(Boolean)
    .join(", ");
}

export function nextSprint1LineNo(lines: Sprint1FormulaLine[]) {
  return (Math.max(0, ...lines.map((x) => Number(x.line_no || 0))) + 1);
}

// 같은 Phase 내 마지막 순번 + 10 (없으면 10) - 나중에 중간 삽입할 여유 공간을 둠
export function nextPhaseSeq(lines: Sprint1FormulaLine[], phase: string) {
  const samePhase = lines.filter((x) => (x.phase || "A") === phase);
  if (samePhase.length === 0) return 10;
  return Math.max(0, ...samePhase.map((x) => Number(x.phase_seq || 0))) + 10;
}

// BOM 표시 순서: Phase 오름차순 -> 그 안에서 phase_seq 오름차순(없으면 line_no로 대체).
// 원본 배열은 건드리지 않는다(저장 로직/line_no와 무관, 표시/정렬 전용).
export function sortLinesForDisplay(lines: Sprint1FormulaLine[]) {
  return [...lines].sort((a, b) => {
    const phaseCmp = (a.phase || "A").localeCompare(b.phase || "A");
    if (phaseCmp !== 0) return phaseCmp;
    const seqA = a.phase_seq !== undefined && a.phase_seq !== null && a.phase_seq !== "" ? Number(a.phase_seq) : Number(a.line_no || 0);
    const seqB = b.phase_seq !== undefined && b.phase_seq !== null && b.phase_seq !== "" ? Number(b.phase_seq) : Number(b.line_no || 0);
    return seqA - seqB;
  });
}

// 같은 Phase 내에서 phase_seq가 중복된 그룹만 현재 표시 순서 기준 1,2,3...으로 재부여한다.
// 중복이 없는 그룹은 건드리지 않아 기존에 의도적으로 둔 간격(10,20,30...)을 보존한다.
export function normalizeDuplicatePhaseSeq(lines: Sprint1FormulaLine[]) {
  const sorted = sortLinesForDisplay(lines);
  const byPhase = new Map<string, Sprint1FormulaLine[]>();
  for (const l of sorted) {
    const phase = l.phase || "A";
    const arr = byPhase.get(phase) || [];
    arr.push(l);
    byPhase.set(phase, arr);
  }

  const patches = new Map<number, number>(); // line_no -> new phase_seq
  for (const group of byPhase.values()) {
    const seqValues = group.map((l) => Number(l.phase_seq || 0));
    const hasDuplicate = new Set(seqValues).size !== seqValues.length;
    if (!hasDuplicate) continue;
    group.forEach((l, i) => patches.set(l.line_no, i + 1));
  }
  if (patches.size === 0) return lines;
  return lines.map((l) => (patches.has(l.line_no) ? { ...l, phase_seq: patches.get(l.line_no)! } : l));
}
