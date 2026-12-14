"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRawMaterialStockCheck } from "@/hooks/useRawMaterialStockCheck";
import DecimalInput from "@/components/common/DecimalInput";
import Toast from "@/components/common/Toast";
import "@/styles/enterprise-v50.css";

const PAGE_SIZE = 20;

function fmt(v: number | null | undefined) {
  if (v === null || v === undefined || Number.isNaN(v)) return "-";
  return v.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") || "0";
}

function fmtKg(v: number | null | undefined) {
  if (v === null || v === undefined || Number.isNaN(v)) return "-";
  return `${fmt(v)}kg`;
}

function sumUsage(entries: number[]) {
  return entries.reduce((a, b) => a + b, 0);
}

// ---- "실사 재고 반영" CSV 다운로드/업로드 ----
// csvEscape/downloadTextFile은 RawMaterialManager.tsx(원료목록 CSV)와 같은 구현이다.
const COUNT_CSV_HEADERS = ["원료코드", "원료명", "현재재고량", "입고재고량", "금일사용량", "시스템최종재고량", "실사재고량"];

function csvEscape(v: unknown) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob(["﻿" + content], { type: "text/csv;charset=utf-8" }); // UTF-8 BOM: 엑셀 한글 깨짐 방지
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// 실사 CSV 한 줄을 필드 배열로 나눈다. 원료코드/실사재고량 두 값만 쓰면 되므로 큰따옴표로 감싼 필드 안의
// 쉼표("" 이스케이프 포함)만 처리하는 최소 구현이다(필드 안 줄바꿈은 다루지 않음 - 다운로드한 파일엔 없음).
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields.map((f) => f.trim());
}

type CountPreviewRow = { raw_code: string; raw_name: string; system: number; counted: number; diff: number };

function fmtSignedKg(v: number) {
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${fmtKg(Math.abs(v))}`;
}

export default function RawMaterialStockPanel({ refreshTick }: { refreshTick?: number } = {}) {
  const s = useRawMaterialStockCheck(refreshTick);

  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState(1);

  // 실사 재고 반영 - 업로드한 CSV에서 시스템 최종재고량과 다른 행만 모은 미리보기
  const countFileRef = useRef<HTMLInputElement>(null);
  const [countPreview, setCountPreview] = useState<CountPreviewRow[]>([]);
  const [countNotice, setCountNotice] = useState("");

  // 이미 반영된 처방 제조량 수정 - 배치 key별 입력 중인 제조량(없으면 현재 target_qty_kg를 보여준다)
  const [batchQtyInputs, setBatchQtyInputs] = useState<Record<string, string>>({});

  useEffect(() => {
    setCurrentPage(1);
    // 날짜를 바꾸면 이전 날짜 기준으로 만든 실사 미리보기는 비교 기준이 달라지므로 비운다.
    setCountPreview([]);
    setCountNotice("");
  }, [s.ledgerDate]);

  // 실사용 CSV - 검색/페이징과 무관하게 이 날짜의 재고관리 대상 원료 전체(s.rows)를 내려받는다.
  function downloadCountCsv() {
    const lines = [COUNT_CSV_HEADERS.join(",")];
    for (const r of s.rows) {
      lines.push([
        r.raw_code, r.raw_name, fmt(r.opening_stock), fmt(r.incoming_stock),
        fmt(sumUsage(r.usage_entries)), fmt(r.closing_stock), "",
      ].map(csvEscape).join(","));
    }
    downloadTextFile(`원료재고_실사용_${s.ledgerDate}.csv`, lines.join("\r\n"));
  }

  function uploadCountCsv() {
    const file = countFileRef.current?.files?.[0];
    if (!file) {
      setCountNotice("업로드할 CSV 파일을 먼저 선택하세요.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "").replace(/^\uFEFF/, "");
      const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
      if (lines.length === 0) {
        setCountPreview([]);
        setCountNotice("CSV 파일이 비어 있습니다.");
        return;
      }
      // 컬럼 위치는 헤더 이름으로 찾는다(사용자가 엑셀에서 열 순서를 바꿔도 동작하도록). 못 찾으면 다운로드한
      // 파일의 기본 위치(원료코드 0번째, 실사재고량 6번째)를 쓴다.
      const header = parseCsvLine(lines[0]);
      const codeIdx = header.indexOf("원료코드") >= 0 ? header.indexOf("원료코드") : 0;
      const countIdx = header.indexOf("실사재고량") >= 0 ? header.indexOf("실사재고량") : 6;

      const entries: { raw_code: string; counted: number }[] = [];
      const invalid: string[] = [];
      for (let i = 1; i < lines.length; i++) {
        const f = parseCsvLine(lines[i]);
        const rawCode = f[codeIdx] || "";
        const value = f[countIdx] ?? "";
        if (!rawCode || value === "") continue;
        const n = Number(value);
        if (!Number.isFinite(n) || n < 0) {
          invalid.push(`${i + 1}행(${rawCode}: ${value})`);
          continue;
        }
        entries.push({ raw_code: rawCode, counted: n });
      }

      const rowByCode = new Map(s.rows.map((r) => [r.raw_code, r]));
      const preview: CountPreviewRow[] = [];
      const unknown: string[] = [];
      let sameCount = 0;
      for (const e of entries) {
        const r = rowByCode.get(e.raw_code);
        if (!r) {
          unknown.push(e.raw_code);
          continue;
        }
        if (Math.abs(e.counted - r.closing_stock) <= 1e-6) {
          sameCount += 1;
          continue;
        }
        preview.push({ raw_code: r.raw_code, raw_name: r.raw_name, system: r.closing_stock, counted: e.counted, diff: e.counted - r.closing_stock });
      }
      setCountPreview(preview);

      const notes = [`실사재고량이 입력된 ${entries.length}건 중 ${preview.length}건이 시스템 값과 다르고, ${sameCount}건은 같습니다.`];
      if (invalid.length > 0) notes.push(`숫자가 아니거나 음수라 건너뛴 행: ${invalid.join(", ")}`);
      if (unknown.length > 0) notes.push(`원료관리 대상 목록에 없는 코드: ${unknown.join(", ")}`);
      setCountNotice(notes.join(" "));
      if (countFileRef.current) countFileRef.current.value = "";
    };
    reader.onerror = () => setCountNotice("CSV 파일을 읽지 못했습니다.");
    reader.readAsText(file, "utf-8");
  }

  function applyCountPreview() {
    const result = s.applyUploadedCounts(countPreview.map((p) => ({ raw_code: p.raw_code, counted: p.counted })));
    let text = `${result.appliedCount}건 반영했습니다. 아래 표에서 확인 후 저장을 눌러주세요.`;
    if (result.notFound.length > 0) text += ` 원료관리 대상 목록에 없는 코드: ${result.notFound.join(", ")}`;
    s.setToast({ type: "success", text });
    setCountNotice(text);
    setCountPreview([]);
  }

  function applyBatchQty(batchKey: string, currentQty: number) {
    const raw = batchQtyInputs[batchKey] ?? String(currentQty);
    const qty = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(qty) || qty <= 0) {
      s.setToast({ type: "error", text: "제조량(kg)을 0보다 큰 숫자로 입력해주세요." });
      return;
    }
    const result = s.adjustFormulaBatchQty(batchKey, qty);
    let text = `${result.appliedCount}개 원료에 반영했습니다. 아래 표에서 확인 후 저장을 눌러주세요.`;
    if (result.notFound.length > 0) text += ` 원료관리 대상 목록에 없는 코드: ${result.notFound.join(", ")}`;
    s.setToast({ type: "success", text });
    // 반영 후엔 입력칸이 갱신된 현재 제조량을 다시 보여주도록 로컬 입력값을 지운다.
    setBatchQtyInputs((prev) => {
      const next = { ...prev };
      delete next[batchKey];
      return next;
    });
  }

  function updateSearchTerm(value: string) {
    setSearchTerm(value);
    setCurrentPage(1);
  }

  const filteredRows = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return s.rows;
    return s.rows.filter(
      (r) => r.raw_code.toLowerCase().includes(term) || r.raw_name.toLowerCase().includes(term)
    );
  }, [s.rows, searchTerm]);

  const totalCount = filteredRows.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const pageRows = useMemo(() => {
    const start = (currentPage - 1) * PAGE_SIZE;
    return filteredRows.slice(start, start + PAGE_SIZE);
  }, [filteredRows, currentPage]);
  const rangeStart = totalCount === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(currentPage * PAGE_SIZE, totalCount);

  return (
    <div>
      <p className="v50-desc" style={{ marginBottom: 14 }}>
        날짜를 선택하고 원료별 입고재고량·금일사용량을 입력하면 최종재고량(현재재고량 + 입고재고량 - 금일사용량)이
        자동 계산되어 다음 날 현재재고량으로 이어집니다. 금일사용량은 하루에 여러 번 나눠 썼으면 &ldquo;+ 사용 추가&rdquo;로
        칸을 늘려 각각 입력하세요(최대 10칸, 합계가 금일사용량으로 저장됩니다).
        (대상: 1ACA, 1BSA, 1CLA, 1FRA, 1OLA, 1LQA, 1WXA로 시작하는 원료)
      </p>
      {s.message && <p style={{ color: "#2563eb", fontWeight: 800 }}>{s.message}</p>}
      <Toast toast={s.toast} onClose={() => s.setToast(null)} />

      <section className="v50-panel" style={{ marginBottom: 18 }}>
        <h2>날짜 선택</h2>
        <label style={{ display: "grid", gap: 6, fontWeight: 800, maxWidth: 220 }}>
          원장 날짜
          <input className="v50-input" type="date" value={s.ledgerDate} onChange={(e) => s.setLedgerDate(e.target.value)} />
        </label>
      </section>

      <section className="v50-panel" style={{ marginBottom: 18 }}>
        <h2>오늘 제조한 처방으로 금일사용량 자동 반영</h2>
        <p className="v50-desc" style={{ marginBottom: 10 }}>
          처방을 검색해서 제조 목록에 담고 제조량(kg)을 입력하세요. 목록에 담긴 처방들의 BOM 비율대로
          재고 관리 대상 원료의 금일사용량을 자동으로 계산합니다. 당일에 여러 처방을 제조했다면 전부
          목록에 담은 뒤 한 번에 반영하면 됩니다(같은 원료를 여러 처방이 쓰면 자동으로 합산됩니다).
          &ldquo;반영&rdquo;을 눌러도 아래 표의 금일사용량 칸만 채워질 뿐 바로 저장되지는 않으니, 내용을
          확인한 뒤 맨 아래 &ldquo;저장&rdquo;을 눌러야 합니다.
        </p>

        <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
          <input
            className="v50-input" style={{ maxWidth: 300 }} value={s.qtyKeyword}
            onChange={(e) => s.setQtyKeyword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && s.searchQtyFormulas()}
            placeholder="처방코드/처방명/확정코드 검색"
          />
          <button className="v50-button-light" onClick={s.searchQtyFormulas} disabled={s.qtySearching}>
            {s.qtySearching ? "검색 중…" : "검색"}
          </button>
        </div>

        {s.qtyFormulas.length > 0 && (
          <div className="v50-table-wrap" style={{ marginBottom: 10 }}>
            <table className="v50-table">
              <thead><tr><th>처방코드</th><th>처방명</th><th>Rev</th><th>확정코드</th><th></th></tr></thead>
              <tbody>
                {s.qtyFormulas.map((f) => (
                  <tr key={`${f.formula_code}-${f.revision}`}>
                    <td>{f.formula_code}</td><td>{f.formula_name}</td><td>{f.revision}</td><td>{f.confirmed_code || "-"}</td>
                    <td><button className="v50-button-light" onClick={() => s.stageQtyFormula(f)}>선택</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {s.qtyStaged && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10, flexWrap: "wrap", background: "#f8fafc", padding: "8px 12px", borderRadius: 8 }}>
            <span style={{ fontWeight: 800 }}>
              {s.qtyStaged.formula_code} · {s.qtyStaged.formula_name} · Rev {s.qtyStaged.revision} · 확정코드 {s.qtyStaged.confirmed_code || "-"}
            </span>
            <input
              className="v50-input" type="number" style={{ width: 120 }} value={s.qtyStagedQtyKg}
              onChange={(e) => s.setQtyStagedQtyKg(e.target.value)} placeholder="제조량(kg)"
            />
            <button className="v50-button-light" onClick={s.addQtyStagedToList} disabled={s.qtyAdding}>
              {s.qtyAdding ? "담는 중…" : "제조 목록에 담기"}
            </button>
            <button className="v50-button-light" onClick={s.cancelQtyStaged}>취소</button>
          </div>
        )}

        {s.manufacturingList.length > 0 && (
          <>
            <div className="v50-table-wrap" style={{ marginBottom: 10 }}>
              <table className="v50-table">
                <thead><tr><th>처방코드</th><th>처방명</th><th>확정코드</th><th>제조량(kg)</th><th></th></tr></thead>
                <tbody>
                  {s.manufacturingList.map((item, idx) => (
                    <tr key={`${item.formula_code}-${item.revision}`}>
                      <td>{item.formula_code}</td>
                      <td>{item.formula_name || "-"}</td>
                      <td>{item.confirmed_code || "-"}</td>
                      <td>
                        <DecimalInput
                          className="v50-input" style={{ width: 100 }}
                          value={item.target_qty_kg}
                          onChange={(v) => s.updateManufacturingListQty(idx, v)}
                        />
                      </td>
                      <td><button className="v50-button-light" onClick={() => s.removeFromManufacturingList(idx)}>삭제</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {s.requiredUsagePreview.length > 0 ? (
              <div className="v50-table-wrap" style={{ marginBottom: 10 }}>
                <table className="v50-table">
                  <thead><tr><th>원료코드</th><th>원료명</th><th>계산된 사용량</th></tr></thead>
                  <tbody>
                    {s.requiredUsagePreview.map((r) => (
                      <tr key={r.raw_code}>
                        <td>{r.raw_code}</td><td>{r.raw_name}</td><td style={{ fontWeight: 800 }}>{fmtKg(r.required_qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p style={{ color: "#b45309", fontSize: 13 }}>
                담긴 처방에 재고 관리 대상 원료(1ACA/1BSA/1CLA/1FRA/1OLA/1LQA/1WXA)가 없습니다.
              </p>
            )}

            <button className="v50-button" onClick={s.applyManufacturingUsage}>금일사용량에 반영</button>
          </>
        )}
      </section>

      <section className="v50-panel" style={{ marginBottom: 18 }}>
        <h2>이미 반영된 처방 제조량 수정</h2>
        <p className="v50-desc" style={{ marginBottom: 10 }}>
          오늘 날짜에 이미 반영(저장)한 처방의 제조량이 나중에 바뀌면, 처방을 다시 검색하지 않고 아래에서 제조량만
          고쳐서 적용하세요. 비율대로 원료별 금일사용량 차이만 반영되고, 바로 저장되지는 않으니 맨 아래
          &lsquo;저장&rsquo;을 눌러야 합니다.
        </p>
        {s.appliedFormulaBatches.length === 0 ? (
          <p style={{ color: "#475569", fontSize: 13, margin: "6px 0" }}>오늘 반영된 처방이 없습니다.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {s.appliedFormulaBatches.map((batch) => (
              <div key={batch.key} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", background: "#f8fafc", padding: "8px 12px", borderRadius: 8 }}>
                <span style={{ fontWeight: 800 }}>
                  {batch.formula_name || batch.formula_code || "-"}({batch.confirmed_code || "-"}) · 반영 원료 {batch.entries.length}건
                </span>
                <input
                  className="v50-input" type="number" style={{ width: 120 }}
                  value={batchQtyInputs[batch.key] ?? String(batch.target_qty_kg)}
                  onChange={(e) => setBatchQtyInputs((prev) => ({ ...prev, [batch.key]: e.target.value }))}
                  placeholder="제조량(kg)"
                />
                <button className="v50-button-light" onClick={() => applyBatchQty(batch.key, batch.target_qty_kg)}>수정 반영</button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="v50-panel" style={{ marginBottom: 18 }}>
        <h2>실사 재고 반영</h2>
        <p className="v50-desc" style={{ marginBottom: 10 }}>
          현장에서 실제로 확인한 원료 재고량을 아래 버튼으로 CSV를 내려받아 &lsquo;실사재고량&rsquo; 칸에 입력한 뒤 다시
          업로드하면, 시스템 계산값과 다른 원료만 모아서 보여줍니다. 확인 후 반영하면 아래 표의 최종재고량이 바뀌고,
          맨 아래 &lsquo;저장&rsquo;을 눌러야 실제로 저장됩니다.
        </p>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
          <button className="v50-button-light" onClick={downloadCountCsv} disabled={s.rows.length === 0}>실사용 CSV 다운로드</button>
          <input ref={countFileRef} type="file" accept=".csv" />
          <button className="v50-button-light" onClick={uploadCountCsv} disabled={s.rows.length === 0}>업로드</button>
        </div>
        {countNotice && <p style={{ color: "#475569", fontSize: 13, margin: "6px 0" }}>{countNotice}</p>}
        {countPreview.length > 0 && (
          <>
            <p style={{ fontWeight: 800, margin: "8px 0" }}>{countPreview.length}건이 시스템 값과 다릅니다. 확인 후 반영하세요.</p>
            <div className="v50-table-wrap" style={{ marginBottom: 10 }}>
              <table className="v50-table">
                <thead><tr><th>원료코드</th><th>원료명</th><th>시스템최종재고량</th><th>실사재고량</th><th>차이</th></tr></thead>
                <tbody>
                  {countPreview.map((p) => (
                    <tr key={p.raw_code}>
                      <td>{p.raw_code}</td>
                      <td>{p.raw_name}</td>
                      <td>{fmtKg(p.system)}</td>
                      <td style={{ fontWeight: 800 }}>{fmtKg(p.counted)}</td>
                      <td style={{ color: p.diff < 0 ? "#dc2626" : "#2563eb", fontWeight: 800 }}>{fmtSignedKg(p.diff)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="v50-button" onClick={applyCountPreview}>반영</button>
              <button className="v50-button-light" onClick={() => setCountPreview([])}>취소</button>
            </div>
          </>
        )}
      </section>

      <section className="v50-panel">
        <h2>대상 원료 재고</h2>
        <input
          className="v50-input" style={{ marginTop: 8, maxWidth: 320 }}
          placeholder="원료코드 또는 원료명 검색"
          value={searchTerm}
          onChange={(e) => updateSearchTerm(e.target.value)}
        />
        <div className="v50-table-wrap" style={{ marginTop: 8 }}>
          <table className="v50-table">
            <thead>
              <tr>
                <th>원료코드</th><th>원료명</th><th>현재재고량</th><th>입고재고량(kg)</th><th>금일사용량(kg)</th><th>최종재고량</th>
              </tr>
            </thead>
            <tbody>
              {pageRows.map((r) => (
                <tr key={r.raw_code}>
                  <td>{r.raw_code}</td>
                  <td>{r.raw_name}</td>
                  <td>
                    {r.openingEditable ? (
                      <div>
                        <DecimalInput
                          className="v50-input" style={{ width: 120 }}
                          value={r.opening_stock}
                          onChange={(v) => s.updateOpeningBaseline(r.raw_code, v)}
                        />
                        <div style={{ fontSize: 11, color: "#dc2626", marginTop: 2 }}>최초 등록 - 초기 재고량 입력 필요</div>
                      </div>
                    ) : (
                      <div>
                        {fmtKg(r.opening_stock)}
                        {r.openingMismatch && (
                          <div style={{ fontSize: 11, color: "#b45309", marginTop: 2, maxWidth: 160 }}>
                            ⚠ 전일({r.openingMismatch.priorDate}) 최종재고량({fmtKg(r.openingMismatch.priorClosing)})과 다름 -
                            이후에 전일 날짜가 수정된 것으로 보입니다. 필요하면 이 날짜를 다시 확인하세요.
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                  <td>
                    <DecimalInput
                      className="v50-input" style={{ width: 120 }}
                      value={r.incoming_stock}
                      onChange={(v) => s.updateIncoming(r.raw_code, v)}
                    />
                  </td>
                  <td>
                    <div style={{ display: "grid", gap: 4 }}>
                      {r.usage_entries.map((v, i) => (
                        <div key={i} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                          <DecimalInput
                            className="v50-input" style={{ width: 120 }}
                            value={v}
                            onChange={(val) => s.updateUsageEntry(r.raw_code, i, val)}
                          />
                          {r.usage_entries.length > 1 && (
                            <button
                              type="button"
                              className="v50-button-light"
                              style={{ padding: "2px 8px" }}
                              onClick={() => s.removeUsageEntry(r.raw_code, i)}
                              title="이 칸 삭제"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      ))}
                      <button
                        type="button"
                        className="v50-button-light"
                        style={{ fontSize: 12, padding: "2px 8px" }}
                        onClick={() => s.addUsageEntry(r.raw_code)}
                        disabled={r.usage_entries.length >= s.MAX_USAGE_ENTRIES}
                      >
                        + 사용 추가 ({r.usage_entries.length}/{s.MAX_USAGE_ENTRIES})
                      </button>
                      {r.usage_entries.length > 1 && (
                        <div style={{ fontWeight: 800, fontSize: 13 }}>합계: {fmtKg(sumUsage(r.usage_entries))}</div>
                      )}
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 800 }}>{fmtKg(r.closing_stock)}</div>
                    {r.note && (
                      <div style={{ fontSize: 11, color: "#64748b", marginTop: 2, maxWidth: 160 }}>{r.note}</div>
                    )}
                  </td>
                </tr>
              ))}
              {pageRows.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    {s.loading ? "불러오는 중..." : totalCount === 0 && searchTerm ? "검색 결과가 없습니다." : "대상 원료가 없습니다."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10, flexWrap: "wrap", gap: 8 }}>
          <span style={{ color: "#64748b", fontSize: 13 }}>
            전체 {totalCount}건 중 {rangeStart}-{rangeEnd}
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <button
              className="v50-button-light"
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage <= 1}
            >
              이전
            </button>
            <span style={{ fontSize: 13, fontWeight: 800 }}>{currentPage} / {totalPages}</span>
            <button
              className="v50-button-light"
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
            >
              다음
            </button>
          </div>
        </div>
        <div style={{ marginTop: 14 }}>
          <button className="v50-button" onClick={s.save} disabled={s.saving || s.rows.length === 0}>{s.saving ? "저장 중…" : "저장"}</button>
        </div>
      </section>
    </div>
  );
}
