/** 관리자 — 대시보드, 프로젝트·강의자료·제출물·회원 관리. */
import {
  store, currentMode, setMode, votingOf, votingPhase,
  VOTE_PHASE_LABEL, VOTE_MAX_PER_MEMBER, VOTE_DEFAULT_PER_MEMBER,
} from '../store/index.js';
import { CONFIG, STORAGE_LABEL } from '../config.js';
import { currentUser, isAdmin, isSimulated } from '../auth.js';
import {
  esc, attr, $, fmtDate, fmtBytes, toLocalInput, fromLocalInput, csvCell,
  downloadBlob, isPastDue, debounce, firstUrl, normEmail, isEmail,
} from '../utils.js';
import {
  spinner, emptyState, toastOk, toastErr, confirmModal, FilePicker,
  fieldError, clearErrors, focusFirstError, busy, stat,
} from '../ui.js';
import { go } from '../router.js';
import { mergeSessions, computeStats, pct } from '../attendance.js';
import {
  isCamp, normTrack, TRACKS, TRACK_LABEL, TEAMS, teamLabel, normTeam,
  ROLE_LABEL, normRole, presentationOf, presentationPhase, PRESENT_PHASE_LABEL,
  isNominee, RUBRIC_TOTAL,
} from '../camp.js';

/* ---------------------------------------------------------- 대시보드 -- */

export async function adminView(mount) {
  const me = currentUser();

  mount.innerHTML = `
    <section class="section">
      <div class="wrap">
        <div class="page-head">
          <div>
            <h1 class="page-title">관리자 대시보드</h1>
            <p class="page-sub">${esc(me.name)} · ${esc(me.email)}</p>
          </div>
          <div class="row">
            <a class="btn btn--primary" href="#/admin/project/new">＋ 프로젝트 개설</a>
            <a class="btn btn--festa" href="#/admin/festa">페스타 접수·평가 관리</a>
            <a class="btn btn--outline" href="#/admin/attendance">수강 현황</a>
            <a class="btn btn--outline" href="#/admin/members">회원 관리</a>
          </div>
        </div>

        <div id="stats" class="stat-row" style="margin-bottom:var(--space-5)">${spinner()}</div>

        <div class="card" style="margin-bottom:var(--space-5)">
          <div class="page-head" style="margin-bottom:var(--space-3)">
            <h2 class="page-title" style="font-size:2rem">프로젝트</h2>
            <div class="row">
              <button class="btn btn--outline btn--sm" data-export-all>전체 백업 내려받기</button>
              <button class="btn btn--outline btn--sm" data-import>백업 복원</button>
            </div>
          </div>
          <div id="adminProjects">${spinner()}</div>
        </div>

        <div class="card" style="margin-bottom:var(--space-5)">
          <div class="page-head" style="margin-bottom:var(--space-3)">
            <h2 class="page-title" style="font-size:2rem">수강 현황</h2>
            <div class="row">
              <a class="btn btn--outline btn--sm" href="#/admin/attendance">대시보드</a>
              <a class="btn btn--quiet btn--sm" href="#/admin/attendance/sessions">회차별 기록</a>
            </div>
          </div>
          <div id="adminAttendance">${spinner()}</div>
        </div>

        <div class="card" style="margin-bottom:var(--space-5)">
          <div class="page-head" style="margin-bottom:var(--space-3)">
            <h2 class="page-title" style="font-size:2rem">회원</h2>
            <a class="btn btn--outline btn--sm" href="#/admin/members">회원 관리</a>
          </div>
          <div id="adminMembers">${spinner()}</div>
        </div>

        <div class="card" style="margin-bottom:var(--space-5)">
          <div class="page-head" style="margin-bottom:var(--space-3)">
            <h2 class="page-title" style="font-size:2rem">강의자료</h2>
            <div class="row">
              <a class="btn btn--primary btn--sm" href="#/admin/material/new">＋ 자료 등록</a>
              <a class="btn btn--quiet btn--sm" href="#/materials">다운로드 화면 보기</a>
            </div>
          </div>
          <div id="adminMaterials">${spinner()}</div>
        </div>

        <div class="card">
          <h2 class="page-title" style="font-size:2rem;margin-bottom:var(--space-3)">저장소</h2>
          <div id="storagePanel"></div>
        </div>
      </div>
    </section>`;

  renderStoragePanel(mount.querySelector('#storagePanel'));

  mount.querySelector('[data-export-all]').addEventListener('click', async () => {
    try {
      const dump = await store.exportAll();
      downloadBlob(new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' }),
        `assignment-hub-backup-${new Date().toISOString().slice(0, 10)}.json`);
      toastOk('백업 파일을 내려받았습니다. (첨부 원본은 포함되지 않습니다)');
    } catch (e) { toastErr(e.message); }
  });

  mount.querySelector('[data-import]').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'application/json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      const ok = await confirmModal({
        title: '백업을 복원할까요?',
        body: '같은 ID 의 항목은 덮어씁니다. 첨부 원본은 복원되지 않습니다.',
        confirmLabel: '복원', danger: true,
      });
      if (!ok) return;
      try {
        await store.importAll(JSON.parse(await file.text()));
        toastOk('복원되었습니다.');
        adminView(mount);
      } catch (e) { toastErr(`복원 실패 — ${e.message}`); }
    });
    input.click();
  });

  try {
    const [projects, submissions, materials, members, roster, attRecords] = await Promise.all([
      store.listProjects(), store.listSubmissions(), store.listMaterials(),
      store.auth.listMembers().catch(() => []),
      store.listStudents().catch(() => []),
      store.listAttendance().catch(() => []),
    ]);
    const openCount = projects.filter((p) => p.status === 'open' && !isPastDue(p.dueAt)).length;
    const fileCount = submissions.reduce((n, s) => n + (s.files || []).length, 0);
    const people = new Set(submissions.map((s) => s.author?.email)).size;
    // 실제로 이용중인 계정만 회원 수에 셉니다 (승인 대기·이용 정지 제외).
    const active = members.filter((m) => (m.status || 'active') === 'active');
    const pending = members.filter((m) => m.status === 'pending');
    const blocked = members.filter((m) => m.status === 'blocked');

    mount.querySelector('#stats').innerHTML = `
      ${stat(projects.length, '전체 프로젝트')}
      ${stat(openCount, '접수중')}
      ${stat(submissions.length, '총 제출물')}
      ${stat(people, '제출 인원')}
      ${stat(fileCount, '첨부 파일')}
      ${stat(materials.length, '강의자료')}
      ${stat(active.length, '회원')}`;

    const counts = new Map();
    submissions.forEach((s) => counts.set(s.projectId, (counts.get(s.projectId) || 0) + 1));

    const holder = mount.querySelector('#adminProjects');
    if (!projects.length) {
      holder.innerHTML = emptyState({
        title: '프로젝트가 없습니다',
        body: '첫 프로젝트를 개설해 제출을 받아보세요.',
        action: '<a class="btn btn--primary" href="#/admin/project/new">프로젝트 개설</a>',
      });
    } else {
      holder.innerHTML = `
        <div class="tablewrap">
          <table class="table">
            <thead><tr><th>제목</th><th>종류</th><th>상태</th><th>마감</th><th>제출</th>
                       <th>공개</th><th>투표 · 발표</th><th></th></tr></thead>
            <tbody>
              ${projects.map((p) => {
                const open = p.status === 'open' && !isPastDue(p.dueAt);
                return `
                <tr>
                  <td><a href="#/p/${attr(p.id)}">${esc(p.title)}</a></td>
                  <td>${isCamp(p)
                    ? `<a class="badge badge--gold" href="#/camp/${attr(p.id)}"
                          style="text-decoration:none">${esc(TRACK_LABEL.buildcamp)}</a>`
                    : '<span style="color:var(--text-black-mute)">일반</span>'}</td>
                  <td><span class="badge ${open ? 'badge--open' : 'badge--closed'}">${open ? '접수중' : '마감'}</span></td>
                  <td>${esc(fmtDate(p.dueAt, true))}</td>
                  <td class="num"><a href="#/admin/submissions/${attr(p.id)}">${counts.get(p.id) || 0}</a></td>
                  <td>${p.visibility === 'public' ? '공개' : '비공개'}</td>
                  <td>${[
                    votingOf(p)
                      ? `<a href="#/vote/${attr(p.id)}">${esc(VOTE_PHASE_LABEL[votingPhase(p)])}</a>`
                      : '',
                    presentationOf(p)
                      ? `<a href="#/admin/scores/${attr(p.id)}">발표 ${esc(PRESENT_PHASE_LABEL[presentationPhase(p)])}</a>`
                      : '',
                  ].filter(Boolean).join('<br>') || '—'}</td>
                  <td style="white-space:nowrap">
                    <a class="btn btn--outline btn--sm" href="#/admin/project/${attr(p.id)}">편집</a>
                    <a class="btn btn--quiet btn--sm" href="#/admin/submissions/${attr(p.id)}">제출물</a>
                    <a class="btn btn--quiet btn--sm" href="#/admin/roster/${attr(p.id)}">현황</a>
                    ${votingOf(p) ? `<a class="btn btn--quiet btn--sm" href="#/vote/${attr(p.id)}">투표</a>` : ''}
                    ${isCamp(p) ? `<a class="btn btn--quiet btn--sm" href="#/camp/${attr(p.id)}">조별</a>` : ''}
                    ${presentationOf(p) ? `<a class="btn btn--quiet btn--sm" href="#/admin/scores/${attr(p.id)}">발표 결과</a>` : ''}
                  </td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }

    const memberHolder = mount.querySelector('#adminMembers');
    const admins = active.filter((m) => m.role === 'admin');
    const linkWaiting = members.filter((m) => m.linkRequestedEmail);
    memberHolder.innerHTML = members.length
      ? `${pending.length ? `
         <div class="notice notice--warn" style="margin-bottom:var(--space-3)">
           <strong>가입 승인 대기 ${esc(pending.length)}명</strong> —
           ${esc(pending.map((m) => [m.name, m.institution].filter(Boolean).join('(') + (m.name && m.institution ? ')' : '') || m.email).slice(0, 3).join(', '))}${pending.length > 3 ? ' 외' : ''}.
           <a href="#/admin/members">회원 관리</a>에서 승인하거나 거절하세요.
         </div>` : ''}
         ${linkWaiting.length ? `
         <div class="notice notice--info" style="margin-bottom:var(--space-3)">
           <strong>기존 계정 연계 요청 ${esc(linkWaiting.length)}건</strong> —
           ${esc(linkWaiting.map((m) => `${m.name || m.email} ← ${m.linkRequestedEmail}`).slice(0, 3).join(', '))}${linkWaiting.length > 3 ? ' 외' : ''}.
           <a href="#/admin/members">회원 관리</a>에서 확인 후 승인하세요.
         </div>` : ''}
         <div class="kv">
           <div class="kv__row"><div class="kv__k">이용중</div><div class="kv__v">${active.length}명</div></div>
           <div class="kv__row"><div class="kv__k">승인 대기</div><div class="kv__v">${pending.length}명${
             pending.length ? ' — <a href="#/admin/members">회원 관리</a>에서 승인할 수 있습니다' : ''}</div></div>
           <div class="kv__row"><div class="kv__k">계정 연계 요청</div><div class="kv__v">${linkWaiting.length}건${
             linkWaiting.length ? ' — <a href="#/admin/members">회원 관리</a>에서 승인할 수 있습니다' : ''}</div></div>
           <div class="kv__row"><div class="kv__k">이용 정지</div><div class="kv__v">${blocked.length}명${
             blocked.length ? ' — <a href="#/admin/members">회원 관리</a> 맨 아래에서 삭제할 수 있습니다' : ''}</div></div>
           <div class="kv__row"><div class="kv__k">관리자</div><div class="kv__v">${
             admins.map((m) => esc(m.name || m.email)).join(', ') || '—'}</div></div>
           <div class="kv__row"><div class="kv__k">최근 가입</div><div class="kv__v">${
             esc(fmtDate([...active].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0]?.createdAt))
           }</div></div>
         </div>`
      : emptyState({ title: '아직 회원이 없습니다', body: '교육생 이메일을 사전 등록하거나 Google 로그인 요청을 승인하세요.' });

    const attHolder = mount.querySelector('#adminAttendance');
    const attSessions = mergeSessions(attRecords);
    const attStats = computeStats(roster, attSessions);
    attHolder.innerHTML = roster.length
      ? `<div class="kv">
           <div class="kv__row"><div class="kv__k">전체 수강생</div><div class="kv__v">${attStats.total}명</div></div>
           <div class="kv__row"><div class="kv__k">기록된 회차</div><div class="kv__v">${
  attStats.recordedCount}/${attSessions.length}회차</div></div>
           <div class="kv__row"><div class="kv__k">평균 출석·제출</div><div class="kv__v">출석 ${
  pct(attStats.avgAtt)} · 제출 ${pct(attStats.avgSub)}</div></div>
           <div class="kv__row"><div class="kv__k">주의 학생</div><div class="kv__v">${
  attStats.atRisk.length ? `${attStats.atRisk.length}명 — <a href="#/admin/attendance">대시보드</a>에서 확인` : '없음'}</div></div>
         </div>`
      : emptyState({
        title: '수강생 명단이 없습니다',
        body: '전체 명단을 한 번 올려두면 회차별 출석·과제 제출을 관리할 수 있습니다.',
        action: '<a class="btn btn--primary" href="#/admin/attendance/roster">전체 명단 올리기</a>',
      });

    const mHolder = mount.querySelector('#adminMaterials');
    if (!materials.length) {
      mHolder.innerHTML = emptyState({
        title: '등록된 강의자료가 없습니다',
        body: 'PDF 등 수업 자료를 올리면 수강생이 내려받을 수 있습니다.',
        action: '<a class="btn btn--primary" href="#/admin/material/new">자료 등록</a>',
      });
    } else {
      mHolder.innerHTML = `
        <div class="tablewrap">
          <table class="table">
            <thead><tr><th>제목</th><th>회차</th><th>파일</th><th>용량</th><th>등록일</th><th></th></tr></thead>
            <tbody>
              ${materials.map((m) => {
                const bytes = (m.files || []).reduce((n, f) => n + (f.size || 0), 0);
                return `
                <tr>
                  <td>${esc(m.title)}</td>
                  <td>${esc(m.session || '—')}</td>
                  <td class="num">${(m.files || []).length}</td>
                  <td class="num">${esc(bytes ? fmtBytes(bytes) : '—')}</td>
                  <td>${esc(fmtDate(m.createdAt))}</td>
                  <td style="white-space:nowrap">
                    <a class="btn btn--outline btn--sm" href="#/admin/material/${attr(m.id)}">편집</a>
                  </td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>`;
    }
  } catch (e) {
    mount.querySelector('#adminProjects').innerHTML =
      `<div class="notice notice--err">불러오지 못했습니다 — ${esc(e.message)}</div>`;
  }
}

/* --------------------------------------------------- 강의자료 등록/편집 -- */

export async function materialFormView(mount, { id }) {
  const isNew = !id || id === 'new';
  const m = isNew ? null : await store.getMaterial(id);
  if (!isNew && !m) { toastErr('강의자료를 찾을 수 없습니다.'); go('/admin'); return; }

  const removedFiles = [];

  mount.innerHTML = `
    <section class="section">
      <div class="wrap wrap--narrow">
        <p class="crumb">
          <a href="#/admin">관리자</a><span>/</span>
          <a href="#/materials">강의자료</a><span>/</span>${isNew ? '등록' : '편집'}
        </p>
        <h1 class="page-title" style="margin-bottom:var(--space-4)">
          ${isNew ? '강의자료 등록' : '강의자료 편집'}
        </h1>

        <form class="card" id="matForm" novalidate>
          <label class="field">
            <span class="field__label">제목<span class="field__req">*</span></span>
            <input class="input" name="title" maxlength="120"
                   placeholder="예) 1강 · AI 리더십 개론" value="${attr(m?.title || '')}" />
          </label>

          <label class="field">
            <span class="field__label">회차 / 분류</span>
            <input class="input" name="session" maxlength="60"
                   placeholder="예) 1주차" value="${attr(m?.session || '')}" />
            <span class="field__hint">목록에서 제목 옆에 표시됩니다. 비워도 됩니다.</span>
          </label>

          <label class="field">
            <span class="field__label">설명</span>
            <textarea class="textarea" name="description" maxlength="2000"
              placeholder="자료 내용이나 참고 사항을 적어주세요.&#10;주소(https://…)를 적으면 목록에서 새 창으로 열리는 바로가기가 생깁니다.">${esc(m?.description || '')}</textarea>
            <span class="field__hint">
              <code>https://</code> 로 시작하는 주소를 적으면 자동으로 링크가 됩니다.
            </span>
          </label>

          <div class="field">
            <span class="field__label">파일</span>
            <div id="matPicker"></div>
            <span class="field__hint">
              설명에 주소를 넣었다면 파일은 없어도 됩니다. (둘 중 하나는 있어야 저장됩니다)
            </span>
          </div>

          <div class="row row--between" style="margin-top:var(--space-4)">
            ${isNew ? '<a class="btn btn--quiet" href="#/admin">← 취소</a>'
              : '<button type="button" class="btn btn--danger" data-delete>자료 삭제</button>'}
            <button class="btn btn--primary btn--lg" type="submit">
              ${isNew ? '등록하기' : '변경사항 저장'}
            </button>
          </div>
        </form>
      </div>
    </section>`;

  const form = mount.querySelector('#matForm');
  const picker = new FilePicker(mount.querySelector('#matPicker'), {
    existing: [...(m?.files || [])],
    onRemoveExisting: (f) => removedFiles.push(f),
    policy: CONFIG.materials,
    hint: '강의자료 (PDF 권장)',
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    let ok = true;
    if (!form.title.value.trim()) { fieldError(form.title, '제목을 입력하세요.'); ok = false; }
    // 파일이든 링크든, 수강생이 실제로 열 수 있는 것이 하나는 있어야 합니다.
    if (!picker.total && !firstUrl(form.description.value)) {
      fieldError(mount.querySelector('#matPicker'),
        '파일을 첨부하거나, 설명에 https:// 로 시작하는 주소를 넣어주세요.');
      ok = false;
    }
    if (!ok) { focusFirstError(form); return; }

    const btn = form.querySelector('button[type="submit"]');
    busy(btn, true, '저장 중…');
    try {
      await store.saveMaterial({
        ...(m || {}),
        title: form.title.value.trim(),
        session: form.session.value.trim(),
        description: form.description.value.trim(),
        files: picker.existing,
      }, picker.files);
      for (const f of removedFiles) await store.deleteFile(f);
      toastOk(isNew ? '강의자료가 등록되었습니다.' : '저장되었습니다.');
      go('/materials');
    } catch (err) {
      busy(btn, false);
      toastErr(`저장에 실패했습니다 — ${err.message}`);
    }
  });

  const del = mount.querySelector('[data-delete]');
  if (del) {
    del.addEventListener('click', async () => {
      const okConfirm = await confirmModal({
        title: '강의자료를 삭제할까요?',
        body: `"${m.title}" 과 파일 ${(m.files || []).length}건이 영구 삭제됩니다.`,
        confirmLabel: '영구 삭제', danger: true,
      });
      if (!okConfirm) return;
      busy(del, true, '삭제 중…');
      try {
        await store.deleteMaterial(m.id);
        toastOk('삭제되었습니다.');
        go('/materials');
      } catch (e) {
        busy(del, false);
        toastErr(`삭제에 실패했습니다 — ${e.message}`);
      }
    });
  }
}

/* ------------------------------------------------------- 저장소 패널 -- */

function renderStoragePanel(mount) {
  const mode = currentMode();
  const caps = store.capabilities();

  mount.innerHTML = `
    <div class="kv" style="margin-bottom:var(--space-4)">
      <div class="kv__row"><div class="kv__k">현재 모드</div>
        <div class="kv__v"><strong>${esc(STORAGE_LABEL[mode])}</strong></div></div>
      <div class="kv__row"><div class="kv__k">쓰기 가능</div>
        <div class="kv__v">${caps.canWrite ? '예' : '아니오 — 토큰 또는 프록시 필요'}</div></div>
      <div class="kv__row"><div class="kv__k">교육생 제출</div>
        <div class="kv__v">${caps.canPublicWrite ? '토큰 없이 가능' : '토큰 보유자만 가능'}</div></div>

      ${mode === 'r2' ? `
      <div class="kv__row"><div class="kv__k">API</div>
        <div class="kv__v"><code>${esc(store.base)}</code></div></div>
      <div class="kv__row"><div class="kv__k">업로드 한도</div>
        <div class="kv__v">${store.maxUploadMB ? `${esc(store.maxUploadMB)}MB / 파일` : '—'}</div></div>
      <div class="kv__row"><div class="kv__k">회원 인증</div>
        <div class="kv__v">서버에서 확인 — 로그인한 회원만 파일을 받을 수 있습니다</div></div>
      ${store.crossSite ? `
      <div class="kv__row"><div class="kv__k">주의</div>
        <div class="kv__v" style="color:var(--red)">
          API 가 다른 사이트에 있습니다. 세션 쿠키가 전달되지 않아 로그인이 유지되지 않습니다 —
          <code>config.js</code> 의 <code>r2.apiBase</code> 를 같은 도메인으로 두세요.
        </div></div>` : ''}` : ''}

      ${mode === 'github' ? `
      <div class="kv__row"><div class="kv__k">레포</div>
        <div class="kv__v"><code>${esc(CONFIG.github.owner)}/${esc(CONFIG.github.repo)}@${esc(CONFIG.github.branch)}</code></div></div>
      <div class="kv__row"><div class="kv__k">프록시</div>
        <div class="kv__v">${CONFIG.github.proxyUrl ? `<code>${esc(CONFIG.github.proxyUrl)}</code>` : '설정 안 됨'}</div></div>` : ''}
    </div>

    <div class="row" style="margin-bottom:var(--space-3);align-items:flex-end">
      <label class="field" style="margin:0;flex:1 1 220px">
        <span class="field__label">저장소 모드 전환</span>
        <select class="select" id="modeSelect">
          ${['r2', 'github', 'local'].map((m) => `
            <option value="${attr(m)}" ${m === mode ? 'selected' : ''}>${esc(STORAGE_LABEL[m])}</option>
          `).join('')}
        </select>
      </label>
      <button class="btn btn--outline" data-switch>전환</button>
    </div>

    ${mode === 'github' && !CONFIG.github.proxyUrl ? `
    <form id="tokenForm" class="card card--flat">
      <label class="field" style="margin-bottom:var(--space-2)">
        <span class="field__label">GitHub 개인 토큰 (이 브라우저에만 저장)</span>
        <input class="input" name="token" type="password" autocomplete="off"
               placeholder="${store.token ? '등록됨 — 새 토큰으로 교체하려면 입력' : 'github_pat_...'}" />
        <span class="field__hint">
          Fine-grained token · 이 레포에 <code>Contents: Read and write</code> 권한만 부여하세요.
        </span>
      </label>
      <div class="row">
        <button class="btn btn--primary btn--sm" type="submit">토큰 저장</button>
        ${store.token ? '<button class="btn btn--danger btn--sm" type="button" data-cleartoken>토큰 삭제</button>' : ''}
      </div>
    </form>` : ''}

    <div class="notice notice--info" style="margin-top:var(--space-3)">
      ${mode === 'r2'
        ? '파일과 색인이 모두 <strong>Cloudflare R2</strong> 에 저장됩니다. 브라우저는 같은 도메인의 <code>/api</code> 만 호출하고, 버킷 권한은 서버 바인딩으로만 존재합니다.'
        : '<strong>브라우저 저장</strong>은 이 기기에만 데이터가 남습니다. 여러 사람에게 제출을 받으려면 <strong>Cloudflare R2</strong> 모드를 쓰세요.'}
      자세한 설정은 <a href="#/guide#storage">이용안내 → 저장소</a>를 참고하세요.
    </div>`;

  mount.querySelector('[data-switch]').addEventListener('click', async () => {
    const next = mount.querySelector('#modeSelect').value;
    if (next === mode) { toastOk('이미 그 모드입니다.'); return; }
    const ok = await confirmModal({
      title: `${STORAGE_LABEL[next]} 로 전환할까요?`,
      body: '데이터는 자동으로 옮겨지지 않습니다. 필요하면 먼저 백업을 내려받으세요. 페이지가 새로고침됩니다.',
      confirmLabel: '전환',
    });
    if (!ok) return;
    setMode(next);
    location.reload();
  });

  const tokenForm = mount.querySelector('#tokenForm');
  if (tokenForm) {
    tokenForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = tokenForm.token.value.trim();
      if (!v) { toastErr('토큰을 입력하세요.'); return; }
      store.setToken(v);
      toastOk('토큰이 저장되었습니다.');
      renderStoragePanel(mount);
    });
    const clear = mount.querySelector('[data-cleartoken]');
    if (clear) clear.addEventListener('click', () => {
      store.setToken('');
      toastOk('토큰을 삭제했습니다.');
      renderStoragePanel(mount);
    });
  }
}

/* --------------------------------------------------- 프로젝트 개설/편집 -- */

/** 1인당 표 수 입력값을 규칙 안으로 다듬습니다 — 비어 있거나 이상하면 기본값. */
function perMember(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return VOTE_DEFAULT_PER_MEMBER;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return VOTE_DEFAULT_PER_MEMBER;
  return Math.min(Math.max(n, 1), VOTE_MAX_PER_MEMBER);
}

export async function projectFormView(mount, { id }) {
  const isNew = !id || id === 'new';
  const p = isNew ? null : await store.getProject(id);
  if (!isNew && !p) { toastErr('프로젝트를 찾을 수 없습니다.'); go('/admin'); return; }
  const vote = votingOf(p);
  const present = p?.presentation || null;

  mount.innerHTML = `
    <section class="section">
      <div class="wrap wrap--narrow">
        <p class="crumb"><a href="#/admin">관리자</a><span>/</span>${isNew ? '프로젝트 개설' : '프로젝트 편집'}</p>
        <h1 class="page-title" style="margin-bottom:var(--space-4)">
          ${isNew ? '프로젝트 개설' : '프로젝트 편집'}
        </h1>

        <form class="card" id="projForm" novalidate>
          <label class="field">
            <span class="field__label">제목<span class="field__req">*</span></span>
            <input class="input" name="title" maxlength="120"
                   placeholder="예) 1주차 · 브랜드 디자인 시스템 분석" value="${attr(p?.title || '')}" />
          </label>

          <label class="field">
            <span class="field__label">과제 안내<span class="field__req">*</span></span>
            <textarea class="textarea" name="description" maxlength="4000"
              placeholder="제출 범위, 분량, 평가 기준 등을 적어주세요.">${esc(p?.description || '')}</textarea>
          </label>

          <div class="field-row field-row--2">
            <label class="field">
              <span class="field__label">마감일시</span>
              <input class="input" name="dueAt" type="datetime-local" value="${attr(toLocalInput(p?.dueAt))}" />
              <span class="field__hint">비워두면 상시 접수입니다.</span>
            </label>
            <label class="field">
              <span class="field__label">접수 상태</span>
              <select class="select" name="status">
                <option value="open"   ${p?.status !== 'closed' ? 'selected' : ''}>접수중</option>
                <option value="closed" ${p?.status === 'closed' ? 'selected' : ''}>마감</option>
              </select>
            </label>
          </div>

          <label class="field">
            <span class="field__label">과제 종류</span>
            <select class="select" name="track">
              ${TRACKS.map((t) => `<option value="${attr(t)}"
                ${normTrack(p?.track) === t ? 'selected' : ''}>${esc(TRACK_LABEL[t])}</option>`).join('')}
            </select>
            <span class="field__hint">
              <strong>${esc(TRACK_LABEL.buildcamp)}</strong>로 고르면 교육생이 제출할 때
              <strong>조(1조~8조)</strong>를 함께 고릅니다. 그룹장은 자기 조가 낸 과제를
              모아 보고 그 중에서 발표 과제를 하나 뽑습니다
              (그룹장 지정은 <a href="#/admin/members">회원 관리</a>).
            </span>
          </label>

          <label class="field">
            <span class="field__label">제출물 공개 범위</span>
            <select class="select" name="visibility">
              <option value="private" ${p?.visibility !== 'public' ? 'selected' : ''}>비공개 — 관리자와 본인만</option>
              <option value="public"  ${p?.visibility === 'public' ? 'selected' : ''}>공개 — 누구나 목록 열람</option>
            </select>
            <span class="field__hint">공개해도 이메일 주소는 본인·관리자에게만 보입니다.</span>
          </label>

          <label class="check">
            <input type="checkbox" name="requireInstitution" ${p?.requireInstitution !== false ? 'checked' : ''} />
            <span>기관명을 필수 입력으로 받습니다</span>
          </label>
          <label class="check">
            <input type="checkbox" name="allowFiles" ${p?.allowFiles !== false ? 'checked' : ''} />
            <span>파일 첨부를 허용합니다 (이미지·동영상·문서)</span>
          </label>

          <fieldset style="border:0;padding:0;margin-top:var(--space-4)">
            <legend class="field__label" style="margin-bottom:var(--space-2)">회원 상호 투표</legend>

            <label class="check">
              <input type="checkbox" name="voteEnabled" ${vote ? 'checked' : ''} />
              <span>제출된 과제를 회원끼리 투표하게 합니다</span>
            </label>
            <p class="field__hint" style="margin-bottom:var(--space-3)">
              켜면 상단 메뉴 <strong>과제 투표</strong> 에 이 프로젝트가 올라오고,
              <strong>회원이 서로의 제출물을 볼 수 있게 됩니다</strong>
              (공개 범위를 비공개로 두어도 마찬가지입니다. 이메일은 계속 가려집니다).
            </p>

            <div class="field-row field-row--2">
              <label class="field">
                <span class="field__label">투표 시작</span>
                <input class="input" name="voteStartAt" type="datetime-local"
                       value="${attr(toLocalInput(vote?.startAt))}" />
                <span class="field__hint">비워두면 켜는 즉시 시작합니다.</span>
              </label>
              <label class="field">
                <span class="field__label">투표 마감</span>
                <input class="input" name="voteEndAt" type="datetime-local"
                       value="${attr(toLocalInput(vote?.endAt))}" />
                <span class="field__hint">비워두면 마감 없이 계속 받습니다.</span>
              </label>
            </div>

            <label class="field">
              <span class="field__label">1인당 표 수</span>
              <input class="input" name="votePerMember" type="number" min="1"
                     max="${attr(VOTE_MAX_PER_MEMBER)}"
                     value="${attr(vote?.perMember ?? VOTE_DEFAULT_PER_MEMBER)}" />
              <span class="field__hint">한 사람이 서로 다른 제출물에 줄 수 있는 표의 개수입니다.</span>
            </label>

            <label class="check">
              <input type="checkbox" name="voteAllowSelf" ${vote?.allowSelf ? 'checked' : ''} />
              <span>본인 제출물에도 투표할 수 있게 합니다</span>
            </label>
            <label class="check">
              <input type="checkbox" name="voteShowCounts" ${vote?.showCounts !== false ? 'checked' : ''} />
              <span>투표 중에도 득표수를 공개합니다 (끄면 마감 뒤에 공개)</span>
            </label>
          </fieldset>

          <fieldset style="border:0;padding:0;margin-top:var(--space-4)" id="presentBox">
            <legend class="field__label" style="margin-bottom:var(--space-2)">
              발표 평가 (AI Build Camp)
            </legend>

            <label class="check">
              <input type="checkbox" name="presentEnabled" ${present?.enabled ? 'checked' : ''} />
              <span>선정된 발표 과제를 세 문항(${esc(RUBRIC_TOTAL)}점)으로 평가하게 합니다</span>
            </label>
            <p class="field__hint" style="margin-bottom:var(--space-3)">
              조마다 <strong>그룹장이 발표 과제를 하나</strong> 뽑고, 참여자가
              <strong>목표 타당성 20점 · 창의성 10점 · 완성도 10점</strong>으로 채점합니다.
              결과는 <strong>관리자</strong>가 언제든 보고, 평가 결과 화면에서 엑셀로 내려받습니다.
              이 설정은 과제 종류가 <strong>${esc(TRACK_LABEL.buildcamp)}</strong> 일 때만 켜집니다.
            </p>

            <div class="field-row field-row--2">
              <label class="field">
                <span class="field__label">평가 시작</span>
                <input class="input" name="presentStartAt" type="datetime-local"
                       value="${attr(toLocalInput(present?.startAt))}" />
                <span class="field__hint">비워두면 켜는 즉시 시작합니다.</span>
              </label>
              <label class="field">
                <span class="field__label">평가 마감</span>
                <input class="input" name="presentEndAt" type="datetime-local"
                       value="${attr(toLocalInput(present?.endAt))}" />
                <span class="field__hint">비워두면 마감 없이 계속 받습니다.</span>
              </label>
            </div>

            <label class="check">
              <input type="checkbox" name="presentShowScores" ${present?.showScores ? 'checked' : ''} />
              <span>평가 중에도 점수를 공개합니다 (끄면 마감 뒤에 공개 — 관리자는 언제나 봅니다)</span>
            </label>
            <label class="check">
              <input type="checkbox" name="presentAllowOwnTeam" ${present?.allowOwnTeam ? 'checked' : ''} />
              <span>자기 조의 발표에도 점수를 줄 수 있게 합니다 (끄면 다른 조만 채점)</span>
            </label>
          </fieldset>

          <div class="row row--between" style="margin-top:var(--space-4)">
            ${isNew ? '<a class="btn btn--quiet" href="#/admin">← 취소</a>'
              : '<button type="button" class="btn btn--danger" data-delete>프로젝트 삭제</button>'}
            <button class="btn btn--primary btn--lg" type="submit">
              ${isNew ? '개설하기' : '변경사항 저장'}
            </button>
          </div>
        </form>
      </div>
    </section>`;

  const form = mount.querySelector('#projForm');

  // 발표 평가는 Build Camp 과제에서만 쓰므로, 일반 과제에서는 상자를 흐리게 둡니다.
  const presentBox = mount.querySelector('#presentBox');
  const syncTrack = () => {
    const camp = form.track.value === 'buildcamp';
    presentBox.hidden = !camp;
  };
  form.track.addEventListener('change', syncTrack);
  syncTrack();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(form);
    let ok = true;
    if (!form.title.value.trim()) { fieldError(form.title, '제목을 입력하세요.'); ok = false; }
    if (!form.description.value.trim()) { fieldError(form.description, '과제 안내를 입력하세요.'); ok = false; }

    const voteStart = fromLocalInput(form.voteStartAt.value);
    const voteEnd = fromLocalInput(form.voteEndAt.value);
    if (form.voteEnabled.checked && voteStart && voteEnd && voteEnd <= voteStart) {
      fieldError(form.voteEndAt, '투표 마감은 시작보다 뒤여야 합니다.');
      ok = false;
    }
    const pStart = fromLocalInput(form.presentStartAt.value);
    const pEnd = fromLocalInput(form.presentEndAt.value);
    if (form.presentEnabled.checked && pStart && pEnd && pEnd <= pStart) {
      fieldError(form.presentEndAt, '평가 마감은 시작보다 뒤여야 합니다.');
      ok = false;
    }
    if (!ok) { focusFirstError(form); return; }

    const btn = form.querySelector('button[type="submit"]');
    busy(btn, true, '저장 중…');
    try {
      const saved = await store.saveProject({
        ...(p || {}),
        title: form.title.value.trim(),
        description: form.description.value.trim(),
        dueAt: fromLocalInput(form.dueAt.value),
        status: form.status.value,
        visibility: form.visibility.value,
        requireInstitution: form.requireInstitution.checked,
        allowFiles: form.allowFiles.checked,
        track: normTrack(form.track.value),
        presentation: {
          // 발표 평가는 조가 있어야 성립하므로 Build Camp 과제에서만 켭니다.
          enabled: form.track.value === 'buildcamp' && form.presentEnabled.checked,
          startAt: fromLocalInput(form.presentStartAt.value),
          endAt: fromLocalInput(form.presentEndAt.value),
          showScores: form.presentShowScores.checked,
          allowOwnTeam: form.presentAllowOwnTeam.checked,
        },
        voting: {
          enabled: form.voteEnabled.checked,
          startAt: fromLocalInput(form.voteStartAt.value),
          endAt: fromLocalInput(form.voteEndAt.value),
          perMember: perMember(form.votePerMember.value),
          allowSelf: form.voteAllowSelf.checked,
          showCounts: form.voteShowCounts.checked,
        },
      });
      toastOk(isNew ? '프로젝트가 개설되었습니다.' : '저장되었습니다.');
      go(`/p/${saved.id}`);
    } catch (err) {
      busy(btn, false);
      toastErr(`저장에 실패했습니다 — ${err.message}`);
    }
  });

  const del = mount.querySelector('[data-delete]');
  if (del) {
    del.addEventListener('click', async () => {
      const subs = await store.listSubmissions({ projectId: p.id });
      const okConfirm = await confirmModal({
        title: '프로젝트를 삭제할까요?',
        body: `제출물 ${subs.length}건과 첨부파일이 함께 영구 삭제됩니다. 되돌릴 수 없습니다.`,
        confirmLabel: '영구 삭제', danger: true, requireText: p.title.slice(0, 20),
      });
      if (!okConfirm) return;
      busy(del, true, '삭제 중…');
      try {
        await store.deleteProject(p.id);
        toastOk('프로젝트가 삭제되었습니다.');
        go('/admin');
      } catch (e) {
        busy(del, false);
        toastErr(`삭제에 실패했습니다 — ${e.message}`);
      }
    });
  }
}

/* ------------------------------------------------------- 제출물 관리 -- */

export async function adminSubmissionsView(mount, { projectId }) {

  mount.innerHTML = `<section class="section"><div class="wrap">${spinner()}</div></section>`;
  const project = await store.getProject(projectId);
  if (!project) { toastErr('프로젝트를 찾을 수 없습니다.'); go('/admin'); return; }

  const all = await store.listSubmissions({ projectId });
  const camp = isCamp(project);
  // 투표를 받는 프로젝트라면 득표수를 함께 보여줍니다 (관리자는 언제나 볼 수 있습니다).
  const voteCfg = votingOf(project);
  const summary = voteCfg
    ? await store.voteSummary(project.id).catch(() => null)
    : null;
  const counts = summary?.counts || null;
  const votesOf = (s) => (counts ? counts[s.id] || 0 : 0);

  mount.innerHTML = `
    <section class="section">
      <div class="wrap">
        <p class="crumb">
          <a href="#/admin">관리자</a><span>/</span>
          <a href="#/p/${attr(project.id)}">${esc(project.title)}</a><span>/</span>제출물
        </p>
        <div class="page-head">
          <div>
            <h1 class="page-title">제출물 관리</h1>
            <p class="page-sub">${esc(project.title)} · 총 ${all.length}건${
              voteCfg ? ` · 투표 ${esc(VOTE_PHASE_LABEL[votingPhase(project)])}` : ''}</p>
          </div>
          <div class="row">
            ${voteCfg ? `<a class="btn btn--primary" href="#/vote/${attr(project.id)}">투표 화면</a>` : ''}
            ${camp ? `<a class="btn btn--primary" href="#/camp/${attr(project.id)}">조별 제출물</a>` : ''}
            ${presentationOf(project) ? `<a class="btn btn--outline" href="#/admin/scores/${attr(project.id)}">발표 평가 결과</a>` : ''}
            <a class="btn btn--outline" href="#/admin/roster/${attr(project.id)}">제출 현황</a>
            <button class="btn btn--outline" data-csv>CSV 내려받기</button>
            <a class="btn btn--quiet" href="#/admin/project/${attr(project.id)}">프로젝트 편집</a>
          </div>
        </div>

        <div class="toolbar">
          <input class="input" id="q" type="search" placeholder="기관 · 성명 · 이메일 · 제목 검색" />
          <select class="select" id="sort">
            <option value="new">최신순</option>
            <option value="old">오래된순</option>
            <option value="name">성명순</option>
            <option value="inst">기관순</option>
            ${counts ? '<option value="votes">득표순</option>' : ''}
            ${camp ? '<option value="team">조순</option>' : ''}
          </select>
        </div>

        <div id="rows"></div>
      </div>
    </section>`;

  const rowsEl = mount.querySelector('#rows');
  const qEl = mount.querySelector('#q');
  const sortEl = mount.querySelector('#sort');

  const draw = () => {
    const q = qEl.value.trim().toLowerCase();
    let rows = all.filter((s) => {
      if (!q) return true;
      return [s.author?.institution, s.author?.name, s.author?.email, s.title]
        .some((v) => String(v || '').toLowerCase().includes(q));
    });

    const sorters = {
      new:  (a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''),
      old:  (a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''),
      name: (a, b) => (a.author?.name || '').localeCompare(b.author?.name || '', 'ko'),
      inst: (a, b) => (a.author?.institution || '').localeCompare(b.author?.institution || '', 'ko'),
      votes: (a, b) => votesOf(b) - votesOf(a)
        || (a.createdAt || '').localeCompare(b.createdAt || ''),
      team: (a, b) => normTeam(a.team) - normTeam(b.team)
        || (a.author?.name || '').localeCompare(b.author?.name || '', 'ko'),
    };
    rows = rows.sort(sorters[sortEl.value]);

    if (!rows.length) {
      rowsEl.innerHTML = emptyState({
        title: all.length ? '검색 결과가 없습니다' : '아직 제출물이 없습니다',
        body: all.length ? '다른 검색어로 시도해 보세요.' : '교육생이 제출하면 이곳에 표시됩니다.',
      });
      return;
    }

    rowsEl.innerHTML = `
      <div class="tablewrap">
        <table class="table">
          <thead>
            <tr><th>#</th>${camp ? '<th>조</th>' : ''}
                <th>기관명</th><th>성명</th><th>이메일</th><th>제목</th>
                ${counts ? '<th>득표</th>' : ''}
                <th>첨부</th><th>용량</th><th>제출일</th><th></th></tr>
          </thead>
          <tbody>
            ${rows.map((s, i) => {
              const bytes = (s.files || []).reduce((n, f) => n + (f.size || 0), 0);
              return `
              <tr${isNominee(s) ? ' style="background:var(--green-light)"' : ''}>
                <td class="num">${i + 1}</td>
                ${camp ? `<td>${normTeam(s.team)
                  ? esc(teamLabel(s.team))
                  : '<span class="badge badge--due">미지정</span>'}</td>` : ''}
                <td>${esc(s.author?.institution || '—')}</td>
                <td>${esc(s.author?.name || '—')}</td>
                <td><a href="mailto:${attr(s.author?.email || '')}">${esc(s.author?.email || '—')}</a></td>
                <td>
                  <a href="#/s/${attr(s.id)}">${esc(s.title)}</a>
                  ${s.late ? ' <span class="badge badge--due">마감 후 등록</span>' : ''}
                  ${s.registeredBy ? ' <span class="badge badge--gold">대신 등록</span>' : ''}
                  ${isNominee(s) ? ' <span class="badge badge--gold">발표 과제</span>' : ''}
                </td>
                ${counts ? `<td class="num">${s.late ? '—' : esc(votesOf(s))}</td>` : ''}
                <td class="num">${(s.files || []).length}</td>
                <td class="num">${esc(bytes ? fmtBytes(bytes) : '—')}</td>
                <td>${esc(fmtDate(s.createdAt, true))}</td>
                <td style="white-space:nowrap">
                  <a class="btn btn--quiet btn--sm" href="#/s/${attr(s.id)}">보기</a>
                  <button class="btn btn--quiet btn--sm" data-del="${attr(s.id)}"
                          style="color:var(--red)">삭제</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;

    rowsEl.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.del;
        const sub = all.find((x) => x.id === sid);
        const ok = await confirmModal({
          title: '제출물을 삭제할까요?',
          body: `"${sub?.title}" 과 첨부파일이 영구 삭제됩니다.`,
          confirmLabel: '영구 삭제', danger: true,
        });
        if (!ok) return;
        try {
          await store.deleteSubmission(sid);
          toastOk('삭제되었습니다.');
          adminSubmissionsView(mount, { projectId });
        } catch (e) { toastErr(`삭제 실패 — ${e.message}`); }
      });
    });
  };

  qEl.addEventListener('input', debounce(draw, 200));
  sortEl.addEventListener('change', draw);
  draw();

  mount.querySelector('[data-csv]').addEventListener('click', () => {
    const header = ['번호', ...(camp ? ['조', '발표과제'] : []),
      '기관명', '성명', '이메일', '제목', '설명',
      ...(counts ? ['득표'] : []), '등록', '대신등록한관리자',
      '첨부수', '첨부목록', '제출일시', '수정일시', '제출ID'];
    const lines = [header.map(csvCell).join(',')];
    all.forEach((s, i) => {
      lines.push([
        i + 1,
        ...(camp ? [normTeam(s.team) ? teamLabel(s.team) : '', isNominee(s) ? '발표 과제' : ''] : []),
        s.author?.institution || '',
        s.author?.name || '',
        s.author?.email || '',
        s.title || '',
        s.body || '',
        ...(counts ? [s.late ? '' : votesOf(s)] : []),
        s.late ? '마감 후 등록' : '기한 내',
        s.registeredBy || '',
        (s.files || []).length,
        (s.files || []).map((f) => f.name).join(' | '),
        fmtDate(s.createdAt, true),
        fmtDate(s.updatedAt, true),
        s.id,
      ].map(csvCell).join(','));
    });
    // Excel 이 UTF-8 로 열도록 BOM 을 붙입니다.
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, `제출물_${project.title.slice(0, 20)}_${new Date().toISOString().slice(0, 10)}.csv`);
    toastOk('CSV 를 내려받았습니다.');
  });
}


/* --------------------------------------------------------- 제출 현황 -- */

/**
 * 누가 냈고 누가 안 냈는지.
 *
 * 회원 명부와 제출물을 이메일로 맞춰 봅니다. 관리자와 정지된 계정은 보통
 * 제출 대상이 아니라 기본으로 빼 두되, 체크를 풀면 다시 셈에 넣습니다.
 * 미제출자 이메일은 한 번에 복사할 수 있습니다 — 독촉 안내를 보내려면
 * 결국 그 목록이 필요하기 때문입니다.
 */
export async function rosterView(mount, { projectId }) {
  mount.innerHTML = `<section class="section"><div class="wrap">${spinner()}</div></section>`;

  const project = await store.getProject(projectId);
  if (!project) { toastErr('프로젝트를 찾을 수 없습니다.'); go('/admin'); return; }

  const [subs, members] = await Promise.all([
    store.listSubmissions({ projectId }),
    store.auth.listMembers().catch(() => []),
  ]);

  /** 이메일 → 이 프로젝트에 낸 제출물 요약. */
  const done = new Map();
  for (const s of subs) {
    const key = normEmail(s.author?.email);
    if (!key) continue;
    const cur = done.get(key) || { count: 0, last: '', first: null };
    cur.count += 1;
    if (String(s.createdAt || '') > cur.last) cur.last = s.createdAt || '';
    if (!cur.first) cur.first = s;
    done.set(key, cur);
  }

  // 계정을 지운 뒤에도 제출물은 남아 있을 수 있습니다. 명부에서 못 찾는 제출자는
  // 표에서 빠지므로, 숫자가 안 맞는 이유를 따로 알려 줍니다.
  const roster = new Set(members.map((m) => normEmail(m.email)));
  const orphans = subs.filter((s) => !roster.has(normEmail(s.author?.email)));

  mount.innerHTML = `
    <section class="section">
      <div class="wrap">
        <p class="crumb">
          <a href="#/admin">관리자</a><span>/</span>
          <a href="#/p/${attr(project.id)}">${esc(project.title)}</a><span>/</span>제출 현황
        </p>
        <div class="page-head">
          <div>
            <h1 class="page-title">제출 현황</h1>
            <p class="page-sub">${esc(project.title)} · 마감 ${esc(fmtDate(project.dueAt, true))}</p>
          </div>
          <div class="row">
            <a class="btn btn--outline" href="#/admin/submissions/${attr(project.id)}">제출물 관리</a>
            ${votingOf(project) ? `<a class="btn btn--quiet" href="#/vote/${attr(project.id)}">투표 화면</a>` : ''}
          </div>
        </div>

        <div id="rosterStats" class="stat-row" style="margin-bottom:var(--space-4)"></div>

        <div class="toolbar">
          <input class="input" id="q" type="search" placeholder="기관 · 성명 · 이메일 검색" />
          <select class="select" id="filter">
            <option value="all">전체</option>
            <option value="missing">미제출자만</option>
            <option value="done">제출자만</option>
          </select>
          <label class="check" style="padding:0">
            <input type="checkbox" id="noAdmin" checked /><span>관리자 제외</span>
          </label>
          <label class="check" style="padding:0">
            <input type="checkbox" id="noBlocked" checked /><span>정지 회원 제외</span>
          </label>
          <button class="btn btn--outline btn--sm" data-csv>CSV 내려받기</button>
          <button class="btn btn--quiet btn--sm" data-copy>미제출자 이메일 복사</button>
        </div>

        ${orphans.length ? `
          <div class="notice notice--warn" style="margin-bottom:var(--space-3)">
            <strong>명부에 없는 제출자 ${orphans.length}건</strong> —
            ${esc([...new Set(orphans.map((s) => s.author?.name || '이름 없음'))].slice(0, 5).join(', '))}.
            계정이 삭제된 뒤에도 제출물은 남습니다. 아래 표에는 나오지 않습니다.
          </div>` : ''}

        <div id="rosterRows"></div>
      </div>
    </section>`;

  const rowsEl = mount.querySelector('#rosterRows');
  const statsEl = mount.querySelector('#rosterStats');
  const qEl = mount.querySelector('#q');
  const filterEl = mount.querySelector('#filter');
  const noAdminEl = mount.querySelector('#noAdmin');
  const noBlockedEl = mount.querySelector('#noBlocked');
  const copyBtn = mount.querySelector('[data-copy]');

  /** 지금 "제출 대상"으로 보고 있는 사람들. 제출률의 분모입니다. */
  const pool = () => members.filter((m) => {
    if (noAdminEl.checked && m.role === 'admin') return false;
    if (noBlockedEl.checked && m.status === 'blocked') return false;
    return true;
  });

  const submitted = (m) => done.get(normEmail(m.email)) || null;

  /** 화면에 그릴 줄 — 검색어와 제출 여부까지 걸린 결과. */
  const visible = () => {
    const q = qEl.value.trim().toLowerCase();
    return pool().filter((m) => {
      const got = submitted(m);
      if (filterEl.value === 'missing' && got) return false;
      if (filterEl.value === 'done' && !got) return false;
      if (!q) return true;
      return [m.institution, m.name, m.email].some((v) => String(v || '').toLowerCase().includes(q));
    }).sort((a, b) => {
      // 미제출자를 위로 — 처리할 일이 있는 쪽이 먼저 보여야 합니다.
      const ga = submitted(a) ? 1 : 0;
      const gb = submitted(b) ? 1 : 0;
      if (ga !== gb) return ga - gb;
      return (a.institution || '').localeCompare(b.institution || '', 'ko')
        || (a.name || '').localeCompare(b.name || '', 'ko');
    });
  };

  const draw = () => {
    const target = pool();
    const withSub = target.filter(submitted);
    const missing = target.filter((m) => !submitted(m));
    const rate = target.length ? Math.round((withSub.length / target.length) * 100) : 0;

    statsEl.innerHTML = `
      ${stat(target.length, '제출 대상')}
      ${stat(withSub.length, '제출')}
      ${stat(missing.length, '미제출')}
      ${stat(`${rate}%`, '제출률')}
      ${stat(subs.length, '총 제출물')}`;

    copyBtn.textContent = `미제출자 이메일 복사 (${missing.length})`;

    const rows = visible();
    if (!rows.length) {
      rowsEl.innerHTML = emptyState({
        title: members.length ? '해당하는 회원이 없습니다' : '아직 회원이 없습니다',
        body: members.length ? '검색어나 필터를 바꿔 보세요.' : '교육생이 가입하면 이곳에 표시됩니다.',
      });
      return;
    }

    rowsEl.innerHTML = `
      <div class="tablewrap">
        <table class="table">
          <thead><tr><th>#</th><th>기관명</th><th>성명</th><th>이메일</th><th>제출</th>
                     <th>건수</th><th>최근 제출</th><th>계정</th><th></th></tr></thead>
          <tbody>
            ${rows.map((m, i) => {
    const got = submitted(m);
    return `
              <tr>
                <td class="num">${i + 1}</td>
                <td>${esc(m.institution || '—')}</td>
                <td>${esc(m.name)}</td>
                <td><a href="mailto:${attr(m.email)}">${esc(m.email)}</a></td>
                <td>${got
    ? '<span class="badge badge--open">제출</span>'
    : '<span class="badge badge--due">미제출</span>'}</td>
                <td class="num">${got ? got.count : 0}</td>
                <td>${esc(got ? fmtDate(got.last, true) : '—')}</td>
                <td>${m.role === 'admin' ? '<span class="badge badge--gold">관리자</span> ' : ''}${
  m.status === 'blocked' ? '<span class="badge badge--closed">정지</span>' : ''}</td>
                <td style="white-space:nowrap">${got?.first
    ? `<a class="btn btn--quiet btn--sm" href="#/s/${attr(got.first.id)}">보기</a>`
    : ''}</td>
              </tr>`;
  }).join('')}
          </tbody>
        </table>
      </div>`;
  };

  qEl.addEventListener('input', debounce(draw, 200));
  [filterEl, noAdminEl, noBlockedEl].forEach((el) => el.addEventListener('change', draw));

  copyBtn.addEventListener('click', async () => {
    const list = pool().filter((m) => !submitted(m)).map((m) => m.email);
    if (!list.length) { toastOk('미제출자가 없습니다.'); return; }
    const text = list.join(', ');
    try {
      await navigator.clipboard.writeText(text);
      toastOk(`미제출자 ${list.length}명의 이메일을 복사했습니다.`);
    } catch {
      // 클립보드 권한이 없을 수 있습니다 — 그럴 땐 눈으로 옮겨 적게 띄웁니다.
      await confirmModal({
        title: `미제출자 ${list.length}명`,
        body: text,
        confirmLabel: '닫기', cancelLabel: '취소',
      });
    }
  });

  mount.querySelector('[data-csv]').addEventListener('click', () => {
    const header = ['번호', '기관명', '성명', '이메일', '제출여부', '제출건수', '최근 제출', '권한', '상태'];
    const lines = [header.map(csvCell).join(',')];
    visible().forEach((m, i) => {
      const got = submitted(m);
      lines.push([
        i + 1, m.institution || '', m.name, m.email,
        got ? '제출' : '미제출',
        got ? got.count : 0,
        got ? fmtDate(got.last, true) : '',
        m.role === 'admin' ? '관리자' : '회원',
        m.status === 'blocked' ? '정지' : '이용중',
      ].map(csvCell).join(','));
    });
    downloadBlob(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
      `제출현황_${project.title.slice(0, 20)}_${new Date().toISOString().slice(0, 10)}.csv`);
    toastOk('CSV 를 내려받았습니다.');
  });

  draw();
}

/* ---------------------------------------------------------- 회원 관리 -- */

/** 붙여넣기 줄을 { email, name, institution } 배열로 파싱합니다. */
function parseInviteLines(raw) {
  const out = [];
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[\t,]+/).map((s) => s.trim()).filter(Boolean);
    const emailIdx = parts.findIndex((p) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p));
    if (emailIdx < 0) continue;
    const email = parts[emailIdx];
    const rest = parts.filter((_, idx) => idx !== emailIdx);
    out.push({
      email,
      name: rest[0] || '',
      institution: rest[1] || '',
    });
  }
  return out;
}

export async function membersView(mount) {
  mount.innerHTML = `
    <section class="section">
      <div class="wrap wrap--wide">
        <p class="crumb"><a href="#/admin">관리자</a><span>/</span>회원</p>
        <div class="page-head">
          <div>
            <h1 class="page-title">회원 관리</h1>
            <p class="page-sub">
              교육생의 Google 이메일을 사전 등록하거나, 승인 대기 요청을 수락·거절합니다.
              승인 대기 회원은 맨 위, 이용 정지 회원은 맨 아래에 표시됩니다.
            </p>
          </div>
          <div class="row">
            <button class="btn btn--primary" type="button" id="toggleInvite">＋ 교육생 이메일 사전 등록</button>
            <button class="btn btn--outline" data-csv>CSV 내려받기</button>
          </div>
        </div>

        <form class="card" id="inviteCard" hidden style="margin-bottom:var(--space-4)" novalidate>
          <h2 class="page-title" style="font-size:1.8rem;margin-bottom:var(--space-2)">교육생 Google 이메일 사전 등록</h2>
          <p class="field__hint" style="margin-bottom:var(--space-3)">
            여기에 등록한 이메일은 교육생이 Google 로그인할 때 <strong>승인 대기 없이 즉시 이용</strong>할 수 있습니다.
            한 줄에 한 명씩 <code>이메일</code> 또는 <code>이메일, 성명, 기관명</code> 형식으로 입력하세요 (엑셀 복사·붙여넣기 가능).
          </p>
          <label class="field">
            <span class="field__label">등록할 목록</span>
            <textarea class="textarea" name="lines" rows="5"
              placeholder="hong@gmail.com, 홍길동, 행정안전부&#10;kim@gmail.com, 김철수, 한국서부발전&#10;lee@gmail.com"></textarea>
          </label>
          <div class="row row--end" style="margin-top:var(--space-3)">
            <button class="btn btn--quiet" type="button" id="cancelInvite">닫기</button>
            <button class="btn btn--primary" type="submit">사전 등록하기</button>
          </div>
        </form>

        ${isSimulated() ? `
          <div class="notice notice--warn" style="margin-bottom:var(--space-3)">
            <strong>시연용 계정입니다.</strong> 지금 저장소가 서버 없는 모드라
            회원 정보가 이 브라우저에만 있습니다. 실제 운영은 R2 모드에서 하세요.
          </div>` : ''}

        <div class="toolbar">
          <input class="input" id="q" type="search" placeholder="기관 · 성명 · 이메일 검색" />
          <select class="select" id="filter">
            <option value="all">전체</option>
            <option value="pending">승인 대기</option>
            <option value="link">계정 연계 요청</option>
            <option value="active">이용중만</option>
            <option value="blocked">정지만</option>
            <option value="leader">그룹장만</option>
            <option value="admin">관리자만</option>
          </select>
        </div>

        <div id="memberRows">${spinner()}</div>
      </div>
    </section>`;

  const rowsEl = mount.querySelector('#memberRows');
  const qEl = mount.querySelector('#q');
  const filterEl = mount.querySelector('#filter');
  const inviteCard = mount.querySelector('#inviteCard');
  const me = currentUser();
  let all = [];
  let subCount = new Map();

  mount.querySelector('#toggleInvite').addEventListener('click', () => {
    inviteCard.hidden = !inviteCard.hidden;
    if (!inviteCard.hidden) inviteCard.lines.focus();
  });
  mount.querySelector('#cancelInvite').addEventListener('click', () => {
    inviteCard.hidden = true;
  });
  inviteCard.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearErrors(inviteCard);
    const parsed = parseInviteLines(inviteCard.lines.value);
    if (!parsed.length) {
      fieldError(inviteCard.lines, '올바른 이메일 주소를 한 줄에 하나 이상 입력하세요.');
      focusFirstError(inviteCard);
      return;
    }
    const btn = inviteCard.querySelector('button[type="submit"]');
    busy(btn, true, '등록 중…');
    try {
      const res = await store.auth.inviteMembers(parsed);
      const parts = [];
      if (res.added) parts.push(`신규 ${res.added}명 등록`);
      if (res.activated) parts.push(`대기 ${res.activated}명 승인`);
      if (res.skipped) parts.push(`기존 ${res.skipped}명 유지`);
      toastOk(parts.join(' · ') || '등록되었습니다.');
      inviteCard.lines.value = '';
      inviteCard.hidden = true;
      await load();
    } catch (err) {
      toastErr(err.message);
    } finally {
      busy(btn, false);
    }
  });

  const draw = () => {
    const q = qEl.value.trim().toLowerCase();
    const byEmail = new Map(all.map((m) => [normEmail(m.email), m]));
    const statusOrder = (m) => {
      const st = m.status || 'active';
      if (st === 'pending') return 0;
      if (m.linkRequestedEmail) return 1;
      if (st === 'blocked') return 3;
      return 2;
    };
    let rows = all.filter((m) => {
      const st = m.status || 'active';
      if (filterEl.value === 'pending' && st !== 'pending') return false;
      if (filterEl.value === 'link' && !m.linkRequestedEmail) return false;
      if (filterEl.value === 'active' && st !== 'active') return false;
      if (filterEl.value === 'blocked' && st !== 'blocked') return false;
      if (filterEl.value === 'admin' && m.role !== 'admin') return false;
      if (filterEl.value === 'leader' && normRole(m.role) !== 'leader') return false;
      if (!q) return true;
      return [m.institution, m.name, m.email, m.linkRequestedEmail].some(
        (v) => String(v || '').toLowerCase().includes(q),
      );
    }).sort((a, b) => {
      if (statusOrder(a) !== statusOrder(b)) return statusOrder(a) - statusOrder(b);
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });

    if (!rows.length) {
      rowsEl.innerHTML = emptyState({
        title: all.length ? '검색 결과가 없습니다' : '아직 회원이 없습니다',
        body: all.length
          ? '다른 검색어로 시도해 보세요.'
          : '위 [교육생 이메일 사전 등록]으로 이메일을 미리 등록하거나, 교육생의 Google 로그인 요청을 승인하세요.',
      });
      return;
    }

    const hasLegacyCandidates = all.some((x) => !x.googleLinked);

    rowsEl.innerHTML = `
      <div class="tablewrap tablewrap--fit">
        <table class="table table--fit">
          <thead><tr><th>소속 (기관명)</th><th>성명</th><th>이메일</th><th>권한</th><th>상태</th>
                     <th>등록일</th><th>최근 로그인</th><th></th></tr></thead>
          <tbody>
            ${rows.map((m) => {
              const self = m.email === me.email;
              const st = m.status || 'active';
              const legacyEmail = m.linkRequestedEmail || '';
              const legacyMatch = legacyEmail ? byEmail.get(normEmail(legacyEmail)) : null;
              const canAdminDirectLink = Boolean(m.googleLinked && !legacyEmail && hasLegacyCandidates);
              const statusBadge = st === 'pending'
                ? '<span class="badge badge--gold">승인 대기</span>'
                : st === 'blocked'
                  ? '<span class="badge badge--due">정지</span>'
                  : '<span class="badge badge--open">이용중</span>';
              const linkInfo = legacyEmail ? `
                <div style="margin-top:4px;font-size:1.25rem;color:var(--text-black-soft)">
                  <span class="badge badge--gold">연계 요청</span>
                  <code>${esc(legacyEmail)}</code>
                  ${legacyMatch
                    ? (legacyMatch.googleLinked
                      ? '<span style="color:var(--red)">(이미 Google 연동됨)</span>'
                      : `<span style="color:var(--green-accent)">(기존: ${esc([legacyMatch.name, legacyMatch.institution].filter(Boolean).join(' · ') || '정보 없음')})</span>`)
                    : '<span style="color:var(--red)">(기존 명부에 없음)</span>'}
                </div>` : '';
              const canLinkDirect = Boolean(legacyEmail && legacyMatch && !legacyMatch.googleLinked);
              return `
              <tr class="${st === 'blocked' ? 'is-blocked' : ''}">
                <td data-label="소속">${esc(m.institution || '—')}</td>
                <td data-label="성명" class="nowrap">${esc(m.name || '—')}</td>
                <td data-label="이메일">
                  <a href="mailto:${attr(m.email)}">${esc(m.email)}</a>
                  ${linkInfo}
                </td>
                <td data-label="권한">${self || st === 'pending'
                  ? `<span class="badge ${m.role === 'admin' ? 'badge--gold' : 'badge--soft'}">${esc(ROLE_LABEL[normRole(m.role)])}</span>`
                  : `<select class="select select--sm" data-rolepick="${attr(m.email)}"
                             aria-label="${attr(m.name || m.email)} 권한">
                      <option value="member" ${normRole(m.role) === 'member' ? 'selected' : ''}>회원</option>
                      <optgroup label="그룹장">
                        ${TEAMS.map((n) => `<option value="leader:${attr(n)}"
                          ${normRole(m.role) === 'leader' && normTeam(m.team) === n ? 'selected' : ''}
                          >${esc(teamLabel(n))} 그룹장</option>`).join('')}
                      </optgroup>
                      <option value="admin" ${normRole(m.role) === 'admin' ? 'selected' : ''}>관리자</option>
                    </select>`}</td>
                <td data-label="상태">${statusBadge}</td>
                <td data-label="등록일" class="nowrap">${esc(fmtDate(m.createdAt))}</td>
                <td data-label="최근 로그인">${esc(m.lastLoginAt ? fmtDate(m.lastLoginAt, true) : (st === 'active' ? '로그인 전' : '—'))}</td>
                <td data-label="" class="cell-actions">
                  ${self ? '<span style="color:var(--text-black-mute);font-size:1.3rem">본인</span>'
                    : st === 'pending' ? `
                      ${canLinkDirect ? `
                        <button class="btn btn--primary btn--sm" data-link-approve="${attr(m.email)}" data-legacy="${attr(legacyEmail)}">승인 + 연계</button>
                        <button class="btn btn--outline btn--sm" data-link-edit="${attr(m.email)}">이메일 수정</button>
                        <button class="btn btn--outline btn--sm" data-approve="${attr(m.email)}">신규 승인</button>`
                        : legacyEmail ? `
                        <button class="btn btn--primary btn--sm" data-link-edit="${attr(m.email)}">이메일 수정·연계</button>
                        <button class="btn btn--outline btn--sm" data-approve="${attr(m.email)}">신규 승인</button>` : `
                        <button class="btn btn--primary btn--sm" data-approve="${attr(m.email)}">승인</button>
                        ${canAdminDirectLink ? `<button class="btn btn--outline btn--sm" data-link-edit="${attr(m.email)}">기존 계정 연계</button>` : ''}`}
                      <button class="btn btn--danger btn--sm" data-remove="${attr(m.email)}">거절</button>`
                    : `
                      ${legacyEmail ? `
                        ${canLinkDirect ? `
                          <button class="btn btn--primary btn--sm" data-link-approve="${attr(m.email)}" data-legacy="${attr(legacyEmail)}">연계 승인</button>
                          <button class="btn btn--outline btn--sm" data-link-edit="${attr(m.email)}">이메일 수정</button>`
                          : `<button class="btn btn--primary btn--sm" data-link-edit="${attr(m.email)}">이메일 수정·연계</button>`}
                        <button class="btn btn--quiet btn--sm" data-link-reject="${attr(m.email)}">연계 거절</button>`
                        : (st === 'active' && canAdminDirectLink)
                          ? `<button class="btn btn--outline btn--sm" data-link-edit="${attr(m.email)}">기존 계정 연계</button>`
                          : ''}
                      <button class="btn btn--quiet btn--sm" data-status="${attr(m.email)}"
                              data-next="${st === 'blocked' ? 'active' : 'blocked'}"
                              style="color:${st === 'blocked' ? 'var(--moss, var(--sb-green))' : 'var(--red)'}">
                        ${st === 'blocked' ? '정지 해제' : '이용 정지'}
                      </button>
                      ${st === 'blocked' && m.role !== 'admin' ? `
                        <button class="btn btn--danger btn--sm" data-remove="${attr(m.email)}">삭제</button>` : ''}`}
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;

    rowsEl.querySelectorAll('[data-link-approve]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.linkApprove;
        const legacy = btn.dataset.legacy;
        const ok = await confirmModal({
          title: '기존 회원 정보를 연계할까요?',
          body: `기존 계정(${legacy})의 제출물·소통방·투표·페스타·권한을\n`
            + `Google 계정(${email})으로 모두 이관하고 기존 중복 계정은 정리합니다.`,
          confirmLabel: '연계 승인',
        });
        if (!ok) return;
        try {
          const res = await store.auth.resolveMemberLink(email, { legacyEmail: legacy, action: 'approve' });
          const mig = res?.migrated || {};
          const moved = (mig.submissions || 0) + (mig.posts || 0) + (mig.festa || 0);
          toastOk(moved
            ? `연계를 완료했습니다 (제출물·게시글·페스타 ${moved}건 이관).`
            : `${legacy} → ${email} 연계를 완료했습니다.`);
          await load();
        } catch (e) { toastErr(e.message); }
      });
    });

    rowsEl.querySelectorAll('[data-link-edit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.linkEdit;
        const target = all.find((x) => normEmail(x.email) === normEmail(email));
        if (!target) return;
        const picked = await openLinkEditModal({ target, allMembers: all, subCount });
        if (!picked) return;
        try {
          if (picked.mode === 'update') {
            await store.auth.resolveMemberLink(email, { legacyEmail: picked.legacyEmail, action: 'update' });
            toastOk(`연계 요청 이메일을 ${picked.legacyEmail}(으)로 수정했습니다.`);
          } else {
            const res = await store.auth.resolveMemberLink(email, { legacyEmail: picked.legacyEmail, action: 'approve' });
            const mig = res?.migrated || {};
            const moved = (mig.submissions || 0) + (mig.posts || 0) + (mig.festa || 0);
            toastOk(moved
              ? `연계를 완료했습니다 (제출물·게시글·페스타 ${moved}건 이관).`
              : `${picked.legacyEmail} → ${email} 연계를 완료했습니다.`);
          }
          await load();
        } catch (e) { toastErr(e.message); }
      });
    });

    rowsEl.querySelectorAll('[data-link-reject]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.linkReject;
        try {
          await store.auth.resolveMemberLink(email, { action: 'reject' });
          toastOk('계정 연계 요청을 거절했습니다.');
          await load();
        } catch (e) { toastErr(e.message); }
      });
    });

    rowsEl.querySelectorAll('[data-approve]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.approve;
        try {
          await store.auth.patchMember(email, { status: 'active' });
          toastOk(`${email} 가입을 승인했습니다.`);
          await load();
        } catch (e) { toastErr(e.message); }
      });
    });

    rowsEl.querySelectorAll('[data-status]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.status;
        const next = btn.dataset.next;
        const ok = await confirmModal({
          title: next === 'blocked' ? '이용을 정지할까요?' : '정지를 풀까요?',
          body: `${email}\n정지하면 로그인과 기존 세션이 모두 막힙니다.`,
          confirmLabel: '적용', danger: next === 'blocked',
        });
        if (!ok) return;
        try {
          await store.auth.patchMember(email, { status: next });
          toastOk('적용되었습니다.');
          await load();
        } catch (e) { toastErr(e.message); }
      });
    });

    rowsEl.querySelectorAll('[data-rolepick]').forEach((sel) => {
      const before = sel.value;
      sel.addEventListener('change', async () => {
        const email = sel.dataset.rolepick;
        const [role, team] = sel.value.split(':');
        const change = { role, team: role === 'leader' ? Number(team) : 0 };
        const what = role === 'admin'
          ? '관리자로 올릴까요?'
          : role === 'leader'
            ? `${teamLabel(change.team)} 그룹장으로 지정할까요?`
            : '일반 회원으로 내릴까요?';
        const ok = await confirmModal({
          title: what,
          body: `${email}\n`
            + (role === 'leader'
              ? `${teamLabel(change.team)}가 낸 과제를 모두 볼 수 있고, 그 중에서 발표 과제를 하나 뽑게 됩니다.`
              : role === 'admin'
                ? '모든 화면과 모든 조를 볼 수 있게 됩니다.'
                : '맡고 있던 조가 함께 비워집니다.'),
          confirmLabel: '적용', danger: role === 'admin',
        });
        if (!ok) { sel.value = before; return; }
        try {
          await store.auth.patchMember(email, change);
          toastOk('적용되었습니다.');
          await load();
        } catch (e) {
          sel.value = before;
          toastErr(e.message);
        }
      });
    });

    // 삭제는 정지 또는 승인 대기 일반 회원에게만 붙습니다 — 서버도 같은 조건을 다시 봅니다.
    rowsEl.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const email = btn.dataset.remove;
        const target = all.find((x) => x.email === email);
        const isPending = (target?.status || 'active') === 'pending';
        const mine = subCount.get(normEmail(email)) || 0;

        const ok = await confirmModal({
          title: isPending ? '가입 요청을 거절(삭제)할까요?' : '이 회원을 삭제할까요?',
          body: `${target?.name || ''} · ${email}\n`
            + '명부에서 완전히 지워집니다. 되돌릴 수 없습니다.\n'
            + (mine ? `이 회원의 제출물 ${mine}건을 어떻게 할지는 다음 화면에서 고릅니다.` : ''),
          confirmLabel: isPending ? '거절' : '삭제',
          danger: true,
          ...(isPending ? {} : { requireText: '삭제' }),
        });
        if (!ok) return;

        let purgeSubmissions = false;
        if (mine) {
          purgeSubmissions = await confirmModal({
            title: `제출물 ${mine}건도 함께 지울까요?`,
            body: '함께 지우면 첨부 원본까지 영구 삭제됩니다.\n'
              + '남겨두면 제출물은 프로젝트 기록으로 그대로 보입니다.',
            confirmLabel: '함께 삭제', cancelLabel: '제출물은 남기기', danger: true,
          });
        }

        try {
          const out = await store.auth.deleteMember(email, { purgeSubmissions });
          toastOk(out?.removedSubmissions
            ? `삭제했습니다. 제출물 ${out.removedSubmissions}건도 함께 지웠습니다.`
            : (isPending ? '가입 요청을 거절했습니다.' : '삭제했습니다.'));
          await load();
        } catch (e) { toastErr(e.message); }
      });
    });
  };

  const load = async () => {
    try {
      const [members, subs] = await Promise.all([
        store.auth.listMembers(),
        store.listSubmissions().catch(() => []),
      ]);
      all = members;
      subCount = new Map();
      for (const s of subs) {
        const key = normEmail(s.author?.email);
        if (key) subCount.set(key, (subCount.get(key) || 0) + 1);
      }
      draw();
    } catch (e) {
      rowsEl.innerHTML = `<div class="notice notice--err">회원 목록을 불러오지 못했습니다 — ${esc(e.message)}</div>`;
    }
  };

  qEl.addEventListener('input', debounce(draw, 200));
  filterEl.addEventListener('change', draw);

  mount.querySelector('[data-csv]').addEventListener('click', () => {
    const header = ['번호', '기관명', '성명', '이메일', '권한', '조', '상태', '제출건수', '등록일', '최근 로그인'];
    const lines = [header.map(csvCell).join(',')];
    all.forEach((m, i) => {
      const st = m.status || 'active';
      lines.push([
        i + 1, m.institution || '', m.name || '', m.email,
        ROLE_LABEL[normRole(m.role)],
        normTeam(m.team) ? teamLabel(m.team) : '',
        st === 'pending' ? '승인 대기' : st === 'blocked' ? '정지' : '이용중',
        subCount.get(normEmail(m.email)) || 0,
        fmtDate(m.createdAt), m.lastLoginAt ? fmtDate(m.lastLoginAt, true) : '',
      ].map(csvCell).join(','));
    });
    downloadBlob(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
      `회원목록_${new Date().toISOString().slice(0, 10)}.csv`);
    toastOk('CSV 를 내려받았습니다.');
  });

  await load();
}

/**
 * 잘못 입력된 기존 연계 이메일을 수정하거나 기존 명부에서 골라 바로 연계하는 모달.
 * @returns {Promise<{mode:'approve'|'update', legacyEmail:string}|null>}
 */
function openLinkEditModal({ target, allMembers, subCount }) {
  const targetEmail = normEmail(target.email);
  const targetName = String(target.name || '').trim().toLowerCase();
  const targetInst = String(target.institution || '').trim().toLowerCase();
  const byEmail = new Map(allMembers.map((m) => [normEmail(m.email), m]));
  const isPending = (target.status || 'active') === 'pending';
  const hasRequest = Boolean(target.linkRequestedEmail);

  // 연계 가능한 기존 비-구글 회원 후보 (동일 성명 → 동일 기관 → 이름순)
  const candidates = allMembers
    .filter((m) => !m.googleLinked && normEmail(m.email) !== targetEmail)
    .sort((a, b) => {
      const score = (m) => {
        const n = String(m.name || '').trim().toLowerCase();
        const i = String(m.institution || '').trim().toLowerCase();
        if (targetName && n === targetName && targetInst && i === targetInst) return 0;
        if (targetName && n === targetName) return 1;
        if (targetInst && i === targetInst) return 2;
        return 3;
      };
      const diff = score(a) - score(b);
      if (diff !== 0) return diff;
      return String(a.name || a.email).localeCompare(String(b.name || b.email), 'ko');
    });

  return new Promise((resolve) => {
    const root = $('#modalRoot');
    const prevFocus = document.activeElement;

    root.innerHTML = `
      <div class="modal-scrim" data-scrim>
        <div class="modal" role="dialog" aria-modal="true" aria-labelledby="mdLinkTitle" style="max-width:520px">
          <h2 id="mdLinkTitle">${hasRequest ? '기존 계정 연계 이메일 수정' : '기존 계정 연계'}</h2>
          <p style="color:var(--text-black-soft);font-size:1.4rem;line-height:1.6">
            대상 Google 계정: <strong>${esc(target.name || '—')}</strong>
            ${target.institution ? `(${esc(target.institution)})` : ''} · <code>${esc(target.email)}</code>
          </p>

          ${candidates.length ? `
          <label class="field" style="margin-top:var(--space-3)">
            <span class="field__label">기존 회원 명부에서 선택 (미연동 계정 ${candidates.length}명)</span>
            <select class="select" data-pick>
              <option value="">— 명부에서 기존 회원 선택 —</option>
              ${candidates.map((c) => {
                const sameName = targetName && String(c.name || '').trim().toLowerCase() === targetName;
                const subs = subCount.get(normEmail(c.email)) || 0;
                const label = `${sameName ? '[동일 성명] ' : ''}${c.name || '이름 없음'} · ${c.institution || '소속 없음'} · ${c.email}${subs ? ` (제출 ${subs}건)` : ''}`;
                return `<option value="${attr(c.email)}" ${normEmail(c.email) === normEmail(target.linkRequestedEmail) ? 'selected' : ''}>${esc(label)}</option>`;
              }).join('')}
            </select>
          </label>` : ''}

          <label class="field" style="margin-top:var(--space-3)">
            <span class="field__label">연계할 기존 이메일<span class="field__req">*</span></span>
            <input class="input" type="email" data-legacy-input autocomplete="off"
                   value="${attr(target.linkRequestedEmail || '')}"
                   placeholder="예: hong@mois.go.kr" />
            <span class="field__hint" data-match-info style="display:block;margin-top:6px"></span>
          </label>

          <p style="color:var(--text-black-soft);font-size:1.3rem;line-height:1.5;margin-top:var(--space-2)">
            연계를 승인하면 해당 기존 계정의 제출물·소통방·투표·페스타·권한이
            Google 계정으로 모두 이관되고 기존 중복 계정은 정리됩니다.
          </p>

          <div class="modal__actions" style="flex-wrap:wrap">
            <button type="button" class="btn btn--quiet" data-cancel>취소</button>
            ${hasRequest ? '<button type="button" class="btn btn--outline" data-save-only>이메일만 저장</button>' : ''}
            <button type="button" class="btn btn--primary" data-approve-link>
              ${isPending ? (hasRequest ? '수정 후 승인 + 연계' : '승인 + 기존 계정 연계') : (hasRequest ? '수정 후 연계 승인' : '기존 계정 연계')}
            </button>
          </div>
        </div>
      </div>`;

    const scrim = root.querySelector('[data-scrim]');
    const pickEl = root.querySelector('[data-pick]');
    const inputEl = root.querySelector('[data-legacy-input]');
    const infoEl = root.querySelector('[data-match-info]');
    const saveBtn = root.querySelector('[data-save-only]');
    const approveBtn = root.querySelector('[data-approve-link]');

    const close = (val) => {
      document.removeEventListener('keydown', onKey);
      root.innerHTML = '';
      if (prevFocus?.focus) prevFocus.focus();
      resolve(val);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };

    const sync = () => {
      const val = normEmail(inputEl.value);
      if (pickEl) {
        pickEl.value = candidates.some((c) => normEmail(c.email) === val) ? val : '';
      }
      const validFormat = Boolean(val && isEmail(val) && val !== targetEmail);
      const match = val ? byEmail.get(val) : null;
      const canMerge = Boolean(validFormat && match && !match.googleLinked);

      if (saveBtn) saveBtn.disabled = !validFormat;
      approveBtn.disabled = !canMerge;

      if (!val) {
        infoEl.style.color = 'var(--text-black-soft)';
        infoEl.textContent = '기존에 가입했던 이메일을 입력하거나 위 명부에서 선택하세요.';
      } else if (val === targetEmail) {
        infoEl.style.color = 'var(--red)';
        infoEl.textContent = '현재 Google 이메일과 같은 주소는 연계할 수 없습니다.';
      } else if (!isEmail(val)) {
        infoEl.style.color = 'var(--red)';
        infoEl.textContent = '올바른 이메일 형식을 입력하세요.';
      } else if (!match) {
        infoEl.style.color = 'var(--red)';
        infoEl.textContent = '기존 명부에 해당 이메일이 없습니다. 철자를 확인하거나 위 목록에서 선택하세요.';
      } else if (match.googleLinked) {
        infoEl.style.color = 'var(--red)';
        infoEl.textContent = '이미 Google 계정이 연동된 회원이라 병합할 수 없습니다.';
      } else {
        const subs = subCount.get(val) || 0;
        infoEl.style.color = 'var(--green-accent)';
        infoEl.textContent = `기존 회원 확인: ${[match.name, match.institution].filter(Boolean).join(' · ') || '정보 없음'}`
          + (subs ? ` · 제출물 ${subs}건` : '');
      }
    };

    if (pickEl) {
      pickEl.addEventListener('change', () => {
        if (pickEl.value) {
          inputEl.value = pickEl.value;
          sync();
        }
      });
    }
    inputEl.addEventListener('input', sync);

    saveBtn?.addEventListener('click', () => {
      const val = normEmail(inputEl.value);
      if (!val || !isEmail(val) || val === targetEmail) return;
      close({ mode: 'update', legacyEmail: val });
    });
    approveBtn.addEventListener('click', () => {
      const val = normEmail(inputEl.value);
      const match = byEmail.get(val);
      if (!val || !isEmail(val) || val === targetEmail || !match || match.googleLinked) return;
      close({ mode: 'approve', legacyEmail: val });
    });
    root.querySelector('[data-cancel]').addEventListener('click', () => close(null));
    scrim.addEventListener('click', (e) => { if (e.target === scrim) close(null); });
    document.addEventListener('keydown', onKey);

    sync();
    inputEl.focus();
    inputEl.select();
  });
}
