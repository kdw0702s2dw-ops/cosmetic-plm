"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useSprint1FormulaCore } from "@/hooks/useSprint1FormulaCore";
import { useSprint1Auth } from "@/hooks/useSprint1Auth";
import { computeRawMaterialDiff, buildRawMaterialSyncPatch, sortLinesForDisplay, uploadFormulaSamplePhoto, type RawMaterialDiffField } from "@/services/sprint1/formulaCoreService";
import { convertImageToJpeg } from "@/lib/imageJpegConvert";
import {
  computeYearStats, computeProductTypeStats, computeYearProductTypeMatrix, computeConfirmationStats, extractDevYear,
  type CountStat, type YearProductTypeMatrix, type ConfirmationStatsResult,
} from "@/services/sprint1/formulaStatsService";
import type { RegulationHit } from "@/services/sprint2/regulationEngineService";
import { setFormulaDocBasisOverride } from "@/services/sprint2/documentPdfService";
import Toast, { type ToastState } from "@/components/common/Toast";
import SearchDropdown from "@/components/common/SearchDropdown";
import DecimalInput from "@/components/common/DecimalInput";
import MaterialCodeAutocompleteInput from "@/components/common/MaterialCodeAutocompleteInput";
import { fetchMaterialByCode } from "@/services/sprint2/materialService";
import { useAnchorPosition } from "@/hooks/useAnchorPosition";
import FormulaLoadModal from "@/components/sprint1/FormulaLoadModal";
import ProductTypeField from "@/components/common/ProductTypeField";
import DisclosureBomSection from "@/components/sprint1/DisclosureBomSection";
import type { DisclosureVariant } from "@/services/sprint2/formulaDisclosureService";
import "@/styles/enterprise-v50.css";

const DEVELOPMENT_TYPES = ["신제품", "리뉴얼", "OEM", "ODM"];
const PROGRESS_STATUSES = ["준비중", "개발중", "컨펌", "생산완료", "보류"];
// "베이스 처방" - 다른 제품 처방들이 가져다 쓰는 기본/공용 베이스. 처방코드가 이 접두사들로 시작하면
// 베이스 처방으로 간주한다(HG-001, SE-001 등). 새 접두사가 더 생기면 이 배열에만 추가하면 된다.
const BASE_FORMULA_PREFIXES = ["HG-", "PP-", "SE-", "ES-"];
function isBaseFormula(formulaCode: string | undefined | null) {
  return !!formulaCode && BASE_FORMULA_PREFIXES.some((p) => formulaCode.startsWith(p));
}
// 처방 목록에서 진행상태를 배지 색으로 구분 - 준비중은 회색, 개발중은 기본색(파랑), 컨펌/생산완료는 초록, 보류는 주황.
const PROGRESS_STATUS_BADGE_CLASS: Record<string, string> = { 준비중: "muted", 컨펌: "ok", 생산완료: "ok", 보류: "warn" };

const STATUS_PRIORITY: Record<string, number> = { BANNED: 3, LIMITED: 2, REVIEW_REQUIRED: 1 };
const STATUS_LABEL: Record<string, string> = { BANNED: "금지", LIMITED: "제한", REVIEW_REQUIRED: "검토필요" };
const STATUS_COLOR: Record<string, { bg: string; fg: string }> = {
  BANNED: { bg: "#fee2e2", fg: "#dc2626" },
  LIMITED: { bg: "#fef3c7", fg: "#b45309" },
  REVIEW_REQUIRED: { bg: "#dbeafe", fg: "#1d4ed8" },
};

// 여러 국가에서 규제 대상이면 가장 심각한 것(금지 > 제한 > 검토필요) 기준으로 배지를 정한다
function worstHit(hits: RegulationHit[]): RegulationHit | null {
  let worst: RegulationHit | null = null;
  for (const h of hits) {
    if (!STATUS_PRIORITY[h.allowed_status]) continue;
    if (!worst || STATUS_PRIORITY[h.allowed_status] > STATUS_PRIORITY[worst.allowed_status]) worst = h;
  }
  return worst;
}

function buildTooltip(hits: RegulationHit[]) {
  return hits
    .map((h) => `${h.region}: ${STATUS_LABEL[h.allowed_status] || h.allowed_status}${h.max_percent != null ? ` (기준 ${h.max_percent}%)` : ""} - ${h.issue}`)
    .join("\n");
}

export default function FormulaCorePanel() {
  const auth = useSprint1Auth();
  // 처방 쓰기 권한(Admin/Researcher) - 처방 테이블 RLS(plm_formulas/plm_formula_lines*_write)와 같은 기준.
  // false면 저장/삭제/리비전 생성/BOM 편집 버튼을 숨기고, 훅의 저장 함수도 호출을 거부한다(이중 방어).
  const canWrite = auth.canWriteFormula;
  const canWritePhoto = canWrite;
  const s = useSprint1FormulaCore({ canWrite });
  const formulaPhotoFileRef = useRef<HTMLInputElement | null>(null);
  const [uploadingFormulaPhoto, setUploadingFormulaPhoto] = useState(false);
  async function handleFormulaPhotoPick(file: File) {
    setUploadingFormulaPhoto(true);
    try {
      const jpeg = await convertImageToJpeg(file);
      const url = await uploadFormulaSamplePhoto(jpeg);
      // 함수형 업데이트 사용 - 업로드하는 1~2초 사이에 다른 필드를 수정해도 그 변경이 덮어써지지 않게 한다.
      s.setFormula((prev) => ({ ...prev, image_urls: [...(prev.image_urls || []), url] }));
    } catch (e) {
      setToast({ type: "error", text: e instanceof Error ? e.message : "사진 업로드 오류" });
    } finally {
      setUploadingFormulaPhoto(false);
    }
  }
  function removeFormulaPhoto(url: string) {
    s.setFormula((prev) => ({ ...prev, image_urls: (prev.image_urls || []).filter((u) => u !== url) }));
  }
  const rawInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const [toast, setToast] = useState<ToastState>(null);
  const anchorPos = useAnchorPosition(s.activeRawRow, () => (s.activeRawRow != null ? rawInputRefs.current[s.activeRawRow] : null), s.rawHits);

  // "원료로 처방 검색" 자동완성 드롭다운 위치
  const rawUsageInputRef = useRef<HTMLInputElement | null>(null);
  const rawUsageAnchorPos = useAnchorPosition(s.rawUsageHits.length > 0 ? "open" : null, () => rawUsageInputRef.current, s.rawUsageHits);

  // "원료 정보 변경됨" 배지 클릭 시 뜨는 저장값 vs 최신값 비교 팝오버 - 자동 반영 없음, 확인만 가능
  const [diffPopover, setDiffPopover] = useState<{ lineNo: number; diffs: RawMaterialDiffField[]; onApply: () => void } | null>(null);
  const diffBadgeRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const diffAnchorPos = useAnchorPosition(
    diffPopover?.lineNo ?? null,
    () => (diffPopover ? diffBadgeRefs.current[diffPopover.lineNo] : null),
    diffPopover?.diffs ?? []
  );

  async function handleSaveClick() {
    const result = await s.saveFormula();
    if (!result) return; // 사용자가 BANNED 확인창에서 취소한 경우 - 토스트 없음
    setToast({ type: result.ok ? "success" : "error", text: result.ok ? "저장되었습니다" : `저장 실패: ${result.message}` });
  }

  // "처방 불러오기" 모달 - 원처방/공개처방(일반)/공개처방(건조) 세 탭 공용. 어느 탭에 채울지는
  // useSprint1FormulaCore.loadFormulaFromCode()가 호출 시점의 s.inciBasis를 보고 판단한다.
  const [showLoadModal, setShowLoadModal] = useState(false);
  async function handlePickLoadFormula(formulaCode: string, revision: string) {
    setShowLoadModal(false);
    const result = await s.loadFormulaFromCode(formulaCode, revision);
    setToast({ type: result.ok ? "success" : "error", text: result.message });
  }

  async function handleSaveDisclosure(variant: DisclosureVariant) {
    const result = await s.saveDisclosureBom(variant);
    setToast({ type: result.ok ? "success" : "error", text: result.message });
  }
  async function handleResetDisclosure(variant: DisclosureVariant) {
    const result = await s.resetDisclosureBom(variant);
    if (!result) return; // 확인창 취소
    setToast({ type: result.ok ? "success" : "error", text: result.message });
  }

  // "새 Revision 생성" 인라인 입력 - 처방코드가 바뀔 때만 새 처방이 생기는 것과 동일한 원칙으로,
  // Revision은 이 흐름을 통해서만 새로 만들어지고 직접 수정 저장으로는 새 행이 생기지 않는다.
  const [showNewRevision, setShowNewRevision] = useState(false);
  const [newRevisionDraft, setNewRevisionDraft] = useState("");

  async function handleCreateRevision() {
    const result = await s.createNewRevision(newRevisionDraft);
    setToast({ type: result.ok ? "success" : "error", text: result.ok ? result.message : `Revision 생성 실패: ${result.message}` });
    if (result.ok) {
      setShowNewRevision(false);
      setNewRevisionDraft("");
    }
  }

  function updateFormula(key: string, value: any) {
    s.setFormula({ ...s.formula, [key]: value });
  }

  // requires_public_basis_docs는 Sprint1Formula 타입에 없지만, openFormula()가 DB 행 전체(select("*"))를
  // 그대로 펼쳐 담기 때문에 런타임에는 s.formula에 실려 있다 - 이 파일만 고치는 범위라 여기서만 좁혀 읽는다.
  const requiresPublicBasisDocs = !!(s.formula as { requires_public_basis_docs?: boolean }).requires_public_basis_docs;

  // 문서관리 화면의 "공개처방(일반) 기준으로 발급" 체크박스와 같은 함수/컬럼을 그대로 쓴다. 다른 기본정보
  // 필드처럼 "저장" 버튼을 기다리지 않고 체크 즉시 DB에 반영한다 - 체크해놓고 저장을 깜빡하는 실수 방지.
  async function toggleDocBasisOverride(checked: boolean) {
    if (!canWrite || !s.formula.formula_code || !s.formula.revision) return;
    try {
      await setFormulaDocBasisOverride(s.formula.formula_code, s.formula.revision, checked);
      updateFormula("requires_public_basis_docs", checked);
      // 처방 목록의 "공개처방 전용" 배지도 목록을 다시 불러오지 않고 바로 바뀌게 한다.
      s.updateFormulaInList(s.formula.formula_code, s.formula.revision, { requires_public_basis_docs: checked });
    } catch (e) {
      setToast({ type: "error", text: `설정 실패: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  // BOM 표시 순서: Phase 오름차순 -> 그 안에서 phase_seq 오름차순(없으면 line_no로 대체).
  // s.lines 자체는 건드리지 않고(저장 로직/line_no와 무관), 화면 표시용으로만 정렬한다.
  const sortedLines = sortLinesForDisplay(s.lines);

  // 변경된 원료 정보가 있는 라인 목록 - "변경된 원료정보 일괄 반영" 버튼 노출 여부/개수 표시, 클릭 시 한 번에 반영.
  const outdatedRawLines = sortedLines.filter((line) => {
    const latest = line.raw_code ? s.latestRawDataMap.get(line.raw_code) : undefined;
    return latest && computeRawMaterialDiff(line, latest).length > 0;
  });
  function applyAllRawMaterialUpdates() {
    for (const line of outdatedRawLines) {
      const latest = s.latestRawDataMap.get(line.raw_code!);
      if (latest) s.updateLine(line.line_no, buildRawMaterialSyncPatch(latest));
    }
    setDiffPopover(null);
  }

  // 처방 목록: 처방코드 1개당 1행으로 묶어서 목록이 Revision마다 계속 쌓여 지저분해지는 것을 막는다.
  // s.formulas는 updated_at 내림차순으로 오므로, 각 처방코드의 revisions 배열도 최신순이다.
  // 단, 확정코드가 부여된 Revision은 처방코드가 같아도 서로 다른 개발 건(다른 고객/제품)일 수 있으므로
  // 한 그룹으로 묶지 않고 각각 독립된 행으로 노출한다 - 아직 확정되지 않은(확정코드 없는) Revision들만
  // 기존처럼 하나의 행에 모아서 Revision 선택 드롭다운으로 보여준다. 같은 처방코드 아래 여러 확정 건이
  // 생기는 패턴이 다시 나와도 이 규칙이 자동으로 분리해준다.
  const groupedFormulas = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const f of s.formulas) {
      const g = map.get(f.formula_code);
      if (g) g.push(f);
      else map.set(f.formula_code, [f]);
    }
    const rows: { key: string; rep: any; revisions: any[] }[] = [];
    for (const [code, revisions] of map.entries()) {
      const confirmedRevisions = revisions.filter((r) => r.confirmed_code);
      const draftRevisions = revisions.filter((r) => !r.confirmed_code);
      for (const r of confirmedRevisions) {
        rows.push({ key: `${code}::${r.revision}`, rep: r, revisions: [r] });
      }
      if (draftRevisions.length > 0) {
        rows.push({ key: `${code}::__DRAFT__`, rep: draftRevisions[0], revisions: draftRevisions });
      }
    }
    return rows;
  }, [s.formulas]);
  const [revisionPick, setRevisionPick] = useState<Record<string, string>>({});

  // 진행상태 필터 - 목록에 표시 중인(=현재 선택된 Revision 기준) 진행상태로 좁혀서 본다. "전체"가 기본값.
  const [statusFilter, setStatusFilter] = useState<string>("전체");
  // 베이스 처방 필터 - 진행상태와는 독립적인(어느 진행상태든 베이스 처방일 수 있는) 토글이라 별도 상태로 둔다.
  const [baseOnly, setBaseOnly] = useState(false);
  const rowsWithPickedRevision = useMemo(
    () =>
      groupedFormulas.map(({ key, rep, revisions }) => {
        const pickedRevision = revisionPick[key] ?? rep.revision;
        const pickedRow = revisions.find((r) => r.revision === pickedRevision) || rep;
        return { key, rep, revisions, pickedRevision, pickedRow };
      }),
    [groupedFormulas, revisionPick]
  );
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const { pickedRow } of rowsWithPickedRevision) {
      const st = pickedRow.progress_status || "미지정";
      // "컨펌" 상태는 확정코드가 실제로 부여된 Revision만 센다. 처방코드가 같아서 하나로 묶인 draft
      // 그룹의 대표 Revision이 진행상태만 "컨펌"이고 확정코드는 비어있는 경우까지 세면, 실제로 컨펌된
      // 건과 섞여서 탭 숫자/목록이 서로 안 맞게 보이는 혼선이 생긴다(사용자 확인된 요청).
      if (st === "컨펌" && !pickedRow.confirmed_code) continue;
      counts[st] = (counts[st] || 0) + 1;
    }
    return counts;
  }, [rowsWithPickedRevision]);
  const baseCount = useMemo(
    () => rowsWithPickedRevision.filter(({ pickedRow }) => isBaseFormula(pickedRow.formula_code)).length,
    [rowsWithPickedRevision]
  );

  // 통계 탭 - "그 해에 접수/개발해서 컨펌·생산까지 간 건수"를 보려는 목적이라, 처방코드가 P+연도
  // 형식(extractDevYear가 연도를 뽑아낼 수 있는 것)인 처방만 남긴다("연도 없음은 제외하고 싶다, 해당
  // 연도에 접수/개발·컨펌에 따른 생산을 집계하려는 것"이라는 요청). 이 기준 하나로 베이스 처방
  // (HG-/PP-/SE-/ES-, 애초에 P+연도 형식이 아님)과 그 외 연도를 매길 수 없는 레거시 코드(3HGPA012A,
  // TS6004 등)가 전부 함께 빠진다 - 그래서 "연도별" 표에는 "연도 없음" 행 자체가 더 이상 나타나지
  // 않고, 같은 statsRows를 쓰는 제품유형별 분포/연도×제품유형 교차표/확정률·생산률에도 연도가 있는
  // 처방만 집계된다. rowsWithPickedRevision이 이미 "처방코드 1개당 1행(확정 Revision은 별도 행)"으로
  // 묶어둔 결과라, 통계 탭의 합계는 항상 "연도가 있는 처방 건수"와 일치한다.
  const [showStats, setShowStats] = useState(false);
  const statsRows = useMemo(
    () => rowsWithPickedRevision.filter(({ pickedRow }) => extractDevYear(pickedRow.formula_code) !== null).map(({ pickedRow }) => pickedRow),
    [rowsWithPickedRevision]
  );
  const yearStats = useMemo(() => computeYearStats(statsRows), [statsRows]);
  const productTypeStats = useMemo(() => computeProductTypeStats(statsRows), [statsRows]);
  const yearTypeMatrix = useMemo(() => computeYearProductTypeMatrix(statsRows), [statsRows]);
  const confirmationStats = useMemo(() => computeConfirmationStats(statsRows), [statsRows]);
  const visibleRows = useMemo(() => {
    let rows =
      statusFilter === "전체"
        ? rowsWithPickedRevision
        : rowsWithPickedRevision.filter(({ pickedRow }) => (pickedRow.progress_status || "미지정") === statusFilter);
    // "컨펌" 탭은 확정코드가 실제로 부여된 Revision만 보여준다 - 위 statusCounts와 동일한 기준이라
    // 탭에 표시되는 숫자와 실제로 나열되는 행의 개수가 항상 일치한다.
    if (statusFilter === "컨펌") rows = rows.filter(({ pickedRow }) => !!pickedRow.confirmed_code);
    if (baseOnly) rows = rows.filter(({ pickedRow }) => isBaseFormula(pickedRow.formula_code));
    return rows;
  }, [rowsWithPickedRevision, statusFilter, baseOnly]);

  return (
    <div className="v50-page">
      <section className="v50-hero">
        <div>
          <h1 className="v50-title">처방관리</h1>
          <p className="v50-desc">처방을 등록·수정하고 BOM을 편집하면 합계·원가·전성분이 자동으로 계산됩니다.</p>
        </div>
        <div className="v50-flow">
          {canWrite && (
            <>
              <button onClick={() => { setShowNewRevision(false); setNewRevisionDraft(""); s.newFormula(); }}>신규 처방</button>
              <button onClick={handleSaveClick} disabled={s.loading}>저장</button>
              <button onClick={s.removeFormula} disabled={!s.formula.formula_code || s.loading}>삭제</button>
            </>
          )}
          {/* 처방 목록이 길어져 스크롤이 길어지는 문제 대응 - 처방 기본정보 섹션으로 바로 이동 */}
          <a href="#formula-basic-info">처방 기본정보로 이동</a>
        </div>
      </section>

      <Toast toast={toast} onClose={() => setToast(null)} />

      <p style={{ color: "#2563eb", fontWeight: 900 }}>{s.message}</p>

      <section className="v50-grid-4" style={{ marginBottom: 18 }}>
        <Kpi label="총합" value={`${s.total}%`} hint={s.total === 100 ? "정상" : "100% 보정 필요"} />
        <Kpi label="예상원가" value={`${s.cost.toLocaleString()}원`} hint="kg 기준" />
        <Kpi label="원료수" value={`${s.lines.length}개`} hint="BOM Line" />
        <Kpi label="상태" value={s.formula.status || "DRAFT"} hint="처방 상태" />
      </section>

      <section className="v50-panel" style={{ marginBottom: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ margin: 0 }}>처방 목록</h2>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="v50-button-light" onClick={() => setShowStats((v) => !v)}>
              {showStats ? "목록 보기" : "통계 보기"}
            </button>
            <button className="v50-button-light" onClick={() => s.loadFormulas()} disabled={s.loading}>
              {s.loading ? "새로고침 중…" : "새로고침"}
            </button>
          </div>
        </div>

        {showStats ? (
          <FormulaStatsSection
            yearStats={yearStats}
            productTypeStats={productTypeStats}
            matrix={yearTypeMatrix}
            confirmationStats={confirmationStats}
          />
        ) : (
        <>
        <div style={{ display: "flex", gap: 8, marginBottom: 12, marginTop: 12 }}>
          <input className="v50-input" value={s.keyword} onChange={(e) => s.setKeyword(e.target.value)} placeholder="처방코드, 처방명, 고객사, 확정코드 검색" />
          <button className="v50-button" onClick={() => s.loadFormulas()}>검색</button>
        </div>

        {/* 원료로 처방 검색 - 원료코드/원료명을 입력하면 자동완성 + 원료명/성분을 보여주고, 함량(선택)을
            같이 입력하면 그 원료가 그 함량 그대로 쓰인 처방만 아래 결과에 나열한다. */}
        <div style={{ borderTop: "1px dashed #e2e8f0", paddingTop: 12, marginBottom: 12 }}>
          <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>원료로 처방 검색</div>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", flexWrap: "wrap" }}>
            <div style={{ position: "relative", flex: "1 1 260px" }}>
              <input
                ref={rawUsageInputRef}
                className="v50-input"
                value={s.rawUsageKeyword}
                onChange={(e) => s.searchRawUsageOptions(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && s.runRawUsageSearch()}
                placeholder="원료코드 또는 원료명 검색"
              />
              {s.rawUsageSearchLoading && <span style={{ fontSize: 11, color: "#94a3b8" }}>검색 중…</span>}
              {rawUsageAnchorPos && s.rawUsageHits.length > 0 &&
                createPortal(
                  <SearchDropdown
                    hits={s.rawUsageHits}
                    pos={rawUsageAnchorPos}
                    keyExtractor={(raw: any) => raw.raw_code}
                    onPick={(raw: any) => s.pickRawUsageMaterial(raw)}
                    renderItem={(raw: any) => (
                      <div>
                        <b>{raw.raw_name}</b>{" "}
                        <span style={{ color: "#64748b" }}>{raw.raw_code}</span>
                      </div>
                    )}
                  />,
                  document.body
                )}
            </div>
            <input
              className="v50-input"
              style={{ width: 140 }}
              type="number"
              step="0.0001"
              value={s.rawUsagePercentage}
              onChange={(e) => s.setRawUsagePercentage(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && s.runRawUsageSearch()}
              placeholder="함량(%) (선택)"
            />
            <button className="v50-button" onClick={() => s.runRawUsageSearch()} disabled={s.rawUsageSearching}>
              {s.rawUsageSearching ? "검색 중…" : "검색"}
            </button>
          </div>
          {s.rawUsageSelected && (
            <div style={{ fontSize: 12, color: "#334155", marginTop: 8 }}>
              <b>{s.rawUsageSelected.raw_name}</b> ({s.rawUsageSelected.raw_code})
              {s.rawUsageComponents.length > 0 && (
                <div style={{ color: "#64748b", marginTop: 2 }}>
                  전성분: {[...s.rawUsageComponents]
                    .sort((a: any, b: any) => Number(b.composition_percent || 0) - Number(a.composition_percent || 0))
                    .map((c: any) => {
                      const name = c.inci_kr || c.inci_en || c.component_name_kr || c.component_name_en || "";
                      if (!name) return null;
                      const pct = c.composition_percent != null && c.composition_percent !== "" ? `${Number(c.composition_percent)}%` : "";
                      return pct ? `${name}(${pct})` : name;
                    })
                    .filter(Boolean)
                    .join(", ")}
                </div>
              )}
            </div>
          )}
          {s.rawUsageMessage && <p style={{ color: "#2563eb", fontWeight: 700, fontSize: 13, marginTop: 6 }}>{s.rawUsageMessage}</p>}
          {s.rawUsageResults.length > 0 && (
            <div className="v50-table-wrap" style={{ marginTop: 8 }}>
              <table className="v50-table">
                <thead><tr><th>처방코드</th><th>확정코드</th><th>처방명</th><th>Revision</th><th>담당 연구원</th><th>함량(%)</th><th>열기</th></tr></thead>
                <tbody>
                  {s.rawUsageResults.map((r) => (
                    <tr key={`${r.formula_code}-${r.revision}-${r.line_no}`}>
                      <td>{r.formula_code}</td><td>{r.confirmed_code || "-"}</td><td>{r.formula_name}</td>
                      <td>{r.revision}</td><td>{r.assigned_researcher || "-"}</td><td>{r.percentage}%</td>
                      <td><button className="v50-button-light" onClick={() => { setShowNewRevision(false); setNewRevisionDraft(""); s.openRawUsageResult(r); }}>열기</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* 진행상태 필터 - 각 처방은 현재 선택된 Revision의 진행상태 기준으로 걸러진다 */}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
          <button
            type="button"
            className={statusFilter === "전체" ? "v50-button" : "v50-button-light"}
            onClick={() => setStatusFilter("전체")}
          >
            전체 ({rowsWithPickedRevision.length})
          </button>
          {PROGRESS_STATUSES.map((st) => (
            <button
              key={st}
              type="button"
              className={statusFilter === st ? "v50-button" : "v50-button-light"}
              onClick={() => setStatusFilter(st)}
            >
              {st} ({statusCounts[st] || 0})
            </button>
          ))}
          {statusCounts["미지정"] > 0 && (
            <button
              type="button"
              className={statusFilter === "미지정" ? "v50-button" : "v50-button-light"}
              onClick={() => setStatusFilter("미지정")}
            >
              미지정 ({statusCounts["미지정"]})
            </button>
          )}
          {/* 진행상태 필터와는 별개의 토글 - 어느 진행상태를 보고 있든 그 안에서 베이스 처방(HG-/PP-/SE-/ES-)만
              더 좁혀 볼 수 있다. 구분을 위해 여백과 얇은 구분선을 둔다. */}
          <span style={{ width: 1, background: "#e2e8f0", margin: "2px 4px" }} />
          <button
            type="button"
            className={baseOnly ? "v50-button" : "v50-button-light"}
            onClick={() => setBaseOnly((v) => !v)}
            title="처방코드가 HG-/PP-/SE-/ES-로 시작하는 베이스(공용) 처방만 보기"
          >
            베이스 처방만 ({baseCount})
          </button>
        </div>

        <div className="v50-table-wrap">
          <table className="v50-table">
            <thead><tr><th>처방코드</th><th>확정코드</th><th>처방명</th><th>고객사</th><th>담당 연구원</th><th>Revision</th><th>진행상태</th><th>총합</th><th>원가</th><th>열기</th></tr></thead>
            <tbody>
              {visibleRows.length === 0 && (
                <tr><td colSpan={10} style={{ color: "#94a3b8" }}>
                  {baseOnly ? "해당 조건의 베이스 처방이 없습니다." : "해당 진행상태의 처방이 없습니다."}
                </td></tr>
              )}
              {visibleRows.map(({ key, rep, revisions, pickedRevision, pickedRow }) => {
                return (
                <tr key={key}>
                  <td>{rep.formula_code}</td><td>{rep.confirmed_code || "-"}</td>
                  <td>
                    {rep.formula_name}
                    {pickedRow.requires_public_basis_docs && (
                      <span className="v50-badge warn" style={{ marginLeft: 6 }} title="서류는 공개처방(일반) 기준으로 발급해야 하는 예외 처방">
                        공개처방 전용
                      </span>
                    )}
                  </td>
                  {/* 고객사/담당 연구원은 처방 기본정보(customer/assigned_researcher)에서 그대로 가져온다 -
                      현재 선택된 Revision 기준으로 보여준다(Revision마다 값이 다를 수 있음) */}
                  <td>{pickedRow.customer || "-"}</td>
                  <td>{pickedRow.assigned_researcher || "-"}</td>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <select
                        className="v50-input"
                        style={{ width: "auto" }}
                        value={pickedRevision}
                        onChange={(e) => setRevisionPick((prev) => ({ ...prev, [key]: e.target.value }))}
                      >
                        {revisions.map((r) => <option key={r.revision} value={r.revision}>{r.revision}</option>)}
                      </select>
                      {revisions.length > 1 && <span style={{ color: "#64748b", fontSize: 12 }}>({revisions.length}개)</span>}
                    </div>
                  </td>
                  <td>
                    {pickedRow.progress_status ? (
                      <span className={`v50-badge ${PROGRESS_STATUS_BADGE_CLASS[pickedRow.progress_status] || ""}`}>
                        {pickedRow.progress_status}
                      </span>
                    ) : (
                      <span style={{ color: "#94a3b8" }}>-</span>
                    )}
                  </td>
                  <td>{pickedRow.total_percent}%</td><td>{Number(pickedRow.estimated_cost_per_kg || 0).toLocaleString()}</td>
                  <td><button className="v50-button-light" onClick={() => { setShowNewRevision(false); setNewRevisionDraft(""); s.openFormula(pickedRow); }}>열기</button></td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
        )}
      </section>

      <section className="v50-panel" id="formula-basic-info">
        <h2>처방 기본정보</h2>
        <div className="v50-grid-2">
          <Input label="처방코드" value={s.formula.formula_code} onChange={(v) => updateFormula("formula_code", v)} />
          <Input label="확정코드" value={s.formula.confirmed_code} onChange={(v) => updateFormula("confirmed_code", v)} />
          <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
            Revision
            {s.selected ? (
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input className="v50-input" value={s.formula.revision || ""} disabled style={{ background: "#f1f5f9", color: "#64748b" }} />
                {canWrite && <button type="button" className="v50-button-light" onClick={() => setShowNewRevision((v) => !v)}>새 Revision 생성</button>}
              </div>
            ) : (
              <input className="v50-input" value={s.formula.revision || ""} onChange={(e) => updateFormula("revision", e.target.value)} />
            )}
          </label>
          <Input label="처방명" value={s.formula.formula_name} onChange={(v) => updateFormula("formula_name", v)} />
          <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
            제품명 (컨펌 후 확정)
            <input className="v50-input" value={s.formula.product_name || ""} onChange={(e) => updateFormula("product_name", e.target.value)} placeholder="처방 컨펌 후 확정된 제품명 - 원료발주가처방에 사용" />
          </label>
          <ProductTypeField value={s.formula.product_type} onChange={(v) => updateFormula("product_type", v)} />
          <Input label="고객사" value={s.formula.customer} onChange={(v) => updateFormula("customer", v)} />
          <Input label="담당 연구원" value={s.formula.assigned_researcher} onChange={(v) => updateFormula("assigned_researcher", v)} />
          <Input label="출시국가" value={s.formula.target_country} onChange={(v) => updateFormula("target_country", v)} />
          <Select label="개발형태" value={s.formula.development_type} options={DEVELOPMENT_TYPES} onChange={(v) => updateFormula("development_type", v)} placeholder="선택 안 함" />
          <Select label="진행상태" value={s.formula.progress_status} options={PROGRESS_STATUSES} onChange={(v) => updateFormula("progress_status", v)} />
          <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
            제품 사용유형
            <select className="v50-input" value={s.formula.exposure_type || ""} onChange={(e) => updateFormula("exposure_type", e.target.value)}>
              <option value="">선택 안 함</option>
              <option value="LEAVE_ON">Leave-on</option>
              <option value="RINSE_OFF">Rinse-off</option>
            </select>
          </label>
          <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
            대상 시장
            <select className="v50-input" value={s.formula.target_market || ""} onChange={(e) => updateFormula("target_market", e.target.value)}>
              <option value="">선택 안 함 (기본 KR)</option>
              <option value="KR">한국</option>
              <option value="EU">EU</option>
              <option value="UK">영국</option>
            </select>
          </label>
          <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
            실측 수분율(%) (건조 후 전성분 계산용)
            <DecimalInput className="v50-input" value={s.formula.measured_moisture_percent ?? null} blankOnZero={false}
              onChange={(v) => updateFormula("measured_moisture_percent", v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null)} />
          </label>
          <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
            코팅두께(㎜)
            <DecimalInput className="v50-input" value={s.formula.coating_thickness_mm ?? null} blankOnZero={false}
              onChange={(v) => updateFormula("coating_thickness_mm", v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null)} />
          </label>
          <Input label="칼선정보" value={s.formula.cutting_line_info} onChange={(v) => updateFormula("cutting_line_info", v)} />
          {COMPONENT_CRITERIA.map((c) => (
            <ComponentCriteriaField
              key={c.codeKey}
              label={c.label}
              code={s.formula[c.codeKey] || ""}
              weight={s.formula[c.weightKey] ?? null}
              onCodeChange={(v) => updateFormula(c.codeKey, v)}
              onWeightChange={(v) => updateFormula(c.weightKey, v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null)}
              // 코드와 중량을 한 번에 반영 - updateFormula를 두 번 부르면 둘 다 같은 s.formula에서 펼쳐져서
              // 먼저 넣은 코드가 두 번째 호출에 덮여 사라진다.
              onPick={(m) => s.setFormula({ ...s.formula, [c.codeKey]: m.material_code, [c.weightKey]: m.weight_10x10cm ?? null })}
            />
          ))}
        </div>

        {canWrite && s.selected && (
          <div style={{ marginTop: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, color: "#b45309", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={requiresPublicBasisDocs}
                onChange={(e) => toggleDocBasisOverride(e.target.checked)}
              />
              이 처방은 서류를 공개처방(일반) 기준으로 발급 (제조는 원처방 유지, 예외 처방)
            </label>
            <p style={{ color: "#94a3b8", fontSize: 12, margin: "4px 0 0" }}>
              체크 즉시 저장됩니다(아래 &quot;저장&quot; 버튼과 무관). 문서관리 화면에서 이 처방의 서류 발급 시 경고가 함께 표시됩니다.
            </p>
          </div>
        )}

        <div style={{ marginTop: 10 }}>
          <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>샘플 사진 (전달받은 실물 샘플)</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {(s.formula.image_urls || []).map((url) => (
              <div key={url} style={{ position: "relative" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="샘플 사진" style={{ width: 84, height: 84, objectFit: "cover", borderRadius: 6, border: "1px solid #cbd5e1" }} />
                {canWritePhoto && (
                  <button type="button" onClick={() => removeFormulaPhoto(url)}
                    style={{ position: "absolute", top: -6, right: -6, width: 20, height: 20, borderRadius: "50%", border: "none", background: "#dc2626", color: "white", cursor: "pointer", fontSize: 11 }}>
                    ×
                  </button>
                )}
              </div>
            ))}
            {canWritePhoto && (
              <>
                <button type="button" className="v50-button-light" onClick={() => formulaPhotoFileRef.current?.click()} disabled={uploadingFormulaPhoto}>
                  {uploadingFormulaPhoto ? "업로드 중…" : "+ 사진 추가"}
                </button>
                <input ref={formulaPhotoFileRef} type="file" accept="image/*" style={{ display: "none" }}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFormulaPhotoPick(f); e.target.value = ""; }} />
              </>
            )}
          </div>
        </div>

        {canWrite && showNewRevision && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10, padding: 10, background: "#eff6ff", borderRadius: 10 }}>
            <span style={{ fontWeight: 800, fontSize: 13 }}>새 Revision 값</span>
            <input className="v50-input" style={{ maxWidth: 200 }} placeholder="예: V2" value={newRevisionDraft} onChange={(e) => setNewRevisionDraft(e.target.value)} />
            <button className="v50-button" onClick={handleCreateRevision} disabled={s.loading}>생성</button>
            <button className="v50-button-light" onClick={() => { setShowNewRevision(false); setNewRevisionDraft(""); }}>취소</button>
            <span style={{ color: "#64748b", fontSize: 12 }}>현재 화면의 처방 정보와 BOM을 그대로 복사해 새 Revision으로 저장합니다.</span>
          </div>
        )}
        <label style={{ display: "grid", gap: 6, fontWeight: 800, marginTop: 10 }}>컨셉/클레임
          <textarea className="v50-textarea" value={s.formula.claim || ""} onChange={(e) => updateFormula("claim", e.target.value)} />
        </label>
      </section>

      <section className="v50-panel">
        <h2>자동 전성분</h2>
        <p style={{ color: "#64748b", fontSize: 13, marginTop: -8, marginBottom: 10 }}>
          복합원료(premix)는 구성성분으로 전개하고, 동일 INCI는 합산하여 함량 내림차순으로 표시합니다. (문서관리 전성분표와 동일한 로직)
        </p>
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          <button className={s.inciBasis === "MIX" ? "v50-button" : "v50-button-light"} onClick={() => s.setInciBasis("MIX")}>원처방</button>
          {/* 공개처방(일반)은 원처방과 계산 로직이 완전히 동일(MIX 기준) - 문서관리에서 별도 문서로
              생성·추적하기 위한 라벨일 뿐, 이 미리보기 화면에서는 원처방과 같은 값을 보여준다. */}
          <button className={s.inciBasis === "PUBLIC" ? "v50-button" : "v50-button-light"} onClick={() => s.setInciBasis("PUBLIC")}>공개처방(일반)</button>
          <button className={s.inciBasis === "DRY" ? "v50-button" : "v50-button-light"} onClick={() => s.setInciBasis("DRY")}>공개처방(건조)</button>
        </div>
        {s.dryInciError && <p style={{ color: "#b45309", fontWeight: 700 }}>{s.dryInciError}</p>}
        <p style={{ lineHeight: 1.8 }}>
          {(() => {
            if (s.dryInciError) return null;
            const entries = s.mergedInciRows.filter((row) => row.inci_kr || row.inci_en);
            if (entries.length === 0) return "BOM 원료를 추가하면 자동 생성됩니다.";
            return entries.map((row, i) => {
              const name = row.inci_kr || row.inci_en;
              const hits = (row.sourceLineNos || []).flatMap((ln) => s.lineWarnings[ln] || []);
              const worst = worstHit(hits);
              const color = worst?.allowed_status === "BANNED" ? "#dc2626" : worst?.allowed_status === "LIMITED" ? "#b45309" : undefined;
              return (
                <span key={`${row.inci_en}|${row.inci_kr}|${row.cas_no}|${i}`} style={color ? { color, fontWeight: 700 } : undefined}>
                  {name}{i < entries.length - 1 ? ", " : ""}
                </span>
              );
            });
          })()}
        </p>
      </section>

      {s.inciBasis === "MIX" && (
      <section className="v50-panel">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <h2 style={{ margin: 0 }}>BOM 편집</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 13, fontWeight: 800, color: Math.abs(s.total - 100) < 0.01 ? "#16a34a" : "#dc2626" }}>
              합계 {s.total}%
            </span>
            {canWrite && <button type="button" className="v50-button-light" onClick={() => setShowLoadModal(true)}>처방 불러오기</button>}
            {canWrite && s.waterLine && s.waterFillPercentage != null && (
              <span style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, background: "#eff6ff", padding: "4px 8px", borderRadius: 8 }}>
                <span style={{ color: "#1d4ed8" }}>
                  정제수 to 100: <b>{s.waterFillPercentage}%</b>
                </span>
                <button type="button" className="v50-button-light" style={{ padding: "2px 8px", fontSize: 11 }}
                  onClick={s.applyWaterFillPercentage} title="정제수 라인 함량을 이 값으로 채웁니다">
                  적용
                </button>
              </span>
            )}
            {canWrite && outdatedRawLines.length > 0 && (
              <button
                type="button"
                className="v50-button-light"
                style={{ background: "#fef3c7", color: "#d97706", fontWeight: 700 }}
                onClick={applyAllRawMaterialUpdates}
                title="원료관리에서 변경된 원료 정보를 이 처방의 모든 라인에 한 번에 반영합니다"
              >
                ⚠ 변경된 원료정보 일괄 반영 ({outdatedRawLines.length})
              </button>
            )}
            {canWrite && <button className="v50-button-light" onClick={s.addLine}>+ 라인 추가</button>}
            {/* 삭제 버튼이 테이블 각 행 우측 끝에 있어, 저장 버튼을 테이블 바로 아래 우측에 두면
                같은 위치(마지막 줄 삭제 버튼 바로 아래)로 겹쳐서 실수로 삭제를 누르는 문제가 있었음.
                삭제 컬럼과 겹치지 않도록 저장 버튼을 테이블 상단(이 헤더 줄)으로 옮김. */}
            {canWrite && <button className="v50-button" onClick={handleSaveClick} disabled={s.loading}>저장</button>}
          </div>
        </div>
        <p style={{ color: "#64748b", fontSize: 13 }}>원료명 칸에 입력하면 검색 결과가 뜨고, 선택하면 INCI·단가가 자동으로 채워집니다. 최종 반영은 "저장" 버튼을 눌러야 합니다.</p>
        <div className="v50-table-wrap">
          <table className="v50-table bom-lines-table">
            <colgroup>
              <col className="col-no" /><col className="col-phase" /><col className="col-seq" />
              <col className="col-rawcode" /><col className="col-rawname" /><col className="col-percent" />
              <col className="col-price" /><col className="col-cost" /><col className="col-moq" /><col className="col-new" /><col className="col-reg" /><col className="col-del" />
            </colgroup>
            <thead><tr><th>No</th><th>Phase</th><th>순번</th><th>원료코드</th><th>원료명</th><th>함량%</th><th>단가</th><th>원가</th><th>MOQ</th><th>신규</th><th>규제</th><th>삭제</th></tr></thead>
            <tbody>
              {sortedLines.map((line, idx) => {
                const phase = line.phase || "A";
                const isFirstInPhase = idx === 0 || (sortedLines[idx - 1].phase || "A") !== phase;
                const isLastInPhase = idx === sortedLines.length - 1 || (sortedLines[idx + 1].phase || "A") !== phase;
                return (
                <tr key={line.line_no}>
                  <td>{line.line_no}</td>
                  <td><input className="v50-input" style={{ width: 56 }} value={line.phase || "A"} onChange={(e) => s.updateLine(line.line_no, { phase: e.target.value })} /></td>
                  <td>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <span style={{ fontSize: 12, color: "#64748b", minWidth: 14, textAlign: "center" }}>{line.phase_seq ?? "-"}</span>
                      <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                        <button type="button" className="v50-button-light" style={{ padding: "0 5px", fontSize: 10, lineHeight: "14px" }}
                          disabled={isFirstInPhase} onClick={() => s.moveLinePhaseSeq(line.line_no, "up")}>▲</button>
                        <button type="button" className="v50-button-light" style={{ padding: "0 5px", fontSize: 10, lineHeight: "14px" }}
                          disabled={isLastInPhase} onClick={() => s.moveLinePhaseSeq(line.line_no, "down")}>▼</button>
                      </div>
                    </div>
                  </td>
                  <td>{line.raw_code || "-"}</td>
                  <td>
                    {(() => {
                      const latest = line.raw_code ? s.latestRawDataMap.get(line.raw_code) : undefined;
                      const diffs = computeRawMaterialDiff(line, latest);
                      return (
                        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                          <input className="v50-input" ref={(el) => { rawInputRefs.current[line.line_no] = el; }}
                            value={line.raw_name || ""} placeholder="원료명 검색"
                            onChange={(e) => s.searchRawForLine(line.line_no, e.target.value)}
                            style={{ flex: 1, ...(latest?.is_caution ? { color: "#dc2626", fontWeight: 700 } : undefined) }}
                            title={latest?.is_caution ? (latest.caution_note || "주의 원료") : undefined} />
                          {diffs.length > 0 && (
                            <button
                              type="button"
                              ref={(el) => { diffBadgeRefs.current[line.line_no] = el; }}
                              onClick={() => setDiffPopover({
                                lineNo: line.line_no,
                                diffs,
                                onApply: () => s.updateLine(line.line_no, buildRawMaterialSyncPatch(latest)),
                              })}
                              title={`원료 정보 변경됨: ${diffs.map((d) => d.label).join(", ")}`}
                              style={{
                                border: "none", background: "#fef3c7", color: "#d97706", fontWeight: 700,
                                fontSize: 11, borderRadius: 6, padding: "3px 6px", cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0,
                              }}
                            >
                              ⚠ 원료 정보 변경됨
                            </button>
                          )}
                        </div>
                      );
                    })()}
                    {s.activeRawRow === line.line_no && s.rawSearchLoading && (
                      <span style={{ fontSize: 11, color: "#94a3b8" }}>검색 중…</span>
                    )}
                    {s.activeRawRow === line.line_no && s.rawHits.length > 0 && anchorPos &&
                      createPortal(
                        <SearchDropdown
                          hits={s.rawHits}
                          onPick={s.pickRawForLine}
                          pos={anchorPos}
                          keyExtractor={(raw: any) => raw.raw_code}
                          renderItem={(raw: any) => (
                            <div title={raw.is_caution ? (raw.caution_note || "주의 원료") : undefined}>
                              <span style={{ color: "#94a3b8", fontFamily: "monospace", fontSize: 12 }}>{raw.raw_code || "-"}</span>{" "}
                              <b style={raw.is_caution ? { color: "#dc2626" } : undefined}>{raw.raw_name}{raw.is_caution && " ⚠"}</b>{" "}
                              <span style={{ color: "#64748b" }}>{raw.trade_name || raw.inci_en || raw.inci_kr || "-"}</span>
                              <span style={{ color: "#16a34a", marginLeft: 8 }}>{Number(raw.unit_price || 0).toLocaleString()}원/kg</span>
                            </div>
                          )}
                        />,
                        document.body
                      )}
                    {/* 복합원료(구성성분이 등록된 원료)를 선택하면 그 안의 전성분을 텍스트로 바로 보여준다 -
                        문서를 따로 열지 않아도 BOM 편집 화면에서 바로 내용물을 확인할 수 있게 하기 위함. */}
                    {line.raw_code && (() => {
                      const comps = s.rawComponentsMap.get(line.raw_code) || [];
                      if (comps.length === 0) return null;
                      const text = [...comps]
                        .sort((a, b) => Number(b.composition_percent || 0) - Number(a.composition_percent || 0))
                        .map((c) => {
                          const name = c.inci_kr || c.inci_en || c.component_name_kr || c.component_name_en || "";
                          if (!name) return null;
                          const pct = c.composition_percent != null && c.composition_percent !== "" ? `${Number(c.composition_percent)}%` : "";
                          return pct ? `${name}(${pct})` : name;
                        })
                        .filter(Boolean)
                        .join(", ");
                      return text ? (
                        <div style={{ fontSize: 11, color: "#64748b", marginTop: 4, lineHeight: 1.5 }}>
                          전성분: {text}
                        </div>
                      ) : null;
                    })()}
                  </td>
                  <td><input className="v50-input bom-percent-input" style={{ width: 96 }} type="number" step="0.0001" value={line.percentage ?? 0} onChange={(e) => s.updateLine(line.line_no, { percentage: e.target.value })} /></td>
                  <td>{Number(line.unit_price || 0).toLocaleString()}</td>
                  <td>{Number(line.cost_per_kg || 0).toLocaleString()}</td>
                  <td>{line.moq || "-"}</td>
                  <td style={{ textAlign: "center" }}>
                    <input
                      type="checkbox"
                      checked={!!line.is_new_material}
                      onChange={(e) => s.updateLine(line.line_no, { is_new_material: e.target.checked })}
                      title="원료발주가처방 생성 시 이 원료의 신규 체크가 자동으로 켜집니다"
                    />
                  </td>
                  <td>
                    {(() => {
                      const hits = s.lineWarnings[line.line_no] || [];
                      const worst = worstHit(hits);
                      if (!worst) return null;
                      const color = STATUS_COLOR[worst.allowed_status];
                      return (
                        <span title={buildTooltip(hits)} style={{
                          display: "inline-block", fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999,
                          background: color.bg, color: color.fg, whiteSpace: "nowrap", cursor: "default",
                        }}>
                          {STATUS_LABEL[worst.allowed_status]}
                        </span>
                      );
                    })()}
                  </td>
                  <td>{canWrite && <button className="v50-button-light" onClick={() => s.removeLine(line.line_no)}>삭제</button>}</td>
                </tr>
                );
              })}
              {s.lines.length === 0 && <tr><td colSpan={12}>"+ 라인 추가"로 원료 라인을 만들고 원료명을 검색하세요.</td></tr>}
            </tbody>
            {s.lines.length > 0 && (
              <tfoot>
                <tr style={{ fontWeight: 800, background: "#f8fafc" }}>
                  <td colSpan={5}>합계</td>
                  <td>{s.total}%</td>
                  <td></td>
                  <td>{s.cost.toLocaleString()}원</td>
                  <td></td>
                  <td colSpan={2}></td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>
      )}

      {s.inciBasis !== "MIX" && (
        <DisclosureBomSection
          variant={s.inciBasis as DisclosureVariant}
          lines={s.inciBasis === "PUBLIC" ? s.publicLines : s.dryLines}
          mixLines={s.lines}
          customized={s.inciBasis === "PUBLIC" ? s.publicCustomized : s.dryCustomized}
          loading={s.disclosureLoading}
          regulationRules={s.regulationRules}
          onAddLine={() => s.addDisclosureLine(s.inciBasis as DisclosureVariant)}
          onUpdateLine={(lineNo, patch) => s.updateDisclosureLine(s.inciBasis as DisclosureVariant, lineNo, patch)}
          onRemoveLine={(lineNo) => s.removeDisclosureLine(s.inciBasis as DisclosureVariant, lineNo)}
          onMoveLine={(lineNo, direction) => s.moveDisclosureLinePhaseSeq(s.inciBasis as DisclosureVariant, lineNo, direction)}
          onSave={() => handleSaveDisclosure(s.inciBasis as DisclosureVariant)}
          onReset={() => handleResetDisclosure(s.inciBasis as DisclosureVariant)}
          onOpenLoadModal={() => setShowLoadModal(true)}
          canWrite={canWrite}
        />
      )}

      {canWrite && showLoadModal && (
        <FormulaLoadModal onClose={() => setShowLoadModal(false)} onPick={handlePickLoadFormula} />
      )}

      {diffPopover && diffAnchorPos &&
        createPortal(
          <RawMaterialDiffPopover
            diffs={diffPopover.diffs}
            pos={diffAnchorPos}
            onClose={() => setDiffPopover(null)}
            onApply={() => { diffPopover.onApply(); setDiffPopover(null); }}
          />,
          document.body
        )}
    </div>
  );
}

// "원료 정보 변경됨" 배지 클릭 시 뜨는 저장값 vs 최신값 비교 팝오버. "적용"을 누르면 이 라인의 스냅샷
// 필드가 원료관리의 최신 값으로 즉시 바뀐다(화면 상태만 - 최종 반영은 여전히 "저장" 버튼을 눌러야 함).
function RawMaterialDiffPopover({
  diffs, pos, onClose, onApply,
}: {
  diffs: RawMaterialDiffField[];
  pos: { left: number; width: number; top?: number; bottom?: number };
  onClose: () => void;
  onApply: () => void;
}) {
  return (
    <div
      style={{
        position: "fixed", zIndex: 1000, left: pos.left, width: Math.max(pos.width, 340), top: pos.top, bottom: pos.bottom,
        background: "white", border: "1px solid #cbd5e1", borderRadius: 10, boxShadow: "0 8px 24px rgba(0,0,0,0.16)", padding: 14,
      }}
    >
      <div style={{ fontWeight: 800, marginBottom: 8, color: "#d97706" }}>⚠ 원료 정보 변경됨</div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr style={{ borderBottom: "1px solid #e2e8f0" }}>
            <th style={{ textAlign: "left", padding: "4px 6px" }}>항목</th>
            <th style={{ textAlign: "left", padding: "4px 6px" }}>저장값</th>
            <th style={{ textAlign: "left", padding: "4px 6px" }}>최신값</th>
          </tr>
        </thead>
        <tbody>
          {diffs.map((d) => (
            <tr key={d.key} style={{ borderBottom: "1px solid #f1f5f9" }}>
              <td style={{ padding: "4px 6px", fontWeight: 700 }}>{d.label}</td>
              <td style={{ padding: "4px 6px", color: "#64748b" }}>{d.saved}</td>
              <td style={{ padding: "4px 6px", color: "#d97706", fontWeight: 700 }}>{d.latest}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
        <button type="button" className="v50-button-light" onClick={onClose}>닫기</button>
        <button type="button" className="v50-button" onClick={onApply}>최신값 적용</button>
      </div>
    </div>
  );
}

// 부자재 관리기준 3개 - 라벨은 생산관리 "연구_수용성 HG"와 동일하게 맞춘다.
const COMPONENT_CRITERIA = [
  { label: "관리기준1 (필름1)", codeKey: "component1_material_code", weightKey: "component1_material_weight" },
  { label: "관리기준2 (원단)", codeKey: "component2_material_code", weightKey: "component2_material_weight" },
  { label: "관리기준3 (필름2)", codeKey: "component3_material_code", weightKey: "component3_material_weight" },
] as const;

// 부자재코드(자동완성) + 10x10cm 중량 입력. 드롭다운에서 고르지 않고 코드를 직접 타이핑/붙여넣기만 해도,
// 그 코드가 plm_materials에 있으면 아래에 부자재명을 보여준다(BOM 표의 "전성분: ..." 표시와 같은 패턴).
// 없는 코드면 아무것도 표시하지 않는다.
function ComponentCriteriaField({ label, code, weight, onCodeChange, onWeightChange, onPick }: {
  label: string;
  code: string;
  weight: number | null;
  onCodeChange: (v: string) => void;
  onWeightChange: (v: string) => void;
  onPick: (m: { material_code: string; weight_10x10cm?: number | null }) => void;
}) {
  // 조회 결과를 "어떤 코드로 조회했는지"와 함께 들고 있다가, 지금 입력값과 같을 때만 보여준다 -
  // 코드를 지우거나 바꿨을 때 effect 안에서 동기적으로 state를 비우지 않아도 이전 이름이 남지 않는다.
  const [lookup, setLookup] = useState<{ code: string; name: string } | null>(null);
  const trimmed = code.trim();

  useEffect(() => {
    if (!trimmed) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const m = await fetchMaterialByCode(trimmed);
        if (!cancelled) setLookup(m?.material_name ? { code: trimmed, name: m.material_name } : null);
      } catch {
        // 없는 코드(.single() 0행 오류) 등 - 에러는 띄우지 않고 표시만 안 한다.
        if (!cancelled) setLookup(null);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmed]);

  const materialName = trimmed && lookup && lookup.code === trimmed ? lookup.name : "";

  return (
    <div style={{ display: "grid", gap: 6 }}>
      <label style={{ fontWeight: 800 }}>{label}</label>
      <div style={{ display: "flex", gap: 8 }}>
        <MaterialCodeAutocompleteInput value={code} onChange={onCodeChange} onPick={onPick} />
        <DecimalInput className="v50-input" placeholder="중량" style={{ width: 100 }} value={weight} blankOnZero={false} onChange={onWeightChange} />
      </div>
      {materialName && <div style={{ fontSize: 11, color: "#64748b" }}>부자재명: {materialName}</div>}
    </div>
  );
}

function Input({ label, value, onChange }: { label: string; value?: string; onChange: (v: string) => void }) {
  return <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>{label}<input className="v50-input" value={value || ""} onChange={(e) => onChange(e.target.value)} /></label>;
}

function Select({ label, value, options, onChange, placeholder }: { label: string; value?: string; options: string[]; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label style={{ display: "grid", gap: 6, fontWeight: 800 }}>
      {label}
      <select className="v50-input" value={value || ""} onChange={(e) => onChange(e.target.value)}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <article className="v50-card">
      <div className="v50-kpi-label">{label}</div>
      <div className="v50-kpi-value">{value}</div>
      <div style={{ color: "#64748b", fontSize: 13, marginTop: 6 }}>{hint}</div>
    </article>
  );
}

function fmtPct(n: number) {
  return `${n.toFixed(1)}%`;
}

// "처방관리 > 통계" - 처방코드(P+연도)/확정코드(컨펌 여부)/제품유형 세 기준을 조합한 통계. 화면에 이미
// 불러와둔 처방 목록(전체 탭과 같은 모수)을 그대로 집계하므로 별도 DB 조회가 없다.
function FormulaStatsSection({
  yearStats, productTypeStats, matrix, confirmationStats,
}: {
  yearStats: CountStat[];
  productTypeStats: CountStat[];
  matrix: YearProductTypeMatrix;
  confirmationStats: ConfirmationStatsResult;
}) {
  return (
    <div style={{ marginTop: 12 }}>
      <p className="v50-desc" style={{ marginBottom: 14 }}>
        처방코드(P+연도 - 예: P2026-077 → 2026년 개발), 확정코드(컨펌 여부), 제품유형을 기준으로 집계합니다.
        &ldquo;처방 목록&rdquo;의 &ldquo;전체&rdquo; 탭과 같은 기준(처방코드 1개당 1행, 확정된 Revision은 별도 행)으로 계산하되,
        처방코드가 P+연도 형식이 아닌 처방(베이스 처방 HG-/PP-/SE-/ES- 및 그 외 연도를 매길 수 없는 처방)은
        통계에서 뺍니다. 해당 연도에 접수·개발하고, 그중 컨펌·생산까지 간 건수를 보기 위한 집계라 &ldquo;연도
        없음&rdquo; 자체가 통계에 나타나지 않습니다. 그래서 이 합계는 &ldquo;전체&rdquo; 탭 건수보다 작습니다.
      </p>

      <h3 style={{ marginBottom: 8 }}>연도별 개발 처방 수 (처방코드 기준)</h3>
      <div className="v50-table-wrap" style={{ marginBottom: 20 }}>
        <table className="v50-table">
          <thead><tr><th>연도</th><th>처방 수</th></tr></thead>
          <tbody>
            {yearStats.map((s) => (
              <tr key={s.label}><td>{s.label}</td><td>{s.count}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 style={{ marginBottom: 8 }}>제품유형별 분포</h3>
      <div className="v50-table-wrap" style={{ marginBottom: 20 }}>
        <table className="v50-table">
          <thead><tr><th>제품유형</th><th>처방 수</th></tr></thead>
          <tbody>
            {productTypeStats.map((s) => (
              <tr key={s.label}><td>{s.label}</td><td>{s.count}</td></tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 style={{ marginBottom: 8 }}>연도 × 제품유형 교차표</h3>
      <div className="v50-table-wrap" style={{ marginBottom: 20 }}>
        <table className="v50-table">
          <thead>
            <tr>
              <th>연도</th>
              {matrix.productTypes.map((t) => <th key={t}>{t}</th>)}
              <th>합계</th>
            </tr>
          </thead>
          <tbody>
            {matrix.years.map((y) => (
              <tr key={y}>
                <td>{y}</td>
                {matrix.productTypes.map((t) => <td key={t}>{matrix.cell(y, t) || "-"}</td>)}
                <td style={{ fontWeight: 800 }}>{matrix.rowTotal(y)}</td>
              </tr>
            ))}
            <tr>
              <td style={{ fontWeight: 800 }}>합계</td>
              {matrix.productTypes.map((t) => <td key={t} style={{ fontWeight: 800 }}>{matrix.colTotal(t)}</td>)}
              <td style={{ fontWeight: 800 }}>{matrix.grandTotal}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 style={{ marginBottom: 8 }}>확정률 (확정코드 보유 비율) · 생산률 (확정 중 생산완료 비율)</h3>
      <p style={{ marginBottom: 10 }}>
        전체 {confirmationStats.overall.total}건 중 {confirmationStats.overall.confirmed}건 확정 (
        {fmtPct(confirmationStats.overall.rate)})
        <br />
        확정 {confirmationStats.overall.confirmed}건 중 {confirmationStats.overall.produced}건 생산완료 (
        {fmtPct(confirmationStats.overall.producedRate)})
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div>
          <div style={{ fontWeight: 800, marginBottom: 6, fontSize: 13 }}>연도별</div>
          <div className="v50-table-wrap">
            <table className="v50-table">
              <thead><tr><th>연도</th><th>전체</th><th>확정</th><th>확정률</th><th>생산</th><th>생산률</th></tr></thead>
              <tbody>
                {confirmationStats.byYear.map((s) => (
                  <tr key={s.label}><td>{s.label}</td><td>{s.total}</td><td>{s.confirmed}</td><td>{fmtPct(s.rate)}</td><td>{s.produced}</td><td>{fmtPct(s.producedRate)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div>
          <div style={{ fontWeight: 800, marginBottom: 6, fontSize: 13 }}>제품유형별</div>
          <div className="v50-table-wrap">
            <table className="v50-table">
              <thead><tr><th>제품유형</th><th>전체</th><th>확정</th><th>확정률</th><th>생산</th><th>생산률</th></tr></thead>
              <tbody>
                {confirmationStats.byProductType.map((s) => (
                  <tr key={s.label}><td>{s.label}</td><td>{s.total}</td><td>{s.confirmed}</td><td>{fmtPct(s.rate)}</td><td>{s.produced}</td><td>{fmtPct(s.producedRate)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
