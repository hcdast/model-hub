import { Button, Select } from 'antd';
import type { DramaModel } from '../../services/drama-api';

// MiniMax system IDs: https://platform.minimax.io/docs/faq/system-voice-id
const miniMaxVoices = [
  ['Chinese (Mandarin)_Male_Announcer', '中文男声播音'],
  ['Chinese (Mandarin)_News_Anchor', '中文新闻主播'],
  ['Chinese (Mandarin)_Lyrical_Voice', '中文抒情旁白'],
  ['Chinese (Mandarin)_Mature_Woman', '中文成熟女声'],
  ['Chinese (Mandarin)_Gentle_Youth', '中文温柔青年'],
  ['Chinese (Mandarin)_Warm_Girl', '中文温暖少女'],
  ['English_expressive_narrator', '表现力旁白（英语音色）'],
] as const;
export const isMiniMaxMaasVoice = (model?: DramaModel) => model?.provider === 'akool-maas' && model.modelId.startsWith('minimax/speech-');
export function voiceDisplayName(model: DramaModel | undefined, value: unknown) {
  if (isMiniMaxMaasVoice(model)) return miniMaxVoices.find(([id]) => id === value)?.[1] || '自定义音色';
  return value ? '已选音色' : '未选择音色';
}
export default function DramaVoiceChoice({ model, value, onChange, disabled }: { model: DramaModel; value?: string; onChange: (value: string) => void; disabled?: boolean }) {
  const allowed = model.params.find(p => p.name === 'voice_id')?.enum;
  const options = miniMaxVoices.filter(([id]) => !allowed || allowed.includes(id)).map(([value, label]) => ({ value: String(value), label: String(label) }));
  if (value && !options.some(o => o.value === value)) options.push({ value, label: '自定义音色（已保存）' });
  return <section aria-label="选择旁白音色"><label>旁白音色</label>
    <Select aria-label="旁白音色" style={{ width: '100%' }} disabled={disabled} value={value} placeholder="选择旁白声音" options={options} onChange={onChange} />
    <Button type="link" href="https://www.minimax.io/audio" target="_blank" rel="noopener noreferrer">前往官方试听</Button>
  </section>;
}
