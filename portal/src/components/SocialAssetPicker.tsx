import { useState } from 'react';
import { Button, Image, Select } from 'antd';
import { FileImageOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { WorkflowAsset } from '../services/workflow-assets-api';
import './SocialAssetPicker.css';

function AssetThumbnail({ asset }: { asset: WorkflowAsset }) {
  const [failed, setFailed] = useState(false);
  return <span className="social-asset-thumbnail" aria-hidden="true">
    {failed || !asset.url ? (asset.kind === 'video' ? <PlayCircleOutlined /> : <FileImageOutlined />) :
      asset.kind === 'video' ? <><video src={asset.url} preload="metadata" muted playsInline onError={() => setFailed(true)} /><PlayCircleOutlined className="social-asset-play" /></> :
        <img src={asset.url} alt="" loading="lazy" onError={() => setFailed(true)} />}
  </span>;
}

function assetDescription(asset: WorkflowAsset) {
  return `${asset.kind === 'video' ? '视频' : '图片'}${asset.size ? ` · ${asset.size >= 1024 * 1024 ? `${(asset.size / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(asset.size / 1024)} KB`}` : ''}`;
}

export default function SocialAssetPicker({ assets, knownAssets, value, onChange, multiple = false }: {
  assets: WorkflowAsset[]; knownAssets: WorkflowAsset[]; value: string[];
  onChange: (value: string[]) => void; multiple?: boolean;
}) {
  const selected = value.map(id => knownAssets.find(asset => asset.id === id));
  const options = [...assets, ...selected.filter((asset): asset is WorkflowAsset => !!asset && !assets.some(item => item.id === asset.id))];
  return <div className="social-asset-picker">
    <Select
      aria-label={multiple ? '选择发布素材' : '选择视频封面'}
      mode={multiple ? 'multiple' : undefined}
      allowClear showSearch optionFilterProp="label"
      placeholder={multiple ? '搜索并选择图片或视频' : '搜索并选择封面图片'}
      value={multiple ? value : value[0]}
      onChange={next => onChange(Array.isArray(next) ? next : next ? [next] : [])}
      options={options.map(asset => ({ value: asset.id, label: asset.name, asset }))}
      listHeight={304} listItemHeight={76}
      optionRender={option => <div className="social-asset-option">
        <AssetThumbnail key={option.data.asset.url} asset={option.data.asset} />
        <span className="social-asset-description"><span className="social-asset-name" title={option.label as string}>{option.label}</span><small>{assetDescription(option.data.asset)}</small></span>
      </div>}
      notFoundContent="暂无匹配素材"
    />
    {!!value.length && <div className="social-asset-selection" aria-label={multiple ? '已选发布素材预览' : '已选封面预览'}>
      {value.map((id, index) => {
        const asset = selected[index];
        return <div className="social-asset-card" key={id}>
          <div className="social-asset-preview">
            {asset?.url ? asset.kind === 'video' ? <video controls preload="metadata" playsInline src={asset.url} aria-label={asset.name} /> : <Image width="100%" height="100%" src={asset.url} alt={asset.name} /> : <span>该素材暂不可预览</span>}
            {multiple && <span className="social-asset-order">{index + 1}</span>}
          </div>
          <div className="social-asset-card-info"><div className="social-asset-description"><span className="social-asset-name" title={asset?.name}>{asset?.name || '未加载的素材'}</span><small>{asset ? assetDescription(asset) : '请在素材列表中查看'}</small></div><Button size="small" type="text" aria-label={`移除${asset?.name || '素材'}`} onClick={() => onChange(value.filter(item => item !== id))}>移除</Button></div>
        </div>;
      })}
    </div>}
  </div>;
}
