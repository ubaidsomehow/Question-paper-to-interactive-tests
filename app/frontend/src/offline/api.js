// Stands in for the Python backend in the offline app. The screens call api()
// with the same addresses; here the work is done on this device and kept in the
// browser's own database. Mirrors backend/app/{main,attempts,answerkey}.py.
import {cutScan, extractPaper, findAnswerTable, previewPages, readMarkNumbers, scanPaper} from './reader.js';

export const API = '';
// Screens show the features that exist only in this version.
export const OFFLINE = true;
export const sendJson = body => ({method: 'POST', body: JSON.stringify(body)});
export const subjectName = q => q.subject === 'Unknown' ? 'No subject' : q.subject;

const MAX_PDF_BYTES = 100 * 1024 * 1024;
const GRACE = 15; // seconds allowed for the automatic submit

class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new Failure(status, message); };

// ---- storage -------------------------------------------------------------

let database;
function open() {
  database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('pdf-cbt', 1);
    // If the browser's storage is stuck, say so instead of waiting for ever.
    const stuck = setTimeout(() => { database = null; reject(Error('The saved-papers storage did not open. Close other tabs of this app, then try again.')); }, 15000);
    request.onblocked = () => { clearTimeout(stuck); database = null; reject(Error('The saved-papers storage is busy. Close other tabs of this app, then try again.')); };
    request.onupgradeneeded = () => {
      request.result.createObjectStore('papers', {keyPath: 'paper_id'});
      request.result.createObjectStore('attempts', {keyPath: 'attempt_id'});
      request.result.createObjectStore('files');
    };
    request.onsuccess = () => { clearTimeout(stuck); resolve(request.result); };
    request.onerror = () => { clearTimeout(stuck); database = null; reject(request.error); };
  });
  return database;
}

// Resolves only after the change has really been written.
async function run(store, mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}
const get = (store, key) => run(store, 'readonly', s => s.get(key));
const all = store => run(store, 'readonly', s => s.getAll());
const put = (store, value, key) => run(store, 'readwrite', s => s.put(value, key));
const remove = (store, key) => run(store, 'readwrite', s => s.delete(key));

const urls = new Map(); // file key -> address usable in <img>
async function urlOf(key) {
  if (!urls.has(key)) {
    const blob = await get('files', key);
    if (!blob) return '';
    if (!urls.has(key)) urls.set(key, URL.createObjectURL(blob));
  }
  return urls.get(key);
}

async function removeFiles(prefix, keep) {
  const keys = await run('files', 'readonly', s => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿')));
  for (const key of keys) {
    if (keep && key.startsWith(keep)) continue;
    await remove('files', key);
    if (urls.has(key)) URL.revokeObjectURL(urls.get(key));
    urls.delete(key);
  }
}

// Changes to the same data run one after another.
let queue = Promise.resolve();
function locked(work) {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

const newId = () => [...crypto.getRandomValues(new Uint8Array(6))]
  .map(b => b.toString(16).padStart(2, '0')).join('');
const seconds = () => Date.now() / 1000;

// ---- papers --------------------------------------------------------------

const loadPaper = async id =>
  await get('papers', id) || fail(404, 'Saved paper not found. Please upload it again.');

const withImages = async q => ({...q, image_urls: await Promise.all(q.images.map(urlOf))});

async function viewPaper(record) {
  const result = record.result && {
    ...record.result,
    questions: await Promise.all(record.result.questions.map(withImages)),
  };
  const pages = await Promise.all(record.pages.map(async p =>
    ({...p, image_url: await urlOf(`${record.paper_id}/page/${p.page_number}`)})));
  return {...record, pages, result};
}

async function listPapers() {
  return (await all('papers')).map(record => {
    const kept = (record.result?.questions || []).filter(q => !q.removed);
    return {
      paper_id: record.paper_id, filename: record.filename,
      uploaded_at: record.uploaded_at, page_count: record.page_count,
      question_count: record.result ? kept.length : null,
      review_count: kept.filter(q => q.needs_review).length,
    };
  }).sort((a, b) => b.uploaded_at - a.uploaded_at);
}

async function upload(file) {
  if (!file.name.toLowerCase().endsWith('.pdf')) fail(400, 'Please upload a PDF file.');
  if (file.size > MAX_PDF_BYTES) fail(413, 'PDF exceeds the 100 MB limit.');
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it
  const id = newId();
  try {
    const pages = await previewPages(file, (n, blob) => put('files', blob, `${id}/page/${n}`));
    if (!pages.length) throw Error('The PDF has no pages.');
    await put('files', file, `${id}/pdf`);
    const record = {paper_id: id, filename: file.name, uploaded_at: Math.floor(seconds()),
      page_count: pages.length, pages, result: null};
    await put('papers', record);
    return viewPaper(record);
  } catch (x) {
    await removeFiles(`${id}/`).catch(() => {});
    fail(422, x?.name === 'QuotaExceededError'
      ? 'Not enough storage on this device. Delete old papers and try again.'
      : `Could not process this PDF: ${x?.message || x}`);
  }
}

async function deletePaper(id) {
  await loadPaper(id);
  await remove('papers', id);
  await removeFiles(`${id}/`);
  await deleteAttempts(id);
  return {deleted: id};
}

async function extract(id, lastPage) {
  const record = await loadPaper(id);
  const pdf = await get('files', `${id}/pdf`) || fail(404, 'The PDF is missing. Please upload it again.');
  if (lastPage !== null && !(Number.isInteger(lastPage) && lastPage >= 1 && lastPage <= record.page_count)) {
    fail(400, `Last question page must be between 1 and ${record.page_count}.`);
  }
  // New images go beside the old ones, so a failed run keeps earlier results.
  const folder = `${id}/q/${Date.now()}/`;
  const images = new Map();
  try {
    const found = await extractPaper(pdf, lastPage, async (q, blobs) => {
      const keys = blobs.map((_, i) => `${folder}${q.id}-${i + 1}`);
      for (let i = 0; i < blobs.length; i++) await put('files', blobs[i], keys[i]);
      images.set(q.id, keys);
    });
    const questions = found.questions.map(q => ({
      id: q.id, printed_number: q.printedNumber, subject: q.subject, text: q.text,
      options: q.options.map(o => ({label: o.label, text: o.text, has_picture: o.hasPicture})),
      has_picture: q.hasPicture, segments: q.segments, problems: q.problems,
      needs_review: q.problems.length > 0, possible_duplicate_of: q.duplicateOf,
      images: images.get(q.id), removed: false, edited: false,
    }));
    const result = {questions, scanned_pages: found.scanned, count: questions.length, last_page: lastPage,
      layout: found.layout, reason: found.reason || null};
    if (result.reason === 'scanned') {
      // No text to read: guess the question starts from the pictures; the user checks them.
      const scan = await scanPaper(pdf, lastPage);
      await locked(async () => {
        const latest = await loadPaper(id);
        latest.scan = scan;
        await put('papers', latest);
      });
      await removeFiles(folder);
      return {...result, scan};
    }
    if (!result.count) {
      await removeFiles(folder);
      return result;
    }
    await locked(async () => {
      const latest = await loadPaper(id);
      latest.result = result;
      await put('papers', latest);
    });
    await removeFiles(`${id}/q/`, folder);
    await deleteAttempts(id); // old tests refer to the old questions
    return (await viewPaper({...record, result})).result;
  } catch (x) {
    await removeFiles(folder).catch(() => {});
    if (x instanceof Failure) throw x;
    fail(422, x?.name === 'QuotaExceededError'
      ? 'Not enough storage on this device. Delete old papers and try again.'
      : `Could not extract questions: ${x?.message || x}`);
  }
}

const validMarks = (marks, scan) => Array.isArray(marks) && marks.every(m => Number.isInteger(m.page) && m.page >= 1
  && m.page <= scan.pages.length && (m.column === 0 || m.column === 1) && m.y >= 0 && m.y <= 1);

// OCR check of a scanned paper: the number printed beside each given mark (null if none is read).
async function readNumbers(id, {marks, strips}) {
  const record = await loadPaper(id);
  if (!record.scan) fail(400, 'Find the question starts first.');
  if (!validMarks(marks, record.scan)) fail(400, 'The marks are not valid.');
  const saved = record.scan.ocr || {reads: {}, tokens: null};
  const key = m => `${m.page}-${m.column}-${m.y}`;
  const todo = marks.filter(m => !(key(m) in saved.reads)), needStrips = Boolean(strips) && !saved.tokens;
  if (todo.length || needStrips) {
    const pdf = await get('files', `${id}/pdf`) || fail(404, 'The PDF is missing. Please upload it again.');
    try {
      const {numbers, tokens} = await readMarkNumbers(pdf, record.scan, todo, needStrips);
      todo.forEach((m, i) => saved.reads[key(m)] = numbers[i]);
      if (needStrips) saved.tokens = tokens;
    } catch (x) {
      if (x instanceof Failure) throw x;
      fail(422, `Could not read the numbers: ${x?.message || x}`);
    }
    // Kept with the paper, so that coming back to it does not read everything again.
    await locked(async () => {
      const latest = await loadPaper(id);
      if (latest.scan) { latest.scan = {...latest.scan, ocr: saved}; await put('papers', latest); }
    });
  }
  return {reads: marks.map(m => ({page: m.page, column: m.column, y: m.y, number: saved.reads[key(m)]})), tokens: saved.tokens};
}

// Cuts a scanned paper at the marks the user has checked.
async function cutPaper(id, {columns, marks}) {
  const record = await loadPaper(id);
  if (!record.scan) fail(400, 'Find the question starts first.');
  if (!validMarks(marks, record.scan) || (columns !== 'left' && columns !== 'two')) fail(400, 'The marks are not valid.');
  const scan = {...record.scan, columns, marks};
  if (!marks.some(m => columns === 'two' || m.column === 0)) fail(400, 'Mark at least one question first.');
  const pdf = await get('files', `${id}/pdf`) || fail(404, 'The PDF is missing. Please upload it again.');
  const folder = `${id}/q/${Date.now()}/`;
  const made = [];
  try {
    await cutScan(pdf, scan, async (number, blobs, segments) => {
      const keys = blobs.map((_, i) => `${folder}${number}-${i + 1}`);
      for (let i = 0; i < blobs.length; i++) await put('files', blobs[i], keys[i]);
      made.push({number, keys, segments});
    });
    made.sort((a, b) => a.number - b.number);
    const questions = made.map(m => ({
      id: m.number, printed_number: m.number, subject: 'Unknown', text: '', options: [], has_picture: false,
      segments: m.segments, problems: [], needs_review: false, possible_duplicate_of: null,
      images: m.keys, removed: false, edited: false,
    }));
    const result = {questions, scanned_pages: [], count: questions.length, last_page: null,
      layout: 'scanned pages, cut at marks you checked', reason: null};
    await locked(async () => {
      const latest = await loadPaper(id);
      latest.result = result;
      latest.scan = scan;
      await put('papers', latest);
    });
    await removeFiles(`${id}/q/`, folder);
    await deleteAttempts(id);
    return (await viewPaper({...record, result, scan})).result;
  } catch (x) {
    await removeFiles(folder).catch(() => {});
    if (x instanceof Failure) throw x;
    fail(422, x?.name === 'QuotaExceededError'
      ? 'Not enough storage on this device. Delete old papers and try again.'
      : `Could not cut the questions: ${x?.message || x}`);
  }
}

function changeQuestion(id, questionId, change) {
  return locked(async () => {
    const record = await loadPaper(id);
    const question = record.result?.questions.find(q => q.id === questionId) || fail(404, 'Question not found.');
    if (typeof change.needs_review === 'boolean') question.needs_review = change.needs_review;
    if (typeof change.removed === 'boolean') question.removed = change.removed;
    question.edited = true;
    await put('papers', record);
    return withImages(question);
  });
}

// ---- answer key and scoring ----------------------------------------------

const keyOf = record => record?.result?.key || {};
const questionsOf = record => record.result?.questions.length
  ? record.result.questions : fail(400, 'Extract the questions first.');

// Pair printed key entries with extracted questions, or refuse: a wrong pairing
// would give a wrong score.
export function matchKey(entries, questions) {
  if (!entries.length) {
    fail(422, 'No answer key was found. It can read "Q." and "A." rows under an "Answer Key" heading, '
      + 'or a list like "1. (2)" or "Q1 (2)". Scanned keys are not supported yet.');
  }
  if (entries.length !== questions.length) {
    fail(422, `The printed key lists ${entries.length} answers but ${questions.length} questions were extracted, `
      + 'so they cannot be matched safely. Extract the whole paper, or enter the key yourself.');
  }
  const sameNumbers = entries.every((e, i) => e.number === questions[i].printed_number);
  if (!sameNumbers && !entries.every((e, i) => e.number === i + 1)) {
    fail(422, 'The numbering in the printed key does not line up with the extracted questions. Enter the key yourself.');
  }
  if (entries.some((e, i) => e.subject && questions[i].subject !== 'Unknown' && e.subject !== questions[i].subject)) {
    fail(422, 'The subjects in the printed key do not line up with the extracted questions. Enter the key yourself.');
  }
  const key = {}, unreadable = [];
  entries.forEach((e, i) => {
    const value = e.value.replace(/^[() .]+|[() .]+$/g, '');
    if (['1', '2', '3', '4'].includes(value)) key[questions[i].id] = Number(value);
    else unreadable.push({id: questions[i].id, printed: e.value});
  });
  return {key, unreadable};
}

// +4 correct, -1 wrong, 0 unanswered. Questions without a key are not scored.
export function score(attempt, key) {
  const marks = {correct: 0, wrong: 0, unanswered: 0, unscored: 0};
  for (const id of attempt.question_ids) {
    const right = key[id], chosen = attempt.answers[id];
    if (right === undefined) marks.unscored++;
    else if (chosen === undefined) marks.unanswered++;
    else if (chosen === right) marks.correct++;
    else marks.wrong++;
  }
  const keyed = attempt.question_ids.length - marks.unscored;
  return keyed ? {...marks, score: 4 * marks.correct - marks.wrong, max: 4 * keyed} : null;
}

function saveKey(id, key) {
  return locked(async () => {
    const record = await loadPaper(id);
    const ids = new Set(questionsOf(record).map(q => String(q.id)));
    if (Object.entries(key).some(([k, v]) => !ids.has(k) || ![1, 2, 3, 4].includes(v))) {
      fail(400, 'The key has an unknown question or option.');
    }
    record.result.key = key;
    await put('papers', record);
    return {key};
  });
}

// Reads the key from the paper itself, or from another PDF if one is given.
async function readKeyFromPdf(id, other) {
  const record = await loadPaper(id);
  const questions = questionsOf(record);
  const pdf = other || await get('files', `${id}/pdf`) || fail(404, 'The PDF is missing. Please upload it again.');
  let found;
  try {
    found = await findAnswerTable(pdf);
  } catch (x) {
    fail(422, `Could not read that PDF: ${x?.message || x}`);
  }
  const {entries, used} = found;
  return {...matchKey(entries, questions), pages: used};
}

// For papers without subject headings: Physics, then Chemistry, then Biology.
function setSubjects(id, {physicsEnd, chemistryEnd}) {
  return locked(async () => {
    const record = await loadPaper(id);
    const questions = questionsOf(record);
    if (!(Number.isInteger(physicsEnd) && Number.isInteger(chemistryEnd)
        && physicsEnd >= 1 && chemistryEnd > physicsEnd && chemistryEnd < questions.length)) {
      fail(400, `Enter two question counts in order, both below ${questions.length}.`);
    }
    questions.forEach((q, i) => {
      q.subject = i < physicsEnd ? 'Physics' : i < chemistryEnd ? 'Chemistry' : 'Biology';
    });
    await put('papers', record);
    return (await viewPaper(record)).result;
  });
}

// ---- tests ---------------------------------------------------------------
// With no server, the exam clock uses this device's time.

const loadAttempt = async id =>
  await get('attempts', id) || fail(404, 'Test not found. It may have been deleted.');
const attemptsOf = async paperId => (await all('attempts')).filter(a => a.paper_id === paperId);
const expired = (a, grace = 0) => a.mode === 'exam' && !a.submitted_at && seconds() >= a.deadline + grace;

async function finish(attempt, when) {
  attempt.submitted_at = when;
  if (attempt.mode === 'exam') attempt.elapsed = Math.floor(when - attempt.created_at);
  await put('attempts', attempt);
}

async function deleteAttempts(paperId) {
  for (const a of await attemptsOf(paperId)) await remove('attempts', a.attempt_id);
}

// The key is handed to the screens only once the test has been submitted.
async function viewAttempt(attempt) {
  const key = attempt.submitted_at ? keyOf(await get('papers', attempt.paper_id)) : {};
  return {
    ...attempt,
    questions: await Promise.all(attempt.questions.map(withImages)),
    remaining: attempt.mode === 'exam' && !attempt.submitted_at ? Math.max(0, attempt.deadline - seconds()) : null,
    key: Object.fromEntries(attempt.question_ids.filter(i => key[i] !== undefined).map(i => [i, key[i]])),
    score: score(attempt, key),
  };
}

function apply(attempt, progress) {
  const ids = new Set(attempt.question_ids);
  attempt.answers = Object.fromEntries(Object.entries(progress.answers)
    .filter(([k, v]) => ids.has(Number(k)) && [1, 2, 3, 4].includes(v)));
  attempt.marked = progress.marked.filter(i => ids.has(i));
  attempt.visited = progress.visited.filter(i => ids.has(i));
  attempt.current = Math.min(Math.max(progress.current, 0), ids.size - 1);
  if (attempt.mode === 'practice') attempt.elapsed = Math.max(attempt.elapsed, progress.elapsed);
}

function startAttempt(paperId, wanted) {
  return locked(async () => {
    const record = await loadPaper(paperId);
    const {mode, subject, timer = 'off', minutes} = wanted;
    if (!['practice', 'exam'].includes(mode) || !['off', 'stopwatch', 'countdown'].includes(timer)) {
      fail(400, 'Unknown test setting.');
    }
    const timed = mode === 'exam' || timer === 'countdown';
    if (timed && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 600)) {
      fail(400, 'Enter the time in minutes (1 to 600).');
    }
    const questions = (record.result?.questions || [])
      .filter(q => !q.removed && (subject === null || q.subject === subject))
      .map(({id, printed_number, subject: s, images}) => ({id, printed_number, subject: s, images}));
    if (!questions.length) fail(400, 'There are no questions to test. Extract the paper first.');
    if ((await attemptsOf(paperId)).some(a => !a.submitted_at && !expired(a))) {
      fail(409, 'Finish or discard the unfinished test first.');
    }
    const now = seconds();
    const attempt = {
      attempt_id: newId(), paper_id: paperId, filename: record.filename, mode, subject,
      timer: mode === 'exam' ? 'countdown' : timer, minutes: timed ? minutes : null,
      created_at: now, deadline: mode === 'exam' ? now + minutes * 60 : null, submitted_at: null,
      questions, question_ids: questions.map(q => q.id),
      answers: {}, marked: [], visited: [], current: 0, elapsed: 0,
    };
    await put('attempts', attempt);
    return viewAttempt(attempt);
  });
}

function listAttempts(paperId) {
  return locked(async () => {
    const key = keyOf(await loadPaper(paperId));
    const rows = [];
    for (const a of await attemptsOf(paperId)) {
      if (expired(a)) await finish(a, a.deadline);
      rows.push({
        attempt_id: a.attempt_id, mode: a.mode, subject: a.subject, created_at: a.created_at,
        submitted: Boolean(a.submitted_at), attempted: Object.keys(a.answers).length,
        total: a.question_ids.length, score: a.submitted_at ? score(a, key) : null,
      });
    }
    return rows.sort((a, b) => b.created_at - a.created_at);
  });
}

const getAttempt = id => locked(async () => {
  const attempt = await loadAttempt(id);
  if (expired(attempt)) await finish(attempt, attempt.deadline);
  return viewAttempt(attempt);
});

const saveProgress = (id, progress) => locked(async () => {
  const attempt = await loadAttempt(id);
  if (expired(attempt, GRACE)) await finish(attempt, attempt.deadline);
  if (attempt.submitted_at) fail(409, 'This test has already been submitted.');
  apply(attempt, progress);
  await put('attempts', attempt);
  return {saved: true};
});

const submit = (id, progress) => locked(async () => {
  const attempt = await loadAttempt(id);
  if (!attempt.submitted_at) {
    if (expired(attempt, GRACE)) {
      await finish(attempt, attempt.deadline); // keep what was saved in time
    } else {
      apply(attempt, progress);
      await finish(attempt, Math.min(seconds(), attempt.deadline || Infinity));
    }
  }
  return viewAttempt(attempt);
});

const discard = id => locked(async () => {
  await loadAttempt(id);
  await remove('attempts', id);
  return {deleted: id};
});

// ---- the same addresses the Python backend answers ------------------------

const ROUTES = [
  ['GET', /^\/api\/papers$/, () => listPapers()],
  ['POST', /^\/api\/papers$/, (m, body) => upload(body.get('file'))],
  ['GET', /^\/api\/papers\/(\w+)$/, async ([id]) => viewPaper(await loadPaper(id))],
  ['DELETE', /^\/api\/papers\/(\w+)$/, ([id]) => deletePaper(id)],
  ['POST', /^\/api\/papers\/(\w+)\/extract$/, ([id], body, query) =>
    extract(id, query.has('last_page') ? Number(query.get('last_page')) : null)],
  ['PATCH', /^\/api\/papers\/(\w+)\/questions\/(\d+)$/, ([id, q], body) => changeQuestion(id, Number(q), body)],
  ['GET', /^\/api\/papers\/(\w+)\/attempts$/, ([id]) => listAttempts(id)],
  ['POST', /^\/api\/papers\/(\w+)\/attempts$/, ([id], body) => startAttempt(id, body)],
  ['GET', /^\/api\/papers\/(\w+)\/key$/, async ([id]) => ({key: keyOf(await loadPaper(id))})],
  ['POST', /^\/api\/papers\/(\w+)\/key$/, ([id], body) => saveKey(id, body.key)],
  ['POST', /^\/api\/papers\/(\w+)\/key\/read$/, ([id], body) => readKeyFromPdf(id, body?.get('file'))],
  ['POST', /^\/api\/papers\/(\w+)\/scan$/, ([id], body) => cutPaper(id, body)],
  ['POST', /^\/api\/papers\/(\w+)\/ocr$/, ([id], body) => readNumbers(id, body)],
  ['POST', /^\/api\/papers\/(\w+)\/subjects$/, ([id], body) => setSubjects(id, body)],
  ['GET', /^\/api\/attempts\/(\w+)$/, ([id]) => getAttempt(id)],
  ['DELETE', /^\/api\/attempts\/(\w+)$/, ([id]) => discard(id)],
  ['POST', /^\/api\/attempts\/(\w+)\/progress$/, ([id], body) => saveProgress(id, body)],
  ['POST', /^\/api\/attempts\/(\w+)\/submit$/, ([id], body) => submit(id, body)],
];

export async function api(url, options = {}, fallback) {
  const {pathname, searchParams} = new URL(url, 'http://device');
  const method = options.method || 'GET';
  const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
  try {
    for (const [verb, pattern, handle] of ROUTES) {
      const match = verb === method && pathname.match(pattern);
      if (match) return await handle(match.slice(1), body, searchParams);
    }
    fail(404, 'Not found');
  } catch (x) {
    if (x instanceof Failure) throw x;
    console.error(x);
    throw Error(`${fallback}: ${x?.message || x}`);
  }
}
