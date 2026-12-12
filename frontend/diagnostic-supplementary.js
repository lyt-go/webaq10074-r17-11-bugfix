import { archiveCloseStatus } from './diagnostic-archive-close.js';
import { archiveCase } from './diagnostic-archive-disposition.js';
import { readDiagnosticCase, readDiagnosticResult, replayDiagnosticCase } from './diagnostic-evidence.js';

const ORDER = 'diagnostic-supplementary-order';
const RECEIPT = 'diagnostic-supplementary-receipt';
const CERTIFICATE = 'diagnostic-supplementary-certificate';
const ARCHIVE_PREFIX = 'release-verify-desk:diagnostic-supplementary:';
const RECHECK_PREFIX = 'release-verify-desk:diagnostic-supplementary-recheck:';
const LOCK_PREFIX = 'release-verify-desk:diagnostic-supplementary-lock:';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const BUILD_ID = /^[0-9a-f]{64}$/;
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

const archiveKey = (archiveId, caseId) => ARCHIVE_PREFIX + archiveId + ':' + caseId;
const recheckKey = (archiveId, caseId, attempt) => RECHECK_PREFIX + archiveId + ':' + caseId + ':' + attempt;
const load = (archiveId, caseId) => JSON.parse(localStorage.getItem(archiveKey(archiveId, caseId)));
const save = (archiveId, caseId, record) => localStorage.setItem(archiveKey(archiveId, caseId), JSON.stringify(record));

function insideSupplementary(archiveId, caseId, action) {
  const key = LOCK_PREFIX + archiveId + ':' + caseId;
  return navigator.locks ? navigator.locks.request(key, action) : action();
}

function stateOf(record) {
  if (!record) return 'none';
  if (record.certificate) return 'completed';
  if (record.withdrawnAt) return 'withdrawn';
  if (record.withdrawalRequestedAt) return 'withdrawal-requested';
  return 'issued';
}

export function supplementaryStatus(archiveId, caseId) {
  const record = load(archiveId, caseId);
  return { record, state: stateOf(record) };
}

export function makeSupplementaryOrder(archiveId, caseId) {
  return insideSupplementary(archiveId, caseId, () => {
    const { close } = archiveCloseStatus(archiveId);
    if (!close) throw new Error('该轮次尚未结轮，不能办理补检。');
    const entry = archiveCase(archiveId, caseId);
    if (!entry) throw new Error('没有找到该轮次的原诊断单。');
    const record = load(archiveId, caseId);
    const state = stateOf(record);
    if (state === 'completed') throw new Error('该诊断单的补检已办结。');
    if (state === 'issued') throw new Error('补检工单已签发，待维护席办理或撤回。');
    if (state === 'withdrawal-requested') throw new Error('补检撤回申请待核实，暂不能重开。');
    const order = {
      type: ORDER, formatVersion: 1, archiveId, caseId, attempt: crypto.randomUUID(),
      version: entry.ticket.version, buildId: entry.ticket.buildId, issuedAt: new Date().toISOString(),
      ticket: entry.ticket, expected: entry.result,
    };
    save(archiveId, caseId, { order });
    return order;
  });
}

export function readSupplementaryOrder(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('无法读取补检工单。');
  }
  if (value?.type !== ORDER || value.formatVersion !== 1 || !UUID.test(value.archiveId ?? '')
      || !UUID.test(value.caseId ?? '') || !UUID.test(value.attempt ?? '') || !time(value.issuedAt)) {
    throw new Error('请选择档案席签发的补检工单。');
  }
  const ticket = readDiagnosticCase(JSON.stringify(value.ticket));
  const expected = readDiagnosticResult(JSON.stringify(value.expected));
  if (ticket.id !== value.caseId || expected.caseId !== ticket.id || expected.version !== ticket.version
      || expected.buildId !== ticket.buildId || expected.positions.length !== ticket.frames.length
      || ticket.version !== value.version || ticket.buildId !== value.buildId) {
    throw new Error('补检工单与原诊断单或结案结果不符。');
  }
  const { archiveId, caseId, attempt, version, buildId, issuedAt } = value;
  return { type: ORDER, formatVersion: 1, archiveId, caseId, attempt, version, buildId, issuedAt, ticket, expected };
}

export function requestSupplementaryWithdrawal(archiveId, caseId) {
  return insideSupplementary(archiveId, caseId, () => {
    const record = load(archiveId, caseId);
    if (!record) throw new Error('该诊断单没有签发中的补检工单。');
    if (record.certificate) throw new Error('该补检已办结，不能撤回。');
    if (record.withdrawnAt) throw new Error('该补检已撤回。');
    if (record.withdrawalRequestedAt) return record;
    const requested = { ...record, withdrawalRequestedAt: new Date().toISOString() };
    save(archiveId, caseId, requested);
    return requested;
  });
}

export function confirmSupplementaryWithdrawal(archiveId, caseId) {
  return insideSupplementary(archiveId, caseId, () => {
    const record = load(archiveId, caseId);
    if (!record) throw new Error('该诊断单没有签发中的补检工单。');
    if (record.certificate) throw new Error('该补检已办结，不能撤回。');
    if (record.withdrawnAt) return record;
    if (!record.withdrawalRequestedAt) throw new Error('请先申请撤回，核实后再确认。');
    const withdrawn = { order: record.order, withdrawnAt: new Date().toISOString() };
    save(archiveId, caseId, withdrawn);
    return withdrawn;
  });
}

export function readSupplementaryReceipt(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('无法读取补检回执。');
  }
  if (value?.type !== RECEIPT || value.formatVersion !== 1 || !UUID.test(value.archiveId ?? '')
      || !UUID.test(value.caseId ?? '') || !UUID.test(value.attempt ?? '')
      || !BUILD_ID.test(value.buildId ?? '') || typeof value.version !== 'string'
      || !time(value.issuedAt) || !time(value.completedAt)
      || Date.parse(value.completedAt) < Date.parse(value.issuedAt)) {
    throw new Error('请选择维护席实际办结后下载的补检回执。');
  }
  const { type, formatVersion, archiveId, caseId, attempt, version, buildId, issuedAt, completedAt } = value;
  return { type, formatVersion, archiveId, caseId, attempt, version, buildId, issuedAt, completedAt };
}

export function acceptSupplementaryReceipt(archiveId, caseId, receipt) {
  return insideSupplementary(archiveId, caseId, () => {
    const record = load(archiveId, caseId);
    if (!record) throw new Error('该诊断单没有签发中的补检工单。');
    const { order } = record;
    if (receipt.archiveId !== archiveId || receipt.caseId !== caseId || receipt.attempt !== order.attempt
        || receipt.version !== order.version || receipt.buildId !== order.buildId
        || receipt.issuedAt !== order.issuedAt) {
      throw new Error('回执不对应本席当前签发的补检工单。');
    }
    if (record.certificate) {
      if (JSON.stringify(record.receipt) !== JSON.stringify(receipt)) {
        throw new Error('该补检已有另一份办结回执。');
      }
      return record.certificate;
    }
    if (record.withdrawnAt) throw new Error('该补检已撤回，回执不再受理。');
    const certificate = {
      type: CERTIFICATE, formatVersion: 1, archiveId, caseId, attempt: order.attempt,
      version: order.version, buildId: order.buildId,
      completedAt: receipt.completedAt, issuedAt: new Date().toISOString(),
    };
    save(archiveId, caseId, { order, receipt, certificate });
    return certificate;
  });
}

export function findSupplementaryCompletion(archiveId, caseId, attempt) {
  if (!UUID.test(archiveId ?? '') || !UUID.test(caseId ?? '') || !UUID.test(attempt ?? '')) return null;
  return JSON.parse(localStorage.getItem(recheckKey(archiveId, caseId, attempt)));
}

export async function completeSupplementary(order, directories) {
  const prior = findSupplementaryCompletion(order.archiveId, order.caseId, order.attempt);
  if (prior) {
    if (JSON.stringify(prior.order) !== JSON.stringify(order)) throw new Error('与原办理工单不一致。');
    return prior;
  }
  const observed = await replayDiagnosticCase(order.ticket, directories);
  if (JSON.stringify(observed) !== JSON.stringify(order.expected)) {
    throw new Error('实际补检位置与已入库位置不一致。');
  }
  const record = () => {
    const existing = findSupplementaryCompletion(order.archiveId, order.caseId, order.attempt);
    if (existing) {
      if (JSON.stringify(existing.order) !== JSON.stringify(order)) throw new Error('与原办理工单不一致。');
      return existing;
    }
    const receipt = {
      type: RECEIPT, formatVersion: 1, archiveId: order.archiveId, caseId: order.caseId,
      attempt: order.attempt, version: order.version, buildId: order.buildId,
      issuedAt: order.issuedAt, completedAt: new Date().toISOString(),
    };
    const completed = { order, receipt, positions: observed.positions };
    localStorage.setItem(recheckKey(order.archiveId, order.caseId, order.attempt), JSON.stringify(completed));
    return completed;
  };
  const key = recheckKey(order.archiveId, order.caseId, order.attempt);
  return navigator.locks ? navigator.locks.request(key, record) : record();
}
