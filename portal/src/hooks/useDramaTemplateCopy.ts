import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { message } from 'antd';
import { dramaTemplateCatalogApi } from '../services/drama-template-api';
import { DEFAULT_STUDIO_SETTINGS } from '../../../src/drama-studio/studio.types';
import { getApiErrorMessage, useAuthStore } from '../store/auth-store';
import { useProtectedNavigate } from './useProtectedNavigate';
import { useI18n } from '../i18n';
import { templateEvent } from '../services/creation-events';

export function useDramaTemplateCopy() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const { openFeature, loginPrompt } = useProtectedNavigate();
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const pending = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const copyTemplate = async (id: string) => {
    templateEvent('create_click', 'short-drama', id);
    if (!useAuthStore.getState().isAuthenticated) { openFeature(`/drama-templates/${encodeURIComponent(id)}`); return; }
    if (pending.current) return;
    pending.current = true; setCopyingId(id);
    try {
      const template = await dramaTemplateCatalogApi.detail(id);
      if (!mounted.current || !useAuthStore.getState().isAuthenticated) return;
      const script = [`第1集 ${template.name}`, `人物：${template.characters.map(c => `${c.name}（${c.description}）`).join('、')}`, ...template.shots.flatMap(s => [s.description, ...(s.narration ? [`旁白：${s.narration}`] : [])])].join('\n');
      sessionStorage.setItem('studio-home-draft', JSON.stringify({ script, idea: '', title: template.name, config: { ...DEFAULT_STUDIO_SETTINGS, ratio: ['9:16', '16:9', '1:1'].includes(template.ratio) ? template.ratio : '9:16' }, mode: 'import' }));
      message.success('模板已带入创作首页，请核对剧本并解析制作清单');
      navigate('/create');
    } catch (error) {
      if (mounted.current) message.error(getApiErrorMessage(error, t('Unable to create project. Please try again.')));
    } finally { pending.current = false; if (mounted.current) setCopyingId(null); }
  };
  return { copyTemplate, copyingId, loginPrompt };
}
