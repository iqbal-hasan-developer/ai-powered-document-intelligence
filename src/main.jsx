import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const fields = [
  ['invoiceNumber', 'Invoice number'], ['invoiceDate', 'Invoice date'], ['supplierName', 'Supplier'],
  ['customerName', 'Customer'], ['subtotal', 'Subtotal'], ['tax', 'Tax'], ['total', 'Total'], ['currency', 'Currency'], ['discount', 'Discount'], ['additionalCharges', 'Additional charges'],
];
const editableInvoiceFields = [...fields.map(([key]) => key), 'lineItems', 'taxes', 'otherAdjustments'];
const invoicePatch = (value) => Object.fromEntries(editableInvoiceFields.filter((field) => Object.hasOwn(value || {}, field)).map((field) => [field, value[field]]));
function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  return value;
}
const sameInvoice = (left, right) => JSON.stringify(stableValue(invoicePatch(left))) === JSON.stringify(stableValue(invoicePatch(right)));
const fmt = (value) => value ? new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const money = (value, currency) => value ? `${currency || ''} ${value}`.trim() : '—';

const iconPaths = {
  brand: <><path d="M5 3h10l4 4v14H5z"/><path d="M14 3v5h5M8 12h8M8 16h6"/></>,
  documents: <><path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12h7M9 16h7"/></>,
  review: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  check: <><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,
  alert: <><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16h.01"/></>,
  upload: <><path d="M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  compare: <><path d="M4 8h15l-3-3m3 3-3 3M20 16H5l3-3m-3 3 3 3"/></>,
  chevron: <path d="m9 6 6 6-6 6"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  grid: <><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="14" y="3" width="7" height="8" rx="1"/><rect x="3" y="14" width="8" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
};
function Icon({ name, size = 18 }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{iconPaths[name]}</svg>;
}

function usePanelFocus(onClose) {
  const panelRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    const panel = panelRef.current;
    panel?.querySelector('.close')?.focus();
    const handleKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); }
      if (event.key !== 'Tab' || !panel) return;
      const focusable = [...panel.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]')].filter((element) => element.getClientRects().length);
      if (!focusable.length) return;
      if (event.shiftKey && document.activeElement === focusable[0]) { event.preventDefault(); focusable.at(-1).focus(); }
      else if (!event.shiftKey && document.activeElement === focusable.at(-1)) { event.preventDefault(); focusable[0].focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => { document.removeEventListener('keydown', handleKey); previous?.focus?.(); };
  }, []);
  return panelRef;
}

function App() {
  const [docs, setDocs] = useState([]);
  const [query, setQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchMode, setSearchMode] = useState('auto');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [actualSearchMode, setActualSearchMode] = useState('keyword');
  const [selected, setSelected] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [health, setHealth] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [compareOpen, setCompareOpen] = useState(false);
  const picker = useRef(null);

  async function load() {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    params.set('searchMode', searchMode);
    params.set('page', String(page));
    params.set('limit', '25');
    if (statusFilter.startsWith('review:')) params.set('reviewStatus', statusFilter.slice(7));
    else if (statusFilter !== 'all') params.set('status', statusFilter);
    try {
      const response = await fetch(`/api/documents?${params}`);
      if (!response.ok) throw new Error('Documents could not be loaded. Please try again.');
      setDocs(await response.json()); setTotal(Number(response.headers.get('X-Total-Count') || 0)); setActualSearchMode(response.headers.get('X-Search-Mode') || 'keyword'); setLoadError('');
      const counts = await Promise.all(['all', 'needs_review', 'reviewed', 'failed'].map(async (status) => {
        const response = await fetch(`/api/documents?limit=1${status === 'all' ? '' : `&status=${status}`}`);
        if (!response.ok) throw new Error('Summary unavailable');
        return Number(response.headers.get('X-Total-Count') || 0);
      })).catch(() => null);
      setSummary(counts);
    } catch (error) { setLoadError(error.message || 'Documents could not be loaded.'); }
    finally { setLoading(false); }
  }

  useEffect(() => { const timer = setTimeout(() => setQuery(searchInput.trim()), 350); return () => clearTimeout(timer); }, [searchInput]);
  useEffect(() => { load(); }, [query, statusFilter, page, searchMode]);
  useEffect(() => {
    fetch('/api/health').then((r) => r.json()).then(setHealth).catch(() => setHealth({ status: 'offline' }));
  }, []);
  useEffect(() => {
    if (!docs.some((doc) => doc.status === 'queued' || doc.status === 'processing')) return undefined;
    const timer = setInterval(load, 1800);
    return () => clearInterval(timer);
  }, [docs, query, statusFilter]);

  async function uploadFiles(files) {
    if (!files?.length) return;
    setUploading(true); setNotice('');
    const data = new FormData();
    [...files].forEach((file) => data.append('files', file));
    try {
      const response = await fetch('/api/documents', { method: 'POST', body: data });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Upload failed');
      setNotice(`${result.length} document${result.length === 1 ? '' : 's'} added to the processing queue.`);
      await load();
    } catch (error) { setNotice(error.message); }
    finally { setUploading(false); }
  }

  const openDoc = async (doc) => {
    const response = await fetch(`/api/documents/${doc.id}`);
    if (response.ok) setSelected(await response.json());
  };

  return <main className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon"><Icon name="brand" size={23}/></div><span>Ledgerline<small>Document intelligence</small></span></div>
      <div className="side-label">WORKSPACE</div>
      <nav aria-label="Workspace navigation">
        {[['all', 'Documents', 'documents'], ['needs_review', 'Needs review', 'review'], ['failed', 'Failed jobs', 'alert']].map(([value, label, icon]) => <button key={value} className={`nav ${statusFilter === value ? 'active' : ''}`} aria-current={statusFilter === value ? 'page' : undefined} aria-label={label} title={label} onClick={() => { setPage(1); setStatusFilter(value); }}><span className="nav-glyph"><Icon name={icon}/></span><span className="nav-text">{label}</span></button>)}
      </nav>
      <div className="sidebar-bottom"><span className={`online-dot ${health?.status === 'offline' ? 'offline' : ''}`}/> <span>Local workspace<small>{health?.status === 'offline' ? 'API unavailable' : health?.llmEnabled ? 'AI extraction enabled' : 'Local rules extraction'}</small></span></div>
    </aside>
    <section className="main">
      <header className="topbar"><div className="breadcrumb"><Icon name="grid" size={16}/> Workspace <span>/</span> <strong>Documents</strong></div><div className="workspace-profile"><span className="avatar">LW</span><span>Local workspace</span></div></header>
      <div className="content">
        <div className="heading-row"><div><div className="eyebrow">OPERATIONS</div><h1>Documents</h1><p className="subheading">Review, search, and manage your incoming invoices.</p></div>
          <div className="heading-actions"><button className="secondary" onClick={() => setCompareOpen(true)}><Icon name="compare" size={16}/> Cross-check</button><button className="primary" onClick={() => picker.current?.click()} disabled={uploading}><Icon name="upload" size={17}/> {uploading ? 'Uploading…' : 'Upload documents'}</button></div>
          <input ref={picker} hidden type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xls,.xlsx,.csv" onChange={(e) => uploadFiles(e.target.files)} />
        </div>
        <div className="stats">
          <Stat label="All documents" value={summary?.[0]} accent="blue" glyph="documents" />
          <Stat label="Needs review" value={summary?.[1]} accent="amber" glyph="review" />
          <Stat label="Reviewed" value={summary?.[2]} accent="green" glyph="check" />
          <Stat label="Failed" value={summary?.[3]} accent="red" glyph="alert" />
        </div>
        <div className="dropzone" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); uploadFiles(e.dataTransfer.files); }} data-dragging={dragging}>
          <div className="upload-icon"><Icon name="upload" size={22}/></div><div><strong>Drop invoices to process</strong><span>PDF, JPG, PNG, TIFF, XLSX, XLS, or CSV · up to 20 files, 20 MB each</span></div><button className="secondary" onClick={() => picker.current?.click()}>Browse files</button>
        </div>
        {uploading && <div className="notice" role="status">Uploading documents…</div>}
        {notice && <div className="notice" role="status">{notice}</div>}
        {loadError && <div className="error-box" role="alert">{loadError} <button className="secondary" onClick={load}>Retry</button></div>}
        <div className="table-head"><div><h2>Recent documents</h2><span className="results-count">{docs.length} records</span></div>
          <div className="controls"><label className="search"><Icon name="search" size={17}/><input aria-label="Search documents" value={searchInput} onChange={(e) => { setPage(1); setSearchInput(e.target.value); }} placeholder="Search documents…" /></label>
            <select value={searchMode} onChange={(e) => { setPage(1); setSearchMode(e.target.value); }} aria-label="Search method"><option value="auto">Auto search</option><option value="keyword">Keyword</option><option value="semantic">Semantic</option></select>
            <select value={statusFilter} onChange={(e) => { setPage(1); setStatusFilter(e.target.value); }} aria-label="Filter by status"><option value="all">All statuses</option><option value="queued">Queued</option><option value="processing">Processing</option><option value="needs_review">Needs review</option><option value="reviewed">Reviewed</option><option value="failed">Failed</option><option value="review:pending">Review: pending</option><option value="review:in_review">Review: in review</option><option value="review:needs_attention">Review: needs attention</option><option value="review:reviewed">Review: reviewed</option></select></div>
        </div>
        {searchMode === 'semantic' && actualSearchMode === 'keyword' && query && <div className="notice">Semantic search is unavailable; showing keyword matches.</div>}
        <div className="table-wrap"><table><thead><tr><th>DOCUMENT</th><th>SUPPLIER</th><th>INVOICE DATE</th><th>AMOUNT</th><th>STATUS</th><th></th></tr></thead><tbody>
          {docs.map((doc) => <tr key={doc.id} onClick={() => openDoc(doc)} className="clickable"><td><div className="file-cell"><div className={`file-icon ${doc.filename.split('.').pop().toLowerCase()}`}>{doc.filename.split('.').pop().slice(0, 3).toUpperCase()}</div><div className="file-name"><button onClick={(event) => { event.stopPropagation(); openDoc(doc); }}>{doc.filename}</button><small>{fmt(doc.uploadedAt)}</small></div></div></td><td data-label="Supplier">{doc.invoice?.supplierName || '—'}</td><td data-label="Invoice date">{doc.invoice?.invoiceDate || '—'}</td><td data-label="Amount" className="amount">{money(doc.invoice?.total, doc.invoice?.currency)}</td><td data-label="Status"><Status status={doc.status} /><ReviewBadge status={doc.reviewStatus} /></td><td className="more"><button className="row-action" aria-label={`Review ${doc.filename}`} onClick={(event) => { event.stopPropagation(); openDoc(doc); }}><Icon name="chevron" size={17}/></button></td></tr>)}
          {!docs.length && <tr><td colSpan="6"><div className="empty"><div><Icon name={query || statusFilter !== 'all' ? 'search' : 'documents'} size={24}/></div><strong>{loading ? 'Loading documents…' : query || statusFilter !== 'all' ? 'No matching documents' : 'No documents yet'}</strong><span>{loading ? 'Fetching your workspace.' : query || statusFilter !== 'all' ? 'Try another search or change the status filter.' : 'Upload invoices or spreadsheets to begin processing.'}</span></div></td></tr>}
        </tbody></table></div>
        <footer className="footnote">{total > 25 && <span className="pagination"><button className="secondary" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button><span>Page {page} of {Math.max(1, Math.ceil(total / 25))}</span><button className="secondary" disabled={page >= Math.ceil(total / 25)} onClick={() => setPage((value) => value + 1)}>Next</button></span>}Files stay in this local workspace. Review extracted values before relying on them.</footer>
      </div>
    </section>
    {selected && <DocumentPanel doc={selected} onClose={() => setSelected(null)} onSaved={(updated) => { setSelected(updated); load(); }} />}
    {compareOpen && <CompareDialog documents={docs} onClose={() => setCompareOpen(false)} onCreated={(comparison) => { setNotice(`Comparison saved with ${comparison.summary.matched} matched, ${comparison.summary.unmatched} unmatched, and ${comparison.summary.ambiguous} ambiguous record(s).`); }} />}
  </main>;
}

function Stat({ label, value, accent, glyph }) { return <div className="stat"><div><div className="stat-label">{label}</div><div className="stat-value">{value ?? '—'}</div></div><div className={`stat-glyph ${accent}`}><Icon name={glyph} size={21}/></div></div>; }
function Status({ status }) { const names = { queued: 'Queued', processing: 'Processing', needs_review: 'Needs review', reviewed: 'Reviewed', failed: 'Failed' }; return <span className={`status ${status}`}><i/>{names[status] || status}</span>; }
function ReviewBadge({ status }) { const names = { pending: 'Pending', in_review: 'In review', needs_attention: 'Needs attention', reviewed: 'Reviewed' }; return status ? <span className={`review-badge ${status}`}>{names[status] || status}</span> : null; }

function DocumentPanel({ doc, onClose, onSaved }) {
  const panelRef = usePanelFocus(onClose);
  const [invoiceIndex, setInvoiceIndex] = useState(0);
  const [invoiceDrafts, setInvoiceDrafts] = useState({});
  const savedInvoice = (index, document = doc) => document.invoices?.[index] || (index === 0 ? document.invoice : null) || {};
  const invoice = invoiceDrafts[invoiceIndex] || savedInvoice(invoiceIndex);
  const setInvoice = (next) => {
    setInvoiceDrafts((previous) => ({ ...previous, [invoiceIndex]: next }));
    setReviewNotice('');
    setReviewError('');
  };
  const [liveProcessingStatus, setLiveProcessingStatus] = useState(doc.processingStatus);
  const [liveProcessingProgress, setLiveProcessingProgress] = useState(doc.processingProgress || null);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const [retrySave, setRetrySave] = useState(false);
  const [duplicates, setDuplicates] = useState([]);
  const [comparisons, setComparisons] = useState([]);
  const [history, setHistory] = useState({ correctionHistory: [], reviewStatusHistory: [], processingHistory: [] });
  const [reviewError, setReviewError] = useState('');
  const [reviewNotice, setReviewNotice] = useState('');
  const [draftReviewStatus, setDraftReviewStatus] = useState(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [validationNotice, setValidationNotice] = useState('');
  const changedInvoices = Object.entries(invoiceDrafts).filter(([index, draft]) => !sameInvoice(draft, savedInvoice(Number(index))));
  const reviewChanged = draftReviewStatus != null && draftReviewStatus !== (doc.reviewStatus || 'pending');
  const dirty = changedInvoices.length > 0 || reviewChanged || Boolean(overrideReason.trim() && (draftReviewStatus ?? doc.reviewStatus) === 'reviewed') || retrySave;
  const savedBefore = Boolean(reviewNotice || doc.reviewStatusHistory?.length || doc.reviewStatus === 'reviewed');
  useEffect(() => { setInvoiceIndex(0); setInvoiceDrafts({}); setDraftReviewStatus(null); setReviewNotice(''); setReviewError(''); setRetrySave(false); setOverrideReason(''); setCorrectionReason(''); }, [doc.id]);
  useEffect(() => {
    if (doc.processingStatus === 'completed') {
      setInvoiceIndex(0);
      setInvoiceDrafts({});
    }
  }, [doc.id, doc.processingStatus]);
  useEffect(() => {
    let timer;
    let closed = false;
    const poll = async () => {
      const response = await fetch(`/api/documents/${doc.id}`);
      if (!response.ok || closed) return;
      const current = await response.json();
      setLiveProcessingStatus(current.processingStatus);
      setLiveProcessingProgress(current.processingProgress || null);
      if (['queued', 'processing'].includes(current.processingStatus)) timer = setTimeout(poll, 500);
      else onSaved(current);
    };
    if (['queued', 'processing'].includes(doc.processingStatus)) void poll();
    return () => { closed = true; clearTimeout(timer); };
  }, [doc.id, doc.processingStatus]);
  useEffect(() => {
    Promise.all([
      fetch(`/api/duplicates?documentId=${encodeURIComponent(doc.id)}`).then((response) => response.ok ? response.json() : { duplicates: [] }),
      fetch(`/api/comparisons?documentId=${encodeURIComponent(doc.id)}`).then((response) => response.ok ? response.json() : []),
      fetch(`/api/documents/${doc.id}/history`).then((response) => response.ok ? response.json() : { correctionHistory: [], reviewStatusHistory: [], processingHistory: [] }),
    ]).then(([duplicateResult, comparisonResult, historyResult]) => {
      setDuplicates(duplicateResult.duplicates || []); setComparisons(comparisonResult); setHistory(historyResult);
    }).catch(() => {});
  }, [doc.id, doc.updatedAt]);
  async function save() {
    if (!dirty || saveInFlight.current) return;
    saveInFlight.current = true;
    setSaving(true);
    setReviewError('');
    setReviewNotice('');
    let current = doc;
    let correctionsSaved = false;
    try {
      for (const [index, draft] of changedInvoices) {
        const response = await fetch(`/api/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice: invoicePatch(draft), invoiceIndex: Number(index), ...(correctionReason.trim() ? { reason: correctionReason.trim() } : {}) }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not save corrections.');
        current = result;
        correctionsSaved = true;
        setInvoiceDrafts((previous) => ({ ...previous, [index]: savedInvoice(Number(index), result) }));
        onSaved(result);
      }
      const reviewStatus = draftReviewStatus ?? current.reviewStatus ?? 'pending';
      const response = await fetch(`/api/documents/${doc.id}/review-status`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewStatus, ...(reviewStatus === 'reviewed' && overrideReason.trim() ? { overrideReason: overrideReason.trim() } : {}) }),
      });
      const result = await response.json();
      if (!response.ok) {
        const errors = response.status === 409 ? (current.issues || []).filter((issue) => issue.severity === 'error').map((issue) => issue.message || issue.explanation).filter(Boolean) : [];
        throw new Error([result.error || 'Could not save review.', ...errors].join(' '));
      }
      setDraftReviewStatus(null);
      setOverrideReason('');
      setCorrectionReason('');
      setInvoiceDrafts({});
      setRetrySave(false);
      setHistory((previous) => ({ ...previous, reviewStatusHistory: result.reviewStatusHistory }));
      onSaved({ ...current, status: result.status, reviewStatus: result.reviewStatus, reviewStatusHistory: result.reviewStatusHistory });
      setReviewNotice('Review saved.');
    } catch (error) {
      setRetrySave(true);
      setReviewError(`${correctionsSaved ? 'Corrections saved. Review status was not saved. ' : ''}${error.message || 'Could not save review.'}`);
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }
  async function reprocess() {
    const response = await fetch(`/api/documents/${doc.id}/reprocess`, { method: 'POST' });
    if (response.ok) onSaved(await response.json());
  }
  async function rerunValidation() {
    const response = await fetch(`/api/documents/${doc.id}/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const result = await response.json();
    if (!response.ok) { setReviewError(result.error || 'Could not rerun validation.'); return; }
    const refreshed = await fetch(`/api/documents/${doc.id}`).then((item) => item.json());
    setValidationNotice(`Validation rerun: ${result.summary.errors} error(s), ${result.summary.warnings} warning(s).`);
    onSaved(refreshed);
  }
  function updateLineItem(index, field, nextValue) {
    const lineItems = [...(invoice.lineItems || [])];
    lineItems[index] = { ...lineItems[index], [field]: nextValue || null };
    setInvoice({ ...invoice, lineItems });
  }
  function updateTax(index, field, nextValue) {
    const taxes = [...(invoice.taxes || [])];
    taxes[index] = { ...taxes[index], [field]: nextValue || null };
    setInvoice({ ...invoice, taxes });
  }
  function updateOtherAdjustment(index, field, nextValue) {
    const otherAdjustments = [...(invoice.otherAdjustments || [])];
    otherAdjustments[index] = { ...otherAdjustments[index], [field]: nextValue || null };
    setInvoice({ ...invoice, otherAdjustments });
  }
  return <div className="overlay" onClick={onClose}><section ref={panelRef} className="panel" role="dialog" aria-modal="true" aria-label="Document review" onClick={(e) => e.stopPropagation()}>
    <header className="panel-head"><div><div className="eyebrow">DOCUMENT REVIEW</div><h2>{doc.filename}</h2></div><button className="close" aria-label="Close document review" onClick={onClose}><Icon name="close" size={17}/></button></header>
    <div className="panel-body" inert={saving || undefined}><div className="panel-status"><Status status={doc.status}/>{doc.extractionMethod && <span>Extracted with {doc.extractionMethod === 'llm' ? 'AI' : 'local rules'}</span>}</div>
      {['queued', 'processing'].includes(liveProcessingStatus) && <p className="quiet">Processing: {liveProcessingProgress?.phase || liveProcessingStatus}{liveProcessingProgress?.pagesTotal != null ? ` · ${liveProcessingProgress.pagesCompleted} of ${liveProcessingProgress.pagesTotal} pages` : ''}</p>}
      {doc.error && <div className="error-box">{doc.error}</div>}
      {history.processingHistory?.length > 0 && <div className="quiet">Processing history: {history.processingHistory.map((entry) => `${entry.status} · ${new Date(entry.at).toLocaleString()}`).join(' → ')}</div>}
      {(doc.invoices?.length || 0) > 1 && <label className="record-select">Invoice record<select value={invoiceIndex} onChange={(e) => setInvoiceIndex(Number(e.target.value))}>
        {doc.invoices.map((item, index) => <option value={index} key={index}>{index + 1}. {item.invoiceNumber || 'Unnumbered invoice'}{item.source?.sheet ? ` · ${item.source.sheet} row ${item.source.rows?.[0]}` : ''}</option>)}
      </select></label>}
      <h3>Invoice details</h3>{invoice.source && <p className="source-reference">Source · {invoice.source.sheet ? `${invoice.source.sheet} · rows ${(invoice.source.rows || []).join(', ')}` : invoice.source.pages?.length ? `Pages ${invoice.source.pages.join(', ')}` : invoice.source.kind || 'Document'}</p>}<div className="fields">{fields.map(([key, label]) => <label key={key}>{label}<input value={invoice[key] ?? ''} onChange={(e) => setInvoice({ ...invoice, [key]: e.target.value || null })} placeholder="Not found" /></label>)}</div>
      {doc.issues?.length > 0 && <><h3 className="issues-title">Validation checks <span>{doc.issues.length}</span></h3><div className="issues">{doc.issues.map((issue, index) => <div className={`issue ${issue.severity}`} key={`${issue.code}-${index}`}><b>{issue.severity === 'error' ? '!' : 'i'}</b><span><strong>{issue.ruleId || issue.code}</strong>{issue.message || issue.explanation}{issue.source?.page ? ` · Page ${issue.source.page}` : ''}{issue.source?.sheet ? ` · ${issue.source.sheet}${issue.source.rows?.length ? ` rows ${issue.source.rows.join(', ')}` : ''}` : ''}</span></div>)}</div></>}
      <h3>Review workflow</h3><div className="review-controls"><label>Review status<select value={draftReviewStatus ?? doc.reviewStatus ?? 'pending'} onChange={(event) => { setDraftReviewStatus(event.target.value); setReviewNotice(''); setReviewError(''); }}><option value="pending">Pending</option><option value="in_review">In review</option><option value="needs_attention">Needs attention</option><option value="reviewed">Reviewed</option></select></label><label>Override reason<input value={overrideReason} onChange={(event) => { setOverrideReason(event.target.value); setReviewNotice(''); setReviewError(''); }} placeholder="Required to accept unresolved errors" /></label></div>
      <p className="quiet">Save review applies the selected status and any invoice corrections.</p>
      {doc.validationResults?.summary && <p className="quiet">{doc.validationResults.summary.errors} error(s) · {doc.validationResults.summary.warnings} warning(s) · {doc.validationResults.summary.info} informational finding(s)</p>}
      <button className="secondary validate-button" onClick={rerunValidation}>Re-run validation</button>{validationNotice && <p className="quiet">{validationNotice}</p>}
      <h3>Review history <span className="count-chip">{history.reviewStatusHistory?.length || 0}</span></h3>
      {history.reviewStatusHistory?.length ? <div className="history-list">{history.reviewStatusHistory.slice().reverse().map((entry, index) => <div key={`${entry.timestamp}-${index}`}><strong>{entry.reviewStatus.replaceAll('_', ' ')}</strong><small>{new Date(entry.timestamp).toLocaleString()}{entry.overrideReason ? ` · ${entry.overrideReason}` : ''}</small></div>)}</div> : <p className="quiet">No review status changes have been recorded.</p>}
      <label className="correction-reason">Correction reason<input value={correctionReason} onChange={(event) => setCorrectionReason(event.target.value)} placeholder="Optional note for correction history" /></label>
      {duplicates.length > 0 && <><h3>Potential duplicates <span className="count-chip">{duplicates.length}</span></h3><div className="review-results">{duplicates.map((duplicate, index) => <div key={`${duplicate.documents[0].ref}-${duplicate.documents[1].ref}-${index}`}><strong>{duplicate.type === 'exact' ? 'Exact duplicate' : 'Potential duplicate'}</strong><span>{duplicate.explanation}</span><small>{duplicate.documents.map((source) => `${source.filename} · ${source.invoiceNumber || 'No number'} · ${source.source?.sheet ? `${source.source.sheet} rows ${(source.source.rows || []).join(', ')}` : source.source?.pages ? `pages ${source.source.pages.join(', ')}` : 'source reference unavailable'}`).join(' ↔ ')}</small></div>)}</div></>}
      {comparisons.length > 0 && <><h3>Cross-document comparisons <span className="count-chip">{comparisons.length}</span></h3><div className="review-results">{comparisons.map((comparison) => <div key={comparison.id}><strong>{comparison.type === 'pdf-pdf' ? 'PDF to PDF' : 'PDF to spreadsheet'} · {comparison.summary.conflicts} conflicting match(es)</strong><span>{comparison.sourceDocuments.map((source) => source.filename).join(' ↔ ')}</span><small>{comparison.summary.matched} matched · {comparison.summary.unmatched} unmatched · {comparison.summary.ambiguous} ambiguous</small>{comparison.matchedRecords.flatMap((record) => record.fields.filter((field) => field.status === 'conflict').map((field) => <small key={`${record.left.ref}-${field.field}`}>{field.field}: {field.leftValue ?? '—'} vs {field.rightValue ?? '—'}</small>))}</div>)}</div></>}
      <h3>Correction history <span className="count-chip">{history.correctionHistory?.length || 0}</span></h3>{history.correctionHistory?.length ? <div className="history-list">{history.correctionHistory.slice().reverse().map((entry, index) => <div key={`${entry.timestamp}-${entry.field}-${index}`}><strong>{entry.field}</strong><span>{String(entry.previousValue ?? '—')} → {String(entry.updatedValue ?? '—')}</span><small>{new Date(entry.timestamp).toLocaleString()}{entry.reason ? ` · ${entry.reason}` : ''}</small></div>)}</div> : <p className="quiet">No manual corrections have been recorded.</p>}
      <h3>Tax components</h3><div className="line-item-editor">{(invoice.taxes || []).map((tax, index) => <div className="editable-line tax-line" key={index}><label>Tax name<input value={tax.name ?? ''} onChange={(event) => updateTax(index, 'name', event.target.value)} /></label><label>Tax amount<input value={tax.amount ?? ''} onChange={(event) => updateTax(index, 'amount', event.target.value)} /></label></div>)}<button className="secondary" onClick={() => setInvoice({ ...invoice, taxes: [...(invoice.taxes || []), { name: null, amount: null }] })}>Add tax component</button></div>
      <h3>Other adjustments</h3><div className="line-item-editor">{(invoice.otherAdjustments || []).map((adjustment, index) => <div className="editable-line adjustment-line" key={index}><label>Description<input value={adjustment.description ?? ''} onChange={(event) => updateOtherAdjustment(index, 'description', event.target.value)} /></label><label>Amount<input value={adjustment.amount ?? ''} onChange={(event) => updateOtherAdjustment(index, 'amount', event.target.value)} /></label><label>Scope<select value={adjustment.scope ?? ''} onChange={(event) => updateOtherAdjustment(index, 'scope', event.target.value)}><option value="">Unknown</option><option value="subtotal">Affects subtotal</option><option value="total">Affects total</option></select></label></div>)}<button className="secondary" onClick={() => setInvoice({ ...invoice, otherAdjustments: [...(invoice.otherAdjustments || []), { description: null, amount: null, scope: null }] })}>Add other adjustment</button></div>
      <h3>Line items</h3><div className="line-item-editor">{(invoice.lineItems || []).map((line, index) => <div className="editable-line" key={index}><label>Description<input value={line.description ?? ''} onChange={(event) => updateLineItem(index, 'description', event.target.value)} /></label><label>Quantity<input value={line.quantity ?? ''} onChange={(event) => updateLineItem(index, 'quantity', event.target.value)} /></label><label>Unit price<input value={line.unitPrice ?? ''} onChange={(event) => updateLineItem(index, 'unitPrice', event.target.value)} /></label><label>Amount<input aria-label="Amount" value={line.amount ?? ''} onChange={(event) => updateLineItem(index, 'amount', event.target.value)} />{line.source?.amount?.kind === 'calculated' && <small>Calculated from quantity × unit price</small>}</label></div>)}<button className="secondary" onClick={() => setInvoice({ ...invoice, lineItems: [...(invoice.lineItems || []), { description: null, quantity: null, unitPrice: null, amount: null }] })}>Add line item</button></div>
      {doc.rawText && <details className="raw-text"><summary>View extracted text</summary><pre>{doc.rawText}</pre></details>}
    </div>
    <footer className="panel-footer">{reviewError && <div className="error-box review-feedback" role="alert">{reviewError}</div>}{!dirty && reviewNotice && <span className="quiet" role="status">{reviewNotice}</span>}<a className="secondary source-link" href={`/api/documents/${doc.id}/source`} target="_blank" rel="noreferrer">View source file ↗</a><button className="secondary" onClick={reprocess} disabled={saving}>Reprocess</button><button className="primary save-review" onClick={save} disabled={saving || !dirty}>{saving ? <><span className="save-spinner" aria-hidden="true"/>Saving…</> : !dirty && savedBefore ? <><Icon name="check" size={16}/>Saved</> : 'Save review'}</button></footer>
  </section></div>;
}

function CompareDialog({ documents, onClose, onCreated }) {
  const panelRef = usePanelFocus(onClose);
  const ready = documents.filter((doc) => !['queued', 'processing', 'failed'].includes(doc.status) && (doc.invoices?.length || doc.invoice));
  const pdfs = ready.filter((doc) => doc.filename.toLowerCase().endsWith('.pdf'));
  const sheets = ready.filter((doc) => /\.(xlsx|xls|csv)$/i.test(doc.filename));
  const [type, setType] = useState('pdf-pdf');
  const [leftId, setLeftId] = useState(''); const [rightId, setRightId] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [result, setResult] = useState(null);
  const rightOptions = type === 'pdf-pdf' ? pdfs : sheets;
  useEffect(() => {
    setLeftId((current) => pdfs.some((doc) => doc.id === current) ? current : pdfs[0]?.id || '');
    setRightId((current) => rightOptions.some((doc) => doc.id === current && doc.id !== leftId) ? current : rightOptions.find((doc) => doc.id !== leftId)?.id || '');
  }, [type, documents.length]);
  const canRun = leftId && rightId && leftId !== rightId;
  async function run() {
    if (!canRun) return;
    setBusy(true); setError('');
    const endpoint = type === 'pdf-pdf' ? '/api/comparisons/pdf-pdf' : '/api/comparisons/pdf-spreadsheet';
    const body = type === 'pdf-pdf' ? { leftDocumentIds: [leftId], rightDocumentIds: [rightId] } : { pdfDocumentIds: [leftId], spreadsheetDocumentIds: [rightId] };
    try {
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Comparison failed.');
      setResult(payload); onCreated(payload);
    } catch (requestError) { setError(requestError.message); }
    finally { setBusy(false); }
  }
  return <div className="overlay" onClick={onClose}><section ref={panelRef} className="panel compare-panel" role="dialog" aria-modal="true" aria-label="Compare invoice records" onClick={(event) => event.stopPropagation()}>
    <header className="panel-head"><div><div className="eyebrow">CROSS-DOCUMENT CHECK</div><h2>Compare invoice records</h2></div><button className="close" aria-label="Close comparison" onClick={onClose}><Icon name="close" size={17}/></button></header>
    <div className="panel-body"><p className="quiet">Matching prefers invoice number and supplier. Ambiguous candidates stay unmatched for manual review.</p>
      <label className="compare-type">Comparison type<select value={type} onChange={(event) => { const nextType = event.target.value; setType(nextType); setLeftId(pdfs[0]?.id || ''); setRightId(nextType === 'pdf-pdf' ? pdfs.find((doc) => doc.id !== pdfs[0]?.id)?.id || '' : sheets[0]?.id || ''); setResult(null); }}><option value="pdf-pdf">PDF to PDF</option><option value="pdf-spreadsheet">PDF to Excel or CSV</option></select></label>
      <div className="compare-selects"><label>{type === 'pdf-pdf' ? 'Reference PDF' : 'PDF document'}<select value={leftId} onChange={(event) => setLeftId(event.target.value)}><option value="">Choose a PDF</option>{pdfs.map((doc) => <option value={doc.id} key={doc.id}>{doc.filename}</option>)}</select></label><label>{type === 'pdf-pdf' ? 'Compared PDF' : 'Spreadsheet'}<select value={rightId} onChange={(event) => setRightId(event.target.value)}><option value="">Choose a document</option>{rightOptions.map((doc) => <option value={doc.id} key={doc.id}>{doc.filename}</option>)}</select></label></div>
      {error && <div className="error-box">{error}</div>}
      <button className="primary compare-submit" onClick={run} disabled={!canRun || busy}>{busy ? 'Comparing…' : 'Run comparison'}</button>
      {result && <ComparisonResult comparison={result} />}
      {!pdfs.length && <p className="quiet">Upload and process a PDF before comparing.</p>}
      {type === 'pdf-spreadsheet' && !sheets.length && <p className="quiet">Upload and process an XLSX, XLS, or CSV file to compare spreadsheet records.</p>}
    </div>
  </section></div>;
}

function ComparisonResult({ comparison }) {
  return <section className="comparison-result"><h3>Comparison result</h3><div className="comparison-counts">{comparison.summary.matched} matched · {comparison.summary.unmatched} unmatched · {comparison.summary.ambiguous} ambiguous</div>
    {comparison.matchedRecords.map((record) => <article key={`${record.left.ref}-${record.right.ref}`}><strong>{record.left.filename} ↔ {record.right.filename}</strong>{record.fields.filter((field) => field.status !== 'match').map((field) => <div className={`comparison-field ${field.severity}`} key={field.field}><b>{field.field}</b><span>{field.leftValue ?? 'Missing'} ↔ {field.rightValue ?? 'Missing'}</span><small>{field.explanation}</small></div>)}{record.fields.every((field) => field.status === 'match') && <small>Compared fields match.</small>}</article>)}
    {comparison.ambiguousMatches.map((item, index) => <article key={`ambiguous-${index}`}><strong>Ambiguous match</strong><small>{item.explanation}</small></article>)}
    {comparison.unmatchedRecords.map((item) => <article key={`unmatched-${item.record.ref}`}><strong>Unmatched: {item.record.filename}</strong><small>{item.explanation}</small></article>)}
  </section>;
}

createRoot(document.getElementById('root')).render(<App />);
