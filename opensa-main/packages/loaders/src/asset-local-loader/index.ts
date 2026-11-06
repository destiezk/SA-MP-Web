/** Local loader (plan 053): reads a user-picked raw GTA install folder into the VFS. Chromium-only. */
export {
  AssetLocalLoader,
  type AssetLocalLoaderConfig,
  type LocalLoaderSink,
  type LocalLoaderStats,
} from './asset-local-loader';
export { type DirectoryPickerMode, directoryPickerMode } from './directory-fallback';
export { type CoverageReport, InstallIncompleteError } from './install-report';
