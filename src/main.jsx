import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const fields = [
  ['invoiceNumber', 'Invoice number'], ['invoiceDate', 'Invoice date'], ['supplierName', 'Supplier'],
  ['customerName', 'Customer'], ['subtotal', 'Subtotal'], ['tax', 'Tax'], ['total', 'Total'], ['currency', 'Currency'],
];
const fmt = (value) => value ? new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
const money = (value, currency) => value ? `${currency || ''} ${value}`.trim() : '—';

function App() {
  const [docs, setDocs] = useState([]);
  const [query, setQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selected, setSelected] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');
  const [health, setHealth] = useState(null);
  const picker = useRef(null);

  async function load() {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (statusFilter !== 'all') params.set('status', statusFilter);
    const response = await fetch(`/api/documents?${params}`);
    if (response.ok) setDocs(await response.json());
  }

  useEffect(() => { const timer = setTimeout(() => setQuery(searchInput.trim()), 350); return () => clearTimeout(timer); }, [searchInput]);
  useEffect(() => { load(); }, [query, statusFilter]);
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

  const counts = useMemo(() => ({
    total: docs.length,
    review: docs.filter((doc) => doc.status === 'needs_review').length,
    done: docs.filter((doc) => doc.status === 'reviewed').length,
    failed: docs.filter((doc) => doc.status === 'failed').length,
  }), [docs]);
  const openDoc = async (doc) => {
    const response = await fetch(`/api/documents/${doc.id}`);
    if (response.ok) setSelected(await response.json());
  };

  return <main className="shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-icon">L</div><span>ledgerline</span></div>
      <div className="side-label">WORKSPACE</div>
      <button className="nav active"><span className="nav-glyph">▦</span> Documents <span className="nav-count">{counts.total}</span></button>
      <button className="nav" onClick={() => setStatusFilter('needs_review')}><span className="nav-glyph">◷</span> Needs review</button>
      <button className="nav" onClick={() => setStatusFilter('failed')}><span className="nav-glyph">!</span> Failed jobs</button>
      <div className="sidebar-bottom"><span className="online-dot"/> Local workspace <small>{health?.llmEnabled ? 'AI extraction on' : 'Rules extraction'}</small></div>
    </aside>
    <section className="main">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> Documents</div><div className="avatar">AI</div></header>
      <div className="content">
        <div className="heading-row"><div><div className="eyebrow">OPERATIONS</div><h1>Documents</h1><p className="subheading">Review, search, and manage your incoming invoices.</p></div>
          <button className="primary" onClick={() => picker.current?.click()} disabled={uploading}><span>＋</span> {uploading ? 'Uploading…' : 'Upload documents'}</button>
          <input ref={picker} hidden type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff,.xls,.xlsx,.csv" onChange={(e) => uploadFiles(e.target.files)} />
        </div>
        <div className="stats">
          <Stat label="All documents" value={counts.total} accent="blue" glyph="▤" />
          <Stat label="Needs review" value={counts.review} accent="amber" glyph="◷" />
          <Stat label="Reviewed" value={counts.done} accent="green" glyph="✓" />
          <Stat label="Failed" value={counts.failed} accent="red" glyph="!" />
        </div>
        <div className="dropzone" onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); uploadFiles(e.dataTransfer.files); }} data-dragging={dragging}>
          <div className="upload-icon">↥</div><div><strong>Drop invoices to process</strong><span>PDF, JPG, PNG, TIFF, XLSX, XLS, or CSV · up to 20 files, 20 MB each</span></div><button className="secondary" onClick={() => picker.current?.click()}>Browse files</button>
        </div>
        {notice && <div className="notice">{notice}</div>}
        <div className="table-head"><div><h2>Recent documents</h2><span className="results-count">{docs.length} records</span></div>
          <div className="controls"><label className="search"><span>⌕</span><input value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Search documents…" /></label>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status"><option value="all">All statuses</option><option value="queued">Queued</option><option value="processing">Processing</option><option value="needs_review">Needs review</option><option value="reviewed">Reviewed</option><option value="failed">Failed</option></select></div>
        </div>
        <div className="table-wrap"><table><thead><tr><th>DOCUMENT</th><th>SUPPLIER</th><th>INVOICE DATE</th><th>AMOUNT</th><th>STATUS</th><th></th></tr></thead><tbody>
          {docs.map((doc) => <tr key={doc.id} onClick={() => openDoc(doc)} className="clickable"><td><div className="file-cell"><div className={`file-icon ${doc.filename.split('.').pop().toLowerCase()}`}>{doc.filename.split('.').pop().slice(0, 3).toUpperCase()}</div><div className="file-name"><strong>{doc.filename}</strong><small>{fmt(doc.uploadedAt)}</small></div></div></td><td>{doc.invoice?.supplierName || '—'}</td><td>{doc.invoice?.invoiceDate || '—'}</td><td className="amount">{money(doc.invoice?.total, doc.invoice?.currency)}</td><td><Status status={doc.status} /></td><td className="more">···</td></tr>)}
          {!docs.length && <tr><td colSpan="6"><div className="empty"><div>▤</div><strong>No documents yet</strong><span>Upload invoices or spreadsheets to begin processing.</span></div></td></tr>}
        </tbody></table></div>
        <footer className="footnote">Files stay in this local workspace. Review extracted values before relying on them.</footer>
      </div>
    </section>
    {selected && <DocumentPanel doc={selected} onClose={() => setSelected(null)} onSaved={(updated) => { setSelected(updated); load(); }} />}
  </main>;
}

function Stat({ label, value, accent, glyph }) { return <div className="stat"><div className={`stat-glyph ${accent}`}>{glyph}</div><div><div className="stat-label">{label}</div><div className="stat-value">{value}</div></div></div>; }
function Status({ status }) { const names = { queued: 'Queued', processing: 'Processing', needs_review: 'Needs review', reviewed: 'Reviewed', failed: 'Failed' }; return <span className={`status ${status}`}><i/>{names[status] || status}</span>; }

function DocumentPanel({ doc, onClose, onSaved }) {
  const [invoiceIndex, setInvoiceIndex] = useState(0);
  const [invoice, setInvoice] = useState(doc.invoices?.[0] || doc.invoice || {});
  const [saving, setSaving] = useState(false);
  useEffect(() => { setInvoiceIndex(0); setInvoice(doc.invoices?.[0] || doc.invoice || {}); }, [doc.id]);
  async function save() {
    setSaving(true);
    const response = await fetch(`/api/documents/${doc.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invoice, invoiceIndex }) });
    const result = await response.json(); setSaving(false);
    if (response.ok) onSaved(result);
  }
  async function reprocess() {
    const response = await fetch(`/api/documents/${doc.id}/reprocess`, { method: 'POST' });
    if (response.ok) onSaved(await response.json());
  }
  return <div className="overlay" onClick={onClose}><section className="panel" onClick={(e) => e.stopPropagation()}>
    <header className="panel-head"><div><div className="eyebrow">DOCUMENT REVIEW</div><h2>{doc.filename}</h2></div><button className="close" onClick={onClose}>×</button></header>
    <div className="panel-body"><div className="panel-status"><Status status={doc.status}/>{doc.extractionMethod && <span>Extracted with {doc.extractionMethod === 'llm' ? 'AI' : 'local rules'}</span>}</div>
      {doc.error && <div className="error-box">{doc.error}</div>}
      {(doc.invoices?.length || 0) > 1 && <label className="record-select">Invoice record<select value={invoiceIndex} onChange={(e) => { const index = Number(e.target.value); setInvoiceIndex(index); setInvoice(doc.invoices[index]); }}>
        {doc.invoices.map((item, index) => <option value={index} key={index}>{index + 1}. {item.invoiceNumber || 'Unnumbered invoice'}{item.source?.sheet ? ` · ${item.source.sheet} row ${item.source.rows?.[0]}` : ''}</option>)}
      </select></label>}
      <h3>Invoice details</h3><div className="fields">{fields.map(([key, label]) => <label key={key}>{label}<input value={invoice[key] ?? ''} onChange={(e) => setInvoice({ ...invoice, [key]: e.target.value || null })} placeholder="Not found" /></label>)}</div>
      {doc.issues?.length > 0 && <><h3 className="issues-title">Validation checks <span>{doc.issues.length}</span></h3><div className="issues">{doc.issues.map((issue, index) => <div className={`issue ${issue.severity}`} key={`${issue.code}-${index}`}><b>{issue.severity === 'error' ? '!' : 'i'}</b><span>{issue.message}</span></div>)}</div></>}
      {invoice.lineItems?.length > 0 && <><h3>Line items</h3><div className="line-items">{invoice.lineItems.map((line, i) => <div key={i}><span>{line.description}</span><span>{line.quantity ?? '—'}</span><span>{line.unitPrice ?? '—'}</span><b>{line.amount ?? '—'}</b></div>)}</div></>}
      {doc.rawText && <details className="raw-text"><summary>View extracted text</summary><pre>{doc.rawText}</pre></details>}
    </div>
    <footer className="panel-footer"><a className="secondary source-link" href={`/api/documents/${doc.id}/source`} target="_blank" rel="noreferrer">View source file ↗</a><button className="secondary" onClick={reprocess}>Reprocess</button><button className="primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save review'}</button></footer>
  </section></div>;
}

createRoot(document.getElementById('root')).render(<App />);
