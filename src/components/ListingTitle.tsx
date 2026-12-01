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
