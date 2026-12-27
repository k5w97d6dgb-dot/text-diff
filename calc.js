/* 텍스트 비교기(Diff Checker) — 순수 diff 로직 (DOM 의존 0).
   브라우저에서는 <script src="calc.js"> 로 먼저 불러 `TextDiffCore` 전역을 만들고,
   Node 에서는 require('./calc.js') 로 그대로 테스트한다(외부 의존성 없음).

   100% 브라우저 로컬 처리. 서버 전송·외부 라이브러리·쿠키·브라우저 저장소 없음.

   - 줄 단위 비교: Myers O((N+M)·D) diff. 전체 LCS 2차원 표를 만들지 않고
     중간 스네이크(bisect)로 범위를 반으로 나눠 선형 메모리로 계산한다.
   - 입력 상한: 한쪽 입력이 3,000줄 또는 200,000자를 넘으면 즉시
     { error: 'TOO_LARGE', message: '입력이 너무 큽니다...' } 를 반환한다.
   - 바뀐 줄 안 글자 강조: 같은 개수로 대응하는 삭제·추가 묶음(1:1 포함)에서
     Intl.Segmenter('ko', { granularity: 'grapheme' }) 로 글자를 나눠(미지원 시 [...str]
     코드 포인트 폴백) Myers diff 로 바뀐 글자 구간만 골라 낸다.
     "사과가 맛있다" → "사과는 맛있다" 이면 '가'↔'는'만 강조된다.
   - 줄바꿈 정규화: 비교 전 \r\n·\r 를 \n 으로 맞춘다(윈도우에서 붙여넣은 글도 같은 줄로 비교).
     줄 내용은 원문 그대로 유지한다.
   - 옵션: 공백 무시(연속 공백·앞뒤 공백) · 빈 줄 무시 · 대소문자 무시 ·
     한글 정규화(NFC, 기본 켬 — 비교 키에만 적용하고 화면·저장본은 원문 유지).
   - 인라인 강조는 단일 줄 쌍 두 줄 합 2,000 grapheme 을 넘으면(긴 줄, row.longLine)
     글자 단위 강조를 생략하고 줄 전체를 변경으로 표시하며,
     전체 인라인 강조 대상 합이 50,000자(INLINE_MAX_TOTAL_CHARS)를 넘으면 남은 줄은
     줄 단위 변경으로만 표시한다. 두 생략을 모두 합쳐 inlineLimited 로 알리고
     (inlineSkipped · inlineLongLines), 공백 무시 ON 에서는 접힌 공백을 원문 grapheme
     범위에 매핑해 실제 의미가 바뀐 글자만 변경으로 강조한다.
   - 내보내기: Unified diff 텍스트(문맥 3줄), 텍스트 리포트, HTML 리포트.
     HTML 리포트는 모든 사용자 텍스트·이름·제목을 &, <, >, ", ' 다섯 글자 모두
     이스케이프한 뒤 조립한다(원문을 태그로 해석하지 않는다). */
var TextDiffCore = (function () {
  'use strict';

  var MAX_LINES = 3000; /* 입력 칸별 기준 */
  var MAX_CHARS = 200000; /* 입력 칸별 기준 */
  var COMBINED_MAX_LINES = MAX_LINES * 2; /* 두 칸 합산 최대 6,000줄 */
  var COMBINED_MAX_CHARS = MAX_CHARS * 2; /* 두 칸 합산 최대 400,000자 */
  var INLINE_MAX_GRAPHEMES = 2000; /* 아주 긴 줄은 인라인 강조를 생략해 탭 멈춤 방지 */
  var INLINE_MAX_TOTAL_CHARS = 50000; /* 전체 인라인 강조 대상 합 상한(초과 시 남은 줄은 줄 단위 변경만) */
  var TOO_LARGE_PREFIX = '입력이 너무 큽니다.';
  var SIDE_LABEL = { left: '원본', right: '수정본' };

  /* ── 입력 정리 ─────────────────────────────────────────────────── */

  function toText(value) {
    return value == null ? '' : String(value);
  }

  /* 비교 전 줄바꿈 통일: \r\n(윈도우)·\r(옛 맥) → \n. 줄 내용 자체는 바꾸지 않는다. */
  function normalizeNewlines(value) {
    return toText(value).replace(/\r\n?/g, '\n');
  }

  /* 비교 키 전용 NFC 정규화(화면·저장본 원문은 건드리지 않는다). */
  function nfc(value) {
    var s = toText(value);
    if (typeof s.normalize !== 'function') return s;
    try { return s.normalize('NFC'); } catch (e) { return s; }
  }

  function splitLines(text) {
    var s = normalizeNewlines(text);
    if (s === '') return [];
    var lines = s.split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  function countLines(text) {
    return splitLines(text).length;
  }

  function normalizeOptions(options) {
    options = options || {};
    return {
      ignoreWhitespace: !!options.ignoreWhitespace,
      ignoreBlankLines: !!options.ignoreBlankLines,
      ignoreCase: !!options.ignoreCase,
      normalizeNfc: options.normalizeNfc !== false /* 기본 켬 */
    };
  }

  function normalizeKey(line, options) {
    var s = options.normalizeNfc ? nfc(line) : toText(line);
    if (options.ignoreWhitespace) s = s.replace(/\s+/g, ' ').trim();
    if (options.ignoreCase) s = s.toLowerCase();
    return s;
  }

  function optionSummary(options) {
    var o = normalizeOptions(options);
    return '공백 무시 ' + (o.ignoreWhitespace ? '켬' : '끔') +
      ' · 빈 줄 무시 ' + (o.ignoreBlankLines ? '켬' : '끔') +
      ' · 대소문자 무시 ' + (o.ignoreCase ? '켬' : '끔') +
      ' · 한글 정규화(NFC) ' + (o.normalizeNfc ? '켬' : '끔');
  }

  function limitError(side, lines, chars) {
    var message = TOO_LARGE_PREFIX + ' ' + SIDE_LABEL[side] + ' 입력이 ' +
      fmtNumber(lines) + '줄 · ' + fmtNumber(chars) + '자입니다. ' +
      '입력 상한은 칸별 기준으로, 각 입력 칸마다 최대 ' + fmtNumber(MAX_LINES) + '줄 · ' +
      fmtNumber(MAX_CHARS) + '자까지 비교할 수 있습니다(두 칸 합산 최대 ' +
      fmtNumber(COMBINED_MAX_LINES) + '줄 · ' + fmtNumber(COMBINED_MAX_CHARS) +
      '자). 줄이거나 나눠서 비교해 주세요.';
    return {
      ok: false,
      error: 'TOO_LARGE',
      message: message,
      side: side,
      lines: lines,
      chars: chars,
      limits: {
        perFieldLines: MAX_LINES,
        perFieldChars: MAX_CHARS,
        combinedMaxLines: COMBINED_MAX_LINES,
        combinedMaxChars: COMBINED_MAX_CHARS
      }
    };
  }

  function prepareLines(rawLines, options) {
    var out = [];
    for (var i = 0; i < rawLines.length; i++) {
      var text = rawLines[i];
      if (options.ignoreBlankLines && text.trim() === '') continue;
      out.push({
        text: text,
        no: out.length + 1,
        key: normalizeKey(text, options)
      });
    }
    return out;
  }

  /* ── Myers diff (중간 스네이크 분할 · 선형 메모리) ───────────────── */

  function findSplit(a, aLo, aHi, b, bLo, bHi) {
    var n = aHi - aLo;
    var m = bHi - bLo;
    var maxD = Math.ceil((n + m) / 2);
    if (maxD <= 0) return null;
    var vOffset = maxD;
    var vLen = 2 * maxD + 2;
    var v1 = new Int32Array(vLen);
    var v2 = new Int32Array(vLen);
    v1.fill(-1);
    v2.fill(-1);
    v1[vOffset + 1] = 0;
    v2[vOffset + 1] = 0;
    var delta = n - m;
    var front = (delta % 2) !== 0;
    var k1start = 0, k1end = 0, k2start = 0, k2end = 0;

    for (var d = 0; d < maxD; d++) {
      /* 정방향: (0,0) → 끝 */
      for (var k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
        var k1o = vOffset + k1;
        var x1;
        if (k1 === -d || (k1 !== d && v1[k1o - 1] < v1[k1o + 1])) {
          x1 = v1[k1o + 1];
        } else {
          x1 = v1[k1o - 1] + 1;
        }
        var y1 = x1 - k1;
        while (x1 < n && y1 < m && a[aLo + x1] === b[bLo + y1]) { x1++; y1++; }
        v1[k1o] = x1;
        if (x1 > n) {
          k1end += 2;
        } else if (y1 > m) {
          k1start += 2;
        } else if (front) {
          var k2o = vOffset + delta - k1;
          if (k2o >= 0 && k2o < vLen && v2[k2o] !== -1) {
            var x2 = n - v2[k2o];
            if (x1 >= x2) return { x: x1, y: y1 };
          }
        }
      }
      /* 역방향: (n,m) → 시작 */
      for (var k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
        var k2o2 = vOffset + k2;
        var xb;
        if (k2 === -d || (k2 !== d && v2[k2o2 - 1] < v2[k2o2 + 1])) {
          xb = v2[k2o2 + 1];
        } else {
          xb = v2[k2o2 - 1] + 1;
        }
        var yb = xb - k2;
        while (xb < n && yb < m && a[aHi - 1 - xb] === b[bHi - 1 - yb]) { xb++; yb++; }
        v2[k2o2] = xb;
        if (xb > n) {
          k2end += 2;
        } else if (yb > m) {
          k2start += 2;
        } else if (!front) {
          var k1o2 = vOffset + delta - k2;
          if (k1o2 >= 0 && k1o2 < vLen && v1[k1o2] !== -1) {
            var xf = v1[k1o2];
            var yf = xf - (k1o2 - vOffset);
            var xf2 = n - xb;
            if (xf >= xf2) return { x: xf, y: yf };
          }
        }
      }
    }
    return null;
  }

  function emitBlock(list, type, aStart, bStart, count) {
    if (count <= 0) return;
    var last = list.length ? list[list.length - 1] : null;
    if (last && last.type === type) {
      if (type === 'equal' && last.aStart + last.count === aStart && last.bStart + last.count === bStart) {
        last.count += count;
        return;
      }
      if (type === 'delete' && last.aStart + last.count === aStart) {
        last.count += count;
        return;
      }
      if (type === 'insert' && last.bStart + last.count === bStart) {
        last.count += count;
        return;
      }
    }
    list.push({ type: type, aStart: aStart, bStart: bStart, count: count });
  }

  /* 같은 등호 구간 사이의 삭제·추가는 항상 '삭제 먼저, 추가 나중'으로 정리한다. */
  function canonicalize(blocks) {
    var out = [];
    var i = 0;
    while (i < blocks.length) {
      if (blocks[i].type === 'equal') {
        emitBlock(out, 'equal', blocks[i].aStart, blocks[i].bStart, blocks[i].count);
        i++;
        continue;
      }
      var aStart = blocks[i].aStart;
      var bStart = blocks[i].bStart;
      var delCount = 0;
      var insCount = 0;
      while (i < blocks.length && blocks[i].type !== 'equal') {
        if (blocks[i].type === 'delete') delCount += blocks[i].count;
        else insCount += blocks[i].count;
        i++;
      }
      if (delCount > 0) emitBlock(out, 'delete', aStart, bStart, delCount);
      if (insCount > 0) emitBlock(out, 'insert', aStart + delCount, bStart, insCount);
    }
    return out;
  }

  function diffBlocks(a, b) {
    var raw = [];
    var stack = [{ aLo: 0, aHi: a.length, bLo: 0, bHi: b.length }];
    while (stack.length) {
      var t = stack.pop();
      if (t.type === 'equal') {
        emitBlock(raw, 'equal', t.aStart, t.bStart, t.count);
        continue;
      }
      var aLo = t.aLo, aHi = t.aHi, bLo = t.bLo, bHi = t.bHi;

      var prefix = 0;
      while (aLo + prefix < aHi && bLo + prefix < bHi && a[aLo + prefix] === b[bLo + prefix]) prefix++;
      if (prefix > 0) {
        emitBlock(raw, 'equal', aLo, bLo, prefix);
        aLo += prefix;
        bLo += prefix;
      }
      var suffix = 0;
      while (aHi - 1 - suffix >= aLo && bHi - 1 - suffix >= bLo &&
             a[aHi - 1 - suffix] === b[bHi - 1 - suffix]) suffix++;
      if (suffix > 0) { aHi -= suffix; bHi -= suffix; }

      var n = aHi - aLo;
      var m = bHi - bLo;
      if (n === 0 && m === 0) {
        /* 같은 줄만 남음 */
      } else if (n === 0) {
        emitBlock(raw, 'insert', aLo, bLo, m);
      } else if (m === 0) {
        emitBlock(raw, 'delete', aLo, bLo, n);
      } else if (n === 1 && m === 1) {
        emitBlock(raw, 'delete', aLo, bLo, 1);
        emitBlock(raw, 'insert', aLo, bLo, 1);
      } else {
        var split = findSplit(a, aLo, aHi, b, bLo, bHi);
        if (!split || (split.x <= 0 && split.y <= 0) || (split.x >= n && split.y >= m)) {
          emitBlock(raw, 'delete', aLo, bLo, n);
          emitBlock(raw, 'insert', aLo, bLo, m);
        } else {
          if (suffix > 0) stack.push({ type: 'equal', aStart: aHi, bStart: bHi, count: suffix });
          stack.push({ aLo: aLo + split.x, aHi: aHi, bLo: bLo + split.y, bHi: bHi });
          stack.push({ aLo: aLo, aHi: aLo + split.x, bLo: bLo, bHi: bLo + split.y });
          continue;
        }
      }
      if (suffix > 0) emitBlock(raw, 'equal', aHi, bHi, suffix);
    }
    return canonicalize(raw);
  }

  /* ── 글자(grapheme) 단위 인라인 비교 ─────────────────────────────── */

  var graphemeSegmenter = null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      graphemeSegmenter = new Intl.Segmenter('ko', { granularity: 'grapheme' });
    }
  } catch (e) {
    graphemeSegmenter = null;
  }

  function codePointSplit(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
        var d = str.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) {
          out.push(str.slice(i, i + 2));
          i++;
          continue;
        }
      }
      out.push(str.charAt(i));
    }
    return out;
  }

  function segmentGraphemes(str) {
    var s = toText(str);
    if (s === '') return [];
    if (graphemeSegmenter && typeof Array.from === 'function') {
      try {
        var arr = Array.from(graphemeSegmenter.segment(s));
        var out = [];
        for (var i = 0; i < arr.length; i++) out.push(arr[i].segment);
        return out;
      } catch (e) { /* 아래 코드 포인트 폴백 */ }
    }
    return codePointSplit(s);
  }

  function pushSegment(list, text, changed) {
    if (text === '') return;
    var last = list.length ? list[list.length - 1] : null;
    if (last && last.changed === changed) {
      last.text += text;
      return;
    }
    list.push({ text: text, changed: changed });
  }

  function isWhitespaceGrapheme(g) {
    return /^\s+$/.test(g);
  }

  /* 원문 grapheme 배열 → 비교 키 단위 배열(정규화 인덱스 ↔ 원문 인덱스 매핑).
     각 단위는 정규화된 비교 키(key)와 원문 grapheme 범위 [start, end)를 가진다.
     공백 무시 ON이면 normalizeKey 와 같은 규칙으로 연속 공백을 키 ' ' 하나로 접고
     앞뒤 공백은 키에서 뺀다. 키에서 빠진 앞뒤 공백 grapheme 은 어느 단위에도 속하지
     않으므로 changed 판정이 false 로 남아 원문 그대로(강조 없음) 표시된다. */
  function buildInlineUnits(graphemes, options) {
    var ignoreWhitespace = !!(options && options.ignoreWhitespace);
    var ignoreCase = !!(options && options.ignoreCase);
    var normalizeNfc = !(options && options.normalizeNfc === false); /* 기본 켬 */
    var units = [];
    var i = 0;
    while (i < graphemes.length) {
      var g = graphemes[i];
      if (ignoreWhitespace && isWhitespaceGrapheme(g)) {
        var j = i;
        while (j < graphemes.length && isWhitespaceGrapheme(graphemes[j])) j++;
        var leading = units.length === 0;
        var trailing = j >= graphemes.length;
        if (!leading && !trailing) units.push({ key: ' ', start: i, end: j });
        i = j;
        continue;
      }
      var k = normalizeNfc ? nfc(g) : g;
      if (ignoreCase) k = k.toLowerCase();
      units.push({ key: k, start: i, end: i + 1 });
      i++;
    }
    return units;
  }

  /* changed 표시가 같은 원문 grapheme 끼리 이어 붙여 세그먼트로 만든다. */
  function pushOriginalSegments(out, graphemes, changedFlags) {
    var start = 0;
    for (var i = 1; i <= graphemes.length; i++) {
      if (i === graphemes.length || changedFlags[i] !== changedFlags[start]) {
        pushSegment(out, graphemes.slice(start, i).join(''), changedFlags[start]);
        start = i;
      }
    }
  }

  function markChangedUnits(units, start, count, changedFlags) {
    for (var u = start; u < start + count; u++) {
      for (var g = units[u].start; g < units[u].end; g++) changedFlags[g] = true;
    }
  }

  function inlineSegments(oldText, newText, options) {
    var a = segmentGraphemes(oldText);
    var b = segmentGraphemes(newText);
    var left = [];
    var right = [];
    if (a.length === 0 && b.length === 0) return { left: left, right: right, inline: false };
    if (a.length + b.length > INLINE_MAX_GRAPHEMES) {
      /* 너무 긴 줄: 탭 멈춤을 막기 위해 줄 전체를 바뀐 부분으로 표시 */
      pushSegment(left, a.join(''), true);
      pushSegment(right, b.join(''), true);
      return { left: left, right: right, inline: false };
    }
    /* 정규화(공백 접기·대소문자·NFC)된 키 단위로 diff 하고,
       바뀐 키 단위가 덮는 원문 grapheme 범위만 changed 로 표시한다. */
    var unitsA = buildInlineUnits(a, options);
    var unitsB = buildInlineUnits(b, options);
    var keyA = new Array(unitsA.length);
    var keyB = new Array(unitsB.length);
    var i;
    for (i = 0; i < unitsA.length; i++) keyA[i] = unitsA[i].key;
    for (i = 0; i < unitsB.length; i++) keyB[i] = unitsB[i].key;

    var blocks = diffBlocks(keyA, keyB);
    var changedA = new Array(a.length);
    var changedB = new Array(b.length);
    for (i = 0; i < a.length; i++) changedA[i] = false;
    for (i = 0; i < b.length; i++) changedB[i] = false;
    for (var k = 0; k < blocks.length; k++) {
      var blk = blocks[k];
      if (blk.type === 'delete') markChangedUnits(unitsA, blk.aStart, blk.count, changedA);
      else if (blk.type === 'insert') markChangedUnits(unitsB, blk.bStart, blk.count, changedB);
    }
    pushOriginalSegments(left, a, changedA);
    pushOriginalSegments(right, b, changedB);
    return { left: left, right: right, inline: true };
  }

  /* ── 행(row) 만들기 + 통계 ──────────────────────────────────────── */

  function buildRows(blocks, leftLines, rightLines, options) {
    var rows = [];
    var stats = { added: 0, removed: 0, changed: 0, same: 0 };
    var inlineChars = 0; /* 인라인 강조를 시도한 두 줄 글자 수 합 */
    var inlineSkipped = 0; /* 총량 상한(50,000자) 초과로 인라인 강조를 생략한 변경 줄 수 */
    var inlineLongLines = 0; /* 두 줄 합 2,000 grapheme 초과(row.longLine)로 글자 단위 강조를 생략한 변경 줄 수 */
    var i = 0;
    while (i < blocks.length) {
      var blk = blocks[i];
      if (blk.type === 'equal') {
        for (var e = 0; e < blk.count; e++) {
          var l = leftLines[blk.aStart + e];
          var r = rightLines[blk.bStart + e];
          rows.push({
            type: 'equal',
            leftNo: l.no, rightNo: r.no,
            leftText: l.text, rightText: r.text
          });
          stats.same++;
        }
        i++;
        continue;
      }
      if (blk.type === 'delete') {
        var ins = (i + 1 < blocks.length && blocks[i + 1].type === 'insert') ? blocks[i + 1] : null;
        var k = blk.count;
        var m = ins ? ins.count : 0;
        var pairs = Math.min(k, m);
        var sameCount = !!(ins && k === m);
        var p;
        for (p = 0; p < pairs; p++) {
          var ll = leftLines[blk.aStart + p];
          var rr = rightLines[ins.bStart + p];
          var row = {
            type: 'change',
            leftNo: ll.no, rightNo: rr.no,
            leftText: ll.text, rightText: rr.text,
            inline: false
          };
          if (sameCount) {
            var inlineCost = ll.text.length + rr.text.length;
            if (inlineChars + inlineCost > INLINE_MAX_TOTAL_CHARS) {
              /* 전체 인라인 강조 총량 상한 초과: 이 줄부터는 줄 단위 변경만 표시 */
              row.inline = false;
              row.inlineSkipped = true;
              inlineSkipped++;
            } else {
              inlineChars += inlineCost;
              var seg = inlineSegments(ll.text, rr.text, options);
              row.leftSegments = seg.left;
              row.rightSegments = seg.right;
              row.inline = true;
              if (!seg.inline) {
                row.longLine = true; /* 단일 줄 쌍 2,000 grapheme 초과 → 줄 전체 강조 */
                inlineLongLines++;
              }
            }
          }
          rows.push(row);
          stats.changed++;
        }
        for (p = pairs; p < k; p++) {
          var dl = leftLines[blk.aStart + p];
          rows.push({
            type: 'delete',
            leftNo: dl.no, rightNo: null,
            leftText: dl.text, rightText: null
          });
          stats.removed++;
        }
        for (p = pairs; p < m; p++) {
          var rr2 = rightLines[ins.bStart + p];
          rows.push({
            type: 'insert',
            leftNo: null, rightNo: rr2.no,
            leftText: null, rightText: rr2.text
          });
          stats.added++;
        }
        i += ins ? 2 : 1;
        continue;
      }
      /* 앞에 삭제가 없이 홀로 있는 추가 블록 */
      for (var q = 0; q < blk.count; q++) {
        var ri = rightLines[blk.bStart + q];
        rows.push({
          type: 'insert',
          leftNo: null, rightNo: ri.no,
          leftText: null, rightText: ri.text
        });
        stats.added++;
      }
      i++;
    }
    return {
      rows: rows, stats: stats,
      inlineChars: inlineChars, inlineSkipped: inlineSkipped, inlineLongLines: inlineLongLines
    };
  }

  /* ── 메인 비교 ─────────────────────────────────────────────────── */

  function compare(left, right, options) {
    var opts = normalizeOptions(options);
    var leftText = toText(left);
    var rightText = toText(right);

    if (leftText.length > MAX_CHARS) {
      return limitError('left', countLines(leftText), leftText.length);
    }
    if (rightText.length > MAX_CHARS) {
      return limitError('right', countLines(rightText), rightText.length);
    }
    var rawLeft = splitLines(leftText);
    var rawRight = splitLines(rightText);
    if (rawLeft.length > MAX_LINES) {
      return limitError('left', rawLeft.length, leftText.length);
    }
    if (rawRight.length > MAX_LINES) {
      return limitError('right', rawRight.length, rightText.length);
    }

    var leftLines = prepareLines(rawLeft, opts);
    var rightLines = prepareLines(rawRight, opts);
    var leftKeys = new Array(leftLines.length);
    var rightKeys = new Array(rightLines.length);
    var i;
    for (i = 0; i < leftLines.length; i++) leftKeys[i] = leftLines[i].key;
    for (i = 0; i < rightLines.length; i++) rightKeys[i] = rightLines[i].key;

    var blocks = diffBlocks(leftKeys, rightKeys);
    var built = buildRows(blocks, leftLines, rightLines, opts);
    var stats = built.stats;
    stats.leftLines = leftLines.length;
    stats.rightLines = rightLines.length;

    var res = {
      ok: true,
      error: null,
      options: opts,
      stats: stats,
      identical: stats.added === 0 && stats.removed === 0 && stats.changed === 0,
      rows: built.rows,
      inlineChars: built.inlineChars,
      inlineSkipped: built.inlineSkipped,
      inlineLongLines: built.inlineLongLines,
      inlineLimited: built.inlineSkipped > 0 || built.inlineLongLines > 0,
      inlineMaxTotalChars: INLINE_MAX_TOTAL_CHARS,
      inlineMaxGraphemes: INLINE_MAX_GRAPHEMES,
      unified: ''
    };
    res.unified = buildUnified(res, { leftName: '원본', rightName: '수정본' });
    return res;
  }

  /* ── Unified diff 텍스트 ────────────────────────────────────────── */

  function cleanName(name, fallback) {
    var s = toText(name == null ? '' : name).replace(/[\r\n]+/g, ' ').trim();
    return s || fallback;
  }

  function unifiedEntries(rows) {
    var entries = [];
    var i = 0;
    while (i < rows.length) {
      var r = rows[i];
      if (r.type === 'equal') {
        entries.push({ sign: ' ', text: r.leftText, oldNo: r.leftNo, newNo: r.rightNo, changed: false });
        i++;
      } else if (r.type === 'change') {
        /* 연속된 변경 줄 묶음은 표준 unified diff처럼 삭제(-)를 모두 먼저, 추가(+)를 나중에 둔다. */
        var j = i;
        while (j < rows.length && rows[j].type === 'change') j++;
        var k;
        for (k = i; k < j; k++) {
          entries.push({ sign: '-', text: rows[k].leftText, oldNo: rows[k].leftNo, newNo: null, changed: true });
        }
        for (k = i; k < j; k++) {
          entries.push({ sign: '+', text: rows[k].rightText, oldNo: null, newNo: rows[k].rightNo, changed: true });
        }
        i = j;
      } else if (r.type === 'delete') {
        entries.push({ sign: '-', text: r.leftText, oldNo: r.leftNo, newNo: null, changed: true });
        i++;
      } else if (r.type === 'insert') {
        entries.push({ sign: '+', text: r.rightText, oldNo: null, newNo: r.rightNo, changed: true });
        i++;
      } else {
        i++;
      }
    }
    return entries;
  }

  function buildUnified(result, meta) {
    meta = meta || {};
    var leftName = cleanName(meta.leftName, '원본');
    var rightName = cleanName(meta.rightName, '수정본');
    var ctx = (typeof meta.context === 'number' && meta.context >= 0) ? Math.floor(meta.context) : 3;
    var lines = ['--- ' + leftName, '+++ ' + rightName];
    if (!result || !result.ok) return lines.join('\n');

    var entries = unifiedEntries(result.rows || []);
    var changedIdx = [];
    var i;
    for (i = 0; i < entries.length; i++) {
      if (entries[i].changed) changedIdx.push(i);
    }
    if (changedIdx.length === 0) return lines.join('\n');

    var hunks = [];
    var hStart = changedIdx[0];
    var hLast = changedIdx[0];
    for (i = 1; i < changedIdx.length; i++) {
      if (changedIdx[i] - hLast <= 2 * ctx + 1) {
        hLast = changedIdx[i];
      } else {
        hunks.push([hStart, hLast]);
        hStart = changedIdx[i];
        hLast = changedIdx[i];
      }
    }
    hunks.push([hStart, hLast]);

    for (var h = 0; h < hunks.length; h++) {
      var start = Math.max(0, hunks[h][0] - ctx);
      var end = Math.min(entries.length, hunks[h][1] + ctx + 1);
      var oldCount = 0;
      var newCount = 0;
      var firstOld = null;
      var firstNew = null;
      var body = [];
      for (var k = start; k < end; k++) {
        var en = entries[k];
        if (en.oldNo != null) {
          oldCount++;
          if (firstOld === null) firstOld = en.oldNo;
        }
        if (en.newNo != null) {
          newCount++;
          if (firstNew === null) firstNew = en.newNo;
        }
        body.push(en.sign + en.text);
      }
      var prev = start > 0 ? entries[start - 1] : null;
      var oldStart = oldCount > 0 ? firstOld : (prev && prev.oldNo != null ? prev.oldNo : 0);
      var newStart = newCount > 0 ? firstNew : (prev && prev.newNo != null ? prev.newNo : 0);
      lines.push('@@ -' + oldStart + ',' + oldCount + ' +' + newStart + ',' + newCount + ' @@');
      for (var b = 0; b < body.length; b++) lines.push(body[b]);
    }
    return lines.join('\n');
  }

  /* ── 인라인 강조 생략 사유 ─────────────────────────────────────── */

  /* 총량 상한(50,000자) 초과와 긴 줄(두 줄 합 2,000 grapheme 초과) 생략을 구분해 안내한다. */
  function inlineLimitReasons(result) {
    var reasons = [];
    if (!result || !result.ok) return reasons;
    var skipped = result.inlineSkipped || 0;
    var longLines = result.inlineLongLines || 0;
    if (skipped > 0) {
      reasons.push('총량 상한(' + fmtNumber(INLINE_MAX_TOTAL_CHARS) + '자) 초과로 남은 ' +
        fmtNumber(skipped) + '줄은 줄 단위 변경으로만 표시');
    }
    if (longLines > 0) {
      reasons.push('두 줄 합 ' + fmtNumber(INLINE_MAX_GRAPHEMES) +
        ' grapheme을 넘는 긴 줄 ' + fmtNumber(longLines) + '줄은 글자 단위 강조를 생략하고 줄 전체를 변경으로 표시');
    }
    return reasons;
  }

  /* ── 텍스트 리포트(.txt) ────────────────────────────────────────── */

  function buildTextReport(result, meta) {
    meta = meta || {};
    var opts = (result && result.options) ? result.options : normalizeOptions(meta.options);
    var s = (result && result.stats) || { added: 0, removed: 0, changed: 0, same: 0 };
    var out = [];
    out.push(cleanName(meta.title, '텍스트 비교 리포트'));
    if (meta.date) out.push('생성: ' + cleanName(meta.date, ''));
    out.push('원본 이름: ' + cleanName(meta.leftName, '원본') + ' / 수정본 이름: ' + cleanName(meta.rightName, '수정본'));
    out.push('옵션: ' + optionSummary(opts));
    if (result && result.inlineLimited) {
      var textLimitReasons = inlineLimitReasons(result);
      if (textLimitReasons.length) out.push('인라인 강조: ' + textLimitReasons.join(' · '));
    }
    out.push('통계: 추가 ' + fmtNumber(s.added || 0) + '줄 · 삭제 ' + fmtNumber(s.removed || 0) +
      '줄 · 변경 ' + fmtNumber(s.changed || 0) + '줄 · 동일 ' + fmtNumber(s.same || 0) + '줄');
    out.push('처리: 100% 브라우저 로컬 처리 (서버 전송 없음)');
    out.push('');
    out.push(buildUnified(result, meta));
    return out.join('\n');
  }

  /* ── HTML 리포트 ────────────────────────────────────────────────── */

  function escapeHtml(value) {
    return toText(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&#34;')
      .replace(/'/g, '&#39;');
  }

  function segmentsHtml(segments, tag) {
    var out = '';
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i];
      if (seg.changed) {
        out += '<' + tag + ' class="seg">' + escapeHtml(seg.text) + '</' + tag + '>';
      } else {
        out += escapeHtml(seg.text);
      }
    }
    return out;
  }

  var REPORT_CSS = [
    'body{margin:0;background:#f5f7fb;color:#141a2b;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic","Segoe UI",Roboto,Arial,sans-serif;line-height:1.6;word-break:keep-all;overflow-wrap:anywhere}',
    '.report-head{max-width:1140px;margin:0 auto;padding:28px 20px 8px}',
    '.report-badge{display:inline-block;margin:0;padding:6px 12px;border-radius:999px;background:#e3ecff;color:#1d4ed8;font-size:12px;font-weight:700}',
    'h1{margin:12px 0 6px;font-size:24px;line-height:1.3}',
    '.report-meta{margin:4px 0;color:#4a5578;font-size:13px}',
    '.report-stats{list-style:none;display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 0;padding:0}',
    '.report-stats li{padding:6px 12px;border:1px solid #d5dcf0;border-radius:8px;background:#fff;font-size:13px}',
    '.report-stats strong{font-variant-numeric:tabular-nums}',
    'main{max-width:1140px;margin:0 auto;padding:12px 20px 32px}',
    '.report-empty{padding:24px;border:1px solid #d5dcf0;border-radius:12px;background:#fff;text-align:center;color:#4a5578}',
    '.report-diff{width:100%;border-collapse:collapse;table-layout:fixed;background:#fff;border:1px solid #d5dcf0;border-radius:12px;overflow:hidden;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55}',
    '.report-diff th{padding:8px 10px;background:#eef2fb;border-bottom:1px solid #d5dcf0;text-align:left;font-size:12px;color:#33406b}',
    '.report-diff th:first-child,.report-diff th:nth-child(3){width:44px}',
    '.report-diff td{padding:2px 8px;border-bottom:1px solid #eef1f8;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.report-diff td.no{width:44px;text-align:right;color:#7580a3;background:#f5f7fb;border-right:1px solid #e2e7f3;font-size:11px;user-select:none}',
    '.report-diff td.text{border-right:1px solid #e2e7f3}',
    '.report-diff tr.row-remove td.text.cell-del,.report-diff tr.row-change td.text.cell-del{background:#fdecec}',
    '.report-diff tr.row-insert td.text.cell-ins,.report-diff tr.row-change td.text.cell-ins{background:#e7f7ee}',
    'del.seg,ins.seg{text-decoration:none;border-radius:3px;padding:0 1px}',
    'del.seg,del.seg-line{text-decoration:none;color:#9b1c1c;background:#f7c1c1}',
    'ins.seg,ins.seg-line{text-decoration:none;color:#0b6b3a;background:#b7ebcd}',
    '.report-foot{max-width:1140px;margin:0 auto;padding:0 20px 28px;color:#7580a3;font-size:12px}',
    '@media (max-width:640px){.report-head{padding:20px 12px 6px}main{padding:10px 12px 24px}.report-diff{font-size:11px}.report-diff td.no,.report-diff th:first-child,.report-diff th:nth-child(3){width:32px}}'
  ].join('');

  function renderReportRow(row) {
    if (row.type === 'equal') {
      return '<tr class="row-equal"><td class="no">' + row.leftNo + '</td>' +
        '<td class="text">' + escapeHtml(row.leftText) + '</td>' +
        '<td class="no">' + row.rightNo + '</td>' +
        '<td class="text">' + escapeHtml(row.rightText) + '</td></tr>';
    }
    if (row.type === 'change') {
      var leftCell = row.inline && row.leftSegments
        ? segmentsHtml(row.leftSegments, 'del')
        : '<del class="seg-line">' + escapeHtml(row.leftText) + '</del>';
      var rightCell = row.inline && row.rightSegments
        ? segmentsHtml(row.rightSegments, 'ins')
        : '<ins class="seg-line">' + escapeHtml(row.rightText) + '</ins>';
      return '<tr class="row-change"><td class="no">' + row.leftNo + '</td>' +
        '<td class="text cell-del">' + leftCell + '</td>' +
        '<td class="no">' + row.rightNo + '</td>' +
        '<td class="text cell-ins">' + rightCell + '</td></tr>';
    }
    if (row.type === 'delete') {
      return '<tr class="row-remove"><td class="no">' + row.leftNo + '</td>' +
        '<td class="text cell-del"><del class="seg-line">' + escapeHtml(row.leftText) + '</del></td>' +
        '<td class="no"></td><td class="text"></td></tr>';
    }
    return '<tr class="row-insert"><td class="no"></td><td class="text"></td>' +
      '<td class="no">' + row.rightNo + '</td>' +
      '<td class="text cell-ins"><ins class="seg-line">' + escapeHtml(row.rightText) + '</ins></td></tr>';
  }

  function buildHtmlReport(result, meta) {
    meta = meta || {};
    var title = cleanName(meta.title, '텍스트 비교 리포트');
    var date = meta.date ? cleanName(meta.date, '') : '';
    var leftName = cleanName(meta.leftName, '원본');
    var rightName = cleanName(meta.rightName, '수정본');
    var opts = (result && result.options) ? result.options : normalizeOptions(meta.options);
    var s = (result && result.stats) || { added: 0, removed: 0, changed: 0, same: 0 };
    var out = [];
    out.push('<!DOCTYPE html>');
    out.push('<html lang="ko">');
    out.push('<head>');
    out.push('<meta charset="utf-8">');
    out.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
    out.push('<meta name="robots" content="noindex">');
    out.push('<title>' + escapeHtml(title) + '</title>');
    out.push('<style>' + REPORT_CSS + '</style>');
    out.push('</head>');
    out.push('<body>');
    out.push('<header class="report-head">');
    out.push('<p class="report-badge">100% 브라우저 로컬 처리 · 서버 전송 없음</p>');
    out.push('<h1>' + escapeHtml(title) + '</h1>');
    out.push('<p class="report-meta">' + (date ? '생성 ' + escapeHtml(date) + ' · ' : '') +
      '원본: ' + escapeHtml(leftName) + ' · 수정본: ' + escapeHtml(rightName) + '</p>');
    out.push('<p class="report-meta">옵션: ' + escapeHtml(optionSummary(opts)) + '</p>');
    if (result && result.inlineLimited) {
      var htmlLimitReasons = inlineLimitReasons(result);
      if (htmlLimitReasons.length) {
        out.push('<p class="report-meta">인라인 강조: ' + escapeHtml(htmlLimitReasons.join(' · ')) + '</p>');
      }
    }
    out.push('<ul class="report-stats">');
    out.push('<li>추가 <strong>' + fmtNumber(s.added || 0) + '</strong>줄</li>');
    out.push('<li>삭제 <strong>' + fmtNumber(s.removed || 0) + '</strong>줄</li>');
    out.push('<li>변경 <strong>' + fmtNumber(s.changed || 0) + '</strong>줄</li>');
    out.push('<li>동일 <strong>' + fmtNumber(s.same || 0) + '</strong>줄</li>');
    out.push('</ul>');
    out.push('</header>');
    out.push('<main>');
    if (!result || !result.ok) {
      out.push('<p class="report-empty">' + escapeHtml((result && result.message) || '비교 결과가 없습니다.') + '</p>');
    } else if (!result.rows || !result.rows.length) {
      out.push('<p class="report-empty">비교할 줄이 없습니다. 두 입력이 모두 비어 있습니다.</p>');
    } else {
      out.push('<table class="report-diff">');
      out.push('<thead><tr><th scope="col">#</th><th scope="col">' + escapeHtml(leftName) + '</th>' +
        '<th scope="col">#</th><th scope="col">' + escapeHtml(rightName) + '</th></tr></thead>');
      out.push('<tbody>');
      for (var i = 0; i < result.rows.length; i++) out.push(renderReportRow(result.rows[i]));
      out.push('</tbody>');
      out.push('</table>');
    }
    out.push('</main>');
    out.push('<footer class="report-foot">디지털 꿀팁 연구소 (Digital Tips Lab) — 텍스트 비교기 · Diff Checker · 100% 브라우저 로컬 처리</footer>');
    out.push('</body>');
    out.push('</html>');
    return out.join('\n');
  }

  /* ── 숫자 표기 ─────────────────────────────────────────────────── */

  function fmtNumber(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /* ── 예시 ───────────────────────────────────────────────────────── */

  var SAMPLES = {
    doc: {
      left: [
        '오늘의 회의록',
        '',
        '1. 일정',
        '- 기획 회의: 화요일 오전 10시',
        '- 디자인 검토: 목요일 오후 2시',
        '',
        '2. 준비물',
        '- 노트북, 충전기',
        '- 회의 자료 3부',
        '',
        '3. 메모',
        '사과가 맛있다',
        '회의가 끝나면 정리한다.'
      ].join('\n'),
      right: [
        '오늘의 회의록',
        '',
        '1. 일정',
        '- 기획 회의: 수요일 오전 10시',
        '- 디자인 검토: 목요일 오후 2시',
        '- 장소: 3층 회의실',
        '',
        '2. 준비물',
        '- 노트북, 충전기',
        '- 회의 자료 5부',
        '',
        '3. 메모',
        '사과는 맛있다',
        '회의가 끝나면 바로 정리한다.'
      ].join('\n')
    },
    json: {
      left: [
        '{',
        '  "service": "메모 정리",',
        '  "version": "1.0.0",',
        '  "limits": {',
        '    "maxItems": 50,',
        '    "maxSizeMb": 10',
        '  },',
        '  "features": ["정렬", "검색", "태그"],',
        '  "active": true',
        '}'
      ].join('\n'),
      right: [
        '{',
        '  "service": "메모 정리",',
        '  "version": "1.1.0",',
        '  "limits": {',
        '    "maxItems": 100,',
        '    "maxSizeMb": 10,',
        '    "maxTags": 20',
        '  },',
        '  "features": ["정렬", "검색", "태그", "공유"],',
        '  "active": true',
        '}'
      ].join('\n')
    }
  };

  function getSample(name) {
    var s = SAMPLES[name] || SAMPLES.doc;
    return { left: s.left, right: s.right };
  }

  return {
    LIMITS: {
      maxLines: MAX_LINES,
      maxChars: MAX_CHARS,
      combinedMaxLines: COMBINED_MAX_LINES,
      combinedMaxChars: COMBINED_MAX_CHARS,
      inlineMaxGraphemes: INLINE_MAX_GRAPHEMES,
      inlineMaxTotalChars: INLINE_MAX_TOTAL_CHARS
    },
    TOO_LARGE_PREFIX: TOO_LARGE_PREFIX,
    SAMPLES: SAMPLES,
    getSample: getSample,
    normalizeNewlines: normalizeNewlines,
    nfc: nfc,
    splitLines: splitLines,
    countLines: countLines,
    normalizeOptions: normalizeOptions,
    normalizeKey: normalizeKey,
    optionSummary: optionSummary,
    inlineLimitReasons: inlineLimitReasons,
    diffBlocks: diffBlocks,
    segmentGraphemes: segmentGraphemes,
    inlineSegments: inlineSegments,
    compare: compare,
    buildUnified: buildUnified,
    buildTextReport: buildTextReport,
    buildHtmlReport: buildHtmlReport,
    escapeHtml: escapeHtml,
    fmtNumber: fmtNumber
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TextDiffCore;
