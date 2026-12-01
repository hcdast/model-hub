/** Shared by the editor, draft validation and visual generation prompts. */
export const DRAMA_STYLE_GROUPS = [
  { label: '插画手绘', options: [
    { value: '绘本漫剧', description: '温暖配色、柔和笔触，适合治愈与童话故事', prompt: '绘本插画风格' },
    { value: '水彩手绘', description: '透明水色、纸张纹理，画面轻盈柔和', prompt: '水彩手绘插画风格，透明水色晕染，细腻纸张纹理，柔和自然光' },
    { value: '复古漫画', description: '鲜明轮廓、复古网点，适合冒险与喜剧', prompt: '复古漫画插画风格，鲜明轮廓线，复古印刷网点质感，饱和撞色' },
    { value: '黑白线稿', description: '黑白对比、简洁线条，突出人物与情绪', prompt: '黑白线稿插画风格，干净利落的墨线，黑白明暗对比，克制留白' },
  ] },
  { label: '动漫动画', options: [
    { value: '清新动漫', description: '明亮色彩、清透光影，适合青春与日常', prompt: '清新动漫' },
    { value: '热血动漫', description: '强烈光影、动感构图，适合战斗与冒险', prompt: '热血动漫风格，锐利线条，高反差光影，富有张力的动态构图' },
    { value: '3D动画', description: '立体角色、柔和材质，适合家庭与奇幻', prompt: '精致3D动画风格，立体角色造型，柔和材质，电影级全局光照' },
    { value: '黏土动画', description: '手工黏土质感、圆润造型，生动有趣', prompt: '黏土定格动画风格，手工塑形质感，圆润角色造型，微缩布景' },
    { value: '毛毡定格', description: '柔软纤维、手工玩偶，营造温暖童趣', prompt: '毛毡定格动画风格，细腻羊毛纤维，手工玩偶角色，温暖微缩场景' },
  ] },
  { label: '国风美学', options: [
    { value: '国风水墨', description: '水墨晕染、淡雅留白，适合山水与武侠', prompt: '中国水墨画风格，墨色浓淡晕染，淡雅设色，富有意境的山水空间' },
    { value: '古风工笔', description: '细腻勾线、典雅设色，适合古装与传说', prompt: '中国古风工笔画风格，精细勾线，典雅设色，细腻服饰与环境纹理' },
    { value: '东方奇幻', description: '瑰丽山海、神话意象，适合仙侠与奇遇', prompt: '东方奇幻风格，瑰丽山海景观，中国神话意象，华美服饰，空灵光影' },
  ] },
  { label: '写实影视', options: [
    { value: '电影质感', description: '电影构图、层次光影，增强戏剧氛围', prompt: '电影质感' },
    { value: '真人写实', description: '真实人物、自然材质，适合都市与情感', prompt: '真人摄影写实风格，真实人体比例，自然皮肤与环境材质，细腻摄影光影' },
    { value: '纪录片', description: '自然光、生活化场景，强调真实现场感', prompt: '纪录片摄影风格，自然光线，真实生活场景，朴素色彩，现场纪实感' },
    { value: '复古胶片', description: '胶片颗粒、怀旧色调，适合年代与回忆', prompt: '复古胶片摄影风格，细腻胶片颗粒，怀旧色调，柔和高光与自然暗角' },
  ] },
  { label: '幻想视觉', options: [
    { value: '赛博朋克', description: '霓虹灯光、未来都市，适合科幻与悬疑', prompt: '赛博朋克风格，未来都市，霓虹灯光，冷暖撞色，金属与玻璃材质' },
    { value: '蒸汽朋克', description: '黄铜机械、复古工业，适合架空冒险', prompt: '蒸汽朋克风格，黄铜齿轮与蒸汽机械，复古工业美学，暖棕色调' },
    { value: '像素艺术', description: '复古像素、清晰色块，呈现游戏世界感', prompt: '像素艺术风格，清晰方形像素，精心设计的有限色板，复古游戏视觉' },
    { value: '低多边形', description: '几何造型、简洁色面，适合轻松奇幻', prompt: '低多边形3D艺术风格，简洁几何造型，清晰平面色块，柔和环境光' },
  ] },
];

export const DRAMA_STYLES = DRAMA_STYLE_GROUPS.flatMap(group => group.options.map(option => option.value));

export function dramaStyleDefinition(style: string) {
  return DRAMA_STYLE_GROUPS.flatMap(group => group.options).find(option => option.value === style);
}
