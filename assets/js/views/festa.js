/** 페스타 작품 접수·접수증과 관리자 접수 화면. */
import { festa, FESTA_RUBRIC as RUBRIC } from '../festa.js';
import { currentUser, isAdmin } from '../auth.js';
import { esc, attr, fmtDate, fmtBytes, isEmail } from '../utils.js';
import { spinner, emptyState, toastOk, toastErr, confirmModal, openModal, stat } from '../ui.js';
import { adminNavBar } from './festa-tally.js';

const TITLE = '말하는 대로, 바이브 코딩 페스타';
const FILE_LIMIT = 30 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_ENTRIES = 2;
const MAX_CONTACT_EMAILS = 5;
const DEFAULT_DEADLINE = '2027-12-07';
const FILE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'pdf', 'ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx', 'hwp', 'hwpx', 'zip', 'txt', 'md', 'csv', 'mp4', 'mov', 'webm'];
const PHASES = {
  open: { label: '접수 중', badge: 'badge--open' },
  closed: { label: '접수 마감', badge: 'badge--closed' },
  judging: { label: '접수 마감', badge: 'badge--gold' },
  finished: { label: '접수 마감', badge: 'badge--closed' },
};

function phaseBadge(phase) {
  const item = PHASES[phase] || PHASES.closed;
  return `<span class="badge ${item.badge}">${item.label}</span>`;
}

function deadlineOf(state) {
  return /^\d{4}-\d{2}-\d{2}$/.test(state.deadline || '') ? state.deadline : DEFAULT_DEADLINE;
}

function deadlineTime(state) { return Date.parse(`${deadlineOf(state)}T23:59:59.999+09:00`); }
function deadlinePassed(state) { return state.deadlinePassed === true || Date.now() > deadlineTime(state); }
function submissionsOpen(state) { return state.phase === 'open' && !deadlinePassed(state); }

function deadlineHtml(state) {
  const date = deadlineOf(state).split('-');
  const passed = deadlinePassed(state);
  return `<section class="card card--flat festa-deadline" data-testid="festa-deadline" aria-label="접수 마감 안내">
    <div class="festa-entry-head"><div><p class="field__label"><span aria-hidden="true">🗓️</span> 작품 접수 마감</p><p class="festa-total" style="font-size:2rem"><time datetime="${attr(deadlineOf(state))}T23:59:59+09:00">${date[0]}년 ${Number(date[1])}월 ${Number(date[2])}일 23:59:59</time></p><p class="field__hint">한국시간 (Asia/Seoul) · 1인 최대 2작품</p></div>${phaseBadge(state.phase === 'open' && passed ? 'closed' : state.phase)}</div>
    <p class="field__hint" data-deadline-message>${state.phase !== 'open' ? '운영자가 접수를 마감했습니다. 신규 제출과 수정은 할 수 없습니다.' : passed ? '접수 기한이 지났습니다. 신규 제출·수정·파일 업로드가 마감되었습니다.' : '마감 시각까지 작품 제출과 수정, 파일 업로드를 완료해 주세요.'}</p>
  </section>`;
}

/** 화면을 열어 둔 상태로 한국시간 마감 시각을 지나도 입력을 막습니다. */
function watchDeadline(root, state, expire) {
  let timer;
  const check = () => {
    if (!root.isConnected || state.phase !== 'open') return;
    if (deadlinePassed(state)) {
      state.deadlinePassed = true;
      const holder = root.querySelector('[data-testid="festa-deadline"]');
      if (holder) holder.outerHTML = deadlineHtml(state);
      expire?.();
      return;
    }
    timer = setTimeout(check, Math.min(60000, Math.max(100, deadlineTime(state) - Date.now() + 20)));
  };
  check();
  return () => clearTimeout(timer);
}

/** 작품 주소에는 http(s)만 허용합니다. 첨부 주소만 같은 사이트 상대 경로를 받습니다. */
function safeUrl(value, relative = false) {
  if (!value) return null;
  if (/[\u0000-\u0020\u007f]/.test(String(value))) return null;
  try {
    const url = relative ? new URL(String(value), window.location.origin) : new URL(String(value));
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function validGithub(value) {
  const safe = safeUrl(value);
  if (!safe) return false;
  const url = new URL(safe);
  return url.protocol === 'https:' && url.hostname === 'github.com' && !url.port && /^\/[^/]+\/[^/]+(?:\/|$)/.test(url.pathname);
}

function fileIssue(file) {
  if (file.size > FILE_LIMIT) return '30MB를 초과합니다. 이 파일을 제외하고 이메일로 보내 주세요.';
  if (!FILE_EXTENSIONS.includes(String(file.name).split('.').pop().toLowerCase())) return '지원하지 않는 파일 형식입니다. 소스 코드는 ZIP 파일로 묶어 주세요.';
  if (!file.size) return '빈 파일은 첨부할 수 없습니다.';
  return null;
}

function entryLinks(entry) {
  const links = [[entry.deployUrl, '작품 실행하기'], [entry.githubUrl, 'GitHub 저장소 보기']]
    .map(([value, label]) => {
      const url = safeUrl(value);
      return url ? `<a class="btn btn--outline btn--sm" href="${attr(url)}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (새 창)</span></a>` : '';
    }).join('');
  return `<div class="row">${entry.localOnly ? '<span class="badge badge--soft">로컬 실행 작품</span>' : ''}${links}</div>`;
}

async function attachments(files = []) {
  if (!files.length) return '<p class="field__hint">첨부 파일 없음</p>';
  const rows = await Promise.all(files.map(async (file) => {
    let url = null;
    try { url = safeUrl(await festa.fileUrl(file), true); } catch { /* 파일 한 개의 오류가 전체 접수를 가리지 않습니다. */ }
    return `<li class="fileitem festa-file-row">
      <div class="grow"><span class="fileitem__name">${esc(file.name || '첨부 파일')}</span><span class="field__hint">${esc(fmtBytes(file.size))}</span></div>
      ${url ? `<a class="btn btn--outline btn--sm" href="${attr(url)}" target="_blank" rel="noopener noreferrer">내려받기<span class="sr-only">: ${esc(file.name)} (새 창)</span></a>` : '<span class="field__err">파일 주소를 불러오지 못했습니다.</span>'}
    </li>`;
  }));
  return `<ul class="filelist" aria-label="첨부 파일 목록">${rows.join('')}</ul>`;
}

function validMailAddress(value) {
  const address = String(value || '').trim();
  const at = address.lastIndexOf('@');
  if (at <= 0) return null;
  const domain = address.slice(at + 1);
  if (!isEmail(address) || /[\u0000-\u001f\u007f,;<>]/.test(address) || !/^[\p{L}\p{N}.-]+$/u.test(domain)) {
    return null;
  }
  return { address, recipient: `${encodeURIComponent(address.slice(0, at))}@${domain}` };
}

function contactEmailsOf(source) {
  const raw = Array.isArray(source) ? source
    : Array.isArray(source?.emails) ? source.emails
    : typeof source === 'string' ? source.split(/[,;]/)
    : typeof source?.email === 'string' ? source.email.split(/[,;]/)
    : [];
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    const parsed = validMailAddress(item);
    if (!parsed) continue;
    const key = parsed.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(parsed.address);
    if (list.length >= MAX_CONTACT_EMAILS) break;
  }
  return list;
}

function mailHelp(contact) {
  const items = contactEmailsOf(contact).map(validMailAddress).filter(Boolean);
  if (!items.length) {
    return '30MB를 초과하는 파일은 이메일로 제출해 주세요. 받을 이메일 주소는 운영자에게 문의해 주세요. 이메일 제목에 작품명과 제출자명을 적어 주세요. 이메일로 보낸 파일은 온라인 접수증에 자동으로 표시되지 않습니다.';
  }
  if (items.length === 1) {
    return `30MB를 초과하는 파일은 <a href="mailto:${attr(items[0].recipient)}">${esc(items[0].address)}</a>로 보내 주세요. 이메일 제목에 작품명과 제출자명을 적어 주세요. 이메일로 보낸 파일은 온라인 접수증에 자동으로 표시되지 않습니다.`;
  }
  const links = items.map((item) => `<a href="mailto:${attr(item.recipient)}">${esc(item.address)}</a>`).join(', ');
  const allHref = `mailto:${items.map((item) => item.recipient).join(',')}`;
  return `30MB를 초과하는 파일은 ${links}(<a href="${attr(allHref)}">모두에게 메일 보내기</a>)로 보내 주세요. 이메일 제목에 작품명과 제출자명을 적어 주세요. 이메일로 보낸 파일은 온라인 접수증에 자동으로 표시되지 않습니다.`;
}

function rubricHtml() {
  return `<details class="card card--flat" open>
    <summary><strong>심사 기준 · 총 100점</strong></summary>
    <div class="festa-rubric">${RUBRIC.map((rule) => `
      <div class="festa-rubric-row"><strong>${rule.name}</strong><span class="badge badge--soft">${rule.max}점</span><p>${rule.description}</p></div>`).join('')}
    </div>
  </details>`;
}

function shell(mount, admin = false) {
  mount.innerHTML = `<section class="band festa-hero"><div class="wrap">
    <p class="crumb"><a href="#/" style="color:inherit">홈</a><span>/</span>페스타${admin ? ' 관리' : ''}</p>
    <h1 style="font-size:clamp(2.4rem,5vw,3.4rem);color:inherit">${TITLE}</h1>
    <p style="margin-top:var(--space-2)">${admin ? '전체 접수 현황과 심사 결과를 확인하고 운영 단계를 관리합니다.' : '개인 작품을 접수하고 제출 내역을 확인하세요.'}</p>
    ${admin
      ? adminNavBar('submissions')
      : `<div class="row" data-festa-hero-actions style="margin-top:var(--space-3)">${isAdmin() ? '<a class="btn btn--ghostDark" href="#/admin/festa">페스타 관리</a>' : ''}</div>`}
  </div></section><section class="section"><div class="wrap festa-stack" data-festa-root>${spinner()}</div></section>`;
  return mount.querySelector('[data-festa-root]');
}

function prelimStatusBadge(panel) {
  if (panel.completed) return '<span class="badge badge--open">심사 완료</span>';
  if (panel.status === 'open') return '<span class="badge badge--gold">평가 중</span>';
  if (panel.status === 'closed') return '<span class="badge badge--closed">평가 마감</span>';
  return '<span class="badge badge--soft">평가 준비 중</span>';
}

async function receiptHtml(entry, state, index) {
  const heading = `festaReceiptTitle${index}`;
  return `<section class="card festa-receipt" data-testid="festa-receipt" data-entry-id="${attr(entry.id)}" aria-labelledby="${heading}" tabindex="-1">
    <div class="festa-entry-head"><div><span class="badge badge--open">제출 완료</span><h2 id="${heading}" class="page-title" style="font-size:2.2rem;margin-top:var(--space-2)"><span aria-hidden="true">🎟️</span> 작품 ${index + 1} 접수증</h2></div>
      ${submissionsOpen(state) ? `<button type="button" class="btn btn--outline" data-testid="festa-edit-entry" data-entry-id="${attr(entry.id)}">이 작품 수정</button>` : phaseBadge(state.phase === 'open' ? 'closed' : state.phase)}
    </div>
    <h3 style="margin-top:var(--space-3)">${esc(entry.title)}</h3>
    <p class="page-sub">${esc(entry.institution || '소속기관 확인 필요')} · ${esc(entry.author?.name || currentUser()?.name || '')}</p>
    <p class="field__hint">최초 접수 ${esc(fmtDate(entry.createdAt, true))} · 최종 저장 ${esc(fmtDate(entry.updatedAt || entry.createdAt, true))}</p>
    <p class="field__hint">접수 번호: ${esc(entry.id)}</p>
    <p class="festa-description" style="margin-block:var(--space-3)">${esc(entry.description)}</p>
    ${entryLinks(entry)}
    <div style="margin-top:var(--space-3)">${await attachments(entry.files)}</div>
    <p class="field__hint" data-receipt-edit-message>${submissionsOpen(state) ? '이 작품의 수정 버튼을 눌러 내용을 바꿀 수 있습니다. 다른 작품과 접수 번호는 유지됩니다.' : '접수가 마감되어 제출 내용을 수정할 수 없습니다.'}</p>
  </section>`;
}

function editorHtml(entry, email, count, draft = null) {
  const values = draft || entry || {};
  return `<section class="card" data-festa-editor aria-labelledby="festaFormTitle">
    <h2 id="festaFormTitle" class="page-title" style="font-size:2.2rem"><span aria-hidden="true">✍️</span> ${entry ? '선택한 작품 수정' : count ? '두 번째 작품 제출' : '첫 작품 제출'}</h2>
    <p class="page-sub">${entry ? `수정 중인 작품: ${esc(entry.title)} · 접수 번호 ${esc(entry.id)}` : `개인별 최대 2작품을 접수합니다. 현재 ${count}작품이 접수되어 있습니다.`} 이름은 회원 정보에서 가져옵니다.</p>
    <form data-testid="festa-entry-form" data-entry-id="${attr(entry?.id || '')}" style="margin-top:var(--space-4)">
      <fieldset style="border:0;padding:0;margin:0;min-width:0" data-festa-fields>
        <label class="field"><span class="field__label">소속기관 <span class="field__req">*</span></span>
          <select name="institution" class="select" required><option value="">소속기관을 선택하세요</option>${['행정안전부', '한국서부발전'].map((org) => `<option value="${org}" ${values.institution === org ? 'selected' : ''}>${org}</option>`).join('')}</select>
        </label>
        <label class="field"><span class="field__label"><span aria-hidden="true">💡</span> 작품명 <span class="field__req">*</span></span><input class="input" name="title" required maxlength="160" value="${attr(values.title || '')}" /></label>
        <label class="field"><span class="field__label"><span aria-hidden="true">🌐</span> 배포 주소 <span class="field__req">*</span></span><input class="input" type="text" inputmode="url" name="deployUrl" maxlength="2048" ${values.localOnly ? 'readonly' : 'required'} placeholder="https://example.com" value="${attr(values.localOnly ? 'Local' : values.deployUrl || '')}" aria-describedby="festaDeployHelp" /><span class="field__hint" id="festaDeployHelp">인터넷에서 실행할 수 있는 전체 주소를 입력해 주세요. 로컬 실행을 선택하면 Local로 표시됩니다.</span></label>
        <label class="field"><span class="row"><input type="checkbox" name="localOnly" ${values.localOnly ? 'checked' : ''} /> 로컬에서 동작</span><span class="field__hint">내 컴퓨터에서 실행하는 작품은 체크해 주세요. 체크를 해제하면 입력해 둔 배포 주소가 복구됩니다.</span></label>
        <label class="field"><span class="field__label"><span aria-hidden="true">📦</span> GitHub 저장소 주소 <span class="field__req">*</span></span><input class="input" type="url" name="githubUrl" required maxlength="2048" placeholder="https://github.com/사용자/저장소" value="${attr(values.githubUrl || '')}" /><span class="field__hint">로컬 실행 작품도 GitHub 저장소 주소를 입력해 주세요.</span></label>
        <label class="field"><span class="field__label"><span aria-hidden="true">📝</span> 작품 설명 <span class="field__req">*</span></span><textarea class="input" name="description" required maxlength="10000" rows="16" style="min-height:32rem" aria-describedby="festaDescriptionHelp" placeholder="해결하려는 문제부터 실제 작동 예와 활용 가능성까지 자세히 소개해 주세요.">${esc(values.description || '')}</textarea></label>
        <div class="notice notice--info festa-writing-guide" id="festaDescriptionHelp"><strong>설명 작성 가이드 · 최대 10,000자</strong><ul>
          <li><strong>문제 인식(40점)</strong> — 누가 어떤 업무에서 얼마나 자주 불편을 겪는지 적어 주세요.</li>
          <li><strong>기능 구현 수준(30점)</strong> — 입력 → 처리 → 결과 예와 실행 방법을 설명해 주세요.</li>
          <li><strong>완성도(20점)</strong> — 오류 처리, 테스트, 접근성을 어떻게 확인했는지 적어 주세요.</li>
          <li><strong>확산 가능성(10점)</strong> — 적용 가능한 부서와 도입 조건을 소개해 주세요.</li>
        </ul><p class="field__hint">로컬 작품은 설치·실행 방법과 시연 순서를 꼭 포함해 주세요.</p></div>
        <label class="field"><span class="field__label">첨부 파일</span><input class="input" type="file" multiple accept="${FILE_EXTENSIONS.map((extension) => `.${extension}`).join(',')}" data-testid="festa-upload-input" aria-describedby="festaFileHelp" /><span class="field__hint" id="festaFileHelp">최대 10개, 파일당 30MB(30MiB) 이하. 문서·이미지·동영상·ZIP을 첨부할 수 있습니다. 소스 코드는 ZIP 파일로 묶어 주세요. 파일을 선택한 뒤 아래 저장 버튼을 눌러야 접수에 반영됩니다.</span></label>
        <p class="notice notice--info">${mailHelp(email)}</p>
        <ul class="filelist" data-testid="festa-file-list" aria-label="제출할 첨부 파일" style="margin-block:var(--space-3)"></ul>
        <div class="row"><button class="btn btn--primary" type="submit" data-testid="festa-save-entry">${entry ? '수정 내용 저장' : '새 작품 제출하기'}</button>${count ? '<button class="btn btn--quiet" type="button" data-festa-cancel>접수증으로 돌아가기</button>' : ''}</div>
      </fieldset>
      <div data-testid="festa-form-status" role="status" aria-live="polite" style="margin-top:var(--space-3)"></div>
    </form>
  </section>`;
}

/** 업로드가 일부 실패해도 성공한 파일 키와 입력 내용을 보존해 재시도합니다. */
function bindEditor(root, state, entry, refresh, { draft = null, onCancel } = {}) {
  const form = root.querySelector('[data-testid="festa-entry-form"]');
  if (!form) return;
  const fieldset = form.querySelector('[data-festa-fields]');
  const status = form.querySelector('[data-testid="festa-form-status"]');
  const picker = form.querySelector('[data-testid="festa-upload-input"]');
  const list = form.querySelector('[data-testid="festa-file-list"]');
  let existing = [...(draft?.existing || entry?.files || [])];
  let pending = [...(draft?.pending || [])];
  let busy = false;
  const requestId = draft?.requestId || crypto.randomUUID();
  let previousDeployment = draft?.previousDeployment || (entry?.localOnly ? '' : entry?.deployUrl || '');

  const message = (text, error = false) => {
    status.className = text ? `notice ${error ? 'notice--err' : 'notice--info'}` : '';
    status.setAttribute('role', error ? 'alert' : 'status');
    status.textContent = text;
  };
  const renderFiles = () => {
    list.innerHTML = existing.map((file, index) => `<li class="fileitem festa-file-row"><div class="grow"><span class="fileitem__name">${esc(file.name)}</span><span class="field__hint">${esc(fmtBytes(file.size))} · 접수된 파일</span></div><button type="button" class="btn btn--quiet btn--sm" data-remove-existing="${index}" aria-label="${attr(file.name)} 첨부 제외">제외</button></li>`).join('')
      + pending.map((item, index) => `<li class="fileitem festa-file-row"><div class="grow"><span class="fileitem__name">${esc(item.file.name)}</span><span class="field__hint">${esc(fmtBytes(item.file.size))} · ${item.uploaded ? '업로드 완료 · 제출 전' : '새 첨부'}</span>${item.error ? `<span class="field__err">${esc(item.error)}</span>` : ''}</div><button type="button" class="btn btn--quiet btn--sm" data-remove-pending="${index}" aria-label="${attr(item.file.name)} 선택 취소">제외</button></li>`).join('');
    if (!existing.length && !pending.length) list.innerHTML = '<li class="field__hint">선택한 파일이 없습니다.</li>';
    list.querySelectorAll('[data-remove-existing]').forEach((button) => button.addEventListener('click', () => { if (busy) return; existing.splice(Number(button.dataset.removeExisting), 1); renderFiles(); }));
    list.querySelectorAll('[data-remove-pending]').forEach((button) => button.addEventListener('click', () => { if (busy) return; pending.splice(Number(button.dataset.removePending), 1); renderFiles(); }));
  };
  renderFiles();
  form.elements.localOnly.addEventListener('change', () => {
    const localOnly = form.elements.localOnly.checked;
    form.elements.deployUrl.required = !localOnly;
    form.elements.deployUrl.readOnly = localOnly;
    if (localOnly) {
      previousDeployment = form.elements.deployUrl.value.trim();
      form.elements.deployUrl.value = 'Local';
    } else form.elements.deployUrl.value = previousDeployment;
  });
  form.querySelector('[data-festa-cancel]')?.addEventListener('click', () => {
    onCancel?.();
  });
  picker.addEventListener('change', () => {
    for (const file of Array.from(picker.files || [])) {
      if (pending.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)) continue;
      pending.push({ file, uploaded: null, error: fileIssue(file) });
    }
    picker.value = '';
    renderFiles();
    if (existing.length + pending.length > MAX_FILES) message('첨부는 최대 10개입니다. 초과한 파일을 제외한 뒤 제출해 주세요.', true);
    else if (pending.some((item) => item.file.size > FILE_LIMIT)) message('30MB를 초과한 파일이 있어 제출할 수 없습니다. 해당 파일을 제외한 뒤 이메일로 보내 주세요.', true);
    else if (pending.some((item) => fileIssue(item.file))) message('첨부할 수 없는 파일이 있습니다. 파일 목록의 안내를 확인하고 해당 파일을 제외해 주세요.', true);
    else message('파일을 선택했습니다. 아래 저장 버튼을 눌러야 제출에 반영됩니다.');
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!submissionsOpen(state)) { message('접수가 마감되어 저장할 수 없습니다. 입력한 내용은 이 화면에서 확인할 수 있습니다.', true); fieldset.disabled = true; return; }
    if (busy || !form.reportValidity()) return;
    const title = form.elements.title.value.trim();
    const description = form.elements.description.value.trim();
    const localOnly = form.elements.localOnly.checked;
    const deployUrl = localOnly ? '' : form.elements.deployUrl.value.trim();
    const githubUrl = form.elements.githubUrl.value.trim();
    if (!title || !description) { message('작품명과 작품 설명을 입력해 주세요.', true); return; }
    if ((deployUrl && !safeUrl(deployUrl)) || (githubUrl && !safeUrl(githubUrl))) { message('주소는 http:// 또는 https://로 시작하는 올바른 URL을 입력해 주세요.', true); return; }
    if (!validGithub(githubUrl)) { message('GitHub 저장소 주소는 https://github.com/사용자/저장소 형식으로 입력해 주세요.', true); return; }
    if (!localOnly && !deployUrl) { message('배포 주소를 입력하거나, 로컬에서 동작하는 작품임을 표시해 주세요.', true); return; }
    if (existing.length + pending.length > MAX_FILES) { message('첨부는 최대 10개입니다. 초과한 파일을 제외해 주세요.', true); return; }
    if (pending.some((item) => item.file.size > FILE_LIMIT)) { message('30MB를 초과한 파일을 제외한 뒤 제출해 주세요. 큰 파일은 위 안내에 따라 이메일로 보내 주세요.', true); return; }
    if (pending.some((item) => fileIssue(item.file))) { message('첨부할 수 없는 파일이 있습니다. 파일 목록의 안내를 확인하고 해당 파일을 제외해 주세요.', true); return; }
    busy = true;
    fieldset.disabled = true;
    form.setAttribute('aria-busy', 'true');
    try {
      for (const [index, item] of pending.entries()) {
        if (item.uploaded) continue;
        if (!submissionsOpen(state)) throw new Error('접수 기한이 지나 파일 업로드가 마감되었습니다.');
        message(`첨부 파일 업로드 중 (${index + 1}/${pending.length}) — ${item.file.name}`);
        item.error = null;
        try { item.uploaded = await festa.upload(item.file); }
        catch (error) { item.error = error.message || '업로드에 실패했습니다.'; }
        renderFiles();
      }
      const failed = pending.filter((item) => !item.uploaded);
      if (failed.length) {
        message(`${failed.length}개 파일을 업로드하지 못해 제출 내용을 저장하지 않았습니다. 성공한 업로드와 입력 내용은 유지됩니다. 실패한 파일을 제외하거나 저장 버튼을 눌러 다시 시도해 주세요.`, true);
        return;
      }
      if (!submissionsOpen(state)) throw new Error('접수 기한이 지나 작품 저장이 마감되었습니다.');
      message('작품을 저장하고 있습니다.');
      const saved = await festa.saveEntry({ id: entry?.id ?? null, ...(entry ? {} : { requestId }), institution: form.elements.institution.value, title, description, localOnly, deployUrl, githubUrl, files: [...existing, ...pending.map((item) => item.uploaded)] });
      toastOk(entry ? '수정 내용을 저장했습니다.' : '새 작품을 제출했습니다.');
      try {
        await refresh(saved.entry?.id || entry?.id);
      } catch {
        message('작품은 저장되었습니다. 접수증을 다시 불러오지 못했습니다. 페이지를 새로고침해 접수 내역을 확인해 주세요.');
      }
    } catch (error) {
      message(`저장하지 못했습니다 — ${error.message || '잠시 후 다시 시도해 주세요.'} 입력 내용과 성공한 업로드는 유지됩니다.`, true);
    } finally {
      busy = false;
      fieldset.disabled = !submissionsOpen(state);
      form.removeAttribute('aria-busy');
    }
  });
  return {
    isBusy: () => busy,
    expire() { fieldset.disabled = true; message('접수 기한이 지났습니다. 신규 제출·수정·파일 업로드가 마감되었습니다. 입력한 내용은 이 화면에 유지됩니다.', true); },
    snapshot: () => ({
      institution: form.elements.institution.value,
      title: form.elements.title.value, description: form.elements.description.value,
      localOnly: form.elements.localOnly.checked, deployUrl: form.elements.deployUrl.value,
      githubUrl: form.elements.githubUrl.value, existing: [...existing], pending: [...pending],
      previousDeployment, requestId,
    }),
  };
}

export async function festaView(mount) {
  const root = shell(mount);
  const drafts = new Map();
  let activeEditor = null;
  let activeKey = null;
  let stopDeadline = null;
  const refresh = async () => {
    const state = await festa.get();
    const myEntries = Array.isArray(state.myEntries) ? state.myEntries : state.mine ? [state.mine] : [];
    const prelimPanels = Array.isArray(state.prelimPanels) ? state.prelimPanels : [];
    const entryBlocked = state.entryBlocked || '';
    const receipts = await Promise.all(myEntries.map((entry, index) => receiptHtml(entry, state, index)));
    const canCreate = submissionsOpen(state) && !entryBlocked && myEntries.length < MAX_ENTRIES;
    if (!root.isConnected) return;
    const heroActions = mount.querySelector('[data-festa-hero-actions]');
    if (heroActions) {
      heroActions.innerHTML = [
        ...prelimPanels.map((panel) => `<a class="btn btn--festa fj-hero-prelim" href="#/festa/prelim/${attr(panel.key)}" data-testid="festa-prelim-${attr(panel.key)}">${esc(panel.buttonLabel || panel.label)}${prelimStatusBadge(panel)}</a>`),
        ...((state.finalStatus === 'open' && !state.finalParticipant) || (isAdmin() && state.finalStatus !== 'closed')
          ? [`<a class="btn btn--festa fj-hero-prelim" href="#/festa/jury/final" data-testid="festa-final-judge">본선 경연 심사하기${state.finalStatus === 'open' ? '<span class="badge badge--gold">심사 중</span>' : '<span class="badge badge--soft">준비 중 · 관리자 테스트</span>'}</a>`] : []),
        ...(isAdmin() ? ['<a class="btn btn--ghostDark" href="#/admin/festa">페스타 관리</a>'] : []),
      ].join('');
    }
    stopDeadline?.();
    activeEditor = null;
    activeKey = null;
    root.innerHTML = `${state.finalStatus === 'open' && state.finalParticipant ? '<p class="notice notice--info" data-testid="festa-final-participant">본선 경연 참가자는 본선 심사에서 제외됩니다. 발표를 응원합니다!</p>' : ''}
      ${deadlineHtml(state)}
      <section class="festa-stack" aria-labelledby="festaMyEntriesTitle"><div class="festa-entry-head"><h2 id="festaMyEntriesTitle" class="page-title" style="font-size:2.2rem"><span aria-hidden="true">🎟️</span> 내 작품 ${myEntries.length} / 2</h2>${canCreate && myEntries.length ? '<button type="button" class="btn btn--primary" data-testid="festa-add-entry"><span aria-hidden="true">＋</span> 두 번째 작품 추가</button>' : ''}</div>
        ${entryBlocked ? `<p class="notice notice--info" data-testid="festa-entry-blocked">${esc(entryBlocked)}</p>` : myEntries.length >= MAX_ENTRIES ? `<p class="notice notice--info" data-entry-limit-message>최대 2작품을 모두 접수했습니다. ${submissionsOpen(state) ? '각 작품의 수정 버튼으로 해당 작품만 수정할 수 있습니다.' : '두 작품의 접수증을 확인할 수 있습니다.'}</p>` : ''}
        <div class="festa-stack" data-testid="festa-my-entries">${receipts.length ? receipts.join('') : `<section class="card"><p class="notice notice--info">${canCreate ? '아직 제출한 작품이 없습니다. 아래에서 첫 작품을 접수해 주세요.' : entryBlocked ? '현재 계정으로 확인할 수 있는 접수증이 없습니다.' : '접수한 작품이 없습니다. 현재는 접수가 마감되었습니다.'}</p></section>`}</div>
      </section><div data-festa-editor-host></div>
      ${rubricHtml()}
      ${state.awardsPublished ? '<a class="btn btn--festa" href="#/festa/results">🏆 시상식 보기</a>' : '<p class="field__hint">1차는 기관별 심사위원이 개인 코드로 평가합니다. 본선 경연은 평가가 시작되면 상단 [본선 경연 심사하기]에서 가입 회원 누구나 발표 순서대로 심사합니다(본선 참가자 제외).</p>'}`;
    const host = root.querySelector('[data-festa-editor-host]');
    const rememberDraft = () => { if (activeEditor && activeKey) drafts.set(activeKey, activeEditor.snapshot()); };
    const openEditor = (entry, focus = true) => {
      if (!submissionsOpen(state)) { toastErr('접수가 마감되어 작품을 제출하거나 수정할 수 없습니다.'); return; }
      if (!entry && !canCreate) return;
      if (activeEditor?.isBusy()) { toastErr('작품을 저장하고 있습니다. 저장이 끝난 뒤 다른 작품을 선택해 주세요.'); return; }
      rememberDraft();
      const key = entry?.id || 'new';
      const draft = drafts.get(key) || null;
      activeKey = key;
      host.innerHTML = editorHtml(entry, contactEmailsOf(state), myEntries.length, draft);
      activeEditor = bindEditor(host, state, entry, async (savedId) => {
        await refresh();
        drafts.delete(key);
        const receipt = [...root.querySelectorAll('[data-testid="festa-receipt"]')].find((element) => element.dataset.entryId === savedId);
        receipt?.focus();
      }, {
        draft,
        onCancel: () => {
          rememberDraft();
          host.innerHTML = '';
          activeEditor = null;
          activeKey = null;
          const target = entry ? [...root.querySelectorAll('[data-testid="festa-edit-entry"]')].find((button) => button.dataset.entryId === entry.id) : root.querySelector('[data-testid="festa-add-entry"]');
          target?.focus();
        },
      });
      if (focus) { host.querySelector('[name="title"]')?.focus(); host.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
    };
    root.querySelectorAll('[data-testid="festa-edit-entry"]').forEach((button) => button.addEventListener('click', () => openEditor(myEntries.find((entry) => entry.id === button.dataset.entryId))));
    root.querySelector('[data-testid="festa-add-entry"]')?.addEventListener('click', () => openEditor(null));
    if (canCreate && !myEntries.length) openEditor(null, false);
    stopDeadline = watchDeadline(root, state, () => {
      root.querySelectorAll('[data-testid="festa-edit-entry"], [data-testid="festa-add-entry"]').forEach((button) => { button.disabled = true; });
      const limitMessage = root.querySelector('[data-entry-limit-message]');
      if (limitMessage) limitMessage.textContent = '최대 2작품을 모두 접수했습니다. 두 작품의 접수증을 확인할 수 있습니다.';
      root.querySelectorAll('[data-receipt-edit-message]').forEach((message) => { message.textContent = '접수가 마감되어 제출 내용을 수정할 수 없습니다.'; });
      activeEditor?.expire();
    });
  };
  try { await refresh(); }
  catch (error) { if (root.isConnected) root.innerHTML = `<p class="notice notice--err" role="alert">페스타 정보를 불러오지 못했습니다 — ${esc(error.message)}</p>`; }
}

function adminOverviewTable(entries) {
  if (!entries.length) return '';
  return `<div class="fj-table-wrap" data-testid="festa-admin-table"><table class="fj-table">
    <caption>전체 접수 리스트 · ${entries.length}건</caption>
    <thead><tr><th>번호</th><th>소속기관</th><th>작품명</th><th>제출자</th><th>실행 방식</th><th>첨부</th><th>최종 저장</th><th>상세</th></tr></thead>
    <tbody>${entries.map((entry, index) => `<tr>
      <td>${index + 1}</td>
      <td>${esc(entry.institution || '미지정')}</td>
      <td><strong>${esc(entry.title)}</strong></td>
      <td>${esc(entry.author?.name || '이름 없음')}<br><span class="field__hint">${esc(entry.author?.email || '')}</span></td>
      <td>${entry.localOnly ? '<span class="badge badge--soft">로컬</span>' : '<span class="badge badge--open">배포</span>'}</td>
      <td>${(entry.files || []).length}건</td>
      <td>${esc(fmtDate(entry.updatedAt || entry.createdAt, true))}</td>
      <td style="white-space:nowrap"><button type="button" class="btn btn--outline btn--sm" data-testid="festa-admin-detail-link" data-open-entry-modal="${attr(entry.id)}" data-entry-id="${attr(entry.id)}">상세보기</button></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

async function openAdminEntryDetailModal(entry, index) {
  const filesMarkup = await attachments(entry.files);
  openModal({
    testid: 'festa-admin-entry-modal',
    badgeHtml: `<span class="badge badge--soft">${index + 1}번 · ${esc(entry.institution || '소속기관 확인 필요')}</span>
      <span class="badge ${entry.localOnly ? 'badge--soft' : 'badge--open'}">${entry.localOnly ? '로컬 실행 작품' : '웹 배포 작품'}</span>`,
    title: entry.title,
    subtitle: `${entry.institution || '소속기관 미지정'} · ${entry.author?.name || '이름 없음'} (${entry.author?.email || ''})`,
    bodyHtml: `
      <p class="field__hint" style="margin:0">접수 번호: ${esc(entry.id)} · 최초 접수 ${esc(fmtDate(entry.createdAt, true))} · 최종 수정 ${esc(fmtDate(entry.updatedAt || entry.createdAt, true))}</p>
      <div>${entryLinks(entry)}</div>
      <section aria-label="작품 설명">
        <h3 style="font-size:1.7rem;margin-bottom:var(--space-2)">📝 작품 설명</h3>
        <div class="festa-description card card--flat" data-testid="festa-admin-entry-detail" style="padding:var(--space-4);line-height:1.8">${esc(entry.description)}</div>
      </section>
      <section aria-label="첨부 파일">
        <h3 style="font-size:1.7rem;margin-bottom:var(--space-2)">📎 첨부 파일 (${(entry.files || []).length}건)</h3>
        ${filesMarkup}
      </section>`,
    footerHtml: '<button type="button" class="btn btn--primary" data-modal-close>닫기</button>',
  });
}

export async function festaAdminEntryView(mount, { entryId }) {
  const root = shell(mount, true);
  if (!isAdmin()) { root.innerHTML = '<p class="notice notice--err" role="alert">관리자만 이용할 수 있습니다.</p>'; return; }
  try {
    const state = await festa.get();
    const entries = Array.isArray(state.entries) ? state.entries : [];
    const index = entries.findIndex((item) => item.id === entryId);
    const entry = index >= 0 ? entries[index] : null;
    if (!root.isConnected) return;
    if (!entry) {
      root.innerHTML = `<div class="card">${emptyState({
        title: '작품을 찾을 수 없습니다',
        body: '삭제되었거나 존재하지 않는 접수 번호입니다.',
        action: '<a class="btn btn--primary" href="#/admin/festa">접수 현황으로 돌아가기</a>',
      })}</div>`;
      return;
    }
    const filesMarkup = await attachments(entry.files);
    if (!root.isConnected) return;
    root.innerHTML = `<div class="festa-entry-head">
        <div>
          <span class="badge badge--soft">${index + 1}번 · ${esc(entry.institution || '소속기관 확인 필요')}</span>
          <span class="badge ${entry.localOnly ? 'badge--soft' : 'badge--open'}" style="margin-left:6px">${entry.localOnly ? '로컬 실행 작품' : '웹 배포 작품'}</span>
        </div>
        <div class="row">
          <a class="btn btn--outline btn--sm" href="#/admin/festa">← 접수 현황 목록</a>
          <button type="button" class="btn btn--quiet btn--sm" data-close-window>창 닫기</button>
        </div>
      </div>
      <article class="card festa-stack" data-testid="festa-admin-entry-detail">
        <div>
          <h2 class="page-title" style="font-size:2.4rem">${esc(entry.title)}</h2>
          <p class="page-sub" style="margin-top:var(--space-2)">${esc(entry.institution || '소속기관 미지정')} · ${esc(entry.author?.name || '이름 없음')} (${esc(entry.author?.email || '')})</p>
          <p class="field__hint" style="margin-top:var(--space-1)">접수 번호: ${esc(entry.id)} · 최초 접수 ${esc(fmtDate(entry.createdAt, true))} · 최종 수정 ${esc(fmtDate(entry.updatedAt || entry.createdAt, true))}</p>
        </div>
        <div>${entryLinks(entry)}</div>
        <section aria-label="작품 설명">
          <h3 style="font-size:1.8rem;margin-bottom:var(--space-2)">📝 작품 설명</h3>
          <div class="festa-description card card--flat" style="padding:var(--space-4);line-height:1.8">${esc(entry.description)}</div>
        </section>
        <section aria-label="첨부 파일">
          <h3 style="font-size:1.8rem;margin-bottom:var(--space-2)">📎 첨부 파일 (${(entry.files || []).length}건)</h3>
          ${filesMarkup}
        </section>
      </article>`;
    root.querySelector('[data-close-window]')?.addEventListener('click', () => {
      window.close();
    });
  } catch (error) {
    if (root.isConnected) root.innerHTML = `<p class="notice notice--err" role="alert">작품 상세 정보를 불러오지 못했습니다 — ${esc(error.message)}</p>`;
  }
}

export async function festaAdminView(mount) {
  const root = shell(mount, true);
  if (!isAdmin()) { root.innerHTML = '<p class="notice notice--err" role="alert">관리자만 이용할 수 있습니다.</p>'; return; }
  mount.querySelector('[data-testid="festa-admin-submissions-btn"]')?.addEventListener('click', (event) => {
    event.preventDefault();
    root.querySelector('#festaAdminListTitle')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  let selectedOrg = 'all';
  let stopDeadline = null;
  const refresh = async () => {
    const state = await festa.get();
    const entries = Array.isArray(state.entries) ? state.entries : [];
    const savedContacts = contactEmailsOf(state);
    const moisCount = entries.filter((entry) => entry.institution === '행정안전부').length;
    const iwestCount = entries.filter((entry) => entry.institution === '한국서부발전').length;
    const unsetCount = entries.length - moisCount - iwestCount;
    const authorCount = new Set(entries.map((entry) => String(entry.author?.email || '').trim().toLowerCase()).filter(Boolean)).size;
    const filtered = selectedOrg === 'all' ? entries
      : selectedOrg === 'unset' ? entries.filter((entry) => !['행정안전부', '한국서부발전'].includes(entry.institution))
      : entries.filter((entry) => entry.institution === selectedOrg);
    if (!root.isConnected) return;
    stopDeadline?.();
    root.innerHTML = `<section aria-labelledby="festaAdminListTitle" class="festa-stack" data-testid="festa-admin-overview">
      <div class="festa-entry-head">
        <div>
          <h2 id="festaAdminListTitle" class="page-title" style="font-size:2.4rem">전체 접수 현황 · ${entries.length}건</h2>
          <p class="page-sub">기관별 접수 현황과 전체 제출 작품 리스트를 한눈에 확인하고, [상세보기] 버튼으로 팝업 화면에서 작품 내용과 첨부 파일을 열람합니다.</p>
        </div>
        <button type="button" class="btn btn--outline btn--sm" data-festa-refresh>현황 새로고침</button>
      </div>
      <div class="stat-row" data-testid="festa-admin-stats">
        ${stat(`${entries.length}건`, '전체 접수')}
        ${stat(`${moisCount}건`, '행정안전부')}
        ${stat(`${iwestCount}건`, '한국서부발전')}
        ${stat(`${authorCount}명`, '참여 인원')}
      </div>
      <section class="card fj-stack" data-testid="festa-admin-list">
        <div class="fj-head">
          <div class="fj-tabs" role="tablist" aria-label="기관별 접수 필터">
            <button type="button" class="btn btn--outline btn--sm" role="tab" aria-selected="${selectedOrg === 'all'}" data-org-filter="all">전체 (${entries.length})</button>
            <button type="button" class="btn btn--outline btn--sm" role="tab" aria-selected="${selectedOrg === '행정안전부'}" data-org-filter="행정안전부">행정안전부 (${moisCount})</button>
            <button type="button" class="btn btn--outline btn--sm" role="tab" aria-selected="${selectedOrg === '한국서부발전'}" data-org-filter="한국서부발전">한국서부발전 (${iwestCount})</button>
            ${unsetCount ? `<button type="button" class="btn btn--outline btn--sm" role="tab" aria-selected="${selectedOrg === 'unset'}" data-org-filter="unset">미지정 (${unsetCount})</button>` : ''}
          </div>
        </div>
        ${filtered.length ? adminOverviewTable(filtered) : emptyState({ title: '아직 접수된 작품이 없습니다', body: '회원이 작품을 제출하면 접수 현황과 리스트가 이곳에 표시됩니다.' })}
      </section>
      <p class="notice notice--info">${mailHelp(savedContacts)}</p>
    </section>
    ${deadlineHtml(state)}<section class="card" aria-labelledby="festaDeadlineTitle"><h2 id="festaDeadlineTitle" class="page-title" style="font-size:2.2rem"><span aria-hidden="true">🗓️</span> 접수 마감일 설정</h2>
      <p class="page-sub">선택한 날짜의 한국시간 23:59:59까지 접수합니다. 수동으로 접수를 마감하기 전에는 기한이 지나도 날짜를 연장하거나 앞당길 수 있습니다.</p>
      <form data-testid="festa-deadline-form" style="margin-top:var(--space-3)"><div class="row"><label class="field grow"><span class="field__label">접수 마감일 (한국시간)</span><input class="input" type="date" name="deadline" required value="${attr(deadlineOf(state))}" data-testid="festa-deadline-input" ${state.phase === 'open' ? '' : 'disabled'} /></label><button type="submit" class="btn btn--primary" data-testid="festa-deadline-save" ${state.phase === 'open' ? '' : 'disabled'}>마감일 저장</button></div><p data-deadline-status role="status" aria-live="polite" class="field__hint">${state.phase === 'open' ? '날짜가 지나도 평가는 자동으로 시작되지 않습니다. 접수 마감 → 평가 시작을 직접 진행해 주세요.' : '운영자가 접수를 마감한 뒤에는 마감일을 변경할 수 없습니다.'}</p></form>
    </section><section class="card" aria-labelledby="festaPhaseTitle"><div class="festa-entry-head"><h2 id="festaPhaseTitle" class="page-title" style="font-size:2.2rem"><span aria-hidden="true">⚙️</span> 페스타 운영 단계</h2><span data-admin-phase-badge>${state.phase === 'open' && deadlinePassed(state) ? '<span class="badge badge--closed">기한 종료 · 수동 마감 전</span>' : phaseBadge(state.phase)}</span></div>
      <p class="page-sub" data-admin-phase-description>${state.phase === 'open' ? deadlinePassed(state) ? '접수 기한이 지나 신규 제출과 수정이 중지되었습니다. 마감일을 연장하거나 접수 마감을 선택해 주세요.' : '마감 기한까지 1인 최대 2작품을 제출·수정할 수 있습니다. 준비가 끝나면 접수를 마감해 주세요.' : '접수를 마감했습니다. 심사위원 관리에서 기관별 예선과 본선의 작품과 심사위원을 지정하세요.'}</p>
      <div class="row" style="margin-top:var(--space-3)">${state.phase === 'open' ? '<button class="btn btn--primary" data-phase="closed">접수 마감</button>' : ''}<a class="btn btn--outline" href="#/admin/festa/jury">심사위원 관리</a><a class="btn btn--outline" href="#/admin/festa/tally/first">예선 심사 현황</a><a class="btn btn--outline" href="#/admin/festa/prelim-results">예선 심사 결과</a><a class="btn btn--outline" href="#/admin/festa/tally/final">본선 심사 현황</a><a class="btn btn--outline" href="#/admin/festa/awards">수상작 확정·발표</a></div>
      <p data-phase-status role="status" aria-live="polite"></p>
    </section><section class="card" aria-labelledby="festaContactTitle"><h2 id="festaContactTitle" class="page-title" style="font-size:2.2rem">대용량 파일 수신 안내</h2>
      <p class="page-sub">30MB를 초과하는 파일을 받을 이메일입니다. 여러 명이 함께 수신하려면 수신 이메일을 추가하세요(최대 5명). 저장하면 회원의 제출 안내에 표시됩니다.</p>
      <form data-testid="festa-contact-form" class="stack" style="margin-top:var(--space-3)"><div class="stack" data-contact-list></div><div class="row"><button type="button" class="btn btn--outline" data-testid="festa-contact-add"><span aria-hidden="true">＋</span> 수신 이메일 추가</button><button type="submit" class="btn btn--primary" data-testid="festa-contact-save">수신 이메일 저장</button></div><p data-contact-status role="status" aria-live="polite" class="field__hint">${savedContacts.length ? '' : '아직 수신 이메일이 설정되지 않았습니다. 회원에게 운영자 문의 안내가 표시됩니다.'}</p></form>
    </section>${rubricHtml()}`;
    root.querySelectorAll('[data-org-filter]').forEach((button) => button.addEventListener('click', () => {
      selectedOrg = button.dataset.orgFilter;
      refresh().catch((error) => toastErr(error.message));
    }));
    root.querySelectorAll('[data-open-entry-modal]').forEach((button) => button.addEventListener('click', async () => {
      const targetId = button.dataset.openEntryModal;
      const idx = filtered.findIndex((item) => item.id === targetId);
      const entry = idx >= 0 ? filtered[idx] : entries.find((item) => item.id === targetId);
      if (!entry) return;
      button.disabled = true;
      try { await openAdminEntryDetailModal(entry, idx >= 0 ? idx : entries.indexOf(entry)); }
      catch (error) { toastErr(error.message); }
      finally { if (button.isConnected) button.disabled = false; }
    }));
    root.querySelector('[data-festa-refresh]').addEventListener('click', async (event) => {
      event.currentTarget.disabled = true;
      try { await refresh(); } catch (error) { toastErr(error.message); event.target.disabled = false; }
    });
    const deadlineForm = root.querySelector('[data-testid="festa-deadline-form"]');
    deadlineForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const input = deadlineForm.elements.deadline;
      const button = deadlineForm.querySelector('[data-testid="festa-deadline-save"]');
      const status = deadlineForm.querySelector('[data-deadline-status]');
      if (state.phase !== 'open' || button.disabled || !deadlineForm.reportValidity()) return;
      const deadline = input.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) { status.textContent = '마감일을 올바르게 선택해 주세요.'; return; }
      button.disabled = true;
      input.disabled = true;
      deadlineForm.setAttribute('aria-busy', 'true');
      status.textContent = '마감일을 저장하고 있습니다.';
      let saved = false;
      try {
        await festa.deadline(deadline);
        saved = true;
        await refresh();
        toastOk('접수 마감일을 저장했습니다.');
      } catch (error) {
        status.textContent = saved ? '마감일은 저장되었습니다. 페이지를 새로고침해 안내를 확인해 주세요.' : `마감일을 저장하지 못했습니다 — ${error.message}`;
      } finally { button.disabled = false; input.disabled = false; deadlineForm.removeAttribute('aria-busy'); }
    });
    const contactForm = root.querySelector('[data-testid="festa-contact-form"]');
    const contactList = contactForm.querySelector('[data-contact-list]');
    const addContactButton = contactForm.querySelector('[data-testid="festa-contact-add"]');
    const saveContactButton = contactForm.querySelector('[data-testid="festa-contact-save"]');
    const contactStatus = contactForm.querySelector('[data-contact-status]');
    let contactValues = savedContacts.length ? [...savedContacts] : [''];
    let contactBusy = false;
    const readContactInputs = () => [...contactList.querySelectorAll('[data-contact-input]')].map((input) => input.value);
    const syncContactControls = () => {
      contactList.querySelectorAll('[data-contact-input], [data-contact-remove]').forEach((el) => { el.disabled = contactBusy; });
      addContactButton.disabled = contactBusy || contactValues.length >= MAX_CONTACT_EMAILS;
      saveContactButton.disabled = contactBusy;
    };
    const renderContacts = (focusIndex = null) => {
      const multi = contactValues.length > 1;
      contactList.innerHTML = contactValues.map((value, index) => `
        <div class="row" data-contact-row>
          <label class="field grow">
            <span class="field__label">${multi ? `대용량 파일 수신 이메일 ${index + 1}` : '대용량 파일 수신 이메일'}</span>
            <input class="input" type="email" name="email" ${index === 0 ? 'required data-testid="festa-contact-email"' : `data-testid="festa-contact-email-${index + 1}"`} maxlength="254" value="${attr(value)}" data-contact-input placeholder="운영자 이메일" />
          </label>
          ${multi ? `<button type="button" class="btn btn--quiet btn--sm" data-contact-remove="${index}" aria-label="수신 이메일 ${index + 1} 삭제">삭제</button>` : ''}
        </div>`).join('');
      contactList.querySelectorAll('[data-contact-remove]').forEach((button) => button.addEventListener('click', () => {
        if (contactBusy) return;
        contactValues = readContactInputs();
        const index = Number(button.dataset.contactRemove);
        if (contactValues.length <= 1) return;
        contactValues.splice(index, 1);
        renderContacts(Math.min(index, contactValues.length - 1));
      }));
      syncContactControls();
      if (focusIndex !== null) contactList.querySelectorAll('[data-contact-input]')[focusIndex]?.focus();
    };
    renderContacts();
    addContactButton.addEventListener('click', () => {
      if (contactBusy) return;
      contactValues = readContactInputs();
      if (contactValues.length >= MAX_CONTACT_EMAILS) return;
      contactValues.push('');
      renderContacts(contactValues.length - 1);
    });
    contactForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (contactBusy || !contactForm.reportValidity()) return;
      contactValues = readContactInputs();
      const entered = contactValues.map((value) => value.trim()).filter(Boolean);
      if (!entered.length) { contactStatus.textContent = '파일을 받을 이메일 주소를 1개 이상 입력해 주세요.'; return; }
      if (entered.some((value) => !validMailAddress(value))) { contactStatus.textContent = '올바른 이메일 주소를 입력해 주세요.'; return; }
      const normalized = entered.map((value) => value.toLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        contactStatus.textContent = '중복된 이메일 주소가 있습니다. 서로 다른 이메일 주소를 입력해 주세요.';
        return;
      }
      if (normalized.length > MAX_CONTACT_EMAILS) {
        contactStatus.textContent = `수신 이메일은 최대 ${MAX_CONTACT_EMAILS}개까지 등록할 수 있습니다.`;
        return;
      }
      contactBusy = true;
      syncContactControls();
      contactForm.setAttribute('aria-busy', 'true');
      contactStatus.textContent = '수신 이메일을 저장하고 있습니다.';
      let saved = false;
      try {
        await festa.contact(normalized);
        saved = true;
        await refresh();
        toastOk('대용량 파일 수신 이메일을 저장했습니다.');
      } catch (error) {
        contactStatus.textContent = saved ? '이메일은 저장되었습니다. 페이지를 새로고침해 안내를 확인해 주세요.' : `저장하지 못했습니다 — ${error.message}`;
      } finally {
        contactBusy = false;
        if (contactForm.isConnected) {
          syncContactControls();
          contactForm.removeAttribute('aria-busy');
        }
      }
    });
    root.querySelectorAll('[data-phase]').forEach((button) => button.addEventListener('click', async () => {
      const phase = button.dataset.phase;
      if (!await confirmModal({ title: '접수를 마감할까요?', body: '작품 제출과 수정이 종료됩니다. 다음으로 심사위원 관리에서 평가 대상을 지정하고 심사를 열 수 있습니다.', confirmLabel: '접수 마감' })) return;
      const buttons = [...root.querySelectorAll('[data-phase]')];
      buttons.forEach((item) => { item.disabled = true; });
      const status = root.querySelector('[data-phase-status]');
      status.textContent = '운영 단계를 변경하고 있습니다.';
      let saved = false;
      try {
        await festa.phase(phase);
        saved = true;
        await refresh();
        toastOk(`${PHASES[phase].label} 상태로 변경했습니다.`);
      } catch (error) {
        status.className = 'notice notice--err';
        status.textContent = saved ? '운영 단계는 변경되었습니다. 현황을 다시 불러오지 못했으니 페이지를 새로고침해 확인해 주세요.' : `변경하지 못했습니다 — ${error.message}`;
        if (!saved) buttons.forEach((item) => { item.disabled = false; });
      }
    }));
    stopDeadline = watchDeadline(root, state, () => {
      const badge = root.querySelector('[data-admin-phase-badge]');
      const description = root.querySelector('[data-admin-phase-description]');
      if (badge) badge.innerHTML = '<span class="badge badge--closed">기한 종료 · 수동 마감 전</span>';
      if (description) description.textContent = '접수 기한이 지나 신규 제출과 수정이 중지되었습니다. 마감일을 연장하거나 접수 마감을 선택해 주세요.';
    });
  };
  try { await refresh(); }
  catch (error) { if (root.isConnected) root.innerHTML = `<p class="notice notice--err" role="alert">페스타 관리 정보를 불러오지 못했습니다 — ${esc(error.message)}</p>`; }
}
