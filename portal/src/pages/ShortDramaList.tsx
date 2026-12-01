import StudioHome, { StudioLibrary } from '../components/Studio/StudioHome';
import { StudioTheme } from '../components/Studio/StudioCommon';
export default function ShortDramaList({ mode = 'library' }: { mode?: 'library' | 'create' }) { return mode === 'create' ? <StudioHome /> : <StudioTheme><StudioLibrary /></StudioTheme>; }
