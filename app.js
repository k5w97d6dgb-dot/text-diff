/* 텍스트 비교기(Diff Checker) — 화면(DOM) 코드.
   calc.js(TextDiffCore)의 순수 diff 로직을 불러 씁니다.
   서버 전송·외부 라이브러리·쿠키·브라우저 저장소 없음.

   안전 원칙: 사용자 입력에서 나온 모든 글자는 textContent 와 DOM 노드 생성으로만
   화면에 넣는다. HTML 마크업 문자열을 DOM 에 주입하는 API 는 쓰지 않는다.
   (HTML 리포트 파일은 calc.js 가 별도 문자열로 만들며, 그 안에서 모든 사용자 텍스트를
   & < > " ' 다섯 글자 모두 이스케이프한다.) */
(function () {
  'use strict';

  var C = window.TextDiffCore;
  var $ = function (id) { return document.getElementById(id); };

  var state = {
    view: 'side',
    result: null,
    timer: null
  };
  var el = {};
  var toastTimer = null;

  function make(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function showToast(msg, isErr) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.toggle('err', !!isErr);
    el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 3200);
  }

  function fmt(n) {
    return C ? C.fmtNumber(n) : String(n);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function dateLabel() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function stamp() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' +
      pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }

  function currentOptions() {
    return {
      ignoreWhitespace: !!(el.optWhitespace && el.optWhitespace.checked),
      ignoreBlankLines: !!(el.optBlankLines && el.optBlankLines.checked),
      ignoreCase: !!(el.optCase && el.optCase.checked),
      normalizeNfc: !!(el.optNfc && el.optNfc.checked)
    };
  }

  function reportMeta() {
    return {
      title: '텍스트 비교 리포트',
      date: dateLabel(),
      leftName: '원본',
      rightName: '수정본'
    };
  }

  function updateCounts() {
    var left = el.leftInput ? el.leftInput.value : '';
    var right = el.rightInput ? el.rightInput.value : '';
    if (el.leftCount) {
      el.leftCount.textContent = fmt(C.countLines(left)) + '줄 · ' + fmt(left.length) + '자';
    }
    if (el.rightCount) {
      el.rightCount.textContent = fmt(C.countLines(right)) + '줄 · ' + fmt(right.length) + '자';
    }
  }

  /* ── 통계·상태 ─────────────────────────────────────────────────── */

  function setStats(s) {
    el.statAdded.textContent = fmt(s.added);
    el.statRemoved.textContent = fmt(s.removed);
    el.statChanged.textContent = fmt(s.changed);
    el.statSame.textContent = fmt(s.same);
  }

  function dashStats() {
    el.statAdded.textContent = '—';
    el.statRemoved.textContent = '—';
    el.statChanged.textContent = '—';
    el.statSame.textContent = '—';
  }

  function setActionsEnabled(enabled) {
    var btns = [el.copyUnifiedBtn, el.downloadDiffBtn, el.downloadTxtBtn, el.exportHtmlBtn];
    for (var i = 0; i < btns.length; i++) {
      if (btns[i]) btns[i].disabled = !enabled;
    }
  }

  function showEmptyMessage(node, text) {
    clear(node);
    node.appendChild(make('p', 'diff-empty', text));
  }

  /* ── 나란히 보기 ───────────────────────────────────────────────── */

  function appendSegments(parent, segments, changedTag) {
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (seg.changed) {
        parent.appendChild(make(changedTag, 'seg', seg.text));
      } else if (seg.text !== '') {
        parent.appendChild(document.createTextNode(seg.text));
      }
    }
  }

  function sideTextCell(side, row) {
    var text = side === 'left' ? row.leftText : row.rightText;
    var isMissing = text == null;
    var td = make('td', 'cell text cell-' + side);
    if (row.type === 'delete' || (row.type === 'change') && side === 'left') td.classList.add('is-del');
    if (row.type === 'insert' || (row.type === 'change') && side === 'right') td.classList.add('is-ins');
    if (isMissing) {
      td.classList.add('is-blank');
      return td;
    }
    if (row.type === 'change' && row.inline) {
      var segs = side === 'left' ? row.leftSegments : row.rightSegments;
      if (segs) {
        appendSegments(td, segs, side === 'left' ? 'del' : 'ins');
        return td;
      }
    }
    if (row.type === 'change' || (side === 'left' && row.type === 'delete') || (side === 'right' && row.type === 'insert')) {
      td.appendChild(make(side === 'left' ? 'del' : 'ins', 'seg-line', text));
    } else {
      td.appendChild(document.createTextNode(text));
    }
    return td;
  }

  function buildSideTable(res) {
    var table = make('table', 'diff-table diff-side-table');
    var colgroup = make('colgroup');
    var colClasses = ['col-no', 'col-text', 'col-no', 'col-text'];
    for (var c = 0; c < colClasses.length; c++) {
      colgroup.appendChild(make('col', colClasses[c]));
    }
    table.appendChild(colgroup);

    var thead = make('thead');
    var htr = make('tr');
    htr.appendChild(make('th', 'th-no', '#'));
    htr.appendChild(make('th', null, '원본'));
    htr.appendChild(make('th', 'th-no', '#'));
    htr.appendChild(make('th', null, '수정본'));
    thead.appendChild(htr);
    table.appendChild(thead);

    var tbody = make('tbody');
    for (var i = 0; i < res.rows.length; i++) {
      var row = res.rows[i];
      var tr = make('tr', 'diff-row is-' + row.type);
      tr.appendChild(make('td', 'no', row.leftNo != null ? String(row.leftNo) : ''));
      tr.appendChild(sideTextCell('left', row));
      tr.appendChild(make('td', 'no', row.rightNo != null ? String(row.rightNo) : ''));
      tr.appendChild(sideTextCell('right', row));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function renderSide(res) {
    clear(el.diffSide);
    if (!res.rows.length) {
      el.diffSide.appendChild(make('p', 'diff-empty', '비교할 텍스트가 없습니다. 위 두 입력창에 텍스트를 붙여넣어 주세요.'));
      return;
    }
    if (res.identical) {
      el.diffSide.appendChild(make('p', 'diff-same-note',
        '✓ 두 텍스트가 같습니다. 차이 0줄 · 비교한 줄 ' + fmt(res.stats.same) + '줄'));
    }
    el.diffSide.appendChild(buildSideTable(res));
  }

  /* ── 합쳐 보기(Unified) ────────────────────────────────────────── */

  function unifiedRowsFor(rows) {
    var entries = [];
    var i = 0;
    while (i < rows.length) {
      var r = rows[i];
      if (r.type === 'equal') {
        entries.push({ sign: ' ', text: r.leftText, oldNo: r.leftNo, newNo: r.rightNo, inline: null, side: null });
        i++;
      } else if (r.type === 'change') {
        var j = i;
        while (j < rows.length && rows[j].type === 'change') j++;
        var k;
        for (k = i; k < j; k++) {
          entries.push({ sign: '-', text: rows[k].leftText, oldNo: rows[k].leftNo, newNo: null, side: 'left',
            inline: rows[k].inline ? rows[k].leftSegments : null });
        }
        for (k = i; k < j; k++) {
          entries.push({ sign: '+', text: rows[k].rightText, oldNo: null, newNo: rows[k].rightNo, side: 'right',
            inline: rows[k].inline ? rows[k].rightSegments : null });
        }
        i = j;
      } else if (r.type === 'delete') {
        entries.push({ sign: '-', text: r.leftText, oldNo: r.leftNo, newNo: null, inline: null, side: 'left' });
        i++;
      } else if (r.type === 'insert') {
        entries.push({ sign: '+', text: r.rightText, oldNo: null, newNo: r.rightNo, inline: null, side: 'right' });
        i++;
      } else {
        i++;
      }
    }
    return entries;
  }

  function buildUnifiedTable(res) {
    var table = make('table', 'diff-table diff-unified-table');
    var colgroup = make('colgroup');
    var colClasses = ['col-no', 'col-no', 'col-sign', 'col-text'];
    for (var c = 0; c < colClasses.length; c++) {
      colgroup.appendChild(make('col', colClasses[c]));
    }
    table.appendChild(colgroup);

    var thead = make('thead');
    var htr = make('tr');
    var thOld = make('th', 'th-no', '#');
    thOld.setAttribute('title', '원본 줄 번호');
    var thNew = make('th', 'th-no', '#');
    thNew.setAttribute('title', '수정본 줄 번호');
    var thSign = make('th', 'th-sign', '±');
    thSign.setAttribute('title', '공백=동일 · −=삭제 · +=추가');
    htr.appendChild(thOld);
    htr.appendChild(thNew);
    htr.appendChild(thSign);
    htr.appendChild(make('th', null, '내용 (Unified diff)'));
    thead.appendChild(htr);
    table.appendChild(thead);

    var entries = unifiedRowsFor(res.rows);
    var tbody = make('tbody');
    for (var i = 0; i < entries.length; i++) {
      var en = entries[i];
      var kind = en.sign === ' ' ? 'equal' : (en.sign === '-' ? 'del' : 'ins');
      var tr = make('tr', 'diff-row u-' + kind);
      tr.appendChild(make('td', 'no', en.oldNo != null ? String(en.oldNo) : ''));
      tr.appendChild(make('td', 'no', en.newNo != null ? String(en.newNo) : ''));
      tr.appendChild(make('td', 'sign', en.sign));
      var td = make('td', 'cell text cell-' + (en.side || 'eq'));
      if (en.inline) {
        appendSegments(td, en.inline, en.sign === '-' ? 'del' : 'ins');
      } else if (en.sign === '-') {
        td.appendChild(make('del', 'seg-line', en.text));
      } else if (en.sign === '+') {
        td.appendChild(make('ins', 'seg-line', en.text));
      } else {
        td.appendChild(document.createTextNode(en.text));
      }
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function renderUnified(res) {
    clear(el.diffUnified);
    if (!res.rows.length) {
      el.diffUnified.appendChild(make('p', 'diff-empty', '비교할 텍스트가 없습니다. 위 두 입력창에 텍스트를 붙여넣어 주세요.'));
      return;
    }
    if (res.identical) {
      el.diffUnified.appendChild(make('p', 'diff-same-note',
        '✓ 두 텍스트가 같습니다. 차이 0줄 · 비교한 줄 ' + fmt(res.stats.same) + '줄'));
    }
    el.diffUnified.appendChild(buildUnifiedTable(res));
  }

  function renderView(res) {
    if (!res || !res.ok) return;
    if (state.view === 'side') renderSide(res);
    else renderUnified(res);
  }

  function applyView() {
    var isSide = state.view === 'side';
    if (el.viewSideBtn) {
      el.viewSideBtn.classList.toggle('is-active', isSide);
      el.viewSideBtn.setAttribute('aria-pressed', isSide ? 'true' : 'false');
    }
    if (el.viewUnifiedBtn) {
      el.viewUnifiedBtn.classList.toggle('is-active', !isSide);
      el.viewUnifiedBtn.setAttribute('aria-pressed', isSide ? 'false' : 'true');
    }
    if (el.panelSide) el.panelSide.hidden = !isSide;
    if (el.panelUnified) el.panelUnified.hidden = isSide;
  }

  function setView(view) {
    state.view = view === 'unified' ? 'unified' : 'side';
    applyView();
    if (state.result && state.result.ok) renderView(state.result);
  }

  /* ── 메인 렌더 ─────────────────────────────────────────────────── */

  function showTooLarge(res) {
    el.errorBox.hidden = false;
    el.errorTitle.textContent = '입력 상한 초과 — 비교를 중단했습니다';
    el.errorDetail.textContent = res.message;
    dashStats();
    el.resultMeta.textContent = '입력 상한 초과 — 비교를 중단했습니다';
    setInlineLimitNote(null);
    setActionsEnabled(false);
    var msg = '입력이 너무 커서 비교를 멈췄습니다. 각 입력 칸은 최대 3,000줄 · 200,000자까지이며, 두 칸 합산 최대 6,000줄(400,000자)입니다. 줄이거나 나눠서 비교해 주세요.';
    showEmptyMessage(el.diffSide, msg);
    showEmptyMessage(el.diffUnified, msg);
  }

  /* 인라인 글자 강조 생략 안내: 총량 상한(50,000자) 초과 줄 · 두 줄 합 2,000 grapheme 초과 긴 줄 */
  function setInlineLimitNote(res) {
    if (!el.inlineLimitNote) return;
    if (res && res.ok && res.inlineLimited) {
      var skipped = res.inlineSkipped || 0;
      var longLines = res.inlineLongLines || 0;
      var parts = [];
      if (skipped > 0) {
        parts.push('인라인 글자 강조는 두 입력을 합쳐 총 ' +
          fmt(res.inlineMaxTotalChars || 50000) + '자까지만 표시합니다. 상한을 넘는 변경 줄 ' +
          fmt(skipped) + '줄은 줄 단위 변경으로만 표시했습니다.');
      }
      if (longLines > 0) {
        parts.push('두 줄을 합쳐 ' + fmt(res.inlineMaxGraphemes || 2000) +
          ' grapheme을 넘는 긴 줄 ' + fmt(longLines) + '줄은 글자 단위 강조를 생략하고 줄 전체를 변경으로 표시했습니다.');
      }
      el.inlineLimitNote.hidden = false;
      el.inlineLimitNote.textContent = parts.join(' ');
    } else {
      el.inlineLimitNote.hidden = true;
      el.inlineLimitNote.textContent = '';
    }
  }

  function render() {
    if (!C) return;
    var left = el.leftInput ? el.leftInput.value : '';
    var right = el.rightInput ? el.rightInput.value : '';
    updateCounts();

    var res = C.compare(left, right, currentOptions());
    state.result = res;

    if (!res.ok) {
      showTooLarge(res);
      return;
    }

    el.errorBox.hidden = true;
    setStats(res.stats);
    setInlineLimitNote(res);

    var bothEmpty = left === '' && right === '';
    if (bothEmpty) {
      el.resultMeta.textContent = '비교할 텍스트가 없습니다';
    } else if (res.identical) {
      el.resultMeta.textContent = '차이 없음 · 동일 ' + fmt(res.stats.same) + '줄';
    } else {
      el.resultMeta.textContent = '차이 ' + fmt(res.stats.added + res.stats.removed + res.stats.changed) +
        '줄 · 원본 ' + fmt(res.stats.leftLines) + '줄 → 수정본 ' + fmt(res.stats.rightLines) + '줄';
    }
    setActionsEnabled(!bothEmpty);
    renderView(res);
  }

  function scheduleRender() {
    updateCounts();
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(function () {
      state.timer = null;
      render();
    }, 160);
  }

  function renderNow() {
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    render();
  }

  /* ── 복사·저장 ─────────────────────────────────────────────────── */

  function copyByFallback(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function doCopyUnified() {
    var res = state.result;
    if (!res || !res.ok || !el.leftInput.value && !el.rightInput.value) {
      showToast('복사할 비교 결과가 없습니다.', true);
      return;
    }
    var text = res.unified || '';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast('Unified 텍스트 ' + fmt(text.length) + '자를 복사했습니다.');
      }, function () {
        if (copyByFallback(text)) showToast('Unified 텍스트 ' + fmt(text.length) + '자를 복사했습니다.');
        else showToast('복사에 실패했습니다. 결과 표를 직접 선택해 복사해 주세요.', true);
      });
    } else if (copyByFallback(text)) {
      showToast('Unified 텍스트 ' + fmt(text.length) + '자를 복사했습니다.');
    } else {
      showToast('복사에 실패했습니다. 결과 표를 직접 선택해 복사해 주세요.', true);
    }
  }

  function downloadText(filename, text, mime) {
    var blob = new Blob([text], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    showToast(filename + ' 저장을 시작했습니다.');
  }

  function hasResult() {
    var res = state.result;
    return !!(res && res.ok && (el.leftInput.value !== '' || el.rightInput.value !== ''));
  }

  function doDownloadDiff() {
    if (!hasResult()) { showToast('저장할 비교 결과가 없습니다.', true); return; }
    downloadText('text-diff-' + stamp() + '.diff', state.result.unified || '', 'text/x-diff;charset=utf-8');
  }

  function doDownloadTxt() {
    if (!hasResult()) { showToast('저장할 비교 결과가 없습니다.', true); return; }
    var text = C.buildTextReport(state.result, reportMeta());
    downloadText('text-diff-' + stamp() + '.txt', text, 'text/plain;charset=utf-8');
  }

  function doExportHtml() {
    if (!hasResult()) { showToast('저장할 비교 결과가 없습니다.', true); return; }
    var html = C.buildHtmlReport(state.result, reportMeta());
    downloadText('text-diff-report-' + stamp() + '.html', html, 'text/html;charset=utf-8');
  }

  /* ── 입력 버튼 ─────────────────────────────────────────────────── */

  function loadSample(name, label) {
    var sample = C.getSample(name);
    el.leftInput.value = sample.left;
    el.rightInput.value = sample.right;
    renderNow();
    showToast(label + ' 예시를 불러왔습니다.');
  }

  function doSwap() {
    var tmp = el.leftInput.value;
    el.leftInput.value = el.rightInput.value;
    el.rightInput.value = tmp;
    renderNow();
    showToast('원본과 수정본을 바꿨습니다.');
  }

  function doClear() {
    el.leftInput.value = '';
    el.rightInput.value = '';
    renderNow();
    if (el.leftInput.focus) el.leftInput.focus();
    showToast('두 입력을 모두 지웠습니다.');
  }

  /* ── 초기화 ─────────────────────────────────────────────────────── */

  function init() {
    el.leftInput = $('leftInput');
    el.rightInput = $('rightInput');
    el.leftCount = $('leftCount');
    el.rightCount = $('rightCount');
    el.sampleDocBtn = $('sampleDocBtn');
    el.sampleJsonBtn = $('sampleJsonBtn');
    el.swapBtn = $('swapBtn');
    el.clearBtn = $('clearBtn');
    el.optWhitespace = $('optWhitespace');
    el.optBlankLines = $('optBlankLines');
    el.optCase = $('optCase');
    el.optNfc = $('optNfc');
    /* 한글 정규화(NFC)는 기본 켬 — HTML checked 속성을 초기 상태로 반영 */
    if (el.optNfc && el.optNfc.getAttribute && el.optNfc.getAttribute('checked') !== null) {
      el.optNfc.checked = true;
    }
    el.inlineLimitNote = $('inlineLimitNote');
    el.viewSideBtn = $('viewSideBtn');
    el.viewUnifiedBtn = $('viewUnifiedBtn');
    el.errorBox = $('errorBox');
    el.errorTitle = $('errorTitle');
    el.errorDetail = $('errorDetail');
    el.statAdded = $('statAdded');
    el.statRemoved = $('statRemoved');
    el.statChanged = $('statChanged');
    el.statSame = $('statSame');
    el.resultMeta = $('resultMeta');
    el.copyUnifiedBtn = $('copyUnifiedBtn');
    el.downloadDiffBtn = $('downloadDiffBtn');
    el.downloadTxtBtn = $('downloadTxtBtn');
    el.exportHtmlBtn = $('exportHtmlBtn');
    el.panelSide = $('panelSide');
    el.panelUnified = $('panelUnified');
    el.diffSide = $('diffSide');
    el.diffUnified = $('diffUnified');
    el.themeToggle = $('themeToggle');
    el.toast = $('toast');
    el.year = $('year');

    if (el.year) el.year.textContent = String(new Date().getFullYear());
    if (!C) {
      if (el.resultMeta) el.resultMeta.textContent = '스크립트를 불러오지 못했습니다. 페이지를 새로 고쳐 주세요.';
      return;
    }

    if (el.leftInput) el.leftInput.addEventListener('input', scheduleRender);
    if (el.rightInput) el.rightInput.addEventListener('input', scheduleRender);

    var opts = [el.optWhitespace, el.optBlankLines, el.optCase, el.optNfc];
    for (var i = 0; i < opts.length; i++) {
      if (opts[i]) opts[i].addEventListener('change', renderNow);
    }

    if (el.viewSideBtn) el.viewSideBtn.addEventListener('click', function () { setView('side'); });
    if (el.viewUnifiedBtn) el.viewUnifiedBtn.addEventListener('click', function () { setView('unified'); });
    if (el.sampleDocBtn) el.sampleDocBtn.addEventListener('click', function () { loadSample('doc', '문서'); });
    if (el.sampleJsonBtn) el.sampleJsonBtn.addEventListener('click', function () { loadSample('json', 'JSON'); });
    if (el.swapBtn) el.swapBtn.addEventListener('click', doSwap);
    if (el.clearBtn) el.clearBtn.addEventListener('click', doClear);
    if (el.copyUnifiedBtn) el.copyUnifiedBtn.addEventListener('click', doCopyUnified);
    if (el.downloadDiffBtn) el.downloadDiffBtn.addEventListener('click', doDownloadDiff);
    if (el.downloadTxtBtn) el.downloadTxtBtn.addEventListener('click', doDownloadTxt);
    if (el.exportHtmlBtn) el.exportHtmlBtn.addEventListener('click', doExportHtml);

    if (el.themeToggle) {
      el.themeToggle.addEventListener('click', function () {
        var root = document.documentElement;
        var dark = root.getAttribute('data-theme') === 'dark';
        if (!root.getAttribute('data-theme')) {
          dark = typeof window !== 'undefined' && window.matchMedia &&
            window.matchMedia('(prefers-color-scheme: dark)').matches;
        }
        root.setAttribute('data-theme', dark ? 'light' : 'dark');
        el.themeToggle.setAttribute('aria-label', (dark ? '라이트' : '다크') + ' 테마로 전환');
      });
    }

    /* 첫 화면: 문서 예시를 불러와 바로 비교 결과를 보여 준다. */
    var sample = C.getSample('doc');
    if (el.leftInput) el.leftInput.value = sample.left;
    if (el.rightInput) el.rightInput.value = sample.right;
    applyView();
    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
