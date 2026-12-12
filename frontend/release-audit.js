import { availableReleases, downloadReceipt, issueReceipt, readReceipts } from './release-evidence.js';
import { formatPosition, readReleaseDirectory } from './release-package.js';
import { locateFrame } from './release-locate.js';
import { createReview, downloadReview } from './maintenance-store.js';
import { compareReader, recheckReader } from './release-comparison.js';
import { fetchCabinetDirectory, fetchCabinetOrder } from './release-media-cabinet.js';
import { readMediaOrder } from './release-media-store.js';

const publicInput = document.querySelector('#public-directory');
const cabinetSite = document.querySelector('#audit-cabinet-site');
const loadCabinet = document.querySelector('#audit-cabinet-load');
const supportInput = document.querySelector('#support-directory');
const publicResult = document.querySelector('#public-result');
const supportResult = document.querySelector('#support-result');
const frameResult = document.querySelector('#frame-result');
const receiptResult = document.querySelector('#receipt-result');
const fileList = document.querySelector('#public-files');
const scriptPath = document.querySelector('#script-path');
const approve = document.querySelector('#approve');
const download = document.querySelector('#download-receipt');
const downloadMaintenance = document.querySelector('#download-maintenance-review');
const generateForm = document.querySelector('#locate-frame');
const comparisonInput = document.querySelector('#comparison-directory');
const comparisonResult = document.querySelector('#comparison-result');
const comparisonChanges = document.querySelector('#comparison-changes');
const recheckForm = document.querySelector('#comparison-recheck');
const readerAddress = document.querySelector('#comparison-reader-url');
const recheckButton = document.querySelector('#comparison-run');
const recheckResult = document.querySelector('#comparison-recheck-result');
const comparisonPreview = document.querySelector('#comparison-preview');

let publication;
let diagnostics;
let receipt;
let maintenanceReview;
let locationAttempt = 0;
let publicSelection = 0;
let supportSelection = 0;
let reference;
let referenceSelection = 0;
let comparisonAttempt = 0;
let recheckAttempt = 0;
let comparisonPending = false;
let readerRecheckNeeded = false;
let readerRechecked = false;

function clearLocation() {
  locationAttempt += 1;
  maintenanceReview = undefined;
  downloadMaintenance.disabled = true;
  frameResult.textContent = '';
}

function showOptions() {
  const paths = publication ? [...publication.files.keys()].filter(path => path.endsWith('.js')) : [];
  scriptPath.replaceChildren(...paths.map(path => new Option(path, path)));
}

function updateApproval() {
  approve.disabled = !publication || !availableReleases().has(publication.manifest.version) ||
    comparisonPending || (readerRecheckNeeded && !readerRechecked);
}

function clearRecheck() {
  recheckAttempt += 1;
  readerRechecked = false;
  recheckButton.disabled = false;
  recheckResult.textContent = '';
  comparisonPreview.replaceChildren();
}

async function updateComparison() {
  const attempt = ++comparisonAttempt;
  clearRecheck();
  comparisonPending = Boolean(comparisonInput.files.length);
  readerRecheckNeeded = false;
  recheckForm.hidden = true;
  comparisonChanges.replaceChildren();
  updateApproval();
  if (!reference) return;
  if (!publication) {
    comparisonResult.textContent = '参考公开目录已核对，请选择候选公开目录。';
    return;
  }
  try {
    const changes = await compareReader(reference, publication);
    if (attempt !== comparisonAttempt) return;
    comparisonPending = false;
    readerRecheckNeeded = changes.length > 0;
    comparisonChanges.replaceChildren(...changes.map(({ path, change }) => {
      const item = document.createElement('li');
      item.textContent = `${change} ${path}`;
      return item;
    }));
    comparisonResult.textContent = readerRecheckNeeded
      ? '读者入口文件有变化，候选需完成补验后才能签发。' : '读者入口文件无变化，可以按原流程签发。';
    recheckForm.hidden = !readerRecheckNeeded;
  } catch {
    if (attempt !== comparisonAttempt) return;
    comparisonResult.textContent = '无法对照两份公开目录，请重新选入。';
  }
  updateApproval();
}

comparisonInput.addEventListener('change', async () => {
  const selected = ++referenceSelection;
  reference = undefined;
  comparisonResult.textContent = comparisonInput.files.length ? '正在核对参考公开目录。' : '';
  void updateComparison();
  if (!comparisonInput.files.length) return;
  try {
    const verified = await readReleaseDirectory(comparisonInput.files, 'public');
    if (selected !== referenceSelection) return;
    reference = verified;
    await updateComparison();
  } catch (error) {
    if (selected === referenceSelection) comparisonResult.textContent = error.message;
  }
});

readerAddress.addEventListener('input', () => {
  clearRecheck();
  updateApproval();
});

recheckForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!readerRecheckNeeded || !publication) return;
  clearRecheck();
  const attempt = recheckAttempt;
  const preview = document.createElement('div');
  comparisonPreview.replaceChildren(preview);
  recheckButton.disabled = true;
  recheckResult.textContent = '正在核对候选公开文件并打开实际读者页。';
  updateApproval();
  try {
    await recheckReader(publication, readerAddress.value.trim(), preview);
    if (attempt !== recheckAttempt) return;
    readerRechecked = true;
    recheckResult.textContent = '候选读者页已实际启动，补验通过。';
  } catch (error) {
    if (attempt !== recheckAttempt) return;
    recheckResult.textContent = error.message;
  }
  recheckButton.disabled = false;
  updateApproval();
});

async function selectPublication(readFiles) {
  const selected = ++publicSelection;
  clearLocation();
  publication = undefined;
  receipt = undefined;
  approve.disabled = true;
  download.disabled = true;
  receiptResult.textContent = '';
  fileList.replaceChildren();
  showOptions();
  void updateComparison();
  try {
    const selection = await readFiles();
    if (selected !== publicSelection || !selection.length) return;
    const verified = await readReleaseDirectory(selection, 'public');
    if (selected !== publicSelection) return;
    publication = verified;
    const { version, buildId, files } = verified.manifest;
    publicResult.textContent = `${version} 已核对 ${files.length} 个公开文件。`;
    fileList.replaceChildren(...files.map(entry => {
      const item = document.createElement('li');
      item.textContent = entry.path;
      return item;
    }));
    showOptions();
    if (!availableReleases().has(version)) receiptResult.textContent = '请先在发布列表登记该版本。';
    void updateComparison();
    const previous = readReceipts()[version];
    if (previous?.buildId === buildId) {
      receipt = previous;
      download.disabled = false;
    }
  } catch (error) {
    if (selected === publicSelection) publicResult.textContent = error.message;
  }
}

publicInput.addEventListener('change', () => selectPublication(() => publicInput.files));
loadCabinet.addEventListener('click', () => {
  const site = cabinetSite.value.trim();
  if (!site) {
    publicResult.textContent = '请输入接班介质柜站点。';
    return;
  }
  return selectPublication(async () => {
    const order = readMediaOrder(await fetchCabinetOrder(site));
    if (order.site !== site || order.formatVersion !== 2) throw new Error('请读取本站公开介质柜。');
    return fetchCabinetDirectory(order);
  });
});

supportInput.addEventListener('change', async () => {
  const selected = ++supportSelection;
  diagnostics = undefined;
  clearLocation();
  try {
    const verified = await readReleaseDirectory(supportInput.files, 'support');
    if (selected !== supportSelection) return;
    diagnostics = verified;
    supportResult.textContent = `${verified.manifest.version} 已读取 ${verified.files.size} 份调试映射。`;
  } catch (error) {
    if (selected === supportSelection) supportResult.textContent = error.message;
  }
});

approve.addEventListener('click', () => {
  updateApproval();
  if (approve.disabled) return;
  receipt = issueReceipt(publication.manifest);
  receiptResult.textContent = `${receipt.version} 公开验收已签发。`;
  download.disabled = false;
});

download.addEventListener('click', () => downloadReceipt(receipt));

generateForm.addEventListener('input', clearLocation);
generateForm.addEventListener('submit', async event => {
  event.preventDefault();
  clearLocation();
  const attempt = locationAttempt;
  const selectedPublication = publication;
  const script = scriptPath.value;
  const line = document.querySelector('#generated-line').valueAsNumber;
  const column = document.querySelector('#generated-column').valueAsNumber;
  try {
    const position = await locateFrame(selectedPublication, diagnostics, script, line, column);
    if (attempt !== locationAttempt) return;
    frameResult.textContent = formatPosition(position);
    if (position) {
      maintenanceReview = createReview(selectedPublication.manifest, script, line, column, position);
      downloadMaintenance.disabled = false;
    }
  } catch (error) {
    if (attempt === locationAttempt) frameResult.textContent = error.message;
  }
});

downloadMaintenance.addEventListener('click', () => {
  if (maintenanceReview) downloadReview(maintenanceReview);
});
