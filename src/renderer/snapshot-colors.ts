// Colours of the exported canvas picture (项目导出里的画布图片). The picture is a document on white paper:
// it looks the same whatever interface theme is on, so these are fixed values, not theme variables.
export const PAPER = {
  page: '#ffffff',
  ink: '#1f2430',
  label: '#334155',
  line: '#64748b',
  frameLine: '#cbd5e1',
  cardLine: '#d6dae2',
  placeholder: '#eef0f4',
  placeholderInk: '#7a8394',
  missing: '#b45309',
  note: { yellow: '#fff4b8', green: '#d9f5e3', blue: '#dce9ff', pink: '#ffe0ec', purple: '#ece3ff', gray: '#eef0f3', ai: '#e8f4ff' } as Record<string, string>,
  frame: { gray: '#f4f5f7', blue: '#eef4ff', green: '#effaf3', yellow: '#fffbea', pink: '#fff1f5' } as Record<string, string>,
  category: { 原始视频: '#2f6fed', 社媒成品: '#d9468f', 品牌素材: '#e08a00', 合同单据: '#1d9a6c', 工作文件: '#7b5cd6' } as Record<string, string>,
  categoryOther: '#7a8394',
};
