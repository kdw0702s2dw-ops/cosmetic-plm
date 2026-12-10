// PostgREST .or() 필터 문자열에 사용자 입력을 그대로 끼워 넣으면, 쉼표나 괄호가 포함된 값
// (예: "Co., Ltd")에서 필터 조건 구분자와 충돌해 검색 구문이 깨진다. 값 전체를 쌍따옴표로
// 감싸고 내부 역슬래시/쌍따옴표만 이스케이프하면 하나의 토큰으로 안전하게 전달된다
// (큰따옴표로 감싸도 내부의 %는 여전히 ilike 와일드카드로 해석됨).
export function orIlike(column: string, keyword: string): string {
  const escaped = keyword.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `${column}.ilike."%${escaped}%"`;
}
