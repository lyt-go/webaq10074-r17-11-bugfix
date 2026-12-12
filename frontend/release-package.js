export async function readReleaseDirectory(selection, kind) {
  const publicDirectory = kind === 'public';
  const manifestName = publicDirectory ? 'release-manifest.json' : 'support-manifest.json';
  const files = new Map(Array.from(selection, file => [file.webkitRelativePath.split('/').slice(1).join('/'), file]));
  const manifestFile = files.get(manifestName);
  if (!manifestFile) throw new Error('目录缺少对应清单。');
  const manifest = JSON.parse(await manifestFile.text());
  if (!manifest || !Array.isArray(manifest.files) || !/^[\da-f]{64}$/.test(manifest.buildId)
      || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][\da-z.-]+)?$/i.test(manifest.version)) {
    throw new Error('清单没有有效的版本、构建编号或文件项目。');
  }
  files.delete(manifestName);
  if (files.size !== manifest.files.length || new Set(manifest.files.map(entry => entry.path)).size !== manifest.files.length) {
    throw new Error('目录文件和清单数量不同。');
  }
  for (const entry of manifest.files) {
    const file = files.get(entry.path);
    if (!file || file.size !== entry.bytes || await sha256(file) !== entry.sha256) {
      throw new Error('目录文件与清单校验值不同。');
    }
    if (publicDirectory && (/\.map$/i.test(entry.path) ||
        (/\.js$/i.test(entry.path) && /^\s*\/\/[#@]\s*sourceMappingURL\s*=/m.test(await file.text())))) {
      throw new Error('公开件含调试映射，无法签发。');
    }
    if (!publicDirectory && !entry.path.endsWith('.map')) throw new Error('调试目录含非映射文件。');
  }
  return { manifest, files };
}

async function sha256(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function formatPosition(position) {
  return position ? `${position.source}:${position.line}:${position.column}` : '该位置没有源码记录。';
}
