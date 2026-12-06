// Finds questions in a question paper. The one-column "1)" rules and the "Q."/"A."
// key table are a port of backend/app/extractor.py and answerkey.py; keep those in
// step. Two-column "1." papers and list-style keys exist only here.
// A box is [x0, top, x1, bottom] in PDF points from the top left of the page.

const QUESTION = /^(\d{1,3})\)/;
const OPTION = /^\(([1-4])\)/;
// "12." and, in some papers, "Q12"
const DOTTED = /^(?:(\d{1,3})\.|Q(\d{1,3}))$/;
const SUBJECTS = ['PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'BOTANY', 'ZOOLOGY'];
const END_HEADINGS = ['ANSWER KEY', 'ANSWER KEYS'];
const titleCase = s => s[0] + s.slice(1).toLowerCase();

// Positions are [page, y] pairs.
const before = (a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
const within = (p, lo, hi) => !before(p, lo) && before(p, hi);
const position = item => [item.page, (item.box[1] + item.box[3]) / 2];

// Group words into reading-order lines.
export function groupLines(words) {
  const sorted = [...words].sort((a, b) => (a.box[1] + a.box[3]) - (b.box[1] + b.box[3]) || a.box[0] - b.box[0]);
  const lines = [];
  for (const w of sorted) {
    const line = lines.at(-1);
    if (line) {
      const overlap = Math.min(line.bottom, w.box[3]) - Math.max(line.top, w.box[1]);
      if (overlap > 0.5 * Math.min(w.box[3] - w.box[1], line.bottom - line.top)) {
        line.words.push(w);
        line.bottom = Math.max(line.bottom, w.box[3]);
        continue;
      }
    }
    lines.push({top: w.box[1], bottom: w.box[3], words: [w]});
  }
  for (const line of lines) {
    line.words.sort((a, b) => a.box[0] - b.box[0]);
    line.text = line.words.map(w => w.text).join(' ');
  }
  return lines;
}

function leftColumn(marks) {
  const counts = new Map();
  for (const m of marks) {
    if (m.box[0] < 120) {
      const x = Math.round(m.box[0]);
      counts.set(x, (counts.get(x) || 0) + 1);
    }
  }
  let best = null;
  for (const [x, n] of counts) if (best === null || n > counts.get(best)) best = x;
  return best;
}

// A tall equation or picture beside a marker can start higher than the marker.
// With `whole`, a figure made of many touching pieces is followed to its top.
function startOf(marker, items, floor, whole = false) {
  const {page, box: [, top, , bottom]} = marker;
  let start = top;
  for (const i of items) {
    if (i.page === page && i.box[1] < bottom && i.box[3] > top && before(floor, position(i))) {
      start = Math.min(start, i.box[1]);
    }
  }
  for (let again = whole; again;) {
    again = false;
    for (const i of items) {
      if (i.kind !== 'word' && i.page === page && i.box[1] < start && i.box[3] > start && before(floor, position(i))) {
        start = i.box[1];
        again = true;
      }
    }
  }
  return [page, start - 0.5];
}

function textOf(items) {
  const pages = new Map();
  for (const i of items) {
    if (i.kind === 'word') {
      if (!pages.has(i.page)) pages.set(i.page, []);
      pages.get(i.page).push(i);
    }
  }
  return [...pages.keys()].sort((a, b) => a - b)
    .map(p => groupLines(pages.get(p)).map(l => l.text).join(' ')).join(' ');
}

// pages: [{width, height, words: [{box, text}], pictures: [box], drawings: [box]}]
// With `columns`, pages are single columns made by splitColumns below: numbers are
// written "1." and options may sit side by side.
export function buildQuestions(pages, columns = false) {
  const questionPattern = columns ? DOTTED : QUESTION;
  let items = [], qMarks = [], oMarks = [], end = [pages.length, 0];
  const subjectAt = [], scanned = [];

  pages.forEach((page, p) => {
    if (!page.words.length) scanned.push(p + 1);
    const headings = [];
    for (const line of groupLines(page.words)) {
      const title = line.text.trim().toUpperCase();
      if (SUBJECTS.includes(title)) {
        subjectAt.push([[p, line.top], titleCase(title)]);
        headings.push([line.top, line.bottom]);
      } else if (END_HEADINGS.includes(title) && qMarks.length && end[0] === pages.length) {
        end = [p, line.top - 1];
      }
    }
    const inHeading = box => headings.some(([t, b]) => box[1] < b && box[3] > t);
    for (const w of page.words) {
      if (inHeading(w.box)) continue;
      items.push({page: p, box: w.box, kind: 'word', text: w.text});
      for (const [regex, marks] of [[questionPattern, qMarks], [OPTION, oMarks]]) {
        const match = w.text.match(regex);
        if (match) marks.push({page: p, box: w.box, number: Number(match[1] ?? match[2])});
      }
    }
    const pageArea = page.width * page.height;
    for (const kind of ['picture', 'drawing']) {
      for (const box of page[kind + 's']) {
        const area = Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
        if (area < 0.8 * pageArea && !inHeading(box)) items.push({page: p, box, kind, text: ''});
      }
    }
  });

  items = items.filter(i => before(position(i), end));
  const top = m => [m.page, m.box[1]];
  const qx = leftColumn(qMarks);
  qMarks = qMarks.filter(m => qx !== null && Math.abs(m.box[0] - qx) <= (columns ? 8 : 1) && before(top(m), end));
  oMarks = oMarks.filter(m => before(top(m), end));
  const ox = columns ? null : leftColumn(oMarks);
  if (!columns) oMarks = oMarks.filter(m => ox !== null && Math.abs(m.box[0] - ox) <= 1);
  const byPlace = (a, b) => a.page - b.page || a.box[1] - b.box[1];
  qMarks.sort(byPlace);
  if (!qMarks.length) return {questions: [], scanned};

  const starts = [];
  let floor = [-1, 0];
  for (const m of qMarks) {
    starts.push(startOf(m, items, floor, columns));
    floor = [m.page, m.box[3]];
  }
  starts.push(end);

  let left = Infinity, right = -Infinity;
  for (const i of items) {
    left = Math.min(left, i.box[0]);
    right = Math.max(right, i.box[2]);
  }
  left -= 6;
  right += 6;
  const round = v => Math.round(v * 10) / 10;
  let previous = null;

  const questions = qMarks.map((mark, n) => {
    const lo = starts[n], hi = starts[n + 1];
    const inside = items.filter(i => within(position(i), lo, hi));
    let marks = oMarks.filter(m => within(top(m), lo, hi)).sort(byPlace);
    let reading = [];
    if (columns) {
      for (const p of [...new Set(inside.map(i => i.page))].sort((a, b) => a - b)) {
        for (const line of groupLines(inside.filter(i => i.page === p && i.kind === 'word'))) reading.push(...line.words);
      }
      const place = m => reading.findIndex(w => w.page === m.page && w.box === m.box);
      marks = marks.sort((a, b) => place(a) - place(b));
      reading = reading.map(w => ({...w, mark: marks.find(m => m.page === w.page && m.box === w.box)}));
    }
    const problems = [], options = [];
    let firstOption = hi;

    // Use the last (1)(2)(3)(4) run: tables above the options can repeat labels.
    const four = marks.slice(-4);
    if (four.length === 4 && four.every((m, k) => m.number === k + 1)) {
      let below = [mark.page, mark.box[3]];
      const optionStarts = four.map(m => {
        const start = startOf(m, inside, below);
        below = [m.page, m.box[3]];
        return start;
      });
      optionStarts.push(hi);
      firstOption = optionStarts[0];
      for (let k = 0; k < 4; k++) {
        const part = inside.filter(i => within(position(i), optionStarts[k], optionStarts[k + 1]));
        let text, hasPicture = part.some(i => i.kind === 'picture');
        if (columns) {
          const from = reading.findIndex(w => w.mark === four[k]);
          const to = k < 3 ? reading.findIndex(w => w.mark === four[k + 1]) : reading.length;
          text = reading.slice(from, to).map(w => w.text).join(' ').replace(OPTION, '').trim();
          // Options drawn as graphs or structures have no text of their own.
          if (!text) hasPicture = inside.some(i => i.kind !== 'word' && !before(position(i), optionStarts[0]));
        } else {
          text = textOf(part).replace(`(${k + 1})`, '').replace(OPTION, '').trim();
        }
        options.push({label: k + 1, text, hasPicture});
        if (!text && !hasPicture) problems.push(`option ${k + 1} looks empty`);
      }
    } else {
      problems.push('could not find options (1) to (4)');
    }

    const body = inside.filter(i => before(position(i), firstOption));
    const text = textOf(body).replace(`${mark.number}${columns ? '.' : ')'}`, '').trim();
    if (!text && !body.some(i => i.kind === 'picture')) problems.push('question text looks empty');
    if (previous !== null && mark.number !== previous + 1 && mark.number !== 1) {
      problems.push(`number jumps from ${previous} to ${mark.number}`);
    }
    previous = mark.number;

    const segments = [...new Set(inside.map(i => i.page))].sort((a, b) => a - b).map(p => {
      const boxes = inside.filter(i => i.page === p).map(i => i.box);
      return {page: p + 1, box: [
        round(Math.max(pages[p].minX ?? 0, left)),
        round(Math.max(0, Math.min(...boxes.map(b => b[1])) - 4)),
        round(Math.min(pages[p].maxX ?? pages[p].width, right)),
        round(Math.min(pages[p].height, Math.max(...boxes.map(b => b[3])) + 4)),
      ]};
    });

    let subject = 'Unknown';
    for (const [where, name] of subjectAt) if (!before(top(mark), where)) subject = name;

    return {id: n + 1, printedNumber: mark.number, subject, text, options,
      hasPicture: inside.some(i => i.kind === 'picture'), segments, problems, duplicateOf: null};
  });

  // Flag, never delete. Picture questions are skipped: same words, different figures.
  const seen = new Map();
  for (const q of questions) {
    if (q.hasPicture) continue;
    const key = (q.text + q.options.map(o => o.text).join('')).replace(/[^\p{L}\p{N}_]+/gu, '').toLowerCase();
    if (seen.has(key)) {
      q.duplicateOf = seen.get(key);
      q.problems.push(`looks the same as question ${seen.get(key)}`);
    } else if (key) {
      seen.set(key, q.id);
    }
  }

  return {questions, scanned};
}

// ---- two-column papers -------------------------------------------------------

function commonX(words, lo, hi) {
  const counts = new Map();
  for (const w of words) {
    if (DOTTED.test(w.text) && w.box[0] >= lo && w.box[0] < hi) {
      const x = Math.round(w.box[0]);
      counts.set(x, (counts.get(x) || 0) + 1);
    }
  }
  let best = null, total = 0;
  for (const [x, n] of counts) {
    total += n;
    if (best === null || n > counts.get(best)) best = x;
  }
  return {x: best, total};
}

// An answer key or solutions page ends the questions.
const isAfterPaper = page => groupLines(page.words).some(line =>
  /^(HINTS (AND|&) SOLUTIONS|ANSWER KEYS?|SPACE FOR ROUGH WORK)$/i.test(line.text.trim()))
  || listEntries(page).length >= 25;

// A small underlined line at the top (a chapter name) is part of the page header.
function headerBottom(page) {
  const heights = page.words.map(w => w.box[3] - w.box[1]).sort((a, b) => a - b);
  const usual = heights[heights.length >> 1];
  let bottom = page.height * 0.052;
  for (const line of groupLines(page.words)) {
    const x0 = line.words[0].box[0], x1 = line.words.at(-1).box[2];
    if (line.top < page.height * 0.1 && line.words.every(w => w.box[3] - w.box[1] < usual * 0.8)
        && page.drawings.some(d => d[3] - d[1] < 2 && d[0] < x1 && d[2] > x0 && Math.abs(d[1] - line.bottom) < 4)) {
      bottom = Math.max(bottom, line.bottom + 1);
    }
  }
  return bottom;
}

// Turns each two-column page into single-column pages in reading order. A subject
// heading across the page starts a new band: both columns above it come first.
function splitColumns(pages) {
  const all = pages.flatMap(p => p.words.map(w => ({...w, width: p.width})));
  const L0 = commonX(all.filter(w => w.box[0] < w.width * 0.2), 0, Infinity);
  const R0 = commonX(all.filter(w => w.box[0] > w.width * 0.45 && w.box[0] < w.width * 0.65), 0, Infinity);
  if (L0.total < 5 || R0.total < 5) return null;

  const virtual = [];
  let started = false, last = 0;
  for (const [index, page] of pages.entries()) {
    const {width, height} = page;
    const near = (x0) => commonX(page.words, x0 - 25, x0 + 25);
    const left = near(L0.x), right = near(R0.x);
    // Covers and instructions have numbered lists in one column only.
    if (!started && !(left.total && right.total)) continue;
    if (started && isAfterPaper(page)) break;
    started = true;
    const L = left.x ?? L0.x, R = right.x ?? R0.x, split = R - 5;
    const header = headerBottom(page);
    const inBody = box => box[1] >= header && box[3] <= height * 0.965; // not header or footer
    const words = page.words.filter(w => inBody(w.box));
    const banners = words.filter(w => SUBJECTS.includes(w.text.toUpperCase())
      && Math.abs((w.box[0] + w.box[2]) / 2 - width / 2) < 70
      && !words.some(o => o !== w && Math.abs(o.box[1] - w.box[1]) < 5
        && o.box[0] < w.box[2] + 40 && o.box[2] > w.box[0] - 40)).sort((a, b) => a.box[1] - b.box[1]);
    const edges = [0, ...banners.map(w => w.box[1] - 3), height];

    // Page frames, column rules and watermarks are not part of any question.
    const graphic = box => inBody(box) && box[2] - box[0] < width * 0.55 && box[3] - box[1] < height * 0.45
      && !(box[0] < split - 12 && box[2] > split + 4)
      && !(box[2] - box[0] < 3 && box[3] - box[1] > height * 0.1 && box[0] > split - 25 && box[0] < split + 4);

    for (let band = 0; band + 1 < edges.length; band++) {
      const banner = band ? banners[band - 1] : null;
      for (let side = 0; side < 2; side++) {
        const shift = (side ? R : L) - L0.x;
        const here = box => {
          const x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2;
          return y >= edges[band] && y < edges[band + 1] && (x >= split) === Boolean(side);
        };
        const move = box => [box[0] - shift, box[1], box[2] - shift, box[3]];
        let mine = words.filter(w => !banners.includes(w) && here(w.box)).map(w => ({text: w.text, box: move(w.box)}));
        const noise = new Set(groupLines(mine)
          .filter(l => /^SECTION\s*[–—-]?\s*[AB]$/i.test(l.text.trim()) || /^■+$/.test(l.text.trim()))
          .flatMap(l => l.words));
        mine = mine.filter(w => !noise.has(w));
        const underNoise = box => [...noise].some(w => box[3] - box[1] < 2 && box[0] < w.box[2] && box[2] > w.box[0]
          && box[1] > w.box[1] && box[1] < w.box[3] + 3);
        if (banner && !side) mine.push({text: banner.text, box: move(banner.box)});
        if (mine.some(w => DOTTED.test(w.text) && Math.abs(w.box[0] - L0.x) <= 8)) last = virtual.length;
        virtual.push({
          real: index, shift, width, height, minX: L0.x - 7, maxX: L0.x + (R - L) - 6, words: mine,
          pictures: page.pictures.filter(b => graphic(b) && here(b)).map(move),
          drawings: page.drawings.filter(b => graphic(b) && here(b)).map(move).filter(b => !underNoise(b)),
        });
      }
    }
  }
  // Keep one column after the last question number, in case it runs on.
  return virtual.slice(0, last + 2);
}

function readTwoColumns(pages) {
  const virtual = splitColumns(pages);
  if (!virtual) return null;
  const {questions} = buildQuestions(virtual, true);
  for (const q of questions) {
    q.segments = q.segments.map(({page, box}) => {
      const v = virtual[page - 1];
      return {page: v.real + 1, box: [box[0] + v.shift, box[1], box[2] + v.shift, box[3]]
        .map(n => Math.round(n * 10) / 10)};
    });
  }
  return questions;
}

// ---- choosing how to read ----------------------------------------------------

// Questions that came out whole and in sequence.
const quality = questions => questions.filter((q, i) => q.options.length === 4
  && (!i || q.printedNumber === questions[i - 1].printedNumber + 1 || q.printedNumber === 1)).length;

export function extractQuestions(pages) {
  // A page that is one big picture is a scan; any text on it is unreliable.
  const scans = pages.filter(p => p.pictures.some(b => (b[2] - b[0]) * (b[3] - b[1]) > 0.85 * p.width * p.height));
  if (scans.length > pages.length / 2 || pages.every(p => !p.words.length)) {
    return {questions: [], scanned: pages.map((p, i) => i + 1), layout: null, reason: 'scanned'};
  }
  const one = buildQuestions(pages);
  const two = readTwoColumns(pages);
  if (two && quality(two) > quality(one.questions) && quality(two) >= two.length * 0.6) {
    return {questions: two, scanned: one.scanned, layout: 'two columns'};
  }
  return {...one, layout: one.questions.length ? 'one column' : null};
}

// ---- answer keys -------------------------------------------------------------

// Lines made only of "12. (3)" or "Q12 (3)" pairs, as in a key printed in columns.
function listEntries(page) {
  const entries = [];
  for (const line of groupLines(page.words)) {
    if (!/^(Q\s*\.?\s*)?(\d{1,3}\s*\.?\s*\*?\s*\([^()]{1,12}\)\s*(Q\s*\.?\s*)?)+$/i.test(line.text.trim())) continue;
    for (const [, number, value] of line.text.matchAll(/(\d{1,3})\s*\.?\s*\*?\s*\(\s*([^()]*?)\s*\)/g)) {
      entries.push({number: Number(number), subject: null, value});
    }
  }
  return entries;
}

function readList(pages) {
  const entries = [], used = [], seen = new Set();
  for (const [index, page] of pages.entries()) {
    const found = listEntries(page);
    const fresh = found.length && found.every(e => !seen.has(e.number));
    if (used.length ? !(fresh && found.length >= 5) : found.length < 25) {
      if (used.length) break;
      continue;
    }
    for (const e of found) { seen.add(e.number); entries.push(e); }
    used.push(index + 1);
  }
  // Columns are read across, so put the numbers back in order.
  if (seen.size !== entries.length) return {entries: [], used: []};
  return {entries: entries.sort((a, b) => a.number - b.number), used};
}

export function readKey(pages) {
  const table = readTable(pages);
  return table.entries.length ? table : readList(pages);
}

// Entries of a printed "Q." / "A." table, each answer matched by its position.
function readTable(pages) {
  const entries = [];
  let started = false, numbers = null, subject = null;
  const used = [];
  for (const [index, page] of pages.entries()) {
    let found = false;
    for (const line of groupLines(page.words)) {
      const title = line.text.trim().toUpperCase();
      if (END_HEADINGS.includes(title)) { started = true; continue; }
      if (!started) continue;
      if (SUBJECTS.includes(title)) { subject = titleCase(title); continue; }
      const first = line.words[0].text.toUpperCase(), rest = line.words.slice(1);
      const centre = w => (w.box[0] + w.box[2]) / 2;
      if (['Q', 'Q.', 'QUE', 'QUE.', 'QUES', 'QUES.'].includes(first) && rest.length && rest.every(w => /^\d+$/.test(w.text))) {
        numbers = rest.map(w => ({x: centre(w), number: Number(w.text)}));
        found = true;
      } else if (['A', 'A.', 'ANS', 'ANS.'].includes(first) && numbers) {
        const cells = numbers.map(() => []);
        for (const w of rest) {
          let nearest = 0;
          numbers.forEach((n, i) => { if (Math.abs(n.x - centre(w)) < Math.abs(numbers[nearest].x - centre(w))) nearest = i; });
          cells[nearest].push(w.text);
        }
        numbers.forEach((n, i) => entries.push({number: n.number, subject, value: cells[i].join(' ')}));
        numbers = null;
        found = true;
      }
    }
    if (found) used.push(index + 1);
    else if (entries.length) break;
  }
  return {entries, used};
}
