import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Upload, FileText, CheckCircle2, AlertCircle, BookOpen} from 'lucide-react';
import {API, OFFLINE, api, sendJson, subjectName} from './api.js';
import {judge, keyOf, lineAt, suggest, withoutDuplicates} from './markcheck.js';
import {Attempt, TestPanel} from './test.jsx';
import {KeyPanel} from './key.jsx';
import './style.css';


function pageHint(page) {
  const labels = page.detected_question_numbers.length;
  if (labels) return `${labels} possible labels`;
  return page.text_available ? 'Text found' : 'Scanned/image page';
}

const FILTERS = [
  ['all', 'All', q => !q.removed],
  ['review', 'To review', q => !q.removed && q.needs_review],
  ['removed', 'Removed', q => q.removed],
];

function Questions({paperId, result, onChange}) {
  const [index, setIndex] = useState(0);
  const [filter, setFilter] = useState('all');
  const [zoom, setZoom] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const viewer = useRef(null);

  // The number list is below the question, so bring the question back into view.
  function open(i) {
    setIndex(i);
    viewer.current.scrollIntoView({block: 'start'});
  }

  async function change(question, values) {
    setSaving(true);
    setError('');
    try {
      const saved = await api(`/api/papers/${paperId}/questions/${question.id}`, {
        method: 'PATCH',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(values),
      }, 'Could not save the change');
      onChange(saved);
    } catch (x) {
      setError(x.message);
    } finally {
      setSaving(false);
    }
  }

  const all = result.questions;
  const kept = all.filter(q => !q.removed);
  const shown = all.filter(FILTERS.find(f => f[0] === filter)[2]);
  const position = Math.max(0, Math.min(index, shown.length - 1));
  const question = shown[position];

  const groups = [];
  shown.forEach((q, i) => {
    const name = subjectName(q);
    if (groups.at(-1)?.name !== name) groups.push({name, items: []});
    groups.at(-1).items.push({q, i});
  });
  const totals = {};
  kept.forEach(q => totals[subjectName(q)] = (totals[subjectName(q)] || 0) + 1);

  return <>
    <div className="summary">
      <b>{kept.length} questions</b>
      {result.layout && <small>Read as {result.layout}.</small>}
      <div className="chips">
        {Object.entries(totals).map(([name, n]) => <span key={name}>{name}: {n}</span>)}
      </div>
      <small>Saved automatically. Check that the counts match your paper. An empty review list does not guarantee every question is correct.</small>
      <div className="tabs filters">
        {FILTERS.map(([key, label, test]) =>
          <button key={key} className={filter === key ? 'active' : ''}
            onClick={() => { setFilter(key); setIndex(0); }}>{label} ({all.filter(test).length})</button>)}
      </div>
    </div>

    <div className="viewer" ref={viewer}>
      {!question && <p>No questions in this list.</p>}
      {question && <>
        <div className="viewerHead">
          <b>{subjectName(question)} · Q{question.printed_number}</b>
          <small>{position + 1} of {shown.length} · PDF page {[...new Set(question.segments.map(s => s.page))].join(', ')}</small>
          <button className="plain" onClick={() => setZoom(!zoom)}>{zoom ? 'Fit width' : 'Zoom in'}</button>
        </div>
        {question.needs_review && <div className="warning">
          <AlertCircle size={16}/> To review: {question.problems.join('; ') || 'marked by you'}
        </div>}
        <div className="crops">
          <div className={zoom ? 'stack zoomed' : 'stack'}>
            {question.image_urls.map((url, i) =>
              <img key={url} src={API + url} alt={`Question ${question.printed_number}, part ${i + 1}`}/>)}
          </div>
        </div>
        <div className="actions">
          {question.removed
            ? <button className="plain" disabled={saving} onClick={() => change(question, {removed: false})}>Restore question</button>
            : <>
              <button className="plain" disabled={saving} onClick={() => change(question, {needs_review: !question.needs_review})}>
                {question.needs_review ? 'Looks fine, clear mark' : 'Mark for review'}
              </button>
              <button className="plain danger" disabled={saving} onClick={() => change(question, {removed: true})}>Remove</button>
            </>}
        </div>
        {error && <div className="error"><AlertCircle size={17}/>{error}</div>}
        <details>
          <summary>Extracted text (may miss equations; trust the image)</summary>
          <p>{question.text || '(no text)'}</p>
          {question.options.map(o =>
            <p key={o.label}>({o.label}) {o.text || (o.has_picture ? '[picture]' : '(no text)')}</p>)}
        </details>
        <div className="nav">
          <button className="btn" disabled={position === 0} onClick={() => setIndex(position - 1)}>Previous</button>
          <button className="btn" disabled={position === shown.length - 1} onClick={() => setIndex(position + 1)}>Next</button>
        </div>
      </>}
    </div>

    {shown.length > 0 && <div className="palette">
      {groups.map(group => <div key={group.items[0].q.id}>
        <h3>{group.name}</h3>
        <div className="numbers">
          {group.items.map(({q, i}) =>
            <button key={q.id}
              className={[i === position && 'active', q.needs_review && 'flag'].filter(Boolean).join(' ')}
              onClick={() => open(i)}>{q.printed_number}</button>)}
        </div>
      </div>)}
    </div>}
  </>;
}

// For papers that have no subject headings.
function Subjects({paperId, total, onChange}) {
  const usual = total === 180 ? [45, 90] : total === 200 ? [50, 100] : ['', ''];
  const [physics, setPhysics] = useState(usual[0]);
  const [chemistry, setChemistry] = useState(usual[1]);
  const [error, setError] = useState('');

  async function save(e) {
    e.preventDefault();
    setError('');
    try {
      onChange(await api(`/api/papers/${paperId}/subjects`,
        sendJson({physicsEnd: Number(physics), chemistryEnd: Number(chemistry)}), 'Could not set the subjects'));
    } catch (x) {
      setError(x.message);
    }
  }

  return <form className="testPanel" onSubmit={save}>
    <h3>Set subjects (optional)</h3>
    <p className="hint">No subject headings were found. Check these against your paper. Questions after Chemistry become Biology.</p>
    <div className="fields">
      <label>Physics ends at question
        <input type="number" inputMode="numeric" value={physics} onChange={e => setPhysics(e.target.value)}/>
      </label>
      <label>Chemistry ends at question
        <input type="number" inputMode="numeric" value={chemistry} onChange={e => setChemistry(e.target.value)}/>
      </label>
    </div>
    <button className="btn">Set subjects</button>
    {error && <div className="error">{error}</div>}
  </form>;
}

// "Page 5 of 24" while a long job runs (sent by the offline reader).
function useProgress(active) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!active) { setText(''); return undefined; }
    const listen = e => setText(e.detail || '');
    window.addEventListener('pdf-progress', listen);
    return () => window.removeEventListener('pdf-progress', listen);
  }, [active]);
  return text;
}

// For scanned papers: the app guesses where each question starts; the user fixes the guesses.
function Marks({paperId, scan, pages, onDone}) {
  const [columns, setColumns] = useState(scan.columns);
  const [marks, setMarks] = useState(() => withoutDuplicates(scan.marks));
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const progress = useProgress(busy || checking);
  const [reads, setReads] = useState(() => new Map(Object.entries(scan.ocr?.reads || {})));
  const [tokens, setTokens] = useState(() => scan.ocr?.tokens || null);
  const [error, setError] = useState('');
  const shown = m => columns === 'two' || m.column === 0;
  const order = marks.filter(shown).sort((a, b) => a.page - b.page || a.column - b.column || a.y - b.y);
  const here = order.filter(m => m.page === index + 1);
  const page = scan.pages[index];
  const verdict = judge(order, reads);
  const checked = reads.size > 0;
  const ideas = tokens ? suggest(order, verdict, tokens) : [];
  const ideasHere = ideas.filter(m => m.page === index + 1);

  function tap(e) {
    const box = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - box.top) / box.height, x = (e.clientX - box.left) / box.width;
    const column = x < lineAt(page, y) ? 0 : 1;
    if (columns === 'left' && column === 1) return;
    const near = here.find(m => m.column === column && Math.abs(m.y + 0.007 - y) < 0.015);
    setMarks(near ? marks.filter(m => !(m.page === near.page && m.column === near.column && Math.abs(m.y - near.y) < 0.004))
      : [...marks, {page: index + 1, column, y: Math.max(0, y - 0.007)}]);
  }

  // Optional: reads the number beside each mark (OCR) and flags marks that do not look right.
  async function check() {
    setChecking(true);
    setError('');
    try {
      const todo = order.filter(m => !reads.has(keyOf(m)));
      const got = await api(`/api/papers/${paperId}/ocr`, sendJson({marks: todo, strips: !tokens}), 'Could not read the numbers');
      const next = new Map(reads);
      got.reads.forEach(r => next.set(keyOf(r), r.number));
      setReads(next);
      if (!tokens) setTokens(got.tokens || []);
    } catch (x) {
      setError(x.message);
    } finally {
      setChecking(false);
    }
  }

  // Adds every mark OCR suggested (numbers it found that no mark covers).
  function addIdeas() {
    setMarks([...marks, ...ideas.map(m => ({page: m.page, column: m.column, y: m.y}))]);
    const next = new Map(reads);
    ideas.forEach(m => next.set(keyOf(m), m.n));
    setReads(next);
  }

  // Jumps to the next page (after this one, then from the start) that has an orange mark.
  function nextDoubtful() {
    const pagesWith = [...new Set(order.filter((_, i) => verdict.state[i] === 'doubtful').map(m => m.page))].sort((a, b) => a - b);
    const next = pagesWith.find(p => p > index + 1) ?? pagesWith[0];
    if (next) setIndex(next - 1);
  }

  async function cut() {
    setBusy(true);
    setError('');
    try {
      onDone(await api(`/api/papers/${paperId}/scan`, sendJson({columns, marks}), 'Could not cut the questions'));
    } catch (x) {
      setError(x.message);
      setBusy(false);
    }
  }

  return <section className="testPanel marks">
    <h3>Check where each question starts</h3>
    <p className="hint">This paper is a scan, so the app guessed the red marks from the picture. Tap beside a question number to add a mark; tap a mark to remove it. Numbers follow the order of the marks, so a missed or extra mark shifts the later ones. Go through every page.</p>
    <div className="tabs">
      <button className={columns === 'left' ? 'active' : ''} onClick={() => setColumns('left')}>Left column only</button>
      <button className={columns === 'two' ? 'active' : ''} onClick={() => setColumns('two')}>Both columns</button>
    </div>
    <p className="hint">{columns === 'left' ? 'Use "Left column only" when the right column is a translation of the left.' : 'Both columns are read, left one first.'}</p>
    <div className="viewerHead">
      <b>Page {index + 1} of {pages.length}</b>
      <small>{here.length} marks here · {order.length} in total</small>
    </div>
    <div className="markPage" onClick={tap}>
      <img src={API + pages[index].image_url} alt={'Page ' + (index + 1)} draggable="false"/>
      <svg className="markMid" viewBox="0 0 1 1" preserveAspectRatio="none">
        <line x1={lineAt(page, 0)} y1="0" x2={lineAt(page, 1)} y2="1" vectorEffect="non-scaling-stroke"/></svg>
      {ideasHere.map(m => <b key={'i' + m.column + m.y} className="markLine idea"
        style={{top: m.y * 100 + '%', left: m.column ? lineAt(page, m.y) * 100 + '%' : 0,
          width: (m.column ? 1 - lineAt(page, m.y) : lineAt(page, m.y)) * 100 + '%'}}><span>OCR sees {m.n}</span></b>)}
      {here.map(m => {
        const at = order.indexOf(m), state = verdict.state[at], read = verdict.value[at];
        return <b key={at} className={'markLine' + (state === 'doubtful' ? ' doubt' : '')}
          style={{top: m.y * 100 + '%', left: m.column ? lineAt(page, m.y) * 100 + '%' : 0,
            width: (m.column ? 1 - lineAt(page, m.y) : lineAt(page, m.y)) * 100 + '%'}}>
          <span>{at + 1}{state === 'doubtful' ? ' ?' : state === 'ok' && read !== at + 1 ? ` · reads ${read}` : ''}</span></b>;
      })}
    </div>
    <div className="nav">
      <button className="btn" disabled={index === 0} onClick={() => setIndex(index - 1)}>Previous page</button>
      <button className="btn" disabled={index === pages.length - 1} onClick={() => setIndex(index + 1)}>Next page</button>
    </div>
    <div className="ocrBox">
      <button className="btn" disabled={busy || checking || !order.length || order.every(m => reads.has(keyOf(m)))} onClick={check}>
        {checking ? (progress || 'Reading numbers…') : checked ? 'Check new marks with OCR' : 'Check marks with OCR (optional)'}
      </button>
      {!checked && <small>Reads the printed number beside each mark and points out marks that look wrong. It only gives hints; you decide. Takes a minute or two. The first time on the website it downloads about 10 MB.</small>}
      {checked && <div className="ocrNote">
        <p>A number was read beside <b>{verdict.confirmed}</b> of {order.length} marks.
          {verdict.doubtful > 0 && <> <b>{verdict.doubtful}</b> are orange ("?"): no number was read there, or it does not fit the marks around it.</>}
          {verdict.twice.length > 0 && <> Read twice: {verdict.twice.join(', ')}.</>}</p>
        {ideas.length > 0 && <p>OCR also found <b>{ideas.length}</b> question number{ideas.length > 1 ? 's' : ''} with no mark (green dashed lines, on page{new Set(ideas.map(m => m.page)).size > 1 ? 's' : ''} {[...new Set(ideas.map(m => m.page))].join(', ')}).
          <button className="btn" onClick={addIdeas}>Add the {ideas.length} mark{ideas.length > 1 ? 's' : ''} OCR found</button></p>}
        {verdict.firstOff && <p>The printed numbers first stop matching the marks at mark {verdict.firstOff.at} (it reads {verdict.firstOff.read}, page {verdict.firstOff.page}). An extra or a missing mark is just before it.
          <button className="plain jump" onClick={() => setIndex(verdict.firstOff.page - 1)}>Open page {verdict.firstOff.page}</button></p>}
        {verdict.doubtful > 0 && <button className="btn" onClick={nextDoubtful}>Go to the next page with an orange mark</button>}
        {verdict.missing.length > 0 && <>
          <p>Numbers not found. Each is a mark that may be missing, or one whose number could not be read. Tap one to open the page where it should be:</p>
          <div className="jumps">{verdict.missing.slice(0, 60).map(x =>
            <button key={x.n} className="plain jump" onClick={() => setIndex(x.from - 1)}>
              <b>{x.n}</b> <small>{x.from === x.to ? 'p.' + x.from : `p.${x.from}–${x.to}`}</small></button>)}</div></>}
        {!verdict.doubtful && !verdict.missing.length && <p>Every number from 1 to {verdict.top} was found once.</p>}
        <p><small>These are hints from OCR, which can be wrong: an orange mark is often a real question whose number could not be read. Look at each one before you change it.</small></p>
      </div>}
    </div>
    <button className="btn cut" disabled={busy || !order.length} onClick={cut}>
      {busy ? (progress || 'Cutting…') : `Cut ${order.length} questions`}
    </button>
    {error && <div className="error">{error}</div>}
  </section>;
}

function SavedPapers({papers, onOpen, onDelete}) {
  return <section className="saved">
    <h3>Saved papers</h3>
    {papers.map(p => <div className="savedRow" key={p.paper_id}>
      <button className="savedOpen" onClick={() => onOpen(p.paper_id)}>
        <b>{p.filename}</b>
        <small>
          {new Date(p.uploaded_at * 1000).toLocaleString()} · {p.question_count === null
            ? 'not extracted yet'
            : `${p.question_count} questions` + (p.review_count ? `, ${p.review_count} to review` : '')}
        </small>
      </button>
      <button className="plain danger" onClick={() => onDelete(p)}>Delete</button>
    </div>)}
  </section>;
}

// The open paper (#id) or test (#test-id) is kept in the address, so a refresh
// returns to it.
function remember(paperId) {
  history.replaceState(null, '', paperId ? '#' + paperId : location.pathname + location.search);
}

function App() {
  const [paper, setPaper] = useState(null);
  const [busy, setBusy] = useState(false);
  const uploadProgress = useProgress(busy);
  const [error, setError] = useState('');
  const [idx, setIdx] = useState(0);
  const [lastPage, setLastPage] = useState('');
  const [extracting, setExtracting] = useState(false);
  const progress = useProgress(extracting);
  const [result, setResult] = useState(null);
  const [view, setView] = useState('pages');
  const [run, setRun] = useState(0);
  const [saved, setSaved] = useState([]);
  const [emptyRun, setEmptyRun] = useState(null);
  const [attemptId, setAttemptId] = useState(null);
  const [attemptCount, setAttemptCount] = useState(0);
  const [unfinished, setUnfinished] = useState(false);
  const [keyCount, setKeyCount] = useState(0);
  const [keyVersion, setKeyVersion] = useState(0);
  const [scan, setScan] = useState(null);

  const onAttempts = rows => {
    setAttemptCount(rows.length);
    setUnfinished(rows.some(a => !a.submitted));
  };
  const onKey = (count, changed) => {
    setKeyCount(count);
    if (changed) setKeyVersion(v => v + 1);  // refresh the scores in the test list
  };

  function openAttempt(id) {
    setAttemptId(id);
    remember('test-' + id);
    window.scrollTo(0, 0);
  }

  function leaveAttempt(paperId) {
    setAttemptId(null);
    setPaper(null);
    setResult(null);
    setError('');
    remember(paperId);
    if (paperId) openPaper(paperId);
  }

  function show(record) {
    setPaper(record);
    setResult(record.result);
    setEmptyRun(null);
    setAttemptCount(0);
    setUnfinished(false);
    setKeyCount(0);
    setIdx(0);
    setScan(record.result ? null : record.scan || null);
    setLastPage(record.result?.last_page ?? '');
    setView(record.result ? 'questions' : 'pages');
    setRun(n => n + 1);
    remember(record.paper_id);
  }

  function close() {
    setPaper(null);
    setResult(null);
    setError('');
    remember(null);
  }

  async function openPaper(paperId) {
    setError('');
    try {
      show(await api('/api/papers/' + paperId, undefined, 'Could not open the paper'));
    } catch (x) {
      remember(null);
      setError(x.message);
    }
  }

  async function loadList() {
    try {
      setSaved(await api('/api/papers', undefined, 'Could not load saved papers'));
    } catch (x) {
      setError(x.message);
    }
  }

  async function deletePaper(p) {
    if (!window.confirm(`Delete "${p.filename}", its saved questions and tests? This cannot be undone.`)) return;
    setError('');
    try {
      await api('/api/papers/' + p.paper_id, {method: 'DELETE'}, 'Could not delete the paper');
    } catch (x) {
      setError(x.message);
    }
    loadList();
  }

  useEffect(() => {
    const id = location.hash.slice(1);
    if (id.startsWith('test-')) setAttemptId(id.slice(5));
    else if (id) openPaper(id);
  }, []);

  useEffect(() => {
    if (!paper) loadList();
  }, [paper]);

  async function upload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    close();
    setBusy(true);
    const data = new FormData();
    data.append('file', file);
    try {
      const uploaded = await api('/api/papers', {method: 'POST', body: data}, 'Upload failed');
      show(uploaded);
    } catch (x) {
      setError(x.message);
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  }

  async function extractQuestions(e) {
    e.preventDefault();
    if ((attemptCount > 0 || keyCount > 0 || result?.questions.some(q => q.edited)) &&
        !window.confirm('Extracting again clears your review marks, brings back removed questions and deletes the answer key and tests for this paper. Continue?')) return;
    setError('');
    setEmptyRun(null);
    setExtracting(true);
    const query = lastPage ? '?last_page=' + encodeURIComponent(lastPage) : '';
    try {
      const found = await api(`/api/papers/${paper.paper_id}/extract${query}`, {method: 'POST'}, 'Extraction failed');
      setScan(found.scan || null);
      if (found.count) {
        setResult(found);
        setAttemptCount(0);
        setUnfinished(false);
        setKeyCount(0);
        setRun(n => n + 1);
        setView('questions');
      } else {
        setEmptyRun(found);
      }
    } catch (x) {
      setError(x.message);
    } finally {
      setExtracting(false);
    }
  }

  const page = paper?.pages[idx];
  const scanned = (emptyRun || result)?.scanned_pages || [];
  const update = question => setResult(current =>
    ({...current, questions: current.questions.map(q => q.id === question.id ? question : q)}));

  if (attemptId) return <main className="shell">
    <Attempt attemptId={attemptId} onExit={leaveAttempt}/>
  </main>;

  return <main className="shell">
    <header>
      <div className="brand">
        <div className="logo"><BookOpen/></div>
        <div><b>PDF to Mock Test</b><small>Question paper to mock test</small></div>
      </div>
      <span className="pill">FREE</span>
    </header>

    <section className="hero">
      <p className="eyebrow">YOUR QUESTION BANK WORKSPACE</p>
      <h1>Turn your PDFs into<br/><span>practice tests.</span></h1>
      <p>Upload a paper, check its questions, then practise or take a timed exam.</p>
    </section>

    <section className="upload">
      <div className="uploadIcon"><Upload/></div>
      <div className="uploadText"><b>Upload question paper</b><small>PDF only · Maximum 100 MB</small></div>
      <label className="btn">
        {busy ? 'Processing…' : 'Choose PDF'}
        <input type="file" accept="application/pdf,.pdf" onChange={upload} disabled={busy || extracting}/>
      </label>
    </section>

    {!paper && !busy && saved.length > 0 && <SavedPapers papers={saved} onOpen={openPaper} onDelete={deletePaper}/>}

    {error && !paper && <div className="error"><AlertCircle size={17}/>{error}</div>}
    {busy && <p className="notice">Rendering PDF pages…{uploadProgress && <> <b>{uploadProgress}</b></>}</p>}

    {paper && <>
      <button className="plain back" onClick={close} disabled={extracting}>← All papers</button>
      <div className="paperHead">
        <div>
          <p className="eyebrow">PAPER</p>
          <h2><FileText size={19}/> {paper.filename}</h2>
          <small>{paper.page_count} pages · ID {paper.paper_id}</small>
        </div>
        <span className="ok"><CheckCircle2 size={16}/> Processed</span>
      </div>
      <form className="extractBar" onSubmit={extractQuestions}>
        <label>
          Last question page <small>(optional: stop before answer keys or solutions)</small>
          <input type="number" inputMode="numeric" min="1" max={paper.page_count} value={lastPage}
            placeholder={`1 to ${paper.page_count}`} onChange={e => setLastPage(e.target.value)}/>
        </label>
        <button className="btn" disabled={extracting}>{extracting ? 'Extracting…' : 'Extract questions'}</button>
      </form>
      {extracting && <p className="notice">Finding questions and saving their images. This can take a minute.{progress && <> <b>{progress}</b></>}</p>}
      {error && <div className="error"><AlertCircle size={17}/>{error}</div>}
      {scanned.length > 0 && !emptyRun?.reason && <p className="notice">
        Pages with no text were skipped (scanned pages are not supported yet): {scanned.join(', ')}
      </p>}
      {emptyRun && <p className="notice">
        {emptyRun.scan ? 'This PDF is a scan (pictures of pages), so there is no text to read. Check the question starts below.'
          : emptyRun.reason === 'scanned'
          ? 'This PDF is a scan (pictures of pages). Scanned papers are not supported yet, so nothing was changed.'
          : 'No questions found, so nothing was changed. Supported: options "(1)" to "(4)" with questions numbered "1)" in one column'
            + (OFFLINE ? ', or "1." in two columns.' : '.')}
      </p>}

      {OFFLINE && scan && !result && !extracting && <Marks key={'marks' + run} paperId={paper.paper_id} scan={scan} pages={paper.pages}
        onDone={next => { setResult(next); setScan(null); setAttemptCount(0); setUnfinished(false); setKeyCount(0); setRun(n => n + 1); setView('questions'); }}/>}
      {OFFLINE && result && !extracting && result.questions.some(q => q.subject === 'Unknown') &&
        <Subjects key={'subjects' + run} paperId={paper.paper_id} total={result.questions.length}
          onChange={next => { setResult(next); setRun(n => n + 1); }}/>}
      {result && !extracting && <TestPanel key={'test' + run} paperId={paper.paper_id} questions={result.questions}
        keyVersion={keyVersion} onOpen={openAttempt} onAttempts={onAttempts}/>}
      {result && !extracting && <KeyPanel key={'key' + run} paperId={paper.paper_id} questions={result.questions}
        unfinished={unfinished} onSaved={onKey}/>}

      {result && <h3>Check the questions</h3>}
      {result && <div className="tabs">
        <button className={view === 'questions' ? 'active' : ''} onClick={() => setView('questions')}>Questions</button>
        <button className={view === 'pages' ? 'active' : ''} onClick={() => setView('pages')}>PDF pages</button>
      </div>}
      {result && <div hidden={view !== 'questions'}>
        <Questions key={run} paperId={paper.paper_id} result={result} onChange={update}/>
      </div>}

      {view === 'pages' && <div className="workspace">
        <aside>
          <h3>Pages ({paper.page_count})</h3>
          {paper.pages.map((p, i) =>
            <button className={idx === i ? 'page active' : 'page'} key={p.page_number} onClick={() => setIdx(i)}>
              Page {p.page_number}<small>{pageHint(p)}</small>
            </button>)}
        </aside>
        <section className="preview">
          <div className="previewHead"><b>Page {page.page_number}</b></div>
          <img src={API + page.image_url} alt={'PDF page ' + page.page_number}/>
        </section>
      </div>}
    </>}

    {!paper && !busy && !saved.length && <div className="steps">
      <div><b>01</b><strong>Upload PDF</strong><small>Import a question paper</small></div>
      <div><b>02</b><strong>Verify questions</strong><small>Extract and correct</small></div>
      <div><b>03</b><strong>Take CBT</strong><small>Practice or exam mode</small></div>
    </div>}
    <footer>
      Always check extracted questions against the original paper.
      <br/>Made by Ubaid · <a href="https://github.com/ubaidsomehow" target="_blank" rel="noopener noreferrer">github.com/ubaidsomehow</a>
    </footer>
  </main>;
}

createRoot(document.getElementById('root')).render(<App/>);
