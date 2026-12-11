"use client";

import { supabaseProductionFinal } from "@/lib/supabaseProductionFinalClient";

// 칭량_원료재고 화면에서 "실사 재고 반영"(실사 CSV 업로드)으로 최종재고량을 직접 덮어쓰고 저장할 때마다
// 남기는 이력. plm_raw_material_stock_ledger는 (원료, 날짜) 조합당 1행만 upsert로 유지되는 "현재 스냅샷"
// 테이블이라, 실사값으로 최종재고량을 바꾸면 원래 시스템 계산값이 사라진다 - 입고재고량 반영 이력과 같은
// 방식으로 저장 시점마다 조정 전(시스템값)/조정 후(실사값)를 별도로 기록해서 사용량 이력 화면에서 조회할
// 수 있게 한다.
export type StockAdjustmentLogRow = {
  id?: string;
  raw_code: string;
  ledger_date: string; // YYYY-MM-DD
  old_closing_stock: number; // 조정 전 시스템 최종재고량
  new_closing_stock: number; // 실사로 확인해 덮어쓴 최종재고량
  created_by?: string | null;
  created_at?: string;
};

export type StockAdjustmentLogInput = {
  raw_code: string;
  ledger_date: string;
  old_closing_stock: number;
  new_closing_stock: number;
  created_by?: string | null;
};

export async function logStockAdjustmentEvents(entries: StockAdjustmentLogInput[]): Promise<void> {
  if (entries.length === 0) return;
  const { error } = await supabaseProductionFinal.from("plm_raw_material_stock_adjustment_log").insert(entries);
  if (error) throw error;
}

export type StockAdjustmentLogFilter = {
  dateFrom: string;
  dateTo: string;
  keyword?: string; // 원료코드
};

// 입고재고량 반영 이력(fetchIncomingStockLog)과 동일하게 날짜 범위로 조회하고, 키워드(원료코드)는
// 클라이언트 쪽에서 한 번 더 걸러낸다(건수가 많지 않은 로그라 날짜 범위 조회 후 필터링해도 충분).
export async function fetchStockAdjustmentLog(filter: StockAdjustmentLogFilter): Promise<StockAdjustmentLogRow[]> {
  const { data, error } = await supabaseProductionFinal
    .from("plm_raw_material_stock_adjustment_log")
    .select("*")
    .gte("ledger_date", filter.dateFrom)
    .lte("ledger_date", filter.dateTo)
    .order("ledger_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;
  let rows = (data || []) as StockAdjustmentLogRow[];
  const k = filter.keyword?.trim().toLowerCase();
  if (k) {
    rows = rows.filter((r) => r.raw_code.toLowerCase().includes(k));
  }
  return rows;
}
