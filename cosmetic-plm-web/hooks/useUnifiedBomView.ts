"use client";

import { useState } from "react";
import { searchProductionFormulas } from "@/services/sprint2/productionQtyService";
import { fetchSprint1FormulaLines, type Sprint1Formula, type Sprint1FormulaLine } from "@/services/sprint1/formulaCoreService";
import { fetchInsolubleHgSheets, type InsolubleHgSheet } from "@/services/sprint2/insolubleHgService";
import { fetchSolubleHgSheets, type SolubleHgSheet } from "@/services/sprint2/solubleHgService";
import { fetchMaterialsByCodes } from "@/services/sprint2/materialService";
import {
  fetchUnifiedBomRows,
  saveUnifiedBomRows,
  type UnifiedBomRow,
} from "@/services/sprint2/unifiedBomRowsService";

// 통합 BOM - 처방 하나를 고르면 ① 완제품→충전품→절단품→코팅품→처방→부자재를 직접 입력하는 통합 BOM 표
// (plm_unified_bom_rows, 이 화면에서 바로 입력/수정/저장 - 예전 "생산 BOM 전개"를 대체)와 ② 참고용
// 읽기 전용 정보(원료 BOM, 필름·원단·칼선)를 한 화면에 모아서 보여준다. ②는 각자의 원래 화면
// (처방관리/생산관리)에서 그대로 입력/수정하고 여기서는 참고만 한다.
//
// 통합 BOM은 처방(코드+Revision) 하나에 공통으로 관리한다(lot_no는 항상 null). 특정 생산에서 품목이
// 바뀌면 품번 자체가 바뀌므로 Lot별로 통째로 나누지 않고, 바뀐 행만 수정하거나 새 품번으로 행을 추가한다.
// 다른 Revision의 내용을 그대로 쓰려면 loadBomFromRevision()으로 화면에 불러온 뒤 "저장"한다.
export function useUnifiedBomView() {
  const [keyword, setKeyword] = useState("");
  const [formulas, setFormulas] = useState<Sprint1Formula[]>([]);
  const [formula, setFormula] = useState<Sprint1Formula | null>(null);
  const [searching, setSearching] = useState(false);

  const [rawLines, setRawLines] = useState<Sprint1FormulaLine[]>([]);
  const [bomRows, setBomRows] = useState<UnifiedBomRow[]>([]);
  const [latestInsoluble, setLatestInsoluble] = useState<InsolubleHgSheet | null>(null);
  const [latestSoluble, setLatestSoluble] = useState<SolubleHgSheet | null>(null);
  const [materialNames, setMaterialNames] = useState<Map<string, string>>(new Map());

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  async function search() {
    setSearching(true);
    try {
      setFormulas(await searchProductionFormulas(keyword));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "처방 검색 오류");
    } finally {
      setSearching(false);
    }
  }

  async function selectFormula(f: Sprint1Formula) {
    setFormula(f);
    setMessage("");
    setBomRows([]);
    setLoading(true);
    try {
      // 통합 BOM 행도 Lot 선택을 기다리지 않고 처방 선택 즉시 같이 불러온다(lot_no = null 공통 자료).
      const [lines, rows, insolubleSheets, solubleSheets] = await Promise.all([
        fetchSprint1FormulaLines(f.formula_code, f.revision),
        fetchUnifiedBomRows(f.formula_code, f.revision, null),
        fetchInsolubleHgSheets(f.formula_code, f.revision),
        fetchSolubleHgSheets(f.formula_code, f.revision),
      ]);
      setRawLines(lines);
      setBomRows(rows);
      // 조회 함수들은 created_at 내림차순으로 오므로 배열의 첫 번째가 가장 최근 저장분
      const latestIns = insolubleSheets[0] || null;
      const latestSol = solubleSheets[0] || null;
      setLatestInsoluble(latestIns);
      setLatestSoluble(latestSol);

      // 필름/원단 관리기준에 쓰인 부자재 코드를 이름으로 같이 보여주기 위해 한 번에 조회
      const codes = [
        latestIns?.fabric_material_code,
        latestIns?.film_material_code,
        latestSol?.component1_raw_code,
        latestSol?.component2_raw_code,
        latestSol?.component3_raw_code,
      ].filter((c): c is string => !!c);
      if (codes.length > 0) {
        const materials = await fetchMaterialsByCodes(codes);
        setMaterialNames(new Map(materials.map((m) => [m.material_code, m.material_name])));
      } else {
        setMaterialNames(new Map());
      }
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "통합 BOM 조회 오류");
    } finally {
      setLoading(false);
    }
  }

  // "다른 Revision에서 불러오기" - 다른 처방/Revision에 저장된 통합 BOM을 현재 화면의 표에만 채운다.
  // 처방관리의 loadFormulaFromCode()와 같은 방식으로 DB에는 아무것도 쓰지 않고, "저장"을 눌러야
  // 현재 열린 처방(formula_code/revision 그대로)으로 반영된다. 불러온 행의 id/처방키는 원본 것이라
  // 떼어내고 현재 처방 기준으로 바꿔둔다(saveUnifiedBomRows도 어차피 id 없이 현재 처방키로 새로 넣음).
  async function loadBomFromRevision(sourceFormulaCode: string, sourceRevision: string) {
    if (!formula) return;
    try {
      const source = await fetchUnifiedBomRows(sourceFormulaCode, sourceRevision, null);
      if (source.length === 0) {
        setMessage("해당 처방/Revision에는 등록된 통합 BOM이 없습니다.");
        return;
      }
      setBomRows(source.map((r) => ({ ...r, id: undefined, formula_code: formula.formula_code, revision: formula.revision })));
      setMessage(`${sourceFormulaCode} / ${sourceRevision}의 통합 BOM ${source.length}행을 불러왔습니다. "저장"을 눌러야 반영됩니다.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "통합 BOM 불러오기 오류");
    }
  }

  function materialName(code?: string | null) {
    if (!code) return null;
    return materialNames.get(code) || null;
  }

  function addBomRow() {
    setBomRows((prev) => [...prev, {}]);
  }

  function updateBomRow(index: number, patch: Partial<UnifiedBomRow>) {
    setBomRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }

  function removeBomRow(index: number) {
    setBomRows((prev) => prev.filter((_, i) => i !== index));
  }

  // No. 순서를 화살표로 바꾼다 - 화면에 보이는 배열 순서가 곧 저장되는 row_no 순서다
  // (saveUnifiedBomRows가 배열 인덱스 순서 그대로 1,2,3...을 다시 매겨서 저장함).
  function moveBomRowUp(index: number) {
    if (index <= 0) return;
    setBomRows((prev) => {
      const next = prev.slice();
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next;
    });
  }

  function moveBomRowDown(index: number) {
    setBomRows((prev) => {
      if (index >= prev.length - 1) return prev;
      const next = prev.slice();
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
      return next;
    });
  }

  async function saveBomRows() {
    if (!formula) return;
    setSaving(true);
    try {
      const saved = await saveUnifiedBomRows(formula.formula_code, formula.revision, null, bomRows);
      setBomRows(saved);
      setMessage("통합 BOM 저장 완료");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "통합 BOM 저장 오류");
    } finally {
      setSaving(false);
    }
  }

  return {
    keyword, setKeyword, formulas, formula, searching, search, selectFormula,
    rawLines, bomRows, loadBomFromRevision, addBomRow, updateBomRow, removeBomRow, moveBomRowUp, moveBomRowDown, saveBomRows, saving,
    latestInsoluble, latestSoluble, materialName,
    loading, message,
  };
}
