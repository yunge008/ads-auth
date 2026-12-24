/** listing 名称以 . ' ’ ‘ | ~ 结尾时，前面加【符号-链接】提示（区分同款不同链接） */
export function titleMark(title: string | null | undefined): string | null {
  const t = String(title ?? "").trim();
  const ch = t.slice(-1);
  return ch && ".'’‘|~".includes(ch) ? `【${ch}-链接】` : null;
}

/** listing 原文：链接标记用琥珀色与正文区分；全站显示 listing 名称处统一用它（导出文件保留原文不加标记） */
export function ListingTitle({ title, fallback = "" }: { title: string | null | undefined; fallback?: string }) {
  if (!title) return <>{fallback}</>;
  const mark = titleMark(title);
  return (
    <>
      {mark && <span className="text-amber-600 dark:text-amber-400">{mark}</span>}
      {title}
    </>
  );
}

/** 第一个 SKU 只保留字母前缀 + 3–4 位数字（AR333-A-K → AR333，NE103-C+205-C → NE103）；认不出就用第一个 SKU 原样 */
export function shortSku(sku: string | null | undefined): string {
  const first = String(sku ?? "").split(/\s*\/\s*/)[0]?.trim() ?? "";
  // 先找开头的「字母+3–4 位数字」，再找文本中任意位置的（如「Vòng tay nam AR3120, …」→ AR3120）
  const m = first.match(/^([A-Za-z]{1,4})(\d{3,4})/) ?? first.match(/\b([A-Za-z]{2,4})(\d{3,4})\b/);
  return m ? `${m[1].toUpperCase()}${m[2]}` : first;
}
