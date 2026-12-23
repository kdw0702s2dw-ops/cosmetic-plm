"use client";

import { useEffect, useMemo, useState } from "react";
import {
  fetchConfirmedFormulas,
  fetchStatusBoardRows,
  resetProductionRun,
  toggleAgingSkipped,
  toggleStage as toggleStageService,
  STATUS_BOARD_STAGES,
  type ConfirmedFormula,
  type StatusBoardRow,
  type StatusBoardStageKey,
} from "@/services/sprint2/productionStatusBoardService";

export type StatusBoardItem = ConfirmedFormula & {
  // DB에 아직 행이 없으면(아무 단계도 체크 안 함) 모든 단계 null + aging_skipped=false인 빈 행으로 채운다.
  // 행을 미리 만들어두지 않고, 처음 체크할 때 서비스가 insert 한다.
  board: StatusBoardRow;
  hasBoardRow: boolean;
};

function emptyBoardRow(formulaCode: string, revision: string): StatusBoardRow {
  return { formula_code: formulaCode, revision, aging_skipped: false };
}

// 숙성 불필요(aging_skipped)면 숙성을 빼고, 나머지 단계가 전부 완료 시각을 가지면 완료로 본다.
export function isBoardComplete(row: StatusBoardRow): boolean {
  return STATUS_BOARD_STAGES.every((s) => (s.key === "aging_at" && row.aging_skipped) || !!row[s.key]);
}

export function hasAnyStageChecked(row: StatusBoardRow): boolean {
  return STATUS_BOARD_STAGES.some((s) => !!row[s.key]);
}

// 생산관리 "생산 현황판". refreshToken은 다른 생산관리 도구들과 같이 상단 "새로고침"마다 증가하는 값
// (0은 초기값이라 무시).
export function useProductionStatusBoard(refreshToken?: number) {
  const [keyword, setKeyword] = useState("");
  const [allItems, setAllItems] = useState<StatusBoardItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [showCompleted, setShowCompleted] = useState(false);
  // 처방별로 토글 요청이 진행 중인지 - 같은 행을 연타해서 요청이 겹치는 것을 막는다.
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setMessage("");
    try {
      const formulas = await fetchConfirmedFormulas(keyword);
      const rows = await fetchStatusBoardRows(formulas.map((f) => ({ formula_code: f.formula_code, revision: f.revision })));
      const byKey = new Map(rows.map((r) => [`${r.formula_code}|${r.revision}`, r]));
      setAllItems(
        formulas.map((f) => {
          const row = byKey.get(`${f.formula_code}|${f.revision}`);
          return { ...f, board: row || emptyBoardRow(f.formula_code, f.revision), hasBoardRow: !!row };
        })
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "생산 현황판 조회 오류");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (refreshToken) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const items = useMemo(
    () => (showCompleted ? allItems : allItems.filter((i) => !isBoardComplete(i.board))),
    [allItems, showCompleted]
  );
  const hiddenCompletedCount = showCompleted ? 0 : allItems.length - items.length;

  // 서비스가 돌려준 DB 행으로 해당 처방 한 건만 로컬에서 갱신한다(전체 재조회 없음).
  function applyRow(formulaCode: string, revision: string, row: StatusBoardRow) {
    setAllItems((prev) =>
      prev.map((i) => (i.formula_code === formulaCode && i.revision === revision ? { ...i, board: row, hasBoardRow: true } : i))
    );
  }

  async function run(formulaCode: string, revision: string, fn: () => Promise<StatusBoardRow | null>, errorMsg: string) {
    const key = `${formulaCode}|${revision}`;
    if (busyKey === key) return;
    setBusyKey(key);
    setMessage("");
    try {
      const row = await fn();
      if (row) applyRow(formulaCode, revision, row);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : errorMsg);
    } finally {
      setBusyKey(null);
    }
  }

  function toggleStage(formulaCode: string, revision: string, stageKey: StatusBoardStageKey, next: boolean) {
    return run(formulaCode, revision, () => toggleStageService(formulaCode, revision, stageKey, next), "단계 변경 오류");
  }

  function toggleAgingSkip(formulaCode: string, revision: string, skipped: boolean) {
    return run(formulaCode, revision, () => toggleAgingSkipped(formulaCode, revision, skipped), "숙성 설정 변경 오류");
  }

  function resetRun(formulaCode: string, revision: string) {
    if (!confirm("정말 재생산을 시작할까요? 현재 체크된 진행 단계가 모두 초기화됩니다.")) return;
    return run(formulaCode, revision, () => resetProductionRun(formulaCode, revision), "재생산 초기화 오류");
  }

  return {
    keyword, setKeyword, load, items, totalCount: allItems.length, hiddenCompletedCount,
    loading, message, showCompleted, setShowCompleted, busyKey,
    toggleStage, toggleAgingSkip, resetRun,
  };
}
