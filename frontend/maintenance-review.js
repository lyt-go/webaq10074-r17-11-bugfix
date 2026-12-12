import { formatPosition, readReleaseDirectory } from './release-package.js';
import { locateFrame } from './release-locate.js';
import { acceptReview, findAcceptedReview, readReview } from './maintenance-store.js';
import {
  claimFollowup, closeFollowup, completeFollowup, prepareFollowup, readFollowup, readFollowupClaim,
  readFollowupReceipt, registerFollowupClaim,
} from './maintenance-handover-store.js';
import { downloadJSON } from './json-download.js';

const ticketInput = document.querySelector('#maintenance-ticket');
const ticketResult = document.querySelector('#maintenance-ticket-result');
const publicInput = document.querySelector('#maintenance-public');
const publicResult = document.querySelector('#maintenance-public-result');
const supportInput = document.querySelector('#maintenance-support');
const supportResult = document.querySelector('#maintenance-support-result');
const locate = document.querySelector('#maintenance-locate');
const accept = document.querySelector('#maintenance-accept');
const result = document.querySelector('#maintenance-review-result');
const lookup = document.querySelector('#maintenance-lookup');
const id = document.querySelector('#maintenance-id');
const record = document.querySelector('#maintenance-record');
const followupOriginal = document.querySelector('#maintenance-followup-original');
const followupTicket = document.querySelector('#maintenance-followup-ticket');
const followupIdentity = document.querySelector('#maintenance-followup-identity');
const followupLocate = document.querySelector('#maintenance-followup-locate');
const followupClaimSeat = document.querySelector('#maintenance-followup-claim-seat');
const followupSeat = document.querySelector('#maintenance-followup-seat');
const followupClaim = document.querySelector('#maintenance-followup-claim');
const followupClaimResult = document.querySelector('#maintenance-followup-claim-result');
const followupFinish = document.querySelector('#maintenance-followup-finish');
const followupResult = document.querySelector('#maintenance-followup-work-result');
const followupReceipt = document.querySelector('#maintenance-followup-receipt');
const followupClose = document.querySelector('#maintenance-followup-close');
const closeResult = document.querySelector('#maintenance-followup-close-result');
const createFollowupForm = document.querySelector('#maintenance-followup-create');
const sendFollowup = document.querySelector('#maintenance-followup-send');
const transferFollowup = document.querySelector('#maintenance-followup-transfer');
const claimFile = document.querySelector('#maintenance-followup-claim-file');
const claimRegister = document.querySelector('#maintenance-followup-register');
const claimRegisterResult = document.querySelector('#maintenance-followup-register-result');

let review;
let publication;
let diagnostics;
let locationAttempt = 0;
let followup;
let followupPosition;
let followupAttempt = 0;
let currentReceipt;
let currentClaim;

function refreshLocate() {
  locate.disabled = !review || !publication || !diagnostics;
  followupLocate.disabled = !followup || !publication || !diagnostics;
}

function clearLocation() {
  locationAttempt += 1;
  result.textContent = '';
  accept.disabled = true;
}

ticketInput.addEventListener('change', async () => {
  const file = ticketInput.files[0];
  review = undefined;
  ticketResult.textContent = '';
  clearLocation();
  refreshLocate();
  if (!file) return;
  try {
    const parsed = readReview(await file.text());
    if (ticketInput.files[0] !== file) return;
    review = parsed;
    id.value = review.id;
    record.textContent = '';
    ticketResult.textContent = `${review.id} · ${review.version} · ${review.script}:${review.generated.line}:${review.generated.column}`;
    refreshLocate();
  } catch (error) {
    if (ticketInput.files[0] === file) ticketResult.textContent = error.message;
  }
});

function connectDirectory(input, output, kind, setDirectory) {
  let selection = 0;
  input.addEventListener('change', async () => {
    const selected = ++selection;
    setDirectory(undefined);
    output.textContent = '';
    clearLocation();
    clearFollowupLocation();
    refreshLocate();
    if (!input.files.length) return;
    try {
      const directory = await readReleaseDirectory(input.files, kind);
      if (selected !== selection) return;
      setDirectory(directory);
      output.textContent = `${directory.manifest.version} 已核对 ${directory.files.size} 个文件。`;
      refreshLocate();
    } catch (error) {
      if (selected === selection) output.textContent = error.message;
    }
  });
}

connectDirectory(publicInput, publicResult, 'public', value => { publication = value; });
connectDirectory(supportInput, supportResult, 'support', value => { diagnostics = value; });

locate.addEventListener('click', async () => {
  clearLocation();
  const attempt = locationAttempt;
  const selected = review;
  if (!selected || !publication || !diagnostics) return;
  if ([publication, diagnostics].some(({ manifest }) => manifest.version !== selected.version || manifest.buildId !== selected.buildId)) {
    result.textContent = '请重选复查单对应构建的公开目录和私有调试目录。';
    return;
  }
  try {
    const position = await locateFrame(publication, diagnostics, selected.script, selected.generated.line, selected.generated.column);
    if (attempt !== locationAttempt) return;
    if (!position || ['source', 'line', 'column'].some(field => position[field] !== selected.original[field])) {
      result.textContent = '重新定位与原复查单不一致，请核对所选材料。';
      return;
    }
    result.textContent = `重新定位一致 · ${formatPosition(position)}`;
    accept.disabled = false;
  } catch (error) {
    if (attempt === locationAttempt) result.textContent = error.message;
  }
});

function showRecord(entry) {
  if (entry) followupOriginal.value = entry.review.id;
  record.textContent = entry
    ? `${entry.review.id} · ${entry.review.version} · ${formatPosition(entry.review.original)} · 已受理于 ${entry.acceptedAt}`
    : '没有找到已受理的维护复查单。';
}

accept.addEventListener('click', () => {
  if (!review || accept.disabled) return;
  try {
    const entry = acceptReview(review);
    result.textContent = '维护复查已受理。';
    id.value = review.id;
    showRecord(entry);
    accept.disabled = true;
  } catch (error) {
    result.textContent = error.message;
  }
});

lookup.addEventListener('submit', event => {
  event.preventDefault();
  showRecord(findAcceptedReview(id.value.trim().toLowerCase()));
});

function clearFollowupLocation() {
  followupAttempt += 1;
  followupPosition = undefined;
  followupResult.textContent = '';
  followupClaimResult.textContent = '';
  followupClaim.disabled = true;
  followupFinish.disabled = true;
}

createFollowupForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (sendFollowup.disabled) return;
  sendFollowup.disabled = true;
  transferFollowup.disabled = true;
  const output = document.querySelector('#maintenance-followup-create-result');
  try {
    const line = document.querySelector('#maintenance-followup-line').valueAsNumber;
    const column = document.querySelector('#maintenance-followup-column').valueAsNumber;
    const assignee = document.querySelector('#maintenance-followup-assignee').value.trim();
    const transfer = event.submitter === transferFollowup;
    const task = await prepareFollowup(followupOriginal.value.trim().toLowerCase(), line, column, assignee, transfer);
    downloadJSON(task, `maintenance-followup-${task.id}.json`);
    output.textContent = task.assignee
      ? `${transfer ? '已转派给' : '已准备给'} ${task.assignee} 的内部交班单 ${task.id}。`
      : `已发出内部交班单 ${task.id}。`;
  } catch (error) {
    output.textContent = error.message;
  } finally {
    sendFollowup.disabled = false;
    transferFollowup.disabled = false;
  }
});

followupTicket.addEventListener('change', async () => {
  const file = followupTicket.files[0];
  followup = undefined;
  followupIdentity.textContent = '';
  followupClaimSeat.hidden = true;
  followupSeat.value = '';
  clearFollowupLocation();
  refreshLocate();
  if (!file) return;
  try {
    const task = readFollowup(await file.text());
    if (followupTicket.files[0] !== file) return;
    followup = task;
    followupIdentity.textContent = `${task.id} · 原复查 ${task.originalReviewId} · ${task.version} · ${task.script}:${task.generated.line}:${task.generated.column}`;
    if (task.assignee) followupIdentity.textContent += ` · 指定 ${task.assignee}`;
    followupClaimSeat.hidden = !task.assignee;
    refreshLocate();
  } catch (error) {
    if (followupTicket.files[0] === file) followupIdentity.textContent = error.message;
  }
});

followupLocate.addEventListener('click', async () => {
  if (!followup || !publication || !diagnostics) return;
  clearFollowupLocation();
  const attempt = followupAttempt;
  const selected = followup;
  if ([publication, diagnostics].some(({ manifest }) => manifest.version !== selected.version || manifest.buildId !== selected.buildId)) {
    followupResult.textContent = '请重选交班单对应构建的公开目录和私有调试目录。';
    return;
  }
  try {
    const position = await locateFrame(publication, diagnostics, selected.script, selected.generated.line, selected.generated.column);
    if (attempt !== followupAttempt) return;
    followupPosition = position;
    followupResult.textContent = position ? `交班位置已核对 · ${formatPosition(position)}` : '该位置没有源码记录。';
    followupClaim.disabled = !position || !selected.assignee;
    followupFinish.disabled = !position || Boolean(selected.assignee);
  } catch (error) {
    if (attempt === followupAttempt) followupResult.textContent = error.message;
  }
});

followupSeat.addEventListener('input', () => {
  followupClaimResult.textContent = '';
  followupFinish.disabled = true;
});

followupClaim.addEventListener('click', async () => {
  if (followupClaim.disabled || !followup || !followupPosition) return;
  const attempt = followupAttempt;
  const seat = followupSeat.value.trim();
  followupClaim.disabled = true;
  try {
    const confirmation = await claimFollowup(followup, seat);
    if (attempt !== followupAttempt || seat !== followupSeat.value.trim()) return;
    downloadJSON(confirmation, `maintenance-claim-${confirmation.id}.json`);
    followupClaimResult.textContent = `本席 ${seat} 已确认接管，请将确认文件交给原席登记。`;
    followupFinish.disabled = false;
  } catch (error) {
    if (attempt === followupAttempt) followupClaimResult.textContent = error.message;
  } finally {
    if (attempt === followupAttempt) followupClaim.disabled = false;
  }
});

followupFinish.addEventListener('click', () => {
  if (followupFinish.disabled || !followup || !followupPosition) return;
  try {
    const receipt = completeFollowup(followup, followupPosition);
    downloadJSON(receipt, `maintenance-followup-receipt-${receipt.id}.json`);
    followupResult.textContent = `已办结交班定位 · ${formatPosition(receipt.position)}`;
  } catch (error) {
    followupResult.textContent = error.message;
  }
});

claimFile.addEventListener('change', async () => {
  const file = claimFile.files[0];
  currentClaim = undefined;
  claimRegister.disabled = true;
  claimRegisterResult.textContent = '';
  if (!file) return;
  try {
    const claim = readFollowupClaim(await file.text());
    if (claimFile.files[0] !== file) return;
    currentClaim = claim;
    claimRegister.disabled = false;
    claimRegisterResult.textContent = `待登记 ${claim.assignee} 的接管确认 · ${claim.id}`;
  } catch (error) {
    if (claimFile.files[0] === file) claimRegisterResult.textContent = error.message;
  }
});

claimRegister.addEventListener('click', async () => {
  if (claimRegister.disabled || !currentClaim) return;
  const claim = currentClaim;
  claimRegister.disabled = true;
  try {
    const task = await registerFollowupClaim(claim);
    if (claim === currentClaim) claimRegisterResult.textContent = `已登记 ${task.assignee} 接管 · ${task.id}`;
  } catch (error) {
    if (claim !== currentClaim) return;
    claimRegisterResult.textContent = error.message;
    claimRegister.disabled = false;
  }
});

followupReceipt.addEventListener('change', async () => {
  const file = followupReceipt.files[0];
  currentReceipt = undefined;
  followupClose.disabled = true;
  closeResult.textContent = '';
  if (!file) return;
  try {
    const receipt = readFollowupReceipt(await file.text());
    if (followupReceipt.files[0] !== file) return;
    currentReceipt = receipt;
    followupClose.disabled = false;
    closeResult.textContent = `待核对内部回执 ${receipt.id}。`;
  } catch (error) {
    if (followupReceipt.files[0] === file) closeResult.textContent = error.message;
  }
});

followupClose.addEventListener('click', async () => {
  if (followupClose.disabled || !currentReceipt) return;
  const receipt = currentReceipt;
  followupClose.disabled = true;
  try {
    const entry = await closeFollowup(receipt);
    if (receipt === currentReceipt) {
      closeResult.textContent = `${entry.task.id} 原席已结案 · ${formatPosition(entry.receipt.position)} · 结案于 ${entry.closedAt}`;
    }
  } catch (error) {
    if (receipt !== currentReceipt) return;
    closeResult.textContent = error.message;
    followupClose.disabled = false;
  }
});
