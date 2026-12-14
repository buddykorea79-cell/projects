/** 앱 진입점 — 저장소 초기화, 로그인 가드, 라우팅, 전역 크롬(헤더/푸터/Frap). */
import { CONFIG, STORAGE_LABEL } from './config.js';
import { initStore, currentMode, submissionOpen, store } from './store/index.js';
import { currentUser, isAdmin, isSignedIn, needsProfile, logout } from './auth.js';
import { $, esc, attr } from './utils.js';
import { toastErr, toastOk, emptyState } from './ui.js';
import * as R from './router.js';

import { homeView } from './views/home.js';
import { festaView, festaAdminView, festaAdminEntryView } from './views/festa.js';
import { festaPracticeView } from './views/festa-practice.js';
import { festaJuryAdminView, festaJurorView, festaMemberFinalView, festaPrelimView } from './views/festa-jury.js';
import { festaFirstTallyView, festaPrelimResultsView, festaFinalTallyView, festaFinalJudgesView } from './views/festa-tally.js';
import { festaRehearsalAdminView } from './views/festa-rehearsal.js';
import { festaAwardsAdminView, festaAwardsView } from './views/festa-awards.js';
import { projectView, submitView } from './views/project.js';
import { myView, submissionView, editSubmissionView } from './views/my.js';
import { guideView } from './views/guide.js';
import { materialsView } from './views/materials.js';
import { boardView, postView, postFormView } from './views/board.js';
import { voteHomeView, voteProjectView } from './views/vote.js';
import { campHomeView, campProjectView, campResultView } from './views/camp.js';
import { loginView, signupView, onboardView, accountView, forgotView, resetView } from './views/account.js';
import {
  adminView, projectFormView, adminSubmissionsView, materialFormView, membersView, rosterView,
} from './views/admin.js';
import {
  attendanceView, attendanceRosterView, attendanceSessionsView, attendanceStudentsView,
} from './views/attendance.js';

const main = $('#main');

/**
 * 로그인 없이 볼 수 있는 화면. 나머지는 전부 회원 전용입니다.
 * 홈은 소개용이라 열어 두되, 프로젝트 목록은 homeView 가 로그인 안내로 대체합니다.
 */
const PUBLIC_PATHS = new Set(['/', '/login', '/signup', '/onboard', '/forgot', '/reset', '/guide']);

/* ------------------------------------------------------------- 크롬 -- */

function renderAuthButtons() {
  const me = currentUser();
  const label = me ? (me.name || me.email) : '';
  const html = me
    ? `<a class="btn btn--darkline btn--sm" href="#/account">${esc(label)}님</a>
       ${me.role === 'admin' ? '<a class="btn btn--darkline btn--sm" href="#/admin">관리자</a>' : ''}
       <button class="btn btn--dark btn--sm" data-logout>로그아웃</button>`
    : `<a class="btn btn--dark btn--sm" href="#/login">Google 로그인</a>`;

  ['#gnavActions', '#gnavDrawerActions'].forEach((sel) => {
    const el = $(sel);
    if (el) el.innerHTML = html;
  });

  document.querySelectorAll('[data-logout]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await logout();
      toastOk('로그아웃되었습니다.');
      R.go('/login');
    });
  });
}

/** 로그인 여부에 따라 메뉴를 감춥니다. */
function renderNavLinks() {
  const signed = isSignedIn();
  document.querySelectorAll('.gnav__links a, .gnav__drawer a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    const memberOnly = ['#/materials', '#/board', '#/my'].includes(href);
    a.hidden = memberOnly && !signed;
  });
}

function markActiveNav(path) {
  const key = path === '/' ? 'home' : path.split('/')[1];
  document.querySelectorAll('.gnav [data-nav]').forEach((a) => {
    const nav = a.dataset.nav;
    const active = (nav === 'home' && (key === 'home' || key === 'p'))
      || (nav === 'materials' && key === 'materials')
      || (nav === 'festa' && key === 'festa')
      || (nav === 'board' && key === 'board')
      || (nav === 'my' && (key === 'my' || key === 's'))
      || (nav === 'guide' && key === 'guide');
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
}

function setupDrawer() {
  const burger = $('#gnavBurger');
  const drawer = $('#gnavDrawer');
  burger.addEventListener('click', () => {
    const open = burger.getAttribute('aria-expanded') === 'true';
    burger.setAttribute('aria-expanded', String(!open));
    burger.setAttribute('aria-label', open ? '메뉴 열기' : '메뉴 닫기');
    drawer.hidden = open;
  });
  drawer.addEventListener('click', (e) => {
    if (e.target.tagName === 'A') {
      burger.setAttribute('aria-expanded', 'false');
      drawer.hidden = true;
    }
  });
}

/** Frap 버튼 — 로그인했고 접수중인 프로젝트가 있을 때만. */
async function updateFrap(path) {
  const frap = $('#frap');
  if (!isSignedIn() || path.startsWith('/admin') || path.startsWith('/materials')
      || path.startsWith('/board') || path.startsWith('/vote')
      || path.startsWith('/camp') || path.startsWith('/festa')
      || path.includes('/submit') || PUBLIC_PATHS.has(path)) {
    frap.hidden = true;
    return;
  }
  try {
    const open = (await store.listProjects()).filter(submissionOpen);
    if (!open.length) { frap.hidden = true; return; }
    const match = path.match(/^\/p\/([^/]+)/);
    const target = (match && open.find((p) => p.id === match[1])) || open[0];
    frap.hidden = false;
    frap.onclick = () => R.go(`/p/${target.id}/submit`);
    frap.setAttribute('aria-label', `"${target.title}" 과제 제출하기`);
  } catch {
    frap.hidden = true;
  }
}

/* ----------------------------------------------------------- 라우팅 -- */

function signInWall(path) {
  let body = '과제 제출과 강의자료는 Google 계정으로 로그인한 교육생만 이용할 수 있습니다.';
  if (path === '/festa') body = 'Google 계정으로 로그인하면 페스타에 작품을 접수하고 내 접수증을 확인할 수 있습니다.';
  if (path === '/festa/prelim/mois' || path === '/festa/prelim/iwest') {
    body = '심사위원으로 등록된 이메일(Google 계정)로 로그인하면 예선 심사를 진행할 수 있습니다.';
  }
  if (path === '/festa/jury/final' || path.startsWith('/festa/rehearsal/')) {
    body = path.endsWith('/final') ? 'Google 계정으로 로그인하면 회원 누구나 본선 작품을 평가할 수 있습니다.' : '로그인하면 이 테스트 회차의 발표를 볼 수 있습니다.';
  }
  main.innerHTML = `<section class="section"><div class="wrap wrap--narrow">
    ${emptyState({
    title: '로그인이 필요합니다',
    body,
    action: `<div class="row" style="justify-content:center">
        <a class="btn btn--primary" href="#/login?next=${attr(encodeURIComponent(path))}">Google 계정으로 로그인</a>
      </div>`,
  })}
  </div></section>`;
}

/** 각 화면 핸들러를 로그인 가드 + 프로필 완료 가드 + 공통 에러 처리로 감쌉니다. */
const view = (fn, { admin = false, publicPage = false } = {}) => async (params, query) => {
  const path = R.currentPath();
  // 테스트 주소의 회차가 유효해야 격리된 API 경로를 구성할 수 있습니다.
  if (params.runId !== undefined && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(params.runId)) {
    main.innerHTML = `<section class="section"><div class="wrap wrap--narrow">${emptyState({
      title: '테스트 회차 주소를 확인해 주세요', body: '운영자가 공유한 회차별 주소로 다시 입장해 주세요.',
    })}</div></section>`;
    return;
  }

  if (!publicPage && !PUBLIC_PATHS.has(path) && !isSignedIn()) {
    // 서버에 아직 물어본 적이 없다면(새로고침 직후 등) 한 번 확인하고 판단합니다.
    if (store?.auth && !store.auth.synced) await store.auth.refresh();
    renderAuthButtons();
    renderNavLinks();
    if (!isSignedIn()) { signInWall(path); return; }
  }
  // 최초 Google 로그인 뒤 기관명·성명이 비어 있으면 먼저 입력 화면으로 보냅니다.
  if (isSignedIn() && needsProfile() && !publicPage && !PUBLIC_PATHS.has(path) && path !== '/account') {
    R.go(`/account?setup=1&next=${encodeURIComponent(path)}`, { replace: true });
    return;
  }
  if (admin && !isAdmin()) {
    main.innerHTML = `<section class="section"><div class="wrap wrap--narrow">
      <div class="notice notice--warn">관리자만 볼 수 있는 화면입니다.</div>
      <div style="margin-top:var(--space-4)"><a class="btn btn--outline" href="#/">홈으로</a></div>
    </div></section>`;
    return;
  }

  try {
    await fn(main, params, query);
  } catch (e) {
    console.error(e);
    if (e?.status === 401) { signInWall(path); return; }
    main.innerHTML = `<section class="section"><div class="wrap wrap--narrow">
      <div class="notice notice--err">
        <strong>화면을 불러오지 못했습니다.</strong><br>${esc(e.message)}
      </div>
      <div style="margin-top:var(--space-4)"><a class="btn btn--outline" href="#/">홈으로</a></div>
    </div></section>`;
    toastErr('오류가 발생했습니다.');
  }
};

function registerRoutes() {
  R.route('/', view((m) => homeView(m)));
  R.route('/guide', view((m) => guideView(m)));
  R.route('/materials', view((m) => materialsView(m)));

  R.route('/board', view((m) => boardView(m)));
  R.route('/board/new', view((m) => postFormView(m, { id: 'new' })));
  R.route('/board/:id', view((m, p) => postView(m, p)));
  R.route('/board/:id/edit', view((m, p) => postFormView(m, p)));
  R.route('/my', view((m) => myView(m)));

  R.route('/camp', view((m) => campHomeView(m)));
  R.route('/festa', view(festaView));
  R.route('/admin/festa', view(festaAdminView, { admin: true }));
  R.route('/admin/festa/entry/:entryId', view(festaAdminEntryView, { admin: true }));
  R.route('/admin/festa/practice', view(festaPracticeView, { admin: true }));
  R.route('/admin/festa/rehearsal', view(festaRehearsalAdminView, { admin: true }));
  R.route('/admin/festa/rehearsal/:runId/awards', view(festaAwardsAdminView, { admin: true }));
  R.route('/festa/rehearsal/:runId/final', view(festaMemberFinalView));
  R.route('/festa/rehearsal/:runId/results', view(festaAwardsView));
  R.route('/festa/rehearsal/:runId/awards', view(festaAwardsView));
  R.route('/admin/festa/jury', view(festaJuryAdminView, { admin: true }));
  R.route('/admin/festa/tally/first', view(festaFirstTallyView, { admin: true }));
  R.route('/admin/festa/prelim-results', view(festaPrelimResultsView, { admin: true }));
  R.route('/admin/festa/tally/final', view(festaFinalTallyView, { admin: true }));
  R.route('/admin/festa/tally/final/judges', view(festaFinalJudgesView, { admin: true }));
  R.route('/festa/prelim/:panel', view(festaPrelimView));
  R.route('/festa/jury/final', view(festaMemberFinalView));
  R.route('/festa/jury/:invite', view(festaJurorView, { publicPage: true }));
  R.route('/admin/festa/awards', view(festaAwardsAdminView, { admin: true }));
  R.route('/festa/results', view(festaAwardsView, { publicPage: true }));
  R.route('/festa/awards', view(festaAwardsView, { publicPage: true }));
  R.route('/camp/:id', view((m, p, q) => campProjectView(m, p, q)));

  // 기존 과제의 상호 투표와 조별 발표는 프로젝트 상세에서 접근합니다.
  R.route('/vote', view((m) => voteHomeView(m)));
  R.route('/vote/:id', view((m, p) => voteProjectView(m, p)));

  R.route('/login', view((m) => loginView(m)));
  R.route('/signup', view((m) => signupView(m)));
  R.route('/onboard', view((m) => onboardView(m), { publicPage: true }));
  R.route('/forgot', view((m) => forgotView(m)));
  R.route('/reset', view((m) => resetView(m)));
  R.route('/account', view((m) => accountView(m)));

  R.route('/p/:id', view((m, p) => projectView(m, p)));
  R.route('/p/:id/submit', view((m, p) => submitView(m, p)));

  R.route('/s/:id', view((m, p) => submissionView(m, p)));
  R.route('/s/:id/edit', view((m, p) => editSubmissionView(m, p)));

  R.route('/admin', view((m) => adminView(m), { admin: true }));
  R.route('/admin/members', view((m) => membersView(m), { admin: true }));
  R.route('/admin/project/:id', view((m, p) => projectFormView(m, p), { admin: true }));
  R.route('/admin/material/:id', view((m, p) => materialFormView(m, p), { admin: true }));
  R.route('/admin/submissions/:projectId', view((m, p) => adminSubmissionsView(m, p), { admin: true }));
  R.route('/admin/roster/:projectId', view((m, p) => rosterView(m, p), { admin: true }));
  R.route('/admin/scores/:projectId', view((m, p) => campResultView(m, p), { admin: true }));

  R.route('/admin/attendance', view((m) => attendanceView(m), { admin: true }));
  R.route('/admin/attendance/roster', view((m) => attendanceRosterView(m), { admin: true }));
  R.route('/admin/attendance/sessions', view((m, p, q) => attendanceSessionsView(m, p, q), { admin: true }));
  R.route('/admin/attendance/students', view((m, p, q) => attendanceStudentsView(m, p, q), { admin: true }));

  R.setNotFound(view((m) => {
    m.innerHTML = `<section class="section"><div class="wrap">${emptyState({
      title: '페이지를 찾을 수 없습니다',
      body: '주소가 잘못되었거나 삭제된 항목입니다.',
      action: '<a class="btn btn--primary" href="#/">홈으로 돌아가기</a>',
    })}</div></section>`;
  }));

  R.beforeEach(() => {
    main.scrollTop = 0;
    window.scrollTo({ top: 0 });
  });

  R.afterEach((path) => {
    markActiveNav(path);
    renderAuthButtons();
    renderNavLinks();
    updateFrap(path);
    main.focus({ preventScroll: true });
  });
}

/* -------------------------------------------------------------- 부팅 -- */

async function boot() {
  $('#footYear').textContent = new Date().getFullYear();
  $('#footMeta').textContent = `저장소: ${STORAGE_LABEL[currentMode()]}`;
  document.title = CONFIG.siteName;

  setupDrawer();
  renderAuthButtons();
  renderNavLinks();
  registerRoutes();

  try {
    await initStore();
  } catch (e) {
    main.innerHTML = `<section class="section"><div class="wrap wrap--narrow">
      <div class="notice notice--err">
        <strong>저장소를 초기화하지 못했습니다.</strong><br>${esc(e.message)}
      </div>
    </div></section>`;
    return;
  }

  window.addEventListener('ah:auth', () => {
    renderAuthButtons();
    renderNavLinks();
    const path = R.currentPath();
    // 보는 도중 세션이 끊겼다면(만료·정지) 오류 대신 로그인 안내를 보여줍니다.
    if (!isSignedIn() && !PUBLIC_PATHS.has(path)) { signInWall(path); return; }
    // 홈은 로그인 여부에 따라 내용이 달라지므로 다시 그립니다.
    if (path === '/') R.resolve();
  });
  R.start();
}

boot();
