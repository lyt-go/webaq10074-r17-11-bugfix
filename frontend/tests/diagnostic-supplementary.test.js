import assert from 'node:assert/strict';
import { test } from 'node:test';

import { acceptArchiveReturn, archiveCloseStatus, closeArchiveRound, readArchiveReturn } from '../diagnostic-archive-close.js';
import { archiveCase, issueDisposition } from '../diagnostic-archive-disposition.js';
import { prepareArchive, registerArchive } from '../diagnostic-archive.js';
import { completeRecheck, makeRecheck, readRecheck } from '../diagnostic-recheck.js';
import {
  acceptSupplementaryReceipt, completeSupplementary, confirmSupplementaryWithdrawal,
  findSupplementaryCompletion, makeSupplementaryOrder, readSupplementaryOrder,
  readSupplementaryReceipt, requestSupplementaryWithdrawal, supplementaryStatus,
} from '../diagnostic-supplementary.js';
import { readReleaseDirectory } from '../release-package.js';

const VERSION = '3.2.0';
const BUILD_ID = 'a'.repeat(64);
const SOURCE = '../src/main.ts';
const APP_JS = 'console.log("release");\n';
const MAP_JSON = JSON.stringify({ version: 3, sources: [SOURCE], names: [], mappings: 'AAAA' });

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    clear: () => map.clear(),
    key: index => [...map.keys()][index] ?? null,
    get length() { return map.size; },
  };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function webFile(path, content) {
  const bytes = new TextEncoder().encode(content);
  return {
    webkitRelativePath: path,
    size: bytes.byteLength,
    text: async () => content,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

async function releaseDirectories() {
  const publicManifest = {
    buildId: BUILD_ID,
    version: VERSION,
    files: [{ path: 'assets/app.js', bytes: APP_JS.length, sha256: await sha256Hex(APP_JS) }],
  };
  const supportManifest = {
    buildId: BUILD_ID,
    version: VERSION,
    files: [{ path: 'assets/app.js.map', bytes: MAP_JSON.length, sha256: await sha256Hex(MAP_JSON) }],
  };
  const publication = await readReleaseDirectory([
    webFile('public/release-manifest.json', JSON.stringify(publicManifest)),
    webFile('public/assets/app.js', APP_JS),
  ], 'public');
  const diagnostics = await readReleaseDirectory([
    webFile('support/support-manifest.json', JSON.stringify(supportManifest)),
    webFile('support/assets/app.js.map', MAP_JSON),
  ], 'support');
  return { publication, diagnostics };
}

async function diagnosticCase() {
  const ticket = {
    type: 'release-diagnostic-case', formatVersion: 1, id: crypto.randomUUID(),
    version: VERSION, buildId: BUILD_ID,
    frames: [{
      script: 'assets/app.js', line: 1, column: 0,
      scriptSha256: await sha256Hex(APP_JS), mapSha256: await sha256Hex(MAP_JSON),
    }],
  };
  const result = {
    type: 'release-diagnostic-result', formatVersion: 1, caseId: ticket.id,
    version: VERSION, buildId: BUILD_ID,
    positions: [{ source: SOURCE, line: 1, column: 0 }],
  };
  return { ticket, result };
}

function closedFile(entry) {
  const text = JSON.stringify({ type: 'closed-diagnostic-case', formatVersion: 1, ...entry, closedAt: new Date().toISOString() });
  return { size: new TextEncoder().encode(text).byteLength, text: async () => text };
}

// 两张诊断单归入同一轮：第一张按确认处理，第二张交维护席复检并收回回执，然后结轮。
async function closedRound() {
  const directories = await releaseDirectories();
  const first = await diagnosticCase();
  const second = await diagnosticCase();
  const archive = await prepareArchive('三月诊断轮', [closedFile(first), closedFile(second)], directories);
  const receipt = registerArchive(archive);
  const archiveId = receipt.archiveId;
  issueDisposition(archiveId, first.ticket.id, 'verified');
  const disposition = issueDisposition(archiveId, second.ticket.id, 'recheck');
  acceptArchiveReturn(archiveId, {
    type: 'diagnostic-recheck-receipt', formatVersion: 1, archiveId, caseId: second.ticket.id,
    version: VERSION, buildId: BUILD_ID, scheduledAt: disposition.issuedAt,
    completedAt: new Date(Date.parse(disposition.issuedAt) + 60_000).toISOString(),
  });
  const close = closeArchiveRound(archiveId);
  return { archiveId, first, second, close, directories };
}

function complete(order, directories) {
  return completeSupplementary(readSupplementaryOrder(JSON.stringify(order)), directories);
}

test('未结轮的轮次不能签发补检工单', async () => {
  globalThis.localStorage = memoryStorage();
  const directories = await releaseDirectories();
  const entry = await diagnosticCase();
  const archive = await prepareArchive('未结轮', [closedFile(entry)], directories);
  const { archiveId } = registerArchive(archive);
  issueDisposition(archiveId, entry.ticket.id, 'verified');
  assert.throws(() => makeSupplementaryOrder(archiveId, entry.ticket.id), /尚未结轮/);
});

test('已结轮诊断单完成补检并签发补检凭据，结轮回执保持不变', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first, close, directories } = await closedRound();

  const order = makeSupplementaryOrder(archiveId, first.ticket.id);
  assert.equal(order.type, 'diagnostic-supplementary-order');
  assert.equal(order.archiveId, archiveId);
  assert.equal(order.caseId, first.ticket.id);
  assert.match(order.attempt, /^[0-9a-f-]{36}$/);
  assert.equal(supplementaryStatus(archiveId, first.ticket.id).state, 'issued');

  // 重复签发同一进行中的补检被拒绝。
  assert.throws(() => makeSupplementaryOrder(archiveId, first.ticket.id), /已签发/);

  // 维护席在独立浏览器中凭工单和正式资料实际定位。
  const done = await complete(order, directories);
  assert.equal(done.receipt.type, 'diagnostic-supplementary-receipt');
  assert.equal(done.receipt.attempt, order.attempt);
  assert.deepEqual(done.positions, [{ source: SOURCE, line: 1, column: 0 }]);

  // 档案席登记真实回执，签出与结轮回执分开的补检凭据，保留维护席真实完成时间。
  const receipt = readSupplementaryReceipt(JSON.stringify(done.receipt));
  const certificate = acceptSupplementaryReceipt(archiveId, first.ticket.id, receipt);
  assert.equal(certificate.type, 'diagnostic-supplementary-certificate');
  assert.equal(certificate.completedAt, done.receipt.completedAt);
  assert.equal(supplementaryStatus(archiveId, first.ticket.id).state, 'completed');

  // 同一真实回执重复交到档案席：保持原办理结果和实办时间。
  const again = acceptSupplementaryReceipt(archiveId, first.ticket.id, receipt);
  assert.deepEqual(again, certificate);

  // 结轮回执逐字一致，不受补检影响。
  assert.equal(JSON.stringify(closeArchiveRound(archiveId)), JSON.stringify(close));
  assert.equal(archiveCloseStatus(archiveId).close.closedAt, close.closedAt);
});

test('维护席重复办理同一补检工单不重新定位', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first, directories } = await closedRound();
  const order = makeSupplementaryOrder(archiveId, first.ticket.id);
  const done = await complete(order, directories);
  // 第二遍即使选不到目录，也直接返回原回执，不重新定位。
  const again = await completeSupplementary(readSupplementaryOrder(JSON.stringify(order)), {});
  assert.deepEqual(again.receipt, done.receipt);
  assert.deepEqual(findSupplementaryCompletion(archiveId, first.ticket.id, order.attempt).receipt, done.receipt);
});

test('撤回未实办的补检后可按原诊断号另行安排，旧工单回执不能为新补检出件', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first, directories } = await closedRound();

  const firstOrder = makeSupplementaryOrder(archiveId, first.ticket.id);
  // 维护席下载了工单但还未实际复检，档案席撤回。
  const requested = requestSupplementaryWithdrawal(archiveId, first.ticket.id);
  assert.ok(requested.withdrawalRequestedAt);
  assert.equal(supplementaryStatus(archiveId, first.ticket.id).state, 'withdrawal-requested');
  // 撤回申请中不能重开。
  assert.throws(() => makeSupplementaryOrder(archiveId, first.ticket.id), /待核实/);
  confirmSupplementaryWithdrawal(archiveId, first.ticket.id);
  assert.equal(supplementaryStatus(archiveId, first.ticket.id).state, 'withdrawn');

  // 按原诊断号另行安排一次补检。
  const secondOrder = makeSupplementaryOrder(archiveId, first.ticket.id);
  assert.notEqual(secondOrder.attempt, firstOrder.attempt);

  // 维护席后来用第一遍的旧工单核对出相同位置，档案席不能凭这份回执为第二次补检出件。
  const stale = await complete(firstOrder, directories);
  assert.deepEqual(stale.positions, [{ source: SOURCE, line: 1, column: 0 }]);
  assert.throws(
    () => acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(stale.receipt))),
    /不对应本席当前签发的补检工单/,
  );
  assert.equal(supplementaryStatus(archiveId, first.ticket.id).state, 'issued');

  // 第二遍补检按新工单实际办结。
  const fresh = await complete(secondOrder, directories);
  const certificate = acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(fresh.receipt)));
  assert.equal(certificate.attempt, secondOrder.attempt);
  assert.equal(certificate.completedAt, fresh.receipt.completedAt);
});

test('撤回申请与迟到的实办回执冲突时，实办回执优先办结第一次补检', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first, directories } = await closedRound();

  const order = makeSupplementaryOrder(archiveId, first.ticket.id);
  // 维护席已按原工单实际定位并下载真实回执，但回执尚未到档案席。
  const done = await complete(order, directories);
  // 档案席申请撤回：不能把这次已真正办完的复检算作从未执行。
  requestSupplementaryWithdrawal(archiveId, first.ticket.id);
  const pending = supplementaryStatus(archiveId, first.ticket.id);
  assert.equal(pending.state, 'withdrawal-requested');
  assert.ok(pending.record.withdrawalRequestedAt);
  // 撤回申请未核清前不能作废重开。
  assert.throws(() => makeSupplementaryOrder(archiveId, first.ticket.id), /待核实/);

  // 交回真实回执后，继续办第一次补检并签出补检凭据，保留维护席真实完成时间。
  const certificate = acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(done.receipt)));
  assert.equal(certificate.attempt, order.attempt);
  assert.equal(certificate.completedAt, done.receipt.completedAt);
  const { record, state } = supplementaryStatus(archiveId, first.ticket.id);
  assert.equal(state, 'completed');
  assert.equal(record.withdrawalRequestedAt, undefined);
  // 另一个档案窗口重新进入后按原号查到同一办结结果。
  assert.deepEqual(supplementaryStatus(archiveId, first.ticket.id).record.certificate, certificate);
});

test('撤回中的补检被确认后，迟到的旧回执不再受理', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first, directories } = await closedRound();
  const order = makeSupplementaryOrder(archiveId, first.ticket.id);
  const done = await complete(order, directories);
  requestSupplementaryWithdrawal(archiveId, first.ticket.id);
  confirmSupplementaryWithdrawal(archiveId, first.ticket.id);
  assert.throws(
    () => acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(done.receipt))),
    /已撤回/,
  );
});

test('同一诊断另开一轮的真实回执，不能为原轮次的补检出件', async () => {
  globalThis.localStorage = memoryStorage();
  const roundOne = await closedRound();
  // 同一诊断单另开一轮并结轮。
  const directories = roundOne.directories;
  const again = await prepareArchive('四月诊断轮', [closedFile(roundOne.first)], directories);
  const { archiveId: otherArchiveId } = registerArchive(again);
  issueDisposition(otherArchiveId, roundOne.first.ticket.id, 'verified');
  closeArchiveRound(otherArchiveId);

  const orderOne = makeSupplementaryOrder(roundOne.archiveId, roundOne.first.ticket.id);
  const orderTwo = makeSupplementaryOrder(otherArchiveId, roundOne.first.ticket.id);
  assert.notEqual(orderOne.attempt, orderTwo.attempt);

  // 另一轮的真实回执不得据以为原轮次的补检出件。
  const doneTwo = await complete(orderTwo, directories);
  assert.throws(
    () => acceptSupplementaryReceipt(roundOne.archiveId, roundOne.first.ticket.id,
      readSupplementaryReceipt(JSON.stringify(doneTwo.receipt))),
    /不对应本席当前签发的补检工单/,
  );
  assert.equal(supplementaryStatus(roundOne.archiveId, roundOne.first.ticket.id).state, 'issued');

  // 原轮次自己的回执正常办结。
  const doneOne = await complete(orderOne, directories);
  const certificate = acceptSupplementaryReceipt(roundOne.archiveId, roundOne.first.ticket.id,
    readSupplementaryReceipt(JSON.stringify(doneOne.receipt)));
  assert.equal(certificate.archiveId, roundOne.archiveId);
});

test('篡改的回执不能通过校验', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first, directories } = await closedRound();
  const order = makeSupplementaryOrder(archiveId, first.ticket.id);
  const done = await complete(order, directories);
  // 另一批次的回执不能冒充本批次。
  const otherAttempt = { ...done.receipt, attempt: crypto.randomUUID() };
  assert.throws(
    () => acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(otherAttempt))),
    /不对应本席当前签发的补检工单/,
  );
  // 办结后另一份时间不同的回执不能覆盖原办理结果。
  const certificate = acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(done.receipt)));
  const forged = { ...done.receipt, completedAt: new Date(Date.parse(done.receipt.completedAt) + 60_000).toISOString() };
  assert.throws(
    () => acceptSupplementaryReceipt(archiveId, first.ticket.id, readSupplementaryReceipt(JSON.stringify(forged))),
    /另一份办结回执/,
  );
  assert.deepEqual(supplementaryStatus(archiveId, first.ticket.id).record.certificate, certificate);
  assert.throws(() => readSupplementaryReceipt(JSON.stringify({ ...done.receipt, completedAt: '不是时间' })), /补检回执/);
  assert.throws(() => readSupplementaryOrder(JSON.stringify({ ...order, attempt: undefined })), /补检工单/);
});

test('既有轮内复检流程在按需加载改造后仍可用', async () => {
  globalThis.localStorage = memoryStorage();
  const directories = await releaseDirectories();
  const entry = await diagnosticCase();
  const archive = await prepareArchive('轮内复检', [closedFile(entry)], directories);
  const { archiveId } = registerArchive(archive);
  const disposition = issueDisposition(archiveId, entry.ticket.id, 'recheck');
  const order = makeRecheck(disposition, archiveCase(archiveId, entry.ticket.id));
  const done = await completeRecheck(readRecheck(JSON.stringify(order)), directories);
  assert.deepEqual(done.positions, [{ source: SOURCE, line: 1, column: 0 }]);
  const accepted = acceptArchiveReturn(archiveId, readArchiveReturn(JSON.stringify(done.receipt)));
  assert.equal(accepted.receipt.caseId, entry.ticket.id);
  const close = closeArchiveRound(archiveId);
  assert.equal(close.cases[0].decision, 'recheck');
  assert.ok(close.cases[0].completedAt);
});

test('撤回的两次办理窗口：申请后未确认前状态如实显示', async () => {
  globalThis.localStorage = memoryStorage();
  const { archiveId, first } = await closedRound();
  makeSupplementaryOrder(archiveId, first.ticket.id);
  // 未申请不能直接确认撤回。
  assert.throws(() => confirmSupplementaryWithdrawal(archiveId, first.ticket.id), /请先申请撤回/);
  const requested = requestSupplementaryWithdrawal(archiveId, first.ticket.id);
  // 重复申请撤回幂等。
  const again = requestSupplementaryWithdrawal(archiveId, first.ticket.id);
  assert.equal(again.withdrawalRequestedAt, requested.withdrawalRequestedAt);
  assert.equal(supplementaryStatus(archiveId, first.ticket.id).state, 'withdrawal-requested');
  // 确认撤回后重复确认幂等。
  const withdrawn = confirmSupplementaryWithdrawal(archiveId, first.ticket.id);
  assert.deepEqual(confirmSupplementaryWithdrawal(archiveId, first.ticket.id), withdrawn);
  assert.throws(() => requestSupplementaryWithdrawal(archiveId, first.ticket.id), /已撤回/);
});
