import { acceptArchiveReturn, archiveCloseStatus, closeArchiveRound, readArchiveReturn } from './diagnostic-archive-close.js';
import { findArchive, prepareArchive, readArchive, registerArchive } from './diagnostic-archive.js';
import { downloadJSON } from './json-download.js';
import { formatPosition, readReleaseDirectory } from './release-package.js';
import { archiveCase, findDisposition, issueDisposition } from './diagnostic-archive-disposition.js';
import { makeRecheck } from './diagnostic-recheck.js';
import {
  acceptSupplementaryReceipt, confirmSupplementaryWithdrawal, makeSupplementaryOrder,
  readSupplementaryReceipt, requestSupplementaryWithdrawal, supplementaryStatus,
} from './diagnostic-supplementary.js';

const element = id => document.querySelector(`#archive-${id}`);

element('review').addEventListener('submit', async event => {
  event.preventDefault();
  const button = element('check');
  if (button.disabled) return;
  const name = element('name').value;
  const publicFiles = Array.from(element('public').files);
  const supportFiles = Array.from(element('support').files);
  const closedFiles = Array.from(element('closed').files);
  const controls = Array.from(element('review').elements);
  controls.forEach(control => { control.disabled = true; });
  const status = element('review-status');
  status.textContent = '正在核对结案材料。';
  try {
    const [publication, diagnostics] = await Promise.all([
      readReleaseDirectory(publicFiles, 'public'),
      readReleaseDirectory(supportFiles, 'support'),
    ]);
    const archive = await prepareArchive(name, closedFiles, { publication, diagnostics });
    downloadJSON(archive, `diagnostic-archive-${archive.id}.json`);
    status.textContent = `已核对 ${archive.cases.length} 份结案材料 · ${archive.id}`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
});

element('receive').addEventListener('submit', async event => {
  event.preventDefault();
  const input = element('file');
  const file = input.files[0];
  const button = element('register');
  if (!file || button.disabled) return;
  button.disabled = true;
  const status = element('receive-status');
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('轮次归档超过 2 MiB。');
    const archive = readArchive(await file.text());
    if (input.files[0] !== file) return;
    const receipt = registerArchive(archive);
    downloadJSON(receipt, `diagnostic-archive-receipt-${receipt.archiveId}.json`);
    element('id').value = receipt.archiveId;
    status.textContent = `已入库 ${receipt.caseIds.length} 份结案材料 · ${receipt.archiveId}`;
  } catch (error) {
    if (input.files[0] === file) status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

element('lookup').addEventListener('submit', event => {
  event.preventDefault();
  const record = findArchive(element('id').value.trim().toLowerCase());
  element('lookup-status').textContent = record
    ? `${record.archive.name} · ${record.receipt.version} · 已入库 ${record.receipt.caseIds.length} 份 · ${record.receipt.receivedAt}`
    : '没有找到已入库的轮次。';
});

const dispositionForm = element('disposition');
const dispositionStatus = element('disposition-status');
const dispositionDetails = element('disposition-details');
const action = element('issue-disposition');
const recheckDownload = element('download-recheck');

function showDisposition() {
  const archiveId = element('disposition-archive').value.trim().toLowerCase();
  const caseId = element('disposition-case').value.trim().toLowerCase();
  const entry = archiveCase(archiveId, caseId);
  const completed = entry && findDisposition(archiveId, caseId);
  dispositionDetails.replaceChildren();
  dispositionStatus.textContent = '';
  action.disabled = !entry;
  recheckDownload.disabled = completed?.decision !== 'recheck';
  if (!entry) {
    dispositionStatus.textContent = '没有找到该轮次的原诊断单。';
    return;
  }
  for (const position of entry.result.positions) {
    const item = document.createElement('li');
    item.textContent = formatPosition(position);
    dispositionDetails.append(item);
  }
  if (completed) dispositionStatus.textContent = `已签发处理回执 · ${completed.issuedAt}`;
}

for (const name of ['disposition-archive', 'disposition-case']) {
  element(name).addEventListener('input', showDisposition);
}

dispositionForm.addEventListener('submit', event => {
  event.preventDefault();
  if (action.disabled) return;
  try {
    const archiveId = element('disposition-archive').value.trim().toLowerCase();
    const caseId = element('disposition-case').value.trim().toLowerCase();
    const receipt = issueDisposition(archiveId, caseId, element('decision').value);
    downloadJSON(receipt, `diagnostic-disposition-${receipt.caseId}.json`);
    showDisposition();
  } catch (error) {
    dispositionStatus.textContent = error.message;
  }
});

recheckDownload.addEventListener('click', () => {
  const archiveId = element('disposition-archive').value.trim().toLowerCase();
  const caseId = element('disposition-case').value.trim().toLowerCase();
  try {
    const work = makeRecheck(findDisposition(archiveId, caseId), archiveCase(archiveId, caseId));
    downloadJSON(work, `diagnostic-recheck-${caseId}.json`);
  } catch (error) {
    dispositionStatus.textContent = error.message;
  }
});

const returnForm = element('return');
const returnFile = element('return-file');
const closeId = element('close-id');
const closeStatus = element('close-status');
const closeDetails = element('close-details');
const selectedArchive = () => closeId.value.trim().toLowerCase();

function renderClose(archiveId) {
  const { cases, close } = archiveCloseStatus(archiveId);
  closeDetails.replaceChildren(...cases.map(item => {
    const row = document.createElement('li');
    const status = !item.decision ? '等待处理' : item.decision === 'verified' ? '确认处理' :
      item.completedAt ? '已回交复检' : '等待复检回交';
    row.textContent = `${item.caseId} · ${status}`;
    return row;
  }));
  closeStatus.textContent = close ? `${archiveId} 已结轮 · ${close.closedAt}` : `${archiveId} 尚未结轮`;
}

function showCloseResult(archiveId, error) {
  closeDetails.replaceChildren();
  try {
    if (error) throw error;
    renderClose(archiveId);
  } catch (failure) {
    closeStatus.textContent = failure.message;
  }
}

closeId.addEventListener('input', () => {
  closeStatus.textContent = '';
  closeDetails.replaceChildren();
});
element('close-read').addEventListener('click', () => showCloseResult(selectedArchive()));
returnForm.addEventListener('submit', async event => {
  event.preventDefault();
  const archiveId = selectedArchive();
  const file = returnFile.files[0];
  const button = element('return-register');
  if (button.disabled) return;
  button.disabled = true;
  try {
    if (!file || file.size > 4096) throw new Error('请选择维护复检回执。');
    const receipt = readArchiveReturn(await file.text());
    if (returnFile.files[0] !== file || selectedArchive() !== archiveId) return;
    await acceptArchiveReturn(archiveId, receipt);
    if (selectedArchive() === archiveId) showCloseResult(archiveId);
  } catch (error) {
    if (selectedArchive() === archiveId) showCloseResult(archiveId, error);
  } finally {
    button.disabled = false;
  }
});

element('close-export').addEventListener('click', async () => {
  const archiveId = selectedArchive();
  try {
    const receipt = await closeArchiveRound(archiveId);
    if (archiveId !== selectedArchive()) return;
    downloadJSON(receipt, `diagnostic-archive-close-${archiveId}.json`);
    showCloseResult(archiveId);
  } catch (error) {
    if (archiveId === selectedArchive()) showCloseResult(archiveId, error);
  }
});

const supplementaryForm = element('supplementary');
const supplementaryOut = element('supplementary-status');
const supplementaryDetails = element('supplementary-details');
const supplementaryIssue = element('supplementary-issue');
const supplementaryWithdraw = element('supplementary-withdraw');
const supplementaryConfirm = element('supplementary-confirm');
const supplementaryAccept = element('supplementary-accept');
const supplementaryDownload = element('supplementary-download');
const supplementaryReceipt = element('supplementary-receipt');
const supplementarySelection = () => ({
  archiveId: element('supplementary-archive').value.trim().toLowerCase(),
  caseId: element('supplementary-case').value.trim().toLowerCase(),
});

function renderSupplementary() {
  const { archiveId, caseId } = supplementarySelection();
  supplementaryDetails.replaceChildren();
  supplementaryOut.textContent = '';
  supplementaryIssue.disabled = true;
  supplementaryWithdraw.disabled = true;
  supplementaryConfirm.disabled = true;
  supplementaryAccept.disabled = true;
  supplementaryDownload.disabled = true;
  if (!archiveId || !caseId) return;
  let closed;
  try {
    closed = archiveCloseStatus(archiveId).close;
  } catch {
    supplementaryOut.textContent = '没有找到已入库的轮次。';
    return;
  }
  if (!closed) {
    supplementaryOut.textContent = '该轮次尚未结轮，不能办理补检。';
    return;
  }
  if (!archiveCase(archiveId, caseId)) {
    supplementaryOut.textContent = '没有找到该轮次的原诊断单。';
    return;
  }
  const { record, state } = supplementaryStatus(archiveId, caseId);
  supplementaryIssue.disabled = !(state === 'none' || state === 'withdrawn');
  supplementaryWithdraw.disabled = state !== 'issued';
  supplementaryConfirm.disabled = state !== 'withdrawal-requested';
  supplementaryAccept.disabled = !(state === 'issued' || state === 'withdrawal-requested');
  supplementaryDownload.disabled = state !== 'completed';
  if (state === 'none') {
    supplementaryOut.textContent = '该诊断单尚未办理补检。';
    return;
  }
  const items = [`补检批次 ${record.order.attempt}`, `工单签发 ${record.order.issuedAt}`];
  if (record.withdrawalRequestedAt) items.push(`撤回申请 ${record.withdrawalRequestedAt}`);
  if (record.withdrawnAt) items.push(`撤回确认 ${record.withdrawnAt}`);
  if (record.certificate) items.push(`实办完成 ${record.certificate.completedAt}`, `凭据签发 ${record.certificate.issuedAt}`);
  supplementaryDetails.replaceChildren(...items.map(text => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
  supplementaryOut.textContent = {
    issued: '补检工单已签发，待维护席办理。',
    'withdrawal-requested': '撤回申请中，待核实维护席是否实际复检，暂不能重开。',
    withdrawn: '补检已撤回，可按原诊断号另行安排。',
    completed: `补检已办结 · 实办 ${record.certificate.completedAt}`,
  }[state];
}

for (const name of ['supplementary-archive', 'supplementary-case']) {
  element(name).addEventListener('input', renderSupplementary);
}

supplementaryForm.addEventListener('submit', event => {
  event.preventDefault();
  if (supplementaryIssue.disabled) return;
  const { archiveId, caseId } = supplementarySelection();
  try {
    const order = makeSupplementaryOrder(archiveId, caseId);
    downloadJSON(order, `diagnostic-supplementary-order-${caseId}-${order.attempt}.json`);
  } catch (error) {
    supplementaryOut.textContent = error.message;
  }
  renderSupplementary();
});

supplementaryWithdraw.addEventListener('click', () => {
  const { archiveId, caseId } = supplementarySelection();
  try {
    requestSupplementaryWithdrawal(archiveId, caseId);
  } catch (error) {
    supplementaryOut.textContent = error.message;
  }
  renderSupplementary();
});

supplementaryConfirm.addEventListener('click', () => {
  const { archiveId, caseId } = supplementarySelection();
  try {
    confirmSupplementaryWithdrawal(archiveId, caseId);
  } catch (error) {
    supplementaryOut.textContent = error.message;
  }
  renderSupplementary();
});

element('supplementary-return').addEventListener('submit', async event => {
  event.preventDefault();
  if (supplementaryAccept.disabled) return;
  const { archiveId, caseId } = supplementarySelection();
  const file = supplementaryReceipt.files[0];
  try {
    if (!file || file.size > 64 * 1024) throw new Error('请选择维护席补检回执。');
    const receipt = readSupplementaryReceipt(await file.text());
    const certificate = acceptSupplementaryReceipt(archiveId, caseId, receipt);
    downloadJSON(certificate, `diagnostic-supplementary-certificate-${caseId}-${certificate.attempt}.json`);
  } catch (error) {
    supplementaryOut.textContent = error.message;
  }
  renderSupplementary();
});

supplementaryDownload.addEventListener('click', () => {
  const { archiveId, caseId } = supplementarySelection();
  const { record } = supplementaryStatus(archiveId, caseId);
  if (record?.certificate) {
    downloadJSON(record.certificate, `diagnostic-supplementary-certificate-${caseId}-${record.certificate.attempt}.json`);
  }
});
