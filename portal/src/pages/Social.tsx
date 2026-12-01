import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, Avatar, Button, Card, Empty, Input, List, Modal, Pagination, Popconfirm, QRCode, Space, Spin, Table, Tabs, Tag, Typography, message } from 'antd';
import { socialApi, SocialAccount, SocialAnalytics, SocialCapabilities, SocialPost, SocialTarget } from '../services/social-api';
import SocialEditor, { socialError, socialNames as names, socialTime as time } from '../components/SocialEditor';
import './Social.css';

export const socialStates: Record<string, string> = { scheduled: '待执行', preparing: '准备素材', uploading: '上传中', submitting: '提交中', processing: '平台已受理，待核实', published: '已发布', awaiting_confirmation: '待前往平台确认', needs_auth: '需要重新授权', retryable: '等待重试', failed: '发布失败', rejected: '审核拒绝', cancelled: '已取消', unknown: '结果待核实', missed: '已错过计划时间' };
export default function Social() {
  const [params, setParams] = useSearchParams();
  const [accounts, setAccounts] = useState<SocialAccount[]>([]), [platforms, setPlatforms] = useState<SocialCapabilities[]>([]);
  const [posts, setPosts] = useState<SocialPost[]>([]), [metrics, setMetrics] = useState<SocialAnalytics[]>([]);
  const [page, setPage] = useState(1), [total, setTotal] = useState(0), [metricTotal, setMetricTotal] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [loading, setLoading] = useState(false), [editor, setEditor] = useState(!!params.get('assetId')?.match(/^[a-f0-9-]{36}$/i)), [draft, setDraft] = useState<SocialPost>();
  const [link, setLink] = useState<{ url: string; expiresAt: string }>(), [resolveTarget, setResolveTarget] = useState<SocialTarget>(), [remoteId, setRemoteId] = useState('');
  const [remarkAccount, setRemarkAccount] = useState<SocialAccount>(), [remark, setRemark] = useState('');
  const [details, setDetails] = useState<Array<{ stage: string; result: string; code?: string; createdAt: string }>>();
  const mounted = useRef(true); const [toast, toastContext] = message.useMessage(); const tab = params.get('tab') || 'posts';
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [a, p, list, analytics] = await Promise.all([socialApi.accounts(), socialApi.platforms(), socialApi.list(page), socialApi.analytics(page)]);
      if (!mounted.current) return;
      setAccounts(a.data); setPlatforms(p.data); setPosts(list.data.items); setTotal(list.data.total); setMetrics(analytics.data.items); setMetricTotal(analytics.data.total); setError('');
    } catch (e) { if (mounted.current) setError(socialError(e)); } finally { if (mounted.current) setLoading(false); }
  }, [page]);
  useEffect(() => { mounted.current = true; void load(); const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 15000); return () => { mounted.current = false; clearInterval(timer); }; }, [load]);
  useEffect(() => { const binding = params.get('binding'); if (binding) { void toast[binding === 'success' ? 'success' : 'error'](binding === 'success' ? '平台账号绑定成功' : '授权未完成，请核对账号和权限后重试'); const next = new URLSearchParams(params); next.delete('binding'); setParams(next, { replace: true }); } }, [params, setParams, toast]);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); await load(true); } catch (e) { void toast.error(socialError(e)); } finally { setBusy(false); } };
  const authorize = (platform: string, id?: string) => run(async () => { window.location.assign((await socialApi.authorize(platform, id)).data.url); });
  const actions = (t: SocialTarget) => <Space wrap>
    {t.status === 'awaiting_confirmation' && <Button size="small" disabled={busy} onClick={() => void run(async () => setLink((await socialApi.link(t.id)).data))}>前往平台确认</Button>}
    {['unknown', 'processing', 'awaiting_confirmation'].includes(t.status) && <Button size="small" onClick={() => { setRemoteId(t.remoteId || ''); setResolveTarget(t); }}>核实作品</Button>}
    {['processing', 'published'].includes(t.status) && t.remoteId && <Button size="small" disabled={busy} onClick={() => void run(async () => { await socialApi.resync(t.id); void toast.success('已安排同步平台状态与数据'); })}>同步数据</Button>}
    {['retryable', 'needs_auth', 'failed', 'missed'].includes(t.status) && !t.remoteId && <Popconfirm title="确认使用当前授权立即重试这份内容？" onConfirm={() => run(() => socialApi.retry(t.id))}><Button size="small" disabled={busy}>重新确认并重试</Button></Popconfirm>}
    {['scheduled', 'retryable', 'needs_auth', 'preparing', 'uploading', 'awaiting_confirmation', 'missed', 'failed'].includes(t.status) && <Popconfirm title="取消尚未提交到平台的任务？" onConfirm={() => run(() => socialApi.cancel(t.id))}><Button size="small" danger>取消</Button></Popconfirm>}
    {t.remoteUrl && <a href={t.remoteUrl} target="_blank" rel="noreferrer">查看作品</a>}
    <Button type="text" size="small" onClick={() => void run(async () => setDetails((await socialApi.details(t.id)).data.attempts))}>执行记录</Button>
  </Space>;
  return <div className="social-page">{toastContext}<header className="social-heading"><div><Typography.Title level={2}>发布中心</Typography.Title><Typography.Text type="secondary">发布已制作的图片与视频，跟踪传播效果。</Typography.Text></div><Space><Button onClick={() => void load()}>刷新</Button><Button type="primary" onClick={() => { setDraft(undefined); const next = new URLSearchParams(params); next.delete('assetId'); setParams(next); setEditor(true); }}>新建发布</Button></Space></header>{error && <Alert type="error" message={error} showIcon />}
    <Tabs activeKey={tab} onChange={value => { setPage(1); setParams({ tab: value }); }} items={[
      { key: 'accounts', label: '平台账号', children: <><Alert type="info" message="账号绑定与发布权限分别授权。可用能力以平台审批和当前授权范围为准。" /><div className="social-grid">{platforms.map(p => <Card key={p.platform} title={names[p.platform]} extra={<Button disabled={!p.configured || busy} onClick={() => void authorize(p.platform)}>绑定账号</Button>}><Tag color={p.configured ? 'green' : 'default'}>{p.configured ? '已配置' : '未配置'}</Tag>{p.directVideo && <Tag>视频直接发布</Tag>}{p.platformConfirm && <Tag>前往平台确认</Tag>}<p>{p.reason}</p></Card>)}</div><List loading={loading} dataSource={accounts} locale={{ emptyText: '尚未绑定账号' }} renderItem={a => <List.Item actions={[
        a.capabilities.businessConnect && <Popconfirm key="business" title="已使用该抖音账号在电脑上扫码完成经营数据授权？" description="首次连接前请先重新授权并确认数据权限。" onConfirm={() => run(async () => { await socialApi.connectBusiness(a.id); void toast.success('经营数据权限已连接，可同步已有作品数据'); })}><Button disabled={busy}>{a.businessStatus === 'active' ? '检查经营权限' : '连接经营数据'}</Button></Popconfirm>,
        <Button key="remark" onClick={() => { setRemarkAccount(a); setRemark(a.remark); }}>备注</Button>, <Button key="auth" disabled={busy} onClick={() => void authorize(a.platform, a.id)}>重新授权</Button>, <Popconfirm key="unbind" title="解绑将取消尚未提交的任务，平台已有作品保留。" onConfirm={() => run(() => socialApi.unbind(a.id))}><Button danger disabled={busy}>解绑</Button></Popconfirm>,
      ]}><List.Item.Meta avatar={<Avatar src={a.avatar} />} title={<Space>{a.nickname}{a.remark && `（${a.remark}）`}<Tag>{names[a.platform]}</Tag><Tag color={a.status === 'active' ? 'green' : 'orange'}>{a.status === 'active' ? '已授权' : '需重新授权'}</Tag>{a.paused && <Tag>已暂停</Tag>}</Space>} description={<><div>授权到期：{time(a.expiresAt)}</div><div>已授权：{a.scopes.join('、') || '无'}</div>{a.capabilities.queryMode === 'business' && <div>经营数据：{a.businessStatus === 'active' ? '已连接' : a.businessStatus === 'needs_auth' ? '需重新连接' : '尚未连接'} · 到期 {time(a.businessExpiresAt)}</div>}</>} /></List.Item>} /></> },
      { key: 'posts', label: '发布记录', children: <Spin spinning={loading}><List dataSource={posts} locale={{ emptyText: <Empty description="还没有发布计划" /> }} renderItem={p => <Card className="social-post" key={p.id} title={p.content.title || '未命名草稿'} extra={<Space><Tag>{p.status === 'draft' ? '草稿' : p.targets.some(t => t.status === 'published') && p.targets.some(t => !['published', 'cancelled'].includes(t.status)) ? '部分完成' : '已确认'}</Tag>{p.status === 'draft' && <Button onClick={() => { setDraft(p); setEditor(true); }}>继续编辑</Button>}</Space>}><Typography.Text type="secondary">{time(p.createdAt)} · {p.content.aiGenerated ? 'AI 生成内容' : '用户提供内容'}</Typography.Text>{p.targets.map(t => <div className="social-target" key={t.id}><Space wrap><strong>{accounts.find(a => a.id === t.accountId)?.nickname || '已解绑账号'}</strong><Tag>{names[t.platform]}</Tag><Tag color={t.status === 'published' ? 'green' : 'blue'}>{socialStates[t.status] || t.status}</Tag><span>{time(t.scheduledAt)}</span></Space><p>{t.title}</p>{t.errorMessage && <Alert type="warning" message={t.errorMessage} />}{actions(t)}</div>)}</Card>} /><Pagination current={page} total={total} pageSize={20} showSizeChanger={false} onChange={setPage} /></Spin> },
      { key: 'analytics', label: '传播效果', children: <><Alert type="info" message="数据为平台累计值；— 表示未获得数据。不同平台统计口径不同，请结合更新时间比较。" /><Table rowKey="id" loading={loading} dataSource={metrics} scroll={{ x: 760 }} pagination={{ current: page, total: metricTotal, pageSize: 20, showSizeChanger: false, onChange: setPage }} columns={[
        { title: '作品', dataIndex: 'title' }, { title: '平台', dataIndex: 'platform', render: p => names[p] }, { title: '状态', dataIndex: 'status', render: s => socialStates[s] || s }, ...[['plays', '播放'], ['likes', '点赞'], ['comments', '评论'], ['shares', '分享']].map(([field, title]) => ({ title, key: field, render: (_: unknown, row: SocialAnalytics) => row.snapshot?.metrics[field]?.toLocaleString() ?? '—' })), { title: '更新时间', render: (_: unknown, row: SocialAnalytics) => time(row.snapshot?.sampledAt) },
      ]} /></> },
    ]} />
    {editor && <SocialEditor initial={draft} initialAssetId={draft ? undefined : params.get('assetId') || undefined} accounts={accounts} onClose={() => { setEditor(false); void load(true); }} />}
    <Modal title="使用抖音扫码并确认发布" open={!!link} onCancel={() => setLink(undefined)} footer={<Button onClick={() => setLink(undefined)}>完成</Button>}><Alert type="info" message="请核对抖音当前账号，完成内容检查和 AI 声明后手动发布。打开二维码不会标记为已发布。" />{link && <><QRCode value={link.url} size={240} style={{ margin: '20px auto' }} /><p>有效至 {time(link.expiresAt)}</p><a href={link.url}>在手机上打开抖音</a></>}</Modal>
    <Modal title="核实平台作品" open={!!resolveTarget} onCancel={() => setResolveTarget(undefined)} confirmLoading={busy} onOk={() => void run(async () => { if (resolveTarget) await socialApi.resolve(resolveTarget.id, remoteId); setResolveTarget(undefined); })}><Alert type="info" message="填写平台作品 ID。系统将查询该账号下的作品核实归属；新版经营数据缺少公开可见性证明时，保留已受理状态。缺少查询权限时保留待核实状态。" /><Input value={remoteId} maxLength={512} onChange={e => setRemoteId(e.target.value)} placeholder="平台作品 ID" /></Modal>
    <Modal title="执行记录" open={!!details} onCancel={() => setDetails(undefined)} footer={null}><List dataSource={details || []} renderItem={d => <List.Item>{time(d.createdAt)} · {d.stage} · {d.result}{d.code ? ` · ${d.code}` : ''}</List.Item>} /></Modal>
    <Modal title="账号备注" open={!!remarkAccount} onCancel={() => setRemarkAccount(undefined)} onOk={() => void run(async () => { if (remarkAccount) await socialApi.remark(remarkAccount.id, remark); setRemarkAccount(undefined); })}><Input value={remark} maxLength={100} onChange={e => setRemark(e.target.value)} /></Modal>
  </div>;
}
