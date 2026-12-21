/** 统一的站点名与导出文件前缀（负责人 2026-12-21：整体改为「AR看板」）。 */
export const APP_NAME = "AR看板";

/** 导出文件名统一加「AR看板_」前缀；已带前缀的不重复加。 */
export function exportName(name: string): string {
  return name.startsWith(APP_NAME) ? name : `${APP_NAME}_${name}`;
}
