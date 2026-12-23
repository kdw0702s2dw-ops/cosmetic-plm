"use client";

import { useProductionStatusBoard, hasAnyStageChecked, isBoardComplete, type StatusBoardItem } from "@/hooks/useProductionStatusBoard";
import { useSprint1Auth } from "@/hooks/useSprint1Auth";
import { STATUS_BOARD_STAGES, type StatusBoardStageKey } from "@/services/sprint2/productionStatusBoardService";
import { toLocalDateStr } from "@/lib/localDate";
import "@/styles/enterprise-v50.css";

// 완료 시각을 칸 안에 짧게(MM-DD) 보여준다 - 연도까지는 칸이 넓어져서 생략, 전체 시각은 title로.
function shortDate(v?: string | null) {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  return toLocalDateStr(d).slice(5);
}

function fullDate(v?: string | null) {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("ko-KR");
}

const pillBase: React.CSSProperties = {
  display: "inline-flex", flexDirection: "column", alignItems: "center", minWidth: 56,
  padding: "4px 8px", borderRadius: 999, fontSize: 12, fontWeight: 800, border: "1px solid transparent",
  lineHeight: 1.25, whiteSpace: "nowrap",
};

function StagePill({ done, at, canEdit, busy, onClick }: { done: boolean; at?: string | null; canEdit: boolean; busy: boolean; onClick: () => void }) {
  const style: React.CSSProperties = done
    ? { ...pillBase, background: "rgba(5,150,105,.12)", color: "#059669", borderColor: "rgba(5,150,105,.35)" }
    : { ...pillBase, background: "#fff", color: "#94a3b8", borderColor: "#cbd5e1" };
  const content = (
    <>
      <span>{done ? "완료" : "미완료"}</span>
      {done && <span style={{ fontSize: 10, fontWeight: 600 }}>{shortDate(at)}</span>}
    </>
  );
  if (!canEdit) return <span style={style} title={fullDate(at)}>{content}</span>;
  return (
    <button type="button" onClick={onClick} disabled={busy} title={done ? `${fullDate(at)} - 클릭하면 미완료로 되돌립니다` : "클릭하면 완료로 표시합니다"}
      style={{ ...style, cursor: busy ? "wait" : "pointer" }}>
      {content}
    </button>
  );
}

const linkStyle: React.CSSProperties = {
  background: "none", border: "none", padding: 0, marginTop: 4, color: "#2563eb", fontSize: 11,
  textDecoration: "underline", cursor: "pointer", display: "block",
};

function AgingCell({ item, canEdit, busy, onToggleStage, onToggleSkip }: {
  item: StatusBoardItem; canEdit: boolean; busy: boolean;
  onToggleStage: () => void; onToggleSkip: (skipped: boolean) => void;
}) {
  if (item.board.aging_skipped) {
    return (
      <div>
        <span style={{ ...pillBase, background: "#f1f5f9", color: "#64748b", borderColor: "#e2e8f0" }}>불필요</span>
        {canEdit && <button type="button" style={linkStyle} disabled={busy} onClick={() => onToggleSkip(false)}>필요로 변경</button>}
      </div>
    );
  }
  return (
    <div>
      <StagePill done={!!item.board.aging_at} at={item.board.aging_at} canEdit={canEdit} busy={busy} onClick={onToggleStage} />
      {canEdit && <button type="button" style={linkStyle} disabled={busy} onClick={() => onToggleSkip(true)}>숙성 불필요로 표시</button>}
    </div>
  );
}

// 생산관리 "생산 현황판" - 확정코드+확정 제품명이 입력된 처방의 9단계 진행 상황을 한 표로 본다.
// 쓰기 권한(Admin/Researcher/Production - 다른 생산관리 도구와 동일, RLS도 같은 역할)이 있으면 각 단계
// 칸을 클릭해서 완료/미완료를 토글한다(순서 강제 없음).
export default function ProductionStatusBoardPanel({ refreshTick }: { refreshTick?: number } = {}) {
  const s = useProductionStatusBoard(refreshTick);
  const auth = useSprint1Auth();
  const canEdit = auth.canWriteProduction;

  return (
    <div>
      <section className="v50-panel" style={{ marginBottom: 18 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input
            className="v50-input" style={{ flex: 1, minWidth: 240 }} value={s.keyword}
            onChange={(e) => s.setKeyword(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") s.load(); }}
            placeholder="확정코드, 제품명, 처방코드, 고객사 검색"
          />
          <button className="v50-button" onClick={() => s.load()} disabled={s.loading}>{s.loading ? "조회 중…" : "검색"}</button>
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
            <input type="checkbox" checked={s.showCompleted} onChange={(e) => s.setShowCompleted(e.target.checked)} />
            완료 항목도 보기
          </label>
        </div>
        <p style={{ color: "#64748b", fontSize: 13, margin: "10px 0 0" }}>
          확정코드와 확정 제품명이 모두 입력된 처방만 표시됩니다. 컨펌은 확정코드 입력으로 항상 완료이며,
          나머지 단계는 칸을 눌러 완료/미완료를 바꿉니다(순서와 관계없이 체크 가능). 같은 처방을 다시 생산할 때는
          &quot;재생산 시작&quot;으로 진행 단계를 초기화하세요(숙성 불필요 설정은 유지됩니다).
          {!canEdit && " (현재 역할은 열람만 가능합니다.)"}
        </p>
        {s.message && <p style={{ color: "#dc2626", fontWeight: 800, margin: "8px 0 0" }}>{s.message}</p>}
      </section>

      <section className="v50-panel">
        <div className="v50-table-wrap">
          <table className="v50-table">
            <thead>
              <tr>
                <th>확정코드</th><th>제품명</th><th>처방코드/Rev</th><th>고객사</th><th>컨펌</th>
                {STATUS_BOARD_STAGES.map((st) => <th key={st.key}>{st.label.replace(" ", "")}</th>)}
                {canEdit && <th>재생산 시작</th>}
              </tr>
            </thead>
            <tbody>
              {s.items.map((item) => {
                const rowKey = `${item.formula_code}|${item.revision}`;
                const busy = s.busyKey === rowKey;
                const complete = isBoardComplete(item.board);
                return (
                  <tr key={rowKey} style={complete ? { background: "rgba(5,150,105,.04)" } : undefined}>
                    <td style={{ fontWeight: 800 }}>{item.confirmed_code}</td>
                    <td>{item.product_name}</td>
                    <td>{item.formula_code}<div style={{ color: "#64748b", fontSize: 12 }}>Rev {item.revision}</div></td>
                    <td>{item.customer || "-"}</td>
                    <td>
                      <span style={{ ...pillBase, background: "rgba(5,150,105,.12)", color: "#059669", borderColor: "rgba(5,150,105,.35)" }} title={fullDate(item.board.created_at)}>
                        <span>완료</span>
                        {item.board.created_at && <span style={{ fontSize: 10, fontWeight: 600 }}>{shortDate(item.board.created_at)}</span>}
                      </span>
                    </td>
                    {STATUS_BOARD_STAGES.map((st) => (
                      <td key={st.key}>
                        {st.key === "aging_at" ? (
                          <AgingCell
                            item={item} canEdit={canEdit} busy={busy}
                            onToggleStage={() => s.toggleStage(item.formula_code, item.revision, "aging_at", !item.board.aging_at)}
                            onToggleSkip={(skipped) => s.toggleAgingSkip(item.formula_code, item.revision, skipped)}
                          />
                        ) : (
                          <StagePill
                            done={!!item.board[st.key as StatusBoardStageKey]} at={item.board[st.key as StatusBoardStageKey]}
                            canEdit={canEdit} busy={busy}
                            onClick={() => s.toggleStage(item.formula_code, item.revision, st.key, !item.board[st.key])}
                          />
                        )}
                      </td>
                    ))}
                    {canEdit && (
                      <td>
                        {hasAnyStageChecked(item.board) && (
                          <button className="v50-button-light" disabled={busy} onClick={() => s.resetRun(item.formula_code, item.revision)}>재생산 시작</button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
              {s.items.length === 0 && (
                <tr>
                  <td colSpan={5 + STATUS_BOARD_STAGES.length + (canEdit ? 1 : 0)} style={{ color: "#94a3b8" }}>
                    {s.loading
                      ? "불러오는 중…"
                      : s.totalCount === 0
                        ? (s.keyword.trim()
                          ? "검색 결과가 없습니다."
                          : "확정코드와 확정 제품명이 입력된 처방이 없습니다. 처방관리에서 확정코드/제품명을 먼저 입력하세요.")
                        : `표시할 진행 중 항목이 없습니다(완료 ${s.hiddenCompletedCount}건 숨김 - "완료 항목도 보기"를 체크하면 보입니다).`}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {s.items.length > 0 && s.hiddenCompletedCount > 0 && (
          <p style={{ color: "#94a3b8", fontSize: 12, margin: "8px 0 0" }}>완료된 {s.hiddenCompletedCount}건은 숨겨져 있습니다.</p>
        )}
      </section>
    </div>
  );
}
