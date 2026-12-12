import { SourceMapConsumer } from 'source-map-js';

export async function locateFrame(publication, diagnostics, script, line, column) {
  if (!publication || !diagnostics || publication.manifest.buildId !== diagnostics.manifest.buildId
      || publication.manifest.version !== diagnostics.manifest.version) {
    throw new Error('请先选择同一构建的公开目录和调试目录。');
  }
  const mapFile = diagnostics.files.get(`${script}.map`);
  if (!publication.files.has(script) || !mapFile) throw new Error('所选脚本暂无调试映射。');
  try {
    const map = new SourceMapConsumer(JSON.parse(await mapFile.text()));
    const { source, line: originalLine, column: originalColumn } = map.originalPositionFor({ line, column });
    return source ? { source, line: originalLine, column: originalColumn } : null;
  } catch {
    throw new Error('无法读取该脚本的调试映射。');
  }
}
