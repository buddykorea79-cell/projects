/** 관리자 전용 1차 심사 집계 · 최종 심사 집계 화면 (수동심사 엑셀 양식 다운로드·업로드, 관리자 테스트 격리 표시, PDF/엑셀 결과 출력). */
import { CONFIG } from '../config.js';
import { isAdmin } from '../auth.js';
import { FESTA_RUBRIC as RUBRIC, validFestaScores, validRawFestaScores, deriveRawFestaScores } from '../festa.js';
import { readSheet, buildXlsx } from '../sheet.js';
import { downloadPrelimResultPdf, downloadTallyResultPdf } from '../pdf.js';
import { esc, attr, fmtDate, downloadBlob } from '../utils.js';
import { spinner, emptyState, confirmModal, toastOk, toastErr, stat } from '../ui.js';

const API = String(CONFIG.r2?.apiBase || '/api').replace(/\/$/, '');
const STATUS = { draft: '준비 중', open: '평가 중', closed: '평가 마감' };
const FIRST_PANELS = {
  mois: { label: '행정안전부 1차 심사', institution: '행정안전부' },
  iwest: { label: '한국서부발전 1차 심사', institution: '한국서부발전' },
};

async function api(path, body) {
  const response = await fetch(`${API}${path}`, {
    credentials: 'include', cache: 'no-store',
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || `요청 실패 (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

const badge = (status) => `<span class="badge ${status === 'open' ? 'badge--open' : status === 'closed' ? 'badge--closed' : 'badge--soft'}">${esc(STATUS[status] || status)}</span>`;
const totalOf = (scores) => (validFestaScores(scores) ? scores.reduce((a, b) => a + b, 0) : null);
const fmtAvg = (v) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(1) : '—');

export function adminNavBar(active) {
  const items = [
    { key: 'submissions', href: '#/admin/festa', label: '접수 현황', testid: 'festa-admin-submissions-btn' },
    { key: 'jury', href: '#/admin/festa/jury', label: '심사위원 관리' },
    { key: 'tally-first', href: '#/admin/festa/tally/first', label: '예선 심사 현황', testid: 'festa-tally-first-link' },
    { key: 'prelim-results', href: '#/admin/festa/prelim-results', label: '예선 심사 결과', testid: 'festa-prelim-results-link' },
    { key: 'tally-final', href: '#/admin/festa/tally/final', label: '본선 심사 현황', testid: 'festa-tally-final-link' },
    { key: 'awards', href: '#/admin/festa/awards', label: '수상작 확정·발표', testid: 'jury-awards-link' },
  ];
  return `<div class="row" data-festa-hero-actions style="margin-top:var(--space-3)">${items.map((item) => `<a class="btn btn--ghostDark${item.key === active ? ' is-active' : ''}" href="${item.href}"${item.testid ? ` data-testid="${item.testid}"` : ''}${item.key === active ? ' aria-current="page"' : ''}>${item.label}</a>`).join('')}</div>`;
}

function shell(mount, activeKey, title, subtitle) {
  mount.innerHTML = `<section class="band festa-hero"><div class="wrap">
    <p class="crumb"><a href="#/admin/festa" style="color:inherit">접수 현황</a><span>/</span>${esc(title)}</p>
    <h1 style="font-size:clamp(2.4rem,5vw,3.4rem);color:inherit">${esc(title)}</h1>
    <p style="margin-top:var(--space-2)">${esc(subtitle)}</p>
    ${adminNavBar(activeKey)}
  </div></section><section class="section"><div class="wrap festa-jury fj-stack" data-tally-root>${spinner()}</div></section>`;
  return mount.querySelector('[data-tally-root]');
}

/* ------------------------------------------- 수동심사 엑셀 양식·파싱 -- */

function downloadManualTemplate(panelKey, panelLabel, entries) {
  const isPrelim = panelKey !== 'final';
  const headers = isPrelim
    ? ['접수번호', '작품명', '심사위원명', '심사위원이메일', '문제인식(1~10)', '기능구현수준(1~10)', '완성도(1~10)', '확산가능성(1~10)']
    : ['접수번호', '작품명', '평가자명', '평가자이메일', '문제인식(0~40)', '기능구현수준(0~30)', '완성도(0~20)', '확산가능성(0~10)'];

  const body = entries.map((entry) => [entry.id, entry.title, '', '', '', '', '', '']);
  const guideRows = isPrelim ? [
    ['항목', '작성 안내'],
    ['접수번호', '자동 입력된 값을 변경하지 마세요. (작품 매칭 기준)'],
    ['작품명', '참고용입니다.'],
    ['심사위원명', '필수 입력 (예: 홍길동). 여러 심사위원의 결과를 함께 올리려면 작품 행을 아래에 복사해 심사위원명을 다르게 입력하세요.'],
    ['심사위원이메일', '선택 입력 (본인 출품작 중복·자기평가 방지에 사용됩니다). 관리자 이메일은 공식 집계에 반영되지 않습니다.'],
    ['문제인식(1~10)', '1~10 사이 정수 입력 → 업로드 시 ×4 자동 환산 (최대 40점)'],
    ['기능구현수준(1~10)', '1~10 사이 정수 입력 → 업로드 시 ×3 자동 환산 (최대 30점)'],
    ['완성도(1~10)', '1~10 사이 정수 입력 → 업로드 시 ×2 자동 환산 (최대 20점)'],
    ['확산가능성(1~10)', '1~10 사이 정수 입력 → 업로드 시 ×1 자동 환산 (최대 10점)'],
    ['동일 위원 재업로드', '같은 심사위원·같은 작품 점수는 최신 업로드 값으로 덮어씁니다.'],
  ] : [
    ['항목', '작성 안내'],
    ['접수번호', '자동 입력된 값을 변경하지 마세요. (본선 6작품 식별 기준)'],
    ['작품명', '참고용입니다.'],
    ['평가자명', '필수 입력 (예: 김심사). 여러 평가자를 입력하려면 6작품 행을 아래에 복사해 평가자명을 다르게 적어 주세요.'],
    ['평가자이메일', '선택 입력 (본인 출품작 자기평가 방지용). 관리자 이메일은 공식 집계에 반영되지 않습니다.'],
    ['문제인식(0~40)', '0~40 사이 정수 입력'],
    ['기능구현수준(0~30)', '0~30 사이 정수 입력'],
    ['완성도(0~20)', '0~20 사이 정수 입력'],
    ['확산가능성(0~10)', '0~10 사이 정수 입력'],
  ];

  const blob = buildXlsx([
    { name: '수동심사_입력', rows: [headers, ...body] },
    { name: '작성안내', rows: guideRows },
  ]);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  downloadBlob(blob, `수동심사양식_${panelLabel.replace(/\s+/g, '_')}_${stamp}.xlsx`);
}

function normHeader(value) {
  return String(value || '').replace(/\s+/g, '').replace(/[()（）\-_·]/g, '').toLowerCase();
}

function findColumn(headers, patterns, fallback) {
  const idx = headers.findIndex((h) => patterns.some((p) => h.includes(p)));
  return idx >= 0 ? idx : fallback;
}

function parseIntCell(raw) {
  const str = String(raw ?? '').trim();
  if (!str || !/^-?\d+$/.test(str)) return null;
  return Number(str);
}

/**
 * 업로드된 엑셀/CSV 2차원 배열을 수동심사 행으로 파싱·검증합니다.
 */
export function parseManualSheetRows(sheetRows, panelKey, targetEntries) {
  if (!Array.isArray(sheetRows) || sheetRows.length < 2) {
    return { valid: [], errors: ['헤더 행과 1건 이상의 점수 행이 필요합니다.'] };
  }
  const isPrelim = panelKey !== 'final';
  const headers = sheetRows[0].map(normHeader);
  const idxEntryId = findColumn(headers, ['접수번호', 'entryid', '작품번호', '작품id'], 0);
  const idxTitle = findColumn(headers, ['작품명', 'title'], 1);
  const idxJudgeName = findColumn(headers, ['심사위원명', '평가자명', '심사위원', '평가자', '성명', '이름'], 2);
  const idxJudgeEmail = findColumn(headers, ['이메일', 'email'], 3);
  const idxC0 = findColumn(headers, ['문제인식'], 4);
  const idxC1 = findColumn(headers, ['기능구현'], 5);
  const idxC2 = findColumn(headers, ['완성도'], 6);
  const idxC3 = findColumn(headers, ['확산'], 7);

  const byId = new Map(targetEntries.map((e) => [e.id, e]));
  const byTitle = new Map();
  for (const e of targetEntries) {
    const k = String(e.title || '').trim();
    if (k && !byTitle.has(k)) byTitle.set(k, e);
  }

  const valid = [];
  const errors = [];

  for (let r = 1; r < sheetRows.length; r += 1) {
    const row = sheetRows[r] || [];
    const lineNo = r + 1;
    const rawId = String(row[idxEntryId] ?? '').trim();
    const rawTitle = String(row[idxTitle] ?? '').trim();
    const judgeName = String(row[idxJudgeName] ?? '').trim();
    const judgeEmail = String(row[idxJudgeEmail] ?? '').trim();
    const scoreCells = [row[idxC0], row[idxC1], row[idxC2], row[idxC3]];
    const allScoreBlank = scoreCells.every((c) => String(c ?? '').trim() === '');

    // 양식에서 아직 점수를 입력하지 않은 빈 템플릿 행은 자동으로 건너뜁니다.
    if (!judgeName && allScoreBlank) continue;

    const entry = byId.get(rawId) || (rawTitle ? byTitle.get(rawTitle) : null);
    if (!entry) {
      errors.push(`${lineNo}행: 평가 대상 작품(${rawId || rawTitle || '비어 있음'})을 찾을 수 없습니다.`);
      continue;
    }
    if (!judgeName) {
      errors.push(`${lineNo}행 (${entry.title}): 심사위원명/평가자명이 비어 있습니다.`);
      continue;
    }
    const nums = scoreCells.map(parseIntCell);
    if (nums.some((n) => n === null)) {
      errors.push(`${lineNo}행 (${entry.title} · ${judgeName}): 4개 평가 항목에 정수를 모두 입력해 주세요.`);
      continue;
    }
    if (isPrelim) {
      if (!validRawFestaScores(nums)) {
        errors.push(`${lineNo}행 (${entry.title} · ${judgeName}): 1차 예선 각 항목은 1~10 사이 정수로 입력해야 합니다. (입력: ${nums.join(', ')})`);
        continue;
      }
      valid.push({ entryId: entry.id, entryTitle: entry.title, judgeName, judgeEmail, rawScores: nums });
    } else {
      if (!validFestaScores(nums)) {
        errors.push(`${lineNo}행 (${entry.title} · ${judgeName}): 최종 심사 배점(40·30·20·10) 범위의 정수로 입력해야 합니다. (입력: ${nums.join(', ')})`);
        continue;
      }
      valid.push({ entryId: entry.id, entryTitle: entry.title, judgeName, judgeEmail, scores: nums });
    }
  }

  if (!valid.length && !errors.length) {
    errors.push('점수가 입력된 행이 없습니다. 심사위원명과 4개 항목 점수를 입력한 뒤 업로드해 주세요.');
  }
  return { valid, errors };
}

function adminTestNoticeHtml(panel) {
  const tests = Array.isArray(panel.adminTests) ? panel.adminTests : [];
  if (!tests.length) {
    return `<p class="notice notice--info" data-testid="tally-admin-rule"><strong>운영 원칙:</strong> 관리자는 심사 화면에서 <strong>테스트 중</strong> 모드로만 점검할 수 있으며, 관리자 테스트 점수는 공식 심사 집계에 반영되지 않습니다. 실제 심사는 심사위원(온라인 또는 수동심사 엑셀 업로드) 결과만 집계됩니다.</p>`;
  }
  return `<section class="notice notice--warn fj-test-banner" data-testid="tally-test-notice">
    <div class="fj-head" style="width:100%">
      <div>
        <span class="badge badge--gold">테스트 중</span>
        <strong style="margin-left:8px">관리자 테스트 기록 ${tests.length}건 감지됨 (공식 집계 미반영)</strong>
        <p class="field__hint" style="margin-top:4px">${tests.map((t) => `${esc(t.name)} (${t.scoredCount}작품 테스트${t.completed ? ' · 완료 테스트' : ''})`).join(', ')} — 아래 공식 집계표에는 포함되지 않았습니다.</p>
      </div>
      <button type="button" class="btn btn--outline btn--sm" data-clear-admin-test>테스트 기록 초기화</button>
    </div>
  </section>`;
}

function manualExcelSectionHtml(panel, entries, uploadState) {
  const locked = panel.status === 'closed';
  const manualJudges = Array.isArray(panel.manualJudges) ? panel.manualJudges : [];
  const isPrelim = panel.key !== 'final';
  return `<section class="card fj-stack" data-testid="manual-excel-card">
    <div class="fj-head">
      <div>
        <h3 style="font-size:2rem">📥 수동심사 엑셀 양식 다운로드 · 업로드 반영</h3>
        <p class="field__hint">${isPrelim
          ? '오프라인·수동으로 진행한 1차 심사 점수(항목별 1~10점)를 엑셀 양식에 작성해 업로드하면 심사기준(40·30·20·10)으로 자동 환산되어 공식 집계에 반영됩니다.'
          : '오프라인·수동으로 진행한 최종 심사 점수(배점 40·30·20·10)를 엑셀 양식에 작성해 업로드하면 최종 심사 집계와 수상 계산에 바로 반영됩니다.'}</p>
      </div>
      <button type="button" class="btn btn--outline" data-testid="manual-template-download" ${entries.length ? '' : 'disabled'}>엑셀 양식 다운로드 (.xlsx)</button>
    </div>
    ${!entries.length ? '<p class="notice notice--info">먼저 [심사위원·평가 대상 관리]에서 평가 대상 작품을 선택·저장해야 엑셀 양식을 내려받을 수 있습니다.</p>' : ''}
    ${locked ? '<p class="notice notice--info">이 단계는 평가가 마감되어 수동심사 엑셀 업로드·삭제가 잠겨 있습니다.</p>' : `<div class="fj-manual-upload">
      <div class="fj-head">
        <label class="field grow" style="margin:0">
          <span class="field__label">수동심사 엑셀 파일 선택 (.xlsx 또는 .csv)</span>
          <input class="input" type="file" accept=".xlsx,.csv,.tsv" data-testid="manual-excel-input" ${entries.length ? '' : 'disabled'} />
        </label>
        <label class="field" style="margin:0;min-width:190px">
          <span class="field__label">반영 방식</span>
          <select class="select" data-testid="manual-import-mode">
            <option value="merge" ${uploadState.mode === 'merge' ? 'selected' : ''}>기존 수동점수에 추가·갱신</option>
            <option value="replace" ${uploadState.mode === 'replace' ? 'selected' : ''}>기존 수동점수 전체 교체</option>
          </select>
        </label>
      </div>
      ${uploadState.fileName ? `<div class="card card--flat fj-stack" style="margin-top:var(--space-3)" data-testid="manual-preview">
        <div class="fj-head">
          <div>
            <strong>파일 확인: ${esc(uploadState.fileName)}</strong>
            <p class="field__hint">정상 ${uploadState.valid.length}건 · 오류 ${uploadState.errors.length}건</p>
          </div>
          <div class="fj-actions">
            <button type="button" class="btn btn--primary btn--sm" data-testid="manual-import-submit" ${uploadState.valid.length && !uploadState.errors.length ? '' : 'disabled'}>집계에 반영하기 (${uploadState.valid.length}건)</button>
            <button type="button" class="btn btn--quiet btn--sm" data-manual-preview-clear>취소</button>
          </div>
        </div>
        ${uploadState.errors.length ? `<div class="notice notice--err"><div><strong>업로드 전 수정이 필요합니다</strong><ul style="margin-top:6px;padding-left:1.8rem;list-style:disc">${uploadState.errors.slice(0, 10).map((e) => `<li>${esc(e)}</li>`).join('')}${uploadState.errors.length > 10 ? `<li>외 ${uploadState.errors.length - 10}건</li>` : ''}</ul></div></div>` : ''}
        ${uploadState.valid.length ? `<div class="fj-table-wrap"><table class="fj-table"><thead><tr><th>작품</th><th>심사위원</th><th>이메일</th>${RUBRIC.map((r) => `<th>${r.name}</th>`).join('')}</tr></thead><tbody>${uploadState.valid.slice(0, 20).map((row) => `<tr><td>${esc(row.entryTitle)}</td><td>${esc(row.judgeName)}</td><td>${esc(row.judgeEmail || '—')}</td>${(row.rawScores || row.scores).map((n, i) => `<td>${row.rawScores ? `${n} (환산 ${n * RUBRIC[i].weight})` : `${n}`}</td>`).join('')}</tr>`).join('')}${uploadState.valid.length > 20 ? `<tr><td colspan="7" class="field__hint">외 ${uploadState.valid.length - 20}건 더 있음</td></tr>` : ''}</tbody></table></div>` : ''}
      </div>` : ''}
    </div>`}
    ${manualJudges.length ? `<div class="fj-stack" style="margin-top:var(--space-2)">
      <div class="fj-head">
        <h4>반영된 수동심사(엑셀) 목록 · ${manualJudges.length}명</h4>
        ${locked ? '' : '<button type="button" class="btn btn--danger btn--sm" data-manual-clear-all>수동심사 전체 삭제</button>'}
      </div>
      <div class="fj-table-wrap"><table class="fj-table" data-testid="manual-judges-table"><thead><tr><th>심사위원명</th><th>이메일</th><th>반영 작품 수</th><th>업로드 일시</th>${locked ? '' : '<th>관리</th>'}</tr></thead><tbody>${manualJudges.map((j) => `<tr>
        <td><strong>${esc(j.name)}</strong> <span class="badge badge--soft">엑셀</span></td>
        <td>${esc(j.email || '—')}</td>
        <td>${j.scoredCount}건</td>
        <td>${j.importedAt ? esc(fmtDate(j.importedAt, true)) : '—'}</td>
        ${locked ? '' : `<td><button type="button" class="btn btn--quiet btn--sm" data-manual-clear-one="${attr(j.id)}">삭제</button></td>`}
      </tr>`).join('')}</tbody></table></div>
    </div>` : '<p class="fj-note">아직 업로드된 수동심사(엑셀) 점수가 없습니다.</p>'}
  </section>`;
}

function bindManualExcelHandlers(root, panel, targetEntries, uploadState, refresh) {
  root.querySelector('[data-testid="manual-template-download"]')?.addEventListener('click', () => {
    downloadManualTemplate(panel.key, panel.label, targetEntries);
    toastOk('수동심사 엑셀 양식을 내려받았습니다.');
  });
  root.querySelector('[data-testid="manual-import-mode"]')?.addEventListener('change', (e) => {
    uploadState.mode = e.target.value;
  });
  root.querySelector('[data-testid="manual-excel-input"]')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const sheetRows = await readSheet(file);
      const parsed = parseManualSheetRows(sheetRows, panel.key, targetEntries);
      uploadState.fileName = file.name;
      uploadState.valid = parsed.valid;
      uploadState.errors = parsed.errors;
      refresh(false);
    } catch (error) {
      toastErr(`엑셀 파일을 읽지 못했습니다: ${error.message}`);
    }
  });
  root.querySelector('[data-manual-preview-clear]')?.addEventListener('click', () => {
    uploadState.fileName = '';
    uploadState.valid = [];
    uploadState.errors = [];
    refresh(false);
  });
  root.querySelector('[data-testid="manual-import-submit"]')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    if (!uploadState.valid.length || uploadState.errors.length || btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await api('/festa/jury/manual-import', {
        panel: panel.key,
        mode: uploadState.mode,
        rows: uploadState.valid.map(({ entryId, judgeName, judgeEmail, rawScores, scores }) => ({
          entryId, judgeName, judgeEmail,
          ...(rawScores ? { rawScores } : { scores }),
        })),
      });
      uploadState.fileName = '';
      uploadState.valid = [];
      uploadState.errors = [];
      toastOk(`수동심사 점수 ${res.importedCount}건을 집계에 반영했습니다.`);
      await refresh(true);
    } catch (error) {
      toastErr(error.message);
      btn.disabled = false;
    }
  });
  root.querySelector('[data-manual-clear-all]')?.addEventListener('click', async () => {
    if (!await confirmModal({ title: '수동심사 점수를 모두 삭제할까요?', body: '이 단계에 엑셀로 업로드한 수동심사 점수가 모두 제거됩니다. 온라인 심사위원 점수는 유지됩니다.', confirmLabel: '전체 삭제', danger: true })) return;
    try { await api('/festa/jury/manual-clear', { panel: panel.key }); toastOk('수동심사 점수를 삭제했습니다.'); await refresh(true); }
    catch (error) { toastErr(error.message); }
  });
  root.querySelectorAll('[data-manual-clear-one]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!await confirmModal({ title: '이 수동심사 위원의 점수를 삭제할까요?', body: '선택한 수동심사 위원의 엑셀 점수가 집계에서 제외됩니다.', confirmLabel: '삭제', danger: true })) return;
    try { await api('/festa/jury/manual-clear', { panel: panel.key, judgeId: btn.dataset.manualClearOne }); toastOk('삭제했습니다.'); await refresh(true); }
    catch (error) { toastErr(error.message); }
  }));
  root.querySelector('[data-clear-admin-test]')?.addEventListener('click', async () => {
    if (!await confirmModal({ title: '관리자 테스트 기록을 초기화할까요?', body: '테스트 중 저장한 관리자 점수와 완료 기록을 삭제합니다. 공식 집계에는 영향이 없습니다.', confirmLabel: '테스트 초기화' })) return;
    try { await api('/festa/jury/test-clear', { panel: panel.key, all: true }); toastOk('관리자 테스트 기록을 초기화했습니다.'); await refresh(true); }
    catch (error) { toastErr(error.message); }
  });
}

/* ------------------------------------------- 예선 심사 현황 (수동집계 포함) -- */

export function computeFirstRanked(panel, entries, selectedPanel) {
  const targetEntries = panel.entryIds.map((id) => entries.find((e) => e.id === id)).filter(Boolean);
  const ranked = targetEntries.map((entry) => {
    const r = (panel.results || []).find((x) => x.entryId === entry.id) || {};
    return {
      entryId: entry.id,
      title: entry.title,
      authorName: entry.author?.name || '',
      institution: entry.institution || FIRST_PANELS[selectedPanel].institution,
      scoreCount: r.scoreCount || 0,
      onlineCount: r.onlineCount || 0,
      manualCount: r.manualCount || 0,
      criterionAverages: r.criterionAverages || null,
      average: typeof r.average === 'number' && Number.isFinite(r.average) ? r.average : null,
    };
  }).sort((a, b) => {
    if ((b.average ?? -1) !== (a.average ?? -1)) return (b.average ?? -1) - (a.average ?? -1);
    for (let i = 0; i < 4; i += 1) {
      const diff = (b.criterionAverages?.[i] ?? -1) - (a.criterionAverages?.[i] ?? -1);
      if (diff !== 0) return diff;
    }
    return a.title.localeCompare(b.title);
  });
  let prevAvg = null;
  let rankNum = 0;
  ranked.forEach((row, i) => {
    if (row.average === null) { row.rank = null; return; }
    if (row.average !== prevAvg) { rankNum = i + 1; prevAvg = row.average; }
    row.rank = rankNum;
  });
  return { targetEntries, ranked };
}

export async function festaFirstTallyView(mount) {
  const root = shell(mount, 'tally-first', '예선 심사 현황', '행정안전부·한국서부발전 예선 심사 진행 현황을 확인하고 수동심사 엑셀을 집계에 반영합니다.');
  if (!isAdmin()) { root.innerHTML = '<p class="notice notice--err">관리자만 이용할 수 있습니다.</p>'; return; }
  let selectedPanel = 'mois';
  let scoreMode = 'converted';
  let cachedData = null;
  const uploadState = { fileName: '', mode: 'merge', valid: [], errors: [] };

  const render = async (reload = true) => {
    if (reload || !cachedData) cachedData = await api('/festa/jury/admin');
    if (!root.isConnected) return;
    const entries = Array.isArray(cachedData.entries) ? cachedData.entries : [];
    const panel = (cachedData.panels || []).find((p) => p.key === selectedPanel)
      || { key: selectedPanel, label: FIRST_PANELS[selectedPanel].label, status: 'draft', entryIds: [], judges: [], manualJudges: [], adminTests: [], scores: [], results: [] };
    const { targetEntries } = computeFirstRanked(panel, entries, selectedPanel);

    const completedJudges = panel.judges.filter((j) => j.completed).length;
    const totalScores = (panel.scores || []).length;

    const judgeNameOf = (row) => {
      if (row.judgeName) return row.judgeName;
      return panel.judges.find((j) => j.id === row.judgeId)?.name
        || (panel.manualJudges || []).find((j) => j.id === row.judgeId)?.name
        || '심사위원';
    };

    const formatCell = (row, idx) => {
      const conv = validFestaScores(row.scores) ? row.scores[idx] : null;
      const raw = validRawFestaScores(row.rawScores) ? row.rawScores[idx] : deriveRawFestaScores(row.scores)?.[idx] ?? null;
      if (scoreMode === 'raw') return raw != null ? `${raw} / 10` : '—';
      if (scoreMode === 'both' && raw != null && conv != null) return `${raw} → <strong>${conv}점</strong>`;
      return conv != null ? `${conv}점` : '—';
    };

    root.innerHTML = `<div class="fj-head">
        <div class="fj-tabs" role="tablist" aria-label="예선 심사 기관 선택">
          <button type="button" class="btn btn--outline" role="tab" aria-selected="${selectedPanel === 'mois'}" data-first-panel="mois">행정안전부 예선 현황</button>
          <button type="button" class="btn btn--outline" role="tab" aria-selected="${selectedPanel === 'iwest'}" data-first-panel="iwest">한국서부발전 예선 현황</button>
        </div>
        <div class="fj-actions">
          ${badge(panel.status)}
          <a class="btn btn--outline btn--sm" href="#/festa/prelim/${attr(selectedPanel)}">심사 화면 테스트</a>
          <a class="btn btn--primary btn--sm" href="#/admin/festa/prelim-results">예선 심사 결과 보기 →</a>
          <button type="button" class="btn btn--quiet btn--sm" data-tally-refresh>새로고침</button>
        </div>
      </div>
      ${adminTestNoticeHtml(panel)}
      <div class="stat-row">
        ${stat(`${targetEntries.length}건`, '평가 대상 작품')}
        ${stat(`${completedJudges} / ${panel.judges.length}명`, '온라인 심사 완료')}
        ${stat(`${(panel.manualJudges || []).length}명`, '수동심사(엑셀) 위원')}
        ${stat(`${totalScores}건`, '총 집계 평가 수')}
      </div>
      <section class="card fj-stack" data-testid="first-tally-judges">
        <div class="fj-head">
          <div>
            <h2 class="page-title" style="font-size:2.1rem">${esc(FIRST_PANELS[selectedPanel].label)} 위원별 진행 현황</h2>
            <p class="field__hint">온라인 심사위원의 평가 진행률과 최종 서명 완료 여부를 확인합니다.</p>
          </div>
          <a class="btn btn--outline btn--sm" href="#/admin/festa/jury">심사위원 관리로 이동</a>
        </div>
        ${panel.judges.length ? `<div class="fj-table-wrap"><table class="fj-table">
          <thead><tr><th>기관명</th><th>심사위원</th><th>이메일</th><th>평가 진행</th><th>서명 완료</th><th>결과 PDF</th></tr></thead>
          <tbody>${panel.judges.map((j) => `<tr>
            <td><span class="badge badge--soft">${esc(j.institution || FIRST_PANELS[selectedPanel].institution)}</span></td>
            <td><strong>${esc(j.name)}</strong></td>
            <td>${esc(j.email || '')}</td>
            <td>${j.scoredCount ?? 0} / ${j.eligibleCount ?? targetEntries.length}건</td>
            <td>${j.completed ? `<span class="badge badge--open">✓ 완료</span><br><span class="field__hint">${esc(fmtDate(j.completedAt, true))}</span>` : '<span class="badge badge--soft">진행 중</span>'}</td>
            <td>${j.completed ? `<button type="button" class="btn btn--outline btn--sm" data-judge-signed-pdf="${attr(j.id)}">📄 서명 PDF</button>` : '—'}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<p class="fj-note">등록된 온라인 심사위원이 없습니다. 아래 수동심사 엑셀을 업로드하거나 [심사위원 관리]에서 위원을 등록하세요.</p>'}
      </section>
      ${manualExcelSectionHtml(panel, targetEntries, uploadState)}
      <section class="card fj-stack">
        <div class="fj-head">
          <div>
            <h3 style="font-size:2rem">심사위원별 상세 점수 내역</h3>
            <p class="field__hint">온라인 심사위원과 수동심사(엑셀)로 반영된 전체 점수를 확인합니다.</p>
          </div>
          <div class="fj-mode-bar" role="group" aria-label="점수 표시 변환">
            <button type="button" class="btn btn--outline btn--sm ${scoreMode === 'converted' ? 'is-selected' : ''}" data-tally-mode="converted">환산점수 (100점)</button>
            <button type="button" class="btn btn--outline btn--sm ${scoreMode === 'raw' ? 'is-selected' : ''}" data-tally-mode="raw">원점수 (1~10점)</button>
            <button type="button" class="btn btn--outline btn--sm ${scoreMode === 'both' ? 'is-selected' : ''}" data-tally-mode="both">원점수 → 환산점수</button>
          </div>
        </div>
        ${panel.scores.length ? `<div class="fj-table-wrap"><table class="fj-table" data-testid="first-tally-scores">
          <thead><tr><th>구분</th><th>심사위원</th><th>작품</th>${RUBRIC.map((r) => `<th>${r.name}</th>`).join('')}<th>합계</th></tr></thead>
          <tbody>${panel.scores.map((row) => `<tr>
            <td>${row.source === 'excel' ? '<span class="badge badge--soft">수동(엑셀)</span>' : '<span class="badge badge--open">온라인</span>'}</td>
            <td>${esc(judgeNameOf(row))}</td>
            <td>${esc(entries.find((e) => e.id === row.entryId)?.title || row.entryId)}</td>
            ${[0, 1, 2, 3].map((i) => `<td>${formatCell(row, i)}</td>`).join('')}
            <td><strong>${totalOf(row.scores) ?? '—'}점</strong></td>
          </tr>`).join('')}</tbody>
        </table></div>` : '<p class="fj-note">아직 저장된 평가 점수가 없습니다.</p>'}
      </section>`;

    root.querySelectorAll('[data-first-panel]').forEach((btn) => btn.addEventListener('click', () => {
      selectedPanel = btn.dataset.firstPanel;
      uploadState.fileName = ''; uploadState.valid = []; uploadState.errors = [];
      render(false);
    }));
    root.querySelectorAll('[data-tally-mode]').forEach((btn) => btn.addEventListener('click', () => {
      scoreMode = btn.dataset.tallyMode;
      render(false);
    }));
    root.querySelector('[data-tally-refresh]').addEventListener('click', () => render(true).catch((e) => toastErr(e.message)));
    bindManualExcelHandlers(root, panel, targetEntries, uploadState, render);

    root.querySelectorAll('[data-judge-signed-pdf]').forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await api(`/festa/jury/admin/completion?panel=${encodeURIComponent(selectedPanel)}&judgeId=${encodeURIComponent(btn.dataset.judgeSignedPdf)}`);
        await downloadPrelimResultPdf(res.completion, { scoreMode: 'both' });
        toastOk('심사위원 서명 PDF를 다운로드했습니다.');
      } catch (error) { toastErr(error.message); }
      finally { btn.disabled = false; }
    }));
  };

  try { await render(true); }
  catch (error) { if (root.isConnected) root.innerHTML = `<p class="notice notice--err">${esc(error.message)}</p>`; }
}

/* ----------------------------------------------------- 예선 심사 결과 -- */

export async function festaPrelimResultsView(mount) {
  const root = shell(mount, 'prelim-results', '예선 심사 결과', '기관별 예선 심사 최종 집계 순위와 환산점수 결과를 확인하고 PDF·엑셀로 내려받습니다.');
  if (!isAdmin()) { root.innerHTML = '<p class="notice notice--err">관리자만 이용할 수 있습니다.</p>'; return; }
  let selectedPanel = 'mois';
  let cachedData = null;

  const render = async (reload = true) => {
    if (reload || !cachedData) cachedData = await api('/festa/jury/admin');
    if (!root.isConnected) return;
    const entries = Array.isArray(cachedData.entries) ? cachedData.entries : [];
    const panel = (cachedData.panels || []).find((p) => p.key === selectedPanel)
      || { key: selectedPanel, label: FIRST_PANELS[selectedPanel].label, status: 'draft', entryIds: [], judges: [], manualJudges: [], adminTests: [], scores: [], results: [] };
    const { targetEntries, ranked } = computeFirstRanked(panel, entries, selectedPanel);
    const scoredRanked = ranked.filter((r) => r.average !== null);
    const topAvg = scoredRanked.length ? `${scoredRanked[0].average.toFixed(1)}점` : '—';
    const overallAvg = scoredRanked.length
      ? `${(scoredRanked.reduce((s, r) => s + r.average, 0) / scoredRanked.length).toFixed(1)}점`
      : '—';
    const totalScores = (panel.scores || []).length;
    const judgeNameOf = (row) => (
      row.judgeName
      || panel.judges.find((j) => j.id === row.judgeId)?.name
      || (panel.manualJudges || []).find((j) => j.id === row.judgeId)?.name
      || '심사위원'
    );

    root.innerHTML = `<div class="fj-head">
        <div class="fj-tabs" role="tablist" aria-label="예선 결과 기관 선택">
          <button type="button" class="btn btn--outline" role="tab" aria-selected="${selectedPanel === 'mois'}" data-result-panel="mois">행정안전부 예선 결과</button>
          <button type="button" class="btn btn--outline" role="tab" aria-selected="${selectedPanel === 'iwest'}" data-result-panel="iwest">한국서부발전 예선 결과</button>
        </div>
        <div class="fj-actions">
          ${badge(panel.status)}
          <a class="btn btn--outline btn--sm" href="#/admin/festa/tally/first">예선 심사 현황·엑셀 반영</a>
          <button type="button" class="btn btn--quiet btn--sm" data-results-refresh>새로고침</button>
        </div>
      </div>
      ${adminTestNoticeHtml(panel)}
      <div class="stat-row">
        ${stat(`${targetEntries.length}건`, '평가 대상 작품')}
        ${stat(`${totalScores}건`, '총 반영 평가 수')}
        ${stat(topAvg, '최고 환산 평균')}
        ${stat(overallAvg, '전체 평균')}
      </div>
      <section class="card fj-stack" data-testid="prelim-results-ranking">
        <div class="fj-head">
          <div>
            <h2 class="page-title" style="font-size:2.2rem">${esc(FIRST_PANELS[selectedPanel].label)} 최종 집계 순위</h2>
            <p class="field__hint">온라인 심사위원과 수동심사(엑셀) 점수가 통합 반영된 공식 예선 심사 결과입니다. (관리자 테스트 점수 제외)</p>
          </div>
          <div class="fj-actions">
            <button type="button" class="btn btn--primary" data-testid="first-tally-pdf" ${ranked.length ? '' : 'disabled'}>📄 예선 결과 PDF 다운로드</button>
            <button type="button" class="btn btn--outline" data-testid="first-tally-xlsx" ${ranked.length ? '' : 'disabled'}>📊 예선 결과 엑셀 다운로드</button>
          </div>
        </div>
        ${ranked.length ? `<div class="fj-table-wrap"><table class="fj-table">
          <thead><tr><th>순위</th><th>작품명 · 제출자</th><th>평가수 (온라인/엑셀)</th>${RUBRIC.map((r) => `<th>${r.name} (${r.max})</th>`).join('')}<th>환산 평균 (100)</th></tr></thead>
          <tbody>${ranked.map((row) => `<tr>
            <td>${row.rank ? `<span class="badge ${row.rank <= 3 ? 'badge--gold' : 'badge--soft'}">${row.rank}위</span>` : '—'}</td>
            <td><strong>${esc(row.title)}</strong><br><span class="field__hint">${esc(row.authorName)} · ${esc(row.institution)}</span></td>
            <td>${row.scoreCount}건 <span class="field__hint">(${row.onlineCount}/${row.manualCount})</span></td>
            ${[0, 1, 2, 3].map((i) => `<td>${fmtAvg(row.criterionAverages?.[i])}</td>`).join('')}
            <td><strong>${row.average !== null ? `${row.average.toFixed(1)}점` : '—'}</strong></td>
          </tr>`).join('')}</tbody>
        </table></div>` : emptyState({ title: '집계할 예선 작품이 없습니다', body: '[심사위원 관리]에서 예선 대상 작품을 먼저 선택해 주세요.' })}
        ${panel.judges.some((j) => j.completed) ? `<div class="card card--flat fj-stack">
          <h4>심사위원별 서명 결과표 PDF</h4>
          <div class="fj-actions">${panel.judges.filter((j) => j.completed).map((j) => `<button type="button" class="btn btn--outline btn--sm" data-judge-signed-pdf="${attr(j.id)}">📄 ${esc(j.name)} 서명 결과 PDF</button>`).join('')}</div>
        </div>` : ''}
      </section>`;

    root.querySelectorAll('[data-result-panel]').forEach((btn) => btn.addEventListener('click', () => {
      selectedPanel = btn.dataset.resultPanel;
      render(false);
    }));
    root.querySelector('[data-results-refresh]').addEventListener('click', () => render(true).catch((e) => toastErr(e.message)));
    root.querySelector('[data-clear-admin-test]')?.addEventListener('click', async () => {
      if (!await confirmModal({ title: '관리자 테스트 기록을 초기화할까요?', body: '테스트 중 저장한 관리자 점수를 삭제합니다. 공식 집계에는 영향이 없습니다.', confirmLabel: '테스트 초기화' })) return;
      try { await api('/festa/jury/test-clear', { panel: selectedPanel, all: true }); toastOk('관리자 테스트 기록을 초기화했습니다.'); await render(true); }
      catch (error) { toastErr(error.message); }
    });
    root.querySelectorAll('[data-judge-signed-pdf]').forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await api(`/festa/jury/admin/completion?panel=${encodeURIComponent(selectedPanel)}&judgeId=${encodeURIComponent(btn.dataset.judgeSignedPdf)}`);
        await downloadPrelimResultPdf(res.completion, { scoreMode: 'both' });
        toastOk('심사위원 서명 PDF를 다운로드했습니다.');
      } catch (error) { toastErr(error.message); }
      finally { btn.disabled = false; }
    }));
    root.querySelector('[data-testid="first-tally-pdf"]')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        await downloadTallyResultPdf({
          kind: 'first',
          title: `${FIRST_PANELS[selectedPanel].label} 결과표`,
          statusLabel: STATUS[panel.status] || panel.status,
          generatedAt: new Date().toISOString(),
          summaryLine: `대상 작품 ${targetEntries.length}건 · 온라인 위원 ${panel.judges.length}명 · 수동(엑셀) ${(panel.manualJudges || []).length}명 · 총 평가 ${totalScores}건`,
          rows: ranked,
          note: '※ 예선 심사 환산식: 문제 인식(×4, 40점) + 기능 구현 수준(×3, 30점) + 완성도(×2, 20점) + 확산 가능성(×1, 10점) = 100점 만점',
        }, `예선심사결과_${FIRST_PANELS[selectedPanel].institution}`);
        toastOk('예선 심사 결과 PDF를 다운로드했습니다.');
      } catch (error) { toastErr(error.message); }
      finally { btn.disabled = false; }
    });
    root.querySelector('[data-testid="first-tally-xlsx"]')?.addEventListener('click', () => {
      const summaryRows = [
        ['순위', '접수번호', '소속기관', '작품명', '제출자', '전체평가수', '온라인수', '수동엑셀수', '문제인식(40)', '기능구현(30)', '완성도(20)', '확산가능성(10)', '환산평균(100)'],
        ...ranked.map((r) => [
          r.rank ?? '', r.entryId, r.institution, r.title, r.authorName,
          r.scoreCount, r.onlineCount, r.manualCount,
          r.criterionAverages?.[0] ?? '', r.criterionAverages?.[1] ?? '', r.criterionAverages?.[2] ?? '', r.criterionAverages?.[3] ?? '',
          r.average != null ? Number(r.average.toFixed(2)) : '',
        ]),
      ];
      const detailRows = [
        ['구분', '심사위원', '접수번호', '작품명', '문제인식', '기능구현', '완성도', '확산가능성', '합계(100)'],
        ...panel.scores.map((row) => [
          row.source === 'excel' ? '수동(엑셀)' : '온라인',
          judgeNameOf(row),
          row.entryId,
          entries.find((e) => e.id === row.entryId)?.title || row.entryId,
          row.scores[0], row.scores[1], row.scores[2], row.scores[3], totalOf(row.scores),
        ]),
      ];
      const blob = buildXlsx([
        { name: '예선_결과순위', rows: summaryRows },
        { name: '위원별_상세점수', rows: detailRows },
      ]);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      downloadBlob(blob, `예선심사결과_${FIRST_PANELS[selectedPanel].institution}_${stamp}.xlsx`);
      toastOk('예선 심사 결과 엑셀을 다운로드했습니다.');
    });
  };

  try { await render(true); }
  catch (error) { if (root.isConnected) root.innerHTML = `<p class="notice notice--err">${esc(error.message)}</p>`; }
}

/* ----------------------------------------------------- 본선 심사 현황 -- */

function finalShareUrl() {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '/festa/jury/final';
  return url.href;
}

function compareRankingRows(a, b) {
  if ((b.average ?? -1) !== (a.average ?? -1)) return (b.average ?? -1) - (a.average ?? -1);
  for (let i = 0; i < 4; i += 1) {
    const diff = (b.criterionAverages?.[i] ?? -1) - (a.criterionAverages?.[i] ?? -1);
    if (diff !== 0) return diff;
  }
  return String(a.title || '').localeCompare(String(b.title || ''));
}

// 본선 최종 순위 자리: 1위 행안부 1위 · 2위 서부발전 1위 · 3위 행안부 2위 · 4위 행안부 3위 · 5위 서부발전 2위 · 6위 행안부 4위
const FINAL_RANK_SLOTS = ['행정안전부', '한국서부발전', '행정안전부', '행정안전부', '한국서부발전', '행정안전부'];
function slotOrder(rows) {
  const queues = new Map([['행정안전부', []], ['한국서부발전', []]]);
  const rest = [];
  const unscored = rows.filter((row) => row.average === null);
  rows.filter((row) => row.average !== null).sort(compareRankingRows).forEach((row) => (queues.get(row.institution) || rest).push(row));
  const ordered = [];
  for (const institution of FINAL_RANK_SLOTS) {
    const own = queues.get(institution);
    const other = [...queues.values()].find((list) => list !== own && list.length);
    const next = own.length ? own.shift() : other?.shift();
    if (next) ordered.push(next);
  }
  for (const list of queues.values()) ordered.push(...list);
  return [...ordered, ...rest, ...unscored];
}

function buildFinalRankingRows(panel, targetEntries, cachedAwards) {
  const recipients = cachedAwards?.publication?.recipients || cachedAwards?.recipients || [];
  const awardByKey = new Map(recipients.map((rec) => [`${rec.name}::${rec.projectTitle}`, rec.awardName]));

  let rows;
  if (Array.isArray(cachedAwards?.ranking) && cachedAwards.ranking.length) {
    rows = cachedAwards.ranking.map((row) => ({
      entryId: row.entryId,
      institution: row.institution,
      title: row.projectTitle,
      authorName: row.name,
      scoreCount: row.ballotCount ?? 0,
      criterionAverages: row.criterionAverages,
      average: typeof row.average === 'number' && Number.isFinite(row.average) ? row.average : null,
      awardName: awardByKey.get(`${row.name}::${row.projectTitle}`) || '',
      projected: false,
      rank: Number.isInteger(row.rank) && typeof row.average === 'number' ? row.rank : null,
    }));
  } else {
    rows = targetEntries.map((entry) => {
      const r = (panel.results || []).find((x) => x.entryId === entry.id) || {};
      return {
        entryId: entry.id,
        institution: entry.institution || '',
        title: entry.title,
        authorName: entry.author?.name || '',
        scoreCount: r.scoreCount || 0,
        criterionAverages: r.criterionAverages || null,
        average: typeof r.average === 'number' && Number.isFinite(r.average) ? r.average : null,
        awardName: '',
        projected: false,
      };
    }).sort(compareRankingRows);
  }

  // 서버 순위가 없을 때도 같은 규칙(기관별 순위를 정해진 자리에 배치)으로 순위를 매깁니다.
  if (!rows.some((row) => Number.isInteger(row.rank))) {
    rows = slotOrder(rows);
    rows.forEach((row, idx) => { row.rank = row.average === null ? null : idx + 1; });
  }

  // 아직 미확정 상태이지만 점수가 있는 경우 순위대로 예상 수상 구분 표시 (1위 최우수, 2·3위 우수, 4~6위 장려)
  if (!recipients.length && rows.length === 6 && rows.some((r) => r.average !== null)) {
    rows.forEach((r) => {
      if (r.average === null || !r.rank) return;
      r.awardName = r.rank === 1 ? '최우수상 (예상)' : r.rank <= 3 ? '우수상 (예상)' : '장려상 (예상)';
      r.projected = true;
    });
  }
  return { rows, recipients };
}

export async function festaFinalTallyView(mount) {
  const root = shell(mount, 'tally-final', '본선 심사 현황', '심사위원에게 본선 심사 링크를 공유하여 여러 명이 평가하고 평균 점수로 집계합니다. 진행 상황을 확인하고 클릭 시점의 순위를 조회할 수 있습니다.');
  if (!isAdmin()) { root.innerHTML = '<p class="notice notice--err">관리자만 이용할 수 있습니다.</p>'; return; }
  let cachedAdmin = null;
  let cachedAwards = null;
  let rankSnapshot = null; // 관리자가 [현재 순위 확인]을 클릭한 시점의 순위 스냅샷

  const fetchLatest = async () => {
    [cachedAdmin, cachedAwards] = await Promise.all([
      api('/festa/jury/admin'),
      api('/festa/awards/preview').catch(() => null),
    ]);
  };

  const render = async (reload = true) => {
    if (reload || !cachedAdmin) await fetchLatest();
    if (!root.isConnected) return;
    const entries = Array.isArray(cachedAdmin.entries) ? cachedAdmin.entries : [];
    const panel = (cachedAdmin.panels || []).find((p) => p.key === 'final')
      || { key: 'final', label: '2차 본선 평가', status: 'draft', entryIds: [], participants: [], adminTests: [], scores: [], results: [] };
    const targetEntries = panel.entryIds.map((id) => entries.find((e) => e.id === id)).filter(Boolean);
    const participants = Array.isArray(panel.participants) ? panel.participants : [];
    const totalScores = (panel.scores || []).length;
    const avgScoresPerEntry = targetEntries.length ? (totalScores / targetEntries.length).toFixed(1) : '0.0';
    const statusLabel = cachedAwards?.published ? '수상 확정·공개 완료' : (STATUS[panel.status] || panel.status);
    const shareUrl = finalShareUrl();

    const participantNameOf = (row) => (
      row.judgeName
      || participants.find((p) => p.id === row.judgeId)?.name
      || '평가 참여자'
    );

    const entryProgressRows = targetEntries.map((entry, idx) => {
      const r = (panel.results || []).find((x) => x.entryId === entry.id) || {};
      const count = r.scoreCount || 0;
      return { idx: idx + 1, entry, count };
    });

    root.innerHTML = `<div class="fj-head">
        <div class="fj-actions" style="align-items:center">
          <span class="badge ${cachedAwards?.published ? 'badge--gold' : panel.status === 'open' ? 'badge--open' : panel.status === 'closed' ? 'badge--closed' : 'badge--soft'}">${esc(statusLabel)}</span>
        </div>
        <div class="fj-actions">
          <a class="btn btn--outline btn--sm" href="#/admin/festa/jury?panel=final">본선 대상·평가 설정</a>
          <a class="btn btn--outline btn--sm" href="#/festa/jury/final">본선 심사 화면 테스트</a>
          <a class="btn btn--outline btn--sm" href="#/admin/festa/tally/final/judges" data-testid="final-judges-link">심사자별 심사 현황</a>
          <a class="btn btn--outline btn--sm" href="#/admin/festa/awards">수상작 확정·발표</a>
          <button type="button" class="btn btn--quiet btn--sm" data-tally-refresh>진행 상황 새로고침</button>
        </div>
      </div>
      ${adminTestNoticeHtml(panel)}
      <section class="card fj-stack" data-testid="final-share-link-card">
        <div class="fj-head">
          <div>
            <h2 class="page-title" style="font-size:2.1rem">🔗 본선 심사 링크 공유</h2>
            <p class="field__hint">엑셀 업로드 없이 아래 링크를 심사위원(회원)에게 공유하면 여러 명이 각자 평가하고 작품별 평균 점수로 자동 계산됩니다.</p>
          </div>
        </div>
        <div class="fj-secret">
          <label class="field">
            <span class="field__label">본선 심사 링크</span>
            <input class="input" value="${attr(shareUrl)}" readonly data-testid="final-share-url" />
          </label>
          <div class="fj-actions" style="margin-top:var(--space-2)">
            <button type="button" class="btn btn--primary btn--sm" data-copy-final-link>본선 심사 링크 복사</button>
            <a class="btn btn--outline btn--sm" href="#/admin/festa/jury?panel=final">본선 시작·마감 관리</a>
          </div>
          <p data-copy-final-status role="status" aria-live="polite" style="margin-top:6px"></p>
        </div>
      </section>
      <div class="stat-row">
        ${stat(`${targetEntries.length} / 6건`, '본선 대상 작품')}
        ${stat(`${participants.length}명`, '평가 참여 인원')}
        ${stat(`${totalScores}건`, '누적 평가 건수')}
        ${stat(`${avgScoresPerEntry}건`, '작품당 평균 평가')}
      </div>
      <section class="card fj-stack" data-testid="final-progress-entries">
        <div class="fj-head">
          <div>
            <h2 class="page-title" style="font-size:2.1rem">📋 작품별 본선 심사 진행 상황</h2>
            <p class="field__hint">각 본선 작품에 몇 명의 평가가 접수되었는지 실시간 진행 현황을 확인합니다. (점수·순위는 아래 [현재 순위 확인] 클릭 시 표시됩니다.)</p>
          </div>
        </div>
        ${entryProgressRows.length ? `<div class="fj-table-wrap"><table class="fj-table">
          <thead><tr><th>번호</th><th>소속기관</th><th>작품명 · 제출자</th><th>평가 완료 인원</th><th>진행 상태</th></tr></thead>
          <tbody>${entryProgressRows.map(({ idx, entry, count }) => `<tr>
            <td>${idx}</td>
            <td>${esc(entry.institution || '미지정')}</td>
            <td><strong>${esc(entry.title)}</strong><br><span class="field__hint">${esc(entry.author?.name || '')}</span></td>
            <td><strong>${count}명</strong></td>
            <td>${count > 0 ? `<span class="badge badge--open">평가 접수됨 (${count}건)</span>` : '<span class="badge badge--soft">평가 대기</span>'}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : emptyState({ title: '본선 대상 작품이 없습니다', body: '[심사위원 관리]의 2차 본선 평가 탭에서 본선 6작품을 먼저 선택해 주세요.' })}
      </section>
      <section class="card fj-stack" data-testid="final-progress-participants">
        <div class="fj-head">
          <div>
            <h3 style="font-size:2rem">👥 심사위원·참여자별 진행 현황 · ${participants.length}명</h3>
            <p class="field__hint">본선 심사 링크로 접속해 점수를 저장한 참여자별 진행률입니다.</p>
          </div>
        </div>
        ${participants.length ? `<div class="fj-table-wrap"><table class="fj-table">
          <thead><tr><th>참여자</th><th>이메일</th><th>평가 진행</th><th>상태</th></tr></thead>
          <tbody>${participants.map((person) => {
            const doneAll = person.eligibleCount > 0 && person.scoredCount >= person.eligibleCount;
            return `<tr>
              <td><strong>${esc(person.name || '참여자')}</strong></td>
              <td>${esc(person.email || '')}</td>
              <td>${esc(person.scoredCount)} / ${esc(person.eligibleCount)}건</td>
              <td>${doneAll ? '<span class="badge badge--open">✓ 전체 완료</span>' : '<span class="badge badge--gold">진행 중</span>'}</td>
            </tr>`;
          }).join('')}</tbody>
        </table></div>` : '<p class="fj-note">아직 본선 평가를 저장한 참여자가 없습니다.</p>'}
      </section>
      <section class="card fj-stack" data-testid="final-ranking-section">
        <div class="fj-head">
          <div>
            <h2 class="page-title" style="font-size:2.2rem">🏆 실시간 순위 확인 (관리자 전용)</h2>
            <p class="field__hint">관리자가 버튼을 클릭한 시점까지 저장된 여러 평가자의 평균 점수를 기준으로 현재 순위를 즉시 계산해 보여줍니다.</p>
          </div>
          <div class="fj-actions">
            <button type="button" class="btn btn--primary" data-testid="final-check-ranking" ${targetEntries.length ? '' : 'disabled'}>${rankSnapshot ? '🔄 현재 순위 다시 확인' : '📊 현재 순위 확인 (클릭 시점 기준)'}</button>
            ${rankSnapshot ? '<button type="button" class="btn btn--quiet btn--sm" data-hide-ranking>순위 숨기기</button>' : ''}
          </div>
        </div>
        ${rankSnapshot ? `
          <div class="notice notice--info fj-rank-snapshot" data-testid="final-ranking-timestamp">
            <div class="fj-head" style="width:100%;align-items:center">
              <div>
                <strong>기준 시각: ${esc(fmtDate(rankSnapshot.checkedAt, true))} (클릭 시점 기준)</strong>
                <p class="field__hint" style="margin-top:4px">참여 인원 ${rankSnapshot.participantCount}명 · 누적 평가 ${rankSnapshot.totalScores}건 · 작품별 평균 점수로 순위 산정</p>
              </div>
              <button type="button" class="btn btn--outline btn--sm" data-testid="final-tally-pdf" ${rankSnapshot.rows.length ? '' : 'disabled'}>📄 심사 결과 PDF 다운로드</button>
            </div>
          </div>
          ${rankSnapshot.issues?.length ? `<div class="notice notice--warn"><div><strong>최종 확정 전 확인 사항</strong><ul style="margin-top:6px;padding-left:1.8rem;list-style:disc">${rankSnapshot.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div></div>` : ''}
          <div class="fj-table-wrap" data-testid="final-tally-ranking"><table class="fj-table">
            <thead><tr><th>순위</th><th>기관</th><th>작품명 · 제출자</th><th>평가 인원</th>${RUBRIC.map((r) => `<th>${r.name} (${r.max})</th>`).join('')}<th>평균 점수 (100)</th><th>수상 구분</th></tr></thead>
            <tbody>${rankSnapshot.rows.map((row) => `<tr>
              <td>${row.rank ? `<span class="badge ${row.rank <= 3 ? 'badge--gold' : 'badge--soft'}">${row.rank}위</span>` : '—'}</td>
              <td>${esc(row.institution)}</td>
              <td><strong>${esc(row.title)}</strong><br><span class="field__hint">${esc(row.authorName)}</span></td>
              <td>${row.scoreCount}명</td>
              ${[0, 1, 2, 3].map((i) => `<td>${fmtAvg(row.criterionAverages?.[i])}</td>`).join('')}
              <td><strong>${row.average !== null ? `${row.average.toFixed(1)}점` : '—'}</strong></td>
              <td>${row.awardName ? `<span class="badge ${row.projected ? 'badge--soft' : 'badge--gold'}">${esc(row.awardName)}</span>` : '<span class="field__hint">대기</span>'}</td>
            </tr>`).join('')}</tbody>
          </table></div>
          ${rankSnapshot.recipients.length ? `<div class="card card--flat fj-stack">
            <h4>${rankSnapshot.published ? '확정·공개된 수상 결과' : '예정 수상 결과 요약'}</h4>
            <div class="festa-awards-preview-list">${rankSnapshot.recipients.map((rec) => `<article><span class="badge badge--gold">${esc(rec.awardName)}</span><strong>${esc(rec.institution)} · ${esc(rec.name)}</strong><span>${esc(rec.projectTitle)}</span><span>${esc(rec.certificate)} · ${esc(rec.prizeText)}</span></article>`).join('')}</div>
          </div>` : ''}
          <details class="card card--flat">
            <summary><strong>참여자별 상세 점수 내역 보기 (${rankSnapshot.scores.length}건)</strong></summary>
            <div style="margin-top:var(--space-3)">
              ${rankSnapshot.scores.length ? `<div class="fj-table-wrap"><table class="fj-table" data-testid="final-tally-scores">
                <thead><tr><th>평가 참여자</th><th>작품</th>${RUBRIC.map((r) => `<th>${r.name} (${r.max})</th>`).join('')}<th>합계 (100)</th></tr></thead>
                <tbody>${rankSnapshot.scores.map((row) => `<tr>
                  <td>${esc(participantNameOf(row))}</td>
                  <td>${esc(entries.find((e) => e.id === row.entryId)?.title || row.entryId)}</td>
                  ${[0, 1, 2, 3].map((i) => `<td>${row.scores[i]}</td>`).join('')}
                  <td><strong>${totalOf(row.scores) ?? '—'}점</strong></td>
                </tr>`).join('')}</tbody>
              </table></div>` : '<p class="fj-note">아직 저장된 본선 평가 점수가 없습니다.</p>'}
            </div>
          </details>
        ` : `<p class="notice notice--info" data-testid="final-ranking-hidden">진행 현황 화면에서는 순위가 자동으로 노출되지 않습니다. 위 <strong>[현재 순위 확인]</strong> 버튼을 클릭하면 클릭 당시의 평균 점수 순위를 확인할 수 있습니다.</p>`}
      </section>`;

    root.querySelector('[data-tally-refresh]').addEventListener('click', () => render(true).catch((e) => toastErr(e.message)));

    root.querySelector('[data-copy-final-link]')?.addEventListener('click', async () => {
      const input = root.querySelector('[data-testid="final-share-url"]');
      const statusEl = root.querySelector('[data-copy-final-status]');
      try {
        await navigator.clipboard.writeText(input.value);
        if (statusEl) { statusEl.className = 'notice notice--info'; statusEl.textContent = '본선 심사 링크를 복사했습니다. 심사위원에게 전달해 주세요.'; }
        toastOk('본선 심사 링크를 복사했습니다.');
      } catch {
        input.focus(); input.select();
        if (statusEl) { statusEl.className = 'notice notice--info'; statusEl.textContent = '링크를 선택했습니다. Ctrl+C로 복사해 주세요.'; }
      }
    });

    root.querySelector('[data-clear-admin-test]')?.addEventListener('click', async () => {
      if (!await confirmModal({ title: '관리자 테스트 기록을 초기화할까요?', body: '테스트 중 저장한 관리자 점수를 삭제합니다. 공식 집계에는 영향이 없습니다.', confirmLabel: '테스트 초기화' })) return;
      try { await api('/festa/jury/test-clear', { panel: 'final', all: true }); toastOk('관리자 테스트 기록을 초기화했습니다.'); await render(true); }
      catch (error) { toastErr(error.message); }
    });

    root.querySelector('[data-testid="final-check-ranking"]')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      try {
        await fetchLatest();
        const freshEntries = Array.isArray(cachedAdmin.entries) ? cachedAdmin.entries : [];
        const freshPanel = (cachedAdmin.panels || []).find((p) => p.key === 'final')
          || { key: 'final', status: 'draft', entryIds: [], participants: [], scores: [], results: [] };
        const freshTargets = freshPanel.entryIds.map((id) => freshEntries.find((e) => e.id === id)).filter(Boolean);
        const { rows, recipients } = buildFinalRankingRows(freshPanel, freshTargets, cachedAwards);
        rankSnapshot = {
          checkedAt: new Date().toISOString(),
          rows,
          recipients,
          published: Boolean(cachedAwards?.published),
          issues: Array.isArray(cachedAwards?.issues) ? cachedAwards.issues : [],
          scores: Array.isArray(freshPanel.scores) ? freshPanel.scores : [],
          participantCount: (freshPanel.participants || []).length,
          totalScores: (freshPanel.scores || []).length,
        };
        await render(false);
        toastOk('클릭 시점 기준 현재 순위를 불러왔습니다.');
      } catch (error) {
        toastErr(error.message);
        btn.disabled = false;
      }
    });

    root.querySelector('[data-hide-ranking]')?.addEventListener('click', () => {
      rankSnapshot = null;
      render(false);
    });

    root.querySelector('[data-testid="final-tally-pdf"]')?.addEventListener('click', async (event) => {
      const btn = event.currentTarget;
      if (!rankSnapshot) return;
      btn.disabled = true;
      try {
        await downloadTallyResultPdf({
          kind: 'final',
          title: '최종 심사 집계 결과표',
          statusLabel,
          generatedAt: rankSnapshot.checkedAt,
          summaryLine: `본선 작품 ${targetEntries.length}건 · 평가 참여 ${rankSnapshot.participantCount}명 · 누적 평가 ${rankSnapshot.totalScores}건`,
          rows: rankSnapshot.rows,
          recipients: rankSnapshot.recipients,
          note: '※ 순위 기준: 1위 행안부 1위·2위 서부발전 1위·3위 행안부 2위·4위 행안부 3위·5위 서부발전 2위·6위 행안부 4위 (1위 최우수상, 2·3위 우수상, 4~6위 장려상)',
        }, '최종심사결과');
        toastOk('최종 심사 결과 PDF를 다운로드했습니다.');
      } catch (error) { toastErr(error.message); }
      finally { btn.disabled = false; }
    });
  };

  try { await render(true); }
  catch (error) { if (root.isConnected) root.innerHTML = `<p class="notice notice--err">${esc(error.message)}</p>`; }
}

/* ------------------------------------------- 본선 심사자별 현황 -- */

const KIND_LABELS = { member: '회원', judge: '심사위원', manual: '엑셀 수동심사' };
const EXCLUDE_REASONS = ['참석자', '심사자', '관계자', '기타'];

/** 본선 평가자를 성명 가나다순으로 보여 주고, 심사 제외 대상(참석자·심사자 등)을 집계에서 빼거나 되돌립니다. */
export async function festaFinalJudgesView(mount) {
  const root = shell(mount, 'tally-final', '심사자별 본선 심사 현황', '본선 평가에 참여한 심사자별 진행 상황과 점수를 성명 가나다순으로 확인합니다. 참석자·심사자 등 심사 제외 대상은 집계에서 제외할 수 있습니다.');
  if (!isAdmin()) { root.innerHTML = '<p class="notice notice--err">관리자만 이용할 수 있습니다.</p>'; return; }
  let showScores = false;
  let data = null;
  let published = false;

  const load = async () => {
    const [admin, awards] = await Promise.all([api('/festa/jury/admin'), api('/festa/awards/preview').catch(() => null)]);
    data = admin;
    published = Boolean(awards?.published);
  };

  const render = () => {
    if (!root.isConnected) return;
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const panel = (data.panels || []).find((p) => p.key === 'final') || { entryIds: [], judgeRoster: [], status: 'draft' };
    const targets = panel.entryIds.map((id) => entries.find((e) => e.id === id)).filter(Boolean);
    const roster = (Array.isArray(panel.judgeRoster) ? [...panel.judgeRoster] : [])
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'));
    const active = roster.filter((p) => !p.excluded);
    const excluded = roster.filter((p) => p.excluded);
    const locked = published;
    const cell = (person, entry) => {
      if (normOwner(entry) === person.key) return '<td class="field__hint">본인 작품</td>';
      const row = person.scores.find((s) => s.entryId === entry.id);
      if (!row) return '<td><span class="field__hint">미평가</span></td>';
      return `<td>${showScores ? `<strong>${totalOf(row.scores) ?? '—'}</strong><br><span class="field__hint">${row.scores.join('·')}</span>` : '<span class="badge badge--open">✓</span>'}</td>`;
    };
    const rowHtml = (person, idx) => {
      const done = person.eligibleCount > 0 && person.scoredCount >= person.eligibleCount;
      const status = person.excluded
        ? `<span class="badge badge--closed">심사 제외</span><br><span class="field__hint">${esc(person.reason || '')}</span>`
        : done ? '<span class="badge badge--open">✓ 전체 완료</span>' : '<span class="badge badge--gold">진행 중</span>';
      let action = '';
      if (person.finalist) action = '<span class="field__hint">자동 제외</span>';
      else if (locked) action = '<span class="field__hint">결과 공개됨</span>';
      else if (person.excluded) action = `<button type="button" class="btn btn--quiet btn--sm" data-include="${attr(person.key)}" data-testid="judge-include">제외 취소</button>`;
      else action = `<div class="fj-actions" style="flex-wrap:nowrap"><select class="input" style="min-width:8.5rem;padding:4px 28px 4px 10px" data-reason-for="${attr(person.key)}" aria-label="제외 사유">${EXCLUDE_REASONS.map((r) => `<option value="${attr(r)}">${esc(r)}</option>`).join('')}</select><button type="button" class="btn btn--danger btn--sm" data-exclude="${attr(person.key)}" data-testid="judge-exclude">심사 제외</button></div>`;
      return `<tr data-judge-row="${attr(person.key)}"${person.excluded ? ' style="opacity:.65"' : ''}>
        <td>${idx + 1}</td>
        <td><strong>${esc(person.name)}</strong><br><span class="field__hint">${esc(person.email || KIND_LABELS[person.kind] || '')}</span></td>
        <td style="white-space:nowrap">${esc(KIND_LABELS[person.kind] || '')}</td>
        <td>${esc(person.scoredCount)} / ${esc(person.eligibleCount)}건<br><span class="field__hint">${person.lastScoredAt ? esc(fmtDate(person.lastScoredAt, true)) : ''}</span></td>
        ${targets.map((entry) => cell(person, entry)).join('')}
        <td>${status}</td>
        <td>${action}</td>
      </tr>`;
    };

    root.innerHTML = `<div class="fj-head">
        <div class="fj-actions" style="align-items:center">${badge(panel.status)}</div>
        <div class="fj-actions">
          <a class="btn btn--outline btn--sm" href="#/admin/festa/tally/final">← 본선 심사 현황</a>
          <a class="btn btn--outline btn--sm" href="#/admin/festa/awards">수상작 확정·발표</a>
          <button type="button" class="btn btn--quiet btn--sm" data-judges-refresh>새로고침</button>
        </div>
      </div>
      <div class="stat-row">
        ${stat(`${roster.length}명`, '본선 평가자')}
        ${stat(`${active.length}명`, '집계 반영')}
        ${stat(`${excluded.length}명`, '심사 제외')}
        ${stat(`${active.filter((p) => p.eligibleCount > 0 && p.scoredCount >= p.eligibleCount).length}명`, '전체 평가 완료')}
      </div>
      <section class="card fj-stack" data-testid="final-judges">
        <div class="fj-head">
          <div>
            <h2 class="page-title" style="font-size:2.1rem">👥 심사자별 본선 심사 현황 · 성명 가나다순</h2>
            <p class="field__hint">참석자·심사자 등 심사 제외 대상이 평가한 경우 사유를 골라 [심사 제외]를 누르면 그 사람의 점수가 순위·수상 집계에서 빠집니다. 회원은 이후 본선 평가도 할 수 없습니다. [제외 취소]로 언제든 되돌릴 수 있습니다(수상 결과 공개 전까지). 본선 경연 참가자는 자동으로 제외됩니다.</p>
          </div>
          <label class="row" style="gap:6px;align-items:center"><input type="checkbox" data-show-scores ${showScores ? 'checked' : ''} data-testid="judges-show-scores" /> 점수 보기</label>
        </div>
        ${roster.length ? `<div class="fj-table-wrap"><table class="fj-table" data-testid="final-judges-table">
          <thead><tr style="white-space:nowrap"><th>번호</th><th>성명</th><th>구분</th><th>평가 진행</th>${targets.map((entry, i) => `<th title="${attr(entry.title)}">${i + 1}. ${esc(entry.author?.name || entry.title)}</th>`).join('')}<th>상태</th><th>심사 제외</th></tr></thead>
          <tbody>${roster.map(rowHtml).join('')}</tbody>
        </table></div>` : '<p class="fj-note">아직 본선 평가를 저장한 심사자가 없습니다.</p>'}
      </section>`;

    root.querySelector('[data-judges-refresh]').addEventListener('click', () => refresh());
    root.querySelector('[data-show-scores]')?.addEventListener('change', (event) => { showScores = event.currentTarget.checked; render(); });
    root.querySelectorAll('[data-exclude]').forEach((btn) => btn.addEventListener('click', async () => {
      const key = btn.dataset.exclude;
      const person = roster.find((p) => p.key === key);
      const reason = root.querySelector(`[data-reason-for="${CSS.escape(key)}"]`)?.value || '기타';
      if (!await confirmModal({ title: `${person?.name || '심사자'}님을 심사에서 제외할까요?`, body: `사유: ${reason}\n이 심사자의 본선 점수 ${person?.scoredCount || 0}건이 순위·수상 집계에서 빠집니다. [제외 취소]로 되돌릴 수 있습니다.`, confirmLabel: '심사 제외', danger: true })) return;
      await mutate({ key, excluded: true, reason }, '심사에서 제외했습니다.');
    }));
    root.querySelectorAll('[data-include]').forEach((btn) => btn.addEventListener('click', async () => {
      await mutate({ key: btn.dataset.include, excluded: false }, '심사 제외를 취소했습니다.');
    }));
  };

  const normOwner = (entry) => String(entry?.author?.email || '').trim().toLowerCase();

  const mutate = async (body, message) => {
    try {
      const res = await api('/festa/jury/final-exclude', body);
      data.panels = (data.panels || []).map((p) => (p.key === 'final' ? res.panel : p));
      toastOk(message);
      render();
    } catch (error) { toastErr(error.message); }
  };

  const refresh = async () => {
    try { await load(); render(); }
    catch (error) { if (root.isConnected) root.innerHTML = `<p class="notice notice--err">${esc(error.message)}</p>`; }
  };
  await refresh();
}
