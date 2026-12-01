import type { DramaPlan, DramaRole } from './drama.types';
import { dramaStyleDefinition } from './drama-styles';

export const CHARACTER_CONSTRAINTS = '纯白纯色背景，标准 A-Pose，双臂自然下垂呈 A 字形，正前视，平视中心镜头，完整全身立绘，从头到脚完整呈现，双脚及鞋子完整入镜，画面居中对称构图，无文字无水印。';
export const TURNAROUND_PROMPT = '以输入的角色定妆图为唯一身份参考。角色定妆模板，横向展示在一张图，同一背景内（不分割背景），统一柔和正面光线，统一人体比例、发型、服装、姿势和脸部特征。从左到右依次为全身正面、四分之三侧面、全身背面、正面胸部以上特写。不要任何分割线。纯白色背景，干净白色影棚背景，柔和均匀布光，无文字无水印。';
export function visualDirection(plan: DramaPlan): string {
  const preset = dramaStyleDefinition(plan.style)?.prompt || plan.style;
  return plan.styleDescription?.trim() ? `${preset}。全剧美术规范：${plan.styleDescription.trim()}` : preset;
}
export function characterPrompt(plan: DramaPlan, role: DramaRole): string {
  return `统一风格：${visualDirection(plan)}\n角色限制：${plan.characterConstraints ?? CHARACTER_CONSTRAINTS}\n角色描述：${role.name}，${role.description}`;
}
export function roleVoice(plan: DramaPlan, targetId: string) {
  const shot = plan.shots.find(s => s.id === targetId);
  return plan.characters.find(r => r.id === shot?.speakerId)?.voiceBinding;
}
