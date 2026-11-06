/** Native installation folders only. Executables, plugins, movies and radio/voice banks never enter packs. */
export function isImportGtaSourceFile(relativePath: string): boolean {
  const name = relativePath.split('\\').join('/').toLowerCase();
  if (name.split('/').some((part) => part === '..' || part === '.ds_store')) return false;
  const root = name.split('/')[0];
  if (['anim', 'data', 'models', 'player', 'text', 'vehicles'].includes(root)) return true;

  return name.startsWith('audio/config/') || /^audio\/sfx\/(?:feet|genrl|pain_a)$/.test(name);
}
