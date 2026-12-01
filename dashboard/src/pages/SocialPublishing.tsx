import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Form, Input, Modal, Space, Statistic, Switch, Tag, Typography, message } from 'antd';
import Table from '../components/AdminTable';
import api from '../services/api';
import { usePermission } from '../hooks/usePermission';
interface Operations {
  items: Array<{ id: string; ownerId: string; accountId: string; platform: string; title: string; status: string; errorCode?: string; errorMessage?: string; scheduledAt: string }>;
  total: number; states: Array<{ _id: string; count: number }>; controls: Array<{ key: string; paused: boolean }>;
  platforms: Array<{ platform: string; configured: boolean; directVideo: boolean; platformConfirm: boolean; query: boolean; reason: string }>;
  queue: Record<string, number>;
}
interface Readiness {
  sampledAt: string; configurationReady: boolean; acceptanceComplete: boolean;
  checks: Array<{ key: string; status: 'pass' | 'blocked' | 'pending'; message: string }>;
  platforms: Array<{ platform: string; enabled: boolean; configured: boolean; usable: boolean; boundAccounts: number | null; verifiedPosts: number | null; message: string }>;
  rollout: { mode: string; owners: number; accounts: number };
  runtime: { sampledAt: string; workers: number; issues: Array<{ key: string; platform: string; message: string; count: number; critical?: boolean }> } | null;
}
export default function SocialPublishing() {
  const [data, setData] = useState<Operations>(), [page, setPage] = useState(1), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false);
  const [form] = Form.useForm(); const { hasPermission } = usePermission();
  const [readiness, setReadiness] = useState<Readiness>(), [readinessError, setReadinessError] = useState('');
  const load = useCallback(async () => { setLoading(true); try { const result = await api.get<never, { data: Operations }>('/social', { params: { page, pageSize: 20 } }); setData(result.data); setError(''); } catch { setError('发布运营数据加载失败，请重试'); } finally { setLoading(false); } }, [page]);
  useEffect(() => { void load(); }, [load]);
  const loadReadiness = useCallback(async () => {
    try { const result = await api.get<never, { data: Readiness }>('/social/readiness'); setReadiness(result.data); setReadinessError(''); }
    catch { setReadinessError('就绪检查加载失败，请检查后台服务和读取权限'); }
  }, []);
  useEffect(() => { void loadReadiness(); const timer = window.setInterval(() => { if (!document.hidden) { void loadReadiness(); void load(); } }, 30000); return () => clearInterval(timer); }, [loadReadiness, load]);
  const control = async () => {
    const input = await form.validateFields(); setBusy(true);
    try { await api.patch('/social/controls', input); setOpen(false); void message.success('发布控制已更新'); await load(); }
    catch { void message.error('保存失败，请检查权限和范围格式'); } finally { setBusy(false); }
  };
  return <Space direction="vertical" style={{ width: '100%' }} size="large"><Space style={{ width: '100%', justifyContent: 'space-between' }}><Typography.Title level={3}>发布中心运营</Typography.Title><Space><Button onClick={() => { void load(); void loadReadiness(); }}>刷新</Button>{hasPermission('social:update') && <Button type="primary" onClick={() => { form.setFieldsValue({ key: 'global', paused: true }); setOpen(true); }}>暂停 / 恢复发布</Button>}</Space></Space>
    {error && <Alert type="error" message={error} />}
    <Alert type="info" message="应用凭证、加密密钥及获批权限在受控配置中管理。这里展示配置状态和脱敏任务，不提供管理员代发。暂停阻止新的提交，已经提交平台的作品继续保留。" />
    {readinessError && <Alert type="error" message={readinessError} />}
    {readiness && <Card title="上线就绪与灰度范围"><Space direction="vertical" style={{ width: '100%' }}>
      <Alert type={readiness.configurationReady ? 'info' : 'warning'} message={readiness.configurationReady ? '环境检查已通过，真实平台验收待完成' : '环境仍有未就绪项，请按下表处理'} description="当前库中的绑定、公开作品记录仅作为联调线索。应用审批、真实账号发布和告警渠道送达需要平台证据。" />
      <Space wrap><Tag color={readiness.rollout.mode === 'allowlist' ? 'orange' : 'blue'}>{readiness.rollout.mode === 'allowlist' ? '白名单灰度' : '全量开放配置'}</Tag><span>开放用户 {readiness.rollout.owners} · 开放账号 {readiness.rollout.accounts}</span><span>在线发布消费者 {readiness.runtime?.workers ?? '—'}</span><span>监控采集：{readiness.runtime ? new Date(readiness.runtime.sampledAt).toLocaleString() : '尚无数据'}</span></Space>
      {readiness.runtime?.issues.map(i => <Alert key={`${i.platform}:${i.key}`} type={i.critical ? 'error' : 'warning'} showIcon message={`${i.platform === 'all' ? '系统' : i.platform}：${i.message}（${i.count}）`} />)}
      <Table rowKey="key" size="small" pagination={false} dataSource={readiness.checks} columns={[{ title: '检查项', dataIndex: 'message' }, { title: '结果', dataIndex: 'status', render: s => <Tag color={s === 'pass' ? 'green' : s === 'pending' ? 'blue' : 'orange'}>{s === 'pass' ? '通过' : s === 'pending' ? '待真实验收' : '未就绪'}</Tag> }]} />
      <Space wrap>{readiness.platforms.map(p => <Tag key={p.platform}>{p.platform}：当前库授权账号 {p.boundAccounts ?? '—'} · 已查询公开作品 {p.verifiedPosts ?? '—'}</Tag>)}</Space>
      <Typography.Text type="secondary">在通知规则中选择“发布中心异常”和“发布中心恢复”，配置接收人及渠道。异常默认每 15 分钟提醒一次，恢复时提醒一次。</Typography.Text>
    </Space></Card>}
    <Space wrap>{Object.entries(data?.queue || {}).map(([key, value]) => <Card key={key} size="small"><Statistic title={`队列 ${key}`} value={value} /></Card>)}{data?.states.map(s => <Tag key={s._id}>{s._id}: {s.count}</Tag>)}</Space>
    <Space wrap>{data?.platforms.map(p => <Card key={p.platform} title={p.platform === 'douyin' ? '抖音' : '快手'}><Tag color={p.configured ? 'green' : 'default'}>{p.configured ? '已配置' : '未配置'}</Tag><p>直接视频：{p.directVideo ? '已启用' : '未启用'} · 平台确认：{p.platformConfirm ? '已启用' : '未启用'} · 数据查询：{p.query ? '已启用' : '未启用'}</p><Typography.Text type="secondary">{p.reason}</Typography.Text></Card>)}</Space>
    <Card title="暂停范围"><Space wrap>{data?.controls.filter(c => c.paused).map(c => <Tag color="orange" key={c.key}>{c.key}</Tag>)}{!data?.controls.some(c => c.paused) && '没有手动暂停范围'}</Space></Card>
    <Table rowKey="id" loading={loading} dataSource={data?.items || []} pagination={{ current: page, total: data?.total || 0, pageSize: 20, showSizeChanger: false, onChange: setPage }} columns={[
      { title: '发布目标 ID', dataIndex: 'id', ellipsis: true }, { title: '用户', dataIndex: 'ownerId', ellipsis: true }, { title: '账号 ID', dataIndex: 'accountId', ellipsis: true }, { title: '平台', dataIndex: 'platform' },
      { title: '标题', dataIndex: 'title', ellipsis: true }, { title: '状态', dataIndex: 'status' }, { title: '计划时间', dataIndex: 'scheduledAt', render: v => new Date(v).toLocaleString() }, { title: '错误码', dataIndex: 'errorCode' }, { title: '原因', dataIndex: 'errorMessage' },
    ]} />
    <Modal title="发布控制" open={open} onCancel={() => setOpen(false)} onOk={() => void control()} confirmLoading={busy}><Form form={form} layout="vertical"><Form.Item name="key" label="控制范围" rules={[{ required: true }]}><Input placeholder="global / platform:douyin / user:用户ID / account:账号ID" /></Form.Item><Form.Item name="paused" label="暂停该范围" valuePropName="checked"><Switch /></Form.Item></Form></Modal>
  </Space>;
}
