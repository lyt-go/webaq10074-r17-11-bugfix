// 源码定位依赖 source-map 解析，体积较大，仅在实际复验时按需加载。
async function loadLocateFrame() {
  const { locateFrame } = await import('./release-locate.js');
  return locateFrame;
}

const CAPTURE = 'release-browser-frames';
const CASE = 'release-diagnostic-case';
const RESULT = 'release-diagnostic-result';
const RECORD = 'release-verify-desk:diagnostic-case:';
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{64}$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\da-z.-]+)?$/i;
const SCRIPT = /^assets\/(?:[\w-]+\/)*[\w.-]+\.js$/;

function readArtifact(text, type) {
  let item;
  try {
    item = JSON.parse(text);
  } catch {
    throw new Error('无法读取诊断文件。');
  }
  if (item?.type !== type || item.formatVersion !== 1 || typeof item.version !== 'string'
      || !VERSION.test(item.version) || typeof item.buildId !== 'string' || !SHA.test(item.buildId)) {
    throw new Error('诊断文件类型或发布身份不符。');
  }
  return item;
}

function coordinate(item) {
  if (!Number.isSafeInteger(item?.line) || item.line < 1
      || !Number.isSafeInteger(item.column) || item.column < 0) {
    throw new Error('生成行须从 1 开始，列须从 0 开始。');
  }
  return { line: item.line, column: item.column };
}

function frames(item) {
  if (!Array.isArray(item.frames) || !item.frames.length || item.frames.length > 20) {
    throw new Error('请选择含 1 至 20 条浏览器栈帧的采集文件。');
  }
  return item.frames.map(frame => {
    if (typeof frame?.script !== 'string' || !SCRIPT.test(frame.script)) {
      throw new Error('栈帧须使用公开目录中的脚本相对路径。');
    }
    return { script: frame.script, ...coordinate(frame) };
  });
}

function matchesBuild(item, { publication, diagnostics }) {
  const matches = directory => directory?.manifest.version === item.version
    && directory.manifest.buildId === item.buildId;
  if (!matches(publication) || !matches(diagnostics)) {
    throw new Error('请选入诊断文件对应的公开目录和私有调试目录。');
  }
}

function fingerprints(script, { publication, diagnostics }) {
  const publicFile = publication.manifest.files.find(file => file.path === script);
  const privateFile = diagnostics.manifest.files.find(file => file.path === `${script}.map`);
  if (!publicFile || !privateFile) throw new Error(`所选目录缺少 ${script} 或它的私有映射。`);
  return { scriptSha256: publicFile.sha256, mapSha256: privateFile.sha256 };
}

export function readFrameCapture(text) {
  const item = readArtifact(text, CAPTURE);
  return { version: item.version, buildId: item.buildId, frames: frames(item) };
}

export function prepareDiagnosticCase(capture, directories) {
  matchesBuild(capture, directories);
  const ticket = {
    type: CASE, formatVersion: 1, id: crypto.randomUUID(), version: capture.version, buildId: capture.buildId,
    frames: capture.frames.map(frame => ({ ...frame, ...fingerprints(frame.script, directories) })),
  };
  localStorage.setItem(RECORD + ticket.id, JSON.stringify({ ticket }));
  return ticket;
}

export function readDiagnosticCase(text) {
  const item = readArtifact(text, CASE);
  if (typeof item.id !== 'string' || !ID.test(item.id)) throw new Error('复验单缺少有效编号。');
  return {
    id: item.id, version: item.version, buildId: item.buildId,
    frames: frames(item).map((frame, index) => {
      const { scriptSha256, mapSha256 } = item.frames[index];
      if (typeof scriptSha256 !== 'string' || !SHA.test(scriptSha256)
          || typeof mapSha256 !== 'string' || !SHA.test(mapSha256)) {
        throw new Error('复验单缺少脚本或私有映射的校验值。');
      }
      return { ...frame, scriptSha256, mapSha256 };
    }),
  };
}

export async function replayDiagnosticCase(ticket, directories) {
  matchesBuild(ticket, directories);
  const { publication, diagnostics } = directories;
  const locateFrame = await loadLocateFrame();
  const positions = [];
  for (const frame of ticket.frames) {
    const { scriptSha256, mapSha256 } = fingerprints(frame.script, directories);
    if (scriptSha256 !== frame.scriptSha256 || mapSha256 !== frame.mapSha256) {
      throw new Error('所选脚本或私有映射与原复验单不同。');
    }
    const position = await locateFrame(publication, diagnostics, frame.script, frame.line, frame.column);
    if (!position) throw new Error('此栈帧没有可复验的源码位置。');
    positions.push(position);
  }
  return { type: RESULT, formatVersion: 1, caseId: ticket.id, version: ticket.version, buildId: ticket.buildId, positions };
}

export function readDiagnosticResult(text) {
  const item = readArtifact(text, RESULT);
  if (typeof item.caseId !== 'string' || !ID.test(item.caseId) || !Array.isArray(item.positions)
      || !item.positions.length || item.positions.length > 20) throw new Error('定位结果缺少编号或源码位置。');
  const positions = item.positions.map(position => {
    if (typeof position?.source !== 'string' || !position.source.trim()) throw new Error('定位结果缺少源码路径。');
    return { source: position.source, ...coordinate(position) };
  });
  return { type: RESULT, formatVersion: 1, caseId: item.caseId, version: item.version, buildId: item.buildId, positions };
}

export function findDiagnosticRecord(id) {
  if (!ID.test(id)) return undefined;
  return JSON.parse(localStorage.getItem(RECORD + id));
}

export function closeDiagnosticCase(expected, received) {
  const record = findDiagnosticRecord(expected.caseId);
  if (!record || JSON.stringify(expected) !== JSON.stringify(received)) {
    throw new Error('接手席的结果与本席复验不一致。');
  }
  if (record.closedAt) return record;
  const completed = { ...record, result: expected, closedAt: new Date().toISOString() };
  localStorage.setItem(RECORD + expected.caseId, JSON.stringify(completed));
  return completed;
}
