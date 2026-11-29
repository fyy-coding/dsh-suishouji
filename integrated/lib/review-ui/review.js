// Pure draft/confirmation operations are shared by the actual controls and the offline tests.
const strings = xs => Array.isArray(xs) ? [...new Set(xs.filter(x => typeof x === 'string' && x))] : [];
const cp = s => Array.from(s).length;
const bytes = s => new TextEncoder().encode(s).length;
const tagPattern = /^(?!\p{N}+$)[\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u;
const editFields = ['title','body','folder','project','tags','links'];
const previewOnly = row => /仅显示预览|仅预览|截断/u.test(row.issue || '');
function defaults(row) {
  const e = row.edit || {};
  return {title:e.title ?? row.title ?? '', body:e.body ?? (row.raw || row.remark || ''), folder:e.folder || '.',
    project:e.project || '', tags:strings(e.tags), links:strings(e.links)};
}
export function mergeDraft(row, old) {
  const d = old || {values:{}, dirty:new Set(), mode:'original', decision:'', own:null, tagEntry:'', query:'', limit:24};
  const incoming = defaults(row);
  if (row.progress === 'saved') { d.dirty.clear(); d.decision = ''; }
  for (const field of editFields) if (!d.dirty.has(field)) d.values[field] = incoming[field];
  if (!d.dirty.has('title') && !d.dirty.has('body')) d.mode = row.progress === 'suggested' ? 'ai' : row.progress === 'saved' ? 'custom' : 'original';
  if (row.canArchive === false) d.decision = '';
  return d;
}
export function setField(d, field, value) {
  d.values[field] = value; d.dirty.add(field);
  if (field === 'title' || field === 'body') { d.mode = 'custom'; d.dirty.add('title'); d.dirty.add('body'); }
}
export function chooseVersion(d, row, which) {
  if (which === 'ai' && row.progress !== 'suggested') return;
  if (d.mode === 'custom') d.own = {title:d.values.title, body:d.values.body};
  const v = which === 'original' ? {title:row.title,body:row.raw || row.remark} : which === 'ai' ? defaults(row) : (d.own || d.values);
  for (const f of ['title','body']) { d.dirty.add(f); d.values[f] = v[f] || ''; }
  d.mode = which;
}
export function targetPath(row, e) {
  const slug = Array.from(e.title.replace(/[<>:"/\\|?*\[\]#^`%]/gu,' ').replace(/\s+/gu,' ').trim()).slice(0,32).join('').trim() || '笔记';
  return `${e.folder === '.' ? '' : e.folder + '/'}${row.created.slice(0,10)} ${slug}-${row.id.slice(-10)}.md`;
}
function validate(d, state) {
  const e = d.values, unsafeLine = /[\p{Cc}\u2028\u2029\uD800-\uDFFF]/u;
  if (d.tagEntry.trim()) return ['tag-input','还有未添加的分类标签，请添加或清空输入。'];
  if (!e.title.trim() || cp(e.title) > 120 || unsafeLine.test(e.title)) return ['title','标题需为 1–120 个字符的单行纯文本。'];
  if (bytes(e.body) > 262144 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\uD800-\uDFFF]/u.test(e.body)) return ['body','正文须为有效纯文本，且不能超过 256 KiB。'];
  if (!state.folders.includes(e.folder)) return ['folder','请从列表选择有效目录。'];
  if (cp(e.project) > 80 || unsafeLine.test(e.project)) return ['project','项目名最多 80 个字符，且必须为单行纯文本。'];
  if (e.tags.length > 10 || e.tags.some(v => cp(v) > 40 || !tagPattern.test(v))) return ['tag-input','请检查标签格式；最多可选 10 个。'];
  if (e.links.length > 5 || e.links.some(v => !state.notes.includes(v))) return ['search','关联页最多 5 个，且必须在本地清单中。'];
  return null;
}
export function prepareBatch(state, drafts) {
  const items = [], paths = [];
  for (const r of state.rows) {
    const d = drafts.get(r.id);
    if (d?.decision !== 'keep' || r.progress === 'saved' || r.canArchive === false) continue;
    const problem = validate(d, state);
    if (problem) return {issue:{id:r.id,field:problem[0],message:problem[1]}};
    const {title,body,folder,project,tags,links} = d.values;
    const item = {id:r.id,title,body,folder,project,tags:[...tags],links:[...links]};
    items.push(item); paths.push(targetPath(r,item));
  }
  if (bytes(JSON.stringify({items})) > 2 * 1024 * 1024) return {issue:{message:'本次归档超过 2 MiB，请减少勾选数量，分组确认。'}};
  return {items,paths};
}

export function makeApproval(items) {
  let unused = true;
  return trusted => {
    if (trusted !== true || !unused) return null;
    unused = false;
    return {items};
  };
}

function startReview() {
  // The capability is a fragment, not a query parameter. Never persist it or put it in the DOM.
  let secret = location.hash.slice(1);
  try { history.replaceState(null, '', location.pathname); } catch { secret = ''; }
  const $ = id => document.getElementById(id);
  const text = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
  const showText = (id, value) => { text(id, value); $(id).hidden = !value; };
  const input = (id, value) => { if ($(id).value !== value) $(id).value = value; };
  const on = (id, type, callback) => $(id).addEventListener(type, callback);
  const progress = {pending:'待处理', working:'正在生成', suggested:'已有 AI 建议', failed:'处理未成功', skipped:'未生成', saved:'已归档'};
  const phases = {ready:'可以开始', running:'生成中', review:'待审核', cancelled:'已停止生成'};
  const drafts = new Map(), optionKeys = new WeakMap(), choiceSets = new WeakMap();
  let state, rows = new Map(), active = '', snapshot = null, timer, version = 0;
  let pending = '', online = false, terminal = false;

  function feedback(value) { text('feedback', value); }
  function setError(value, retry = false) {
    text('error', value); $('connection').hidden = !value; $('retry').hidden = !retry;
  }
  function closeDialog() {
    snapshot = null;
    if ($('dialog').open) $('dialog').close();
  }
  function disableSession(message) {
    terminal = true; secret = ''; online = false; version++; clearTimeout(timer);
    closeDialog(); setError(message); render();
  }
  function later() {
    clearTimeout(timer);
    if (!terminal && online && !pending && !snapshot && !document.hidden) {
      timer = setTimeout(refresh, state?.phase === 'running' ? 1600 : 15000);
    }
  }
  async function post(route, payload) {
    const response = await fetch('/api/' + route, {
      method:'POST', mode:'same-origin', credentials:'omit', cache:'no-store', redirect:'error',
      // A no-referrer policy serializes POST Origin as null in Fetch. The server requires
      // the real loopback Origin; suppress Referer separately. The fragment is already gone.
      referrer:'', referrerPolicy:'same-origin', headers:{Authorization:'Bearer ' + secret, 'Content-Type':'application/json'},
      body:JSON.stringify(payload), signal:AbortSignal.timeout(route === 'apply' ? 120000 : 30000)
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.error === 'string' || !result) {
      const error = new Error(typeof result?.error === 'string' && result.error || `本机接口未能完成操作（HTTP ${response.status}）。`);
      error.expired = [401,403,410].includes(response.status);
      error.business = response.ok && typeof result?.error === 'string';
      throw error;
    }
    return result;
  }
  function failure(err, action) {
    if (err.expired) return disableSession(`此会话已失效。${err.message} 请在 DSH 重新打开审核页。`);
    if (err.business && (action === 'generate' || action === 'cancel')) {
      // The Host declined the model operation (e.g. AI disabled). Manual review stays available.
      setError(`${err.message} 可以继续手工审核。`); return;
    }
    online = false;
    const msg = err.name === 'TypeError' || err.name === 'TimeoutError' ? '本机服务未响应，可能已关闭或会话已过期。' : err.message;
    setError(`${msg} ${action === 'apply' ? '写入结果尚未核实，请先重新连接查看每条结果，不要重复提交。' : '保留当前页即可保留编辑；可重新连接，或在 DSH 重新打开审核页。'}`, true);
  }
  async function refresh() {
    if (terminal || pending || snapshot) return;
    clearTimeout(timer);
    const v = ++version;
    try {
      const data = await post('state', {});
      if (v !== version) return;
      accept(data);
    } catch (err) { if (v === version) failure(err, 'state'); }
    finally { if (v === version) { render(); later(); } }
  }
  async function action(route, payload) {
    if (terminal || pending || !online) return;
    clearTimeout(timer); const v = ++version;
    pending = route; feedback(route === 'apply' ? '正在写入所选条目…' : '正在更新生成状态…'); render();
    try {
      const result = await post(route, payload);
      if (v !== version) return;
      const data = route === 'apply' && Array.isArray(result.rows) ? result : await post('state', {});
      if (v !== version) return;
      accept(data);
      if (route === 'apply') {
        const done = payload.items.filter(x => rows.get(x.id)?.progress === 'saved').length;
        feedback(`此次确认 ${payload.items.length} 条，已归档 ${done} 条。${done < payload.items.length ? '其余条目未确认成功，请查看条目提示。' : '可在条目下查看实际路径。'}`);
      } else feedback(route === 'generate' ? '已请求生成。可以继续编辑，已有输入不会被替换。' : '已请求停止。已有内容仍可人工整理。');
    } catch (err) { if (v === version) { feedback(''); failure(err, route); } }
    finally { if (v === version) { pending = ''; render(); later(); } }
  }

  function accept(data) {
    if (!Array.isArray(data.rows) || !Object.hasOwn(phases, data.phase)) throw Error('收到的审核状态不完整。');
    const nextRows = new Map();
    for (const r of data.rows) {
      if (!r || typeof r.id !== 'string' || !r.id || nextRows.has(r.id)) throw Error('本次审核的条目标识无效。');
      nextRows.set(r.id, r);
    }
    rows = nextRows; state = data;
    for (const id of drafts.keys()) if (!rows.has(id)) drafts.delete(id);
    for (const r of rows.values()) drafts.set(r.id, mergeDraft(r, drafts.get(r.id)));
    if (!rows.has(active)) active = rows.keys().next().value || '';
    online = true; setError('');
  }
  const current = () => drafts.get(active);
  const row = () => rows.get(active);
  const selected = () => [...rows.keys()].filter(id => drafts.get(id).decision === 'keep');
  const canEdit = () => !!active && !terminal && !snapshot && pending !== 'apply' && row().progress !== 'saved';
  function options(id, entries) {
    const select = $(id), key = JSON.stringify(entries);
    if (optionKeys.get(select) === key) return;
    optionKeys.set(select, key);
    select.replaceChildren(...entries.map(([value,label]) => {
      const opt = document.createElement('option'); opt.value = value; opt.textContent = label; return opt;
    }));
  }
  // Reuse checkbox nodes across polls. This preserves keyboard focus even while other rows change.
  function choices(id, list, chosen, limit, css, toggle) {
    const box = $(id);
    let previous = choiceSets.get(box) || new Map();
    const next = new Map();
    for (const value of list) {
      let item = previous.get(value);
      if (!item) {
        const label = document.createElement('label'), control = document.createElement('input');
        label.className = css; control.type = 'checkbox'; label.append(control, document.createTextNode(value));
        control.addEventListener('change', () => { if (canEdit()) toggle(value, control.checked); });
        item = {label, control};
      }
      item.control.checked = chosen.includes(value);
      item.control.disabled = !item.control.checked && chosen.length >= limit;
      next.set(value, item);
    }
    const nodes = [...next.values()].map(x => x.label);
    if (nodes.length !== box.children.length || nodes.some((n,i) => n !== box.children[i])) box.replaceChildren(...nodes);
    choiceSets.set(box, next);
  }
  function pick(field, val, checked, limit) {
    const d = current(), old = d.values[field];
    if (checked && !old.includes(val) && old.length >= limit) return feedback(`最多可选 ${limit} 个。`);
    d.dirty.add(field);
    d.values[field] = checked ? strings([...old,val]) : old.filter(x => x !== val);
    renderCollections();
  }
  function renderCollections() {
    const d = current(), e = d.values;
    choices('tags', strings(['个人偏好','代码逻辑',...strings(row().edit?.tags),...e.tags]), e.tags, 10, 'choice', (v,c) => pick('tags',v,c,10));
    choices('chosen-links', e.links, e.links, 5, 'choice', (v,c) => pick('links',v,c,5));
    const q = d.query.trim().toLocaleLowerCase();
    const hits = strings(state.notes).filter(n => !q || n.toLocaleLowerCase().includes(q));
    choices('links', hits.slice(0,d.limit), e.links, 5, 'link-option', (v,c) => pick('links',v,c,5));
    text('link-count', `已关联 ${e.links.length}/5 · ${hits.length ? `显示 ${Math.min(hits.length,d.limit)}/${hits.length} 个匹配项` : '没有匹配的关联页'}`);
    $('more-links').hidden = hits.length <= d.limit;
  }
  function render() {
    const ids = [...rows.keys()], total = ids.length, idx = ids.indexOf(active), count = selected().length;
    const running = state?.phase === 'running';
    $('generate').disabled = !online || !!pending || running || !total || !!snapshot;
    $('generate').hidden = !!running;
    $('cancel').hidden = !running; $('cancel').disabled = !online || !!pending || !!snapshot;
    $('preview').disabled = !online || !count || running || !!pending || !!snapshot;
    $('retry').disabled = terminal || !!pending;
    text('count', `已选 ${count} 条${total ? ` / 共 ${total} 条` : ''}`);
    $('empty').hidden = !state || !!total; $('workbench').hidden = !total;
    if (!state) { text('phase', terminal ? '会话不可用' : '尚未连接'); return; }
    const processed = [...rows.values()].filter(r => !['pending','working'].includes(r.progress)).length;
    text('scope', `${state.from} 至 ${state.to} · 共 ${total} 条摘录`);
    text('phase', `${phases[state.phase]}${running ? ` · 已处理 ${processed}/${total}` : ''}${!online ? ' · 未连接' : ''}`);
    showText('notice', state.notice || ''); $('truncated').hidden = !state.truncated;
    if (!active) return;
    const r = row(), d = current(), e = d.values;
    options('record', ids.map((id,i) => {
      const item = rows.get(id), decision = drafts.get(id).decision;
      const flags = [progress[item.progress] || '待处理',decision === 'keep' ? '已选' : decision === 'skip' ? '跳过' : ''].filter(Boolean).join(' · ');
      return [id, `${i + 1}/${total}　${item.title || '未命名'} · ${flags}`];
    }));
    input('record', active); $('previous').disabled = idx <= 0; $('next').disabled = idx + 1 >= total;
    text('original-title', r.title || '未命名摘录'); text('created', r.created || '');
    text('raw', r.raw || '无可显示的原文'); text('remark', r.remark || '未填写备注');
    showText('issue', r.issue || ''); text('progress', progress[r.progress] || '待处理');
    text('message', r.message || (r.canArchive === false ? '无法核实来源，本条不可归档。' : ''));
    showText('saved-file', r.savedFile ? `实际保存路径：${r.savedFile}` : '');
    $('editor').disabled = !canEdit(); $('mode-ai').disabled = r.progress !== 'suggested';
    $('mode-original').checked = d.mode === 'original'; $('mode-ai').checked = d.mode === 'ai'; $('mode-custom').checked = d.mode === 'custom';
    text('original-label', previewOnly(r) ? '采用预览节选' : !r.raw && r.remark ? '采用备注' : '采用原文');
    text('mode-hint', `${previewOnly(r) ? '本条仅显示预览；采用节选不会复制完整原文。' : ''}切换版本只替换标题和正文；自写从当前文本开始。${r.progress === 'suggested' ? '' : '暂无 AI 建议，可直接编辑。'}`);
    options('folder', strings(state.folders).map(f => [f,f === '.' ? '笔记库根目录' : f]));
    for (const field of ['title','body','folder','project']) input(field, e[field]);
    input('tag-input', d.tagEntry); input('search', d.query); renderCollections();
    $('keep').disabled = r.canArchive === false; $('keep').checked = d.decision === 'keep'; $('skip').checked = d.decision === 'skip';
  }
  function go(id) { if (!rows.has(id) || snapshot) return; active = id; render(); }
  function mode(which) {
    if (!canEdit()) return;
    const d = current(), r = row();
    chooseVersion(d,r,which); render(); if (which === 'custom') $('body').focus();
  }
  for (const field of ['title','body','project','folder']) {
    on(field, field === 'folder' ? 'change' : 'input', () => {
      if (!canEdit()) return;
      setField(current(), field, $(field).value);
      if (field === 'title' || field === 'body') {
        $('mode-original').checked = false; $('mode-ai').checked = false; $('mode-custom').checked = true;
      }
    });
  }
  for (const m of ['original','ai','custom']) on('mode-' + m, 'change', () => mode(m));
  for (const kind of ['keep','skip']) on(kind,'change', () => {
    if (canEdit() && (kind !== 'keep' || row().canArchive !== false)) { current().decision = kind; render(); }
  });
  on('record','change', () => go($('record').value));
  for (const [button,step] of [['previous',-1],['next',1]]) on(button,'click', () => { const ids = [...rows.keys()]; go(ids[ids.indexOf(active) + step]); });
  on('search','input', () => { if (canEdit()) { current().query = $('search').value; current().limit = 24; renderCollections(); } });
  on('more-links','click', () => { if (canEdit()) { current().limit += 24; renderCollections(); } });
  on('tag-input','input', () => { if (canEdit()) current().tagEntry = $('tag-input').value; });
  function addTag() {
    if (!canEdit()) return;
    const d = current(), val = d.tagEntry.trim();
    if (!val || cp(val) > 40 || !tagPattern.test(val)) return feedback('标签需为 1–40 个字符：可含文字、数字、短横线、下划线，用 / 分层；不能纯数字或带 #。');
    if (d.values.tags.length >= 10 && !d.values.tags.includes(val)) return feedback('分类标签最多 10 个。');
    d.tagEntry = ''; input('tag-input', ''); pick('tags',val,true,10); feedback(`已加入标签：${val}`);
  }
  on('add-tag','click',addTag);
  on('tag-input','keydown', ev => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); addTag(); } });

  function preview() {
    if (!online || pending || snapshot || state.phase === 'running') return;
    const {items,paths,issue} = prepareBatch(state, drafts);
    if (issue) {
      if (!issue.id) return feedback(issue.message);
      go(issue.id); feedback(`条目「${row().title}」：${issue.message}`); $(issue.field).focus(); return;
    }
    if (!items.length) return;
    version++; clearTimeout(timer); snapshot = makeApproval(items); render(); feedback('');
    text('confirm-title', `确认归档 ${items.length} 条`);
    $('paths').replaceChildren(...paths.map(p => { const li = document.createElement('li'); li.textContent = p; return li; }));
    $('dialog').showModal(); $('back').focus();
  }
  on('generate','click', () => { if (!$('generate').disabled) void action('generate',{}); });
  on('cancel','click', () => { if (!$('cancel').disabled && state?.phase === 'running') void action('cancel',{}); });
  on('retry','click', () => { if (!terminal) void refresh(); });
  on('preview','click',preview);
  on('back','click', () => { closeDialog(); render(); later(); $('preview').focus(); });
  $('dialog').addEventListener('cancel', ev => { ev.preventDefault(); closeDialog(); render(); later(); $('preview').focus(); });
  // No form, timer, keyboard shortcut or model callback can submit the batch. Native keyboard
  // activation of the focused confirmation button follows the same trusted click path as a mouse.
  on('confirm','click', ev => {
    if (!snapshot || !online || pending || !$('dialog').open) return;
    const approved = snapshot(ev.isTrusted); if (!approved) return;
    closeDialog(); void action('apply',approved);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(timer); else if (online && !terminal) void refresh(); });
  window.addEventListener('pagehide', () => disableSession('页面已关闭或离开。重新打开审核页后才能继续提交。'));
  if (location.protocol !== 'http:' || location.hostname !== '127.0.0.1' || !/^[A-Za-z0-9_-]+$/.test(secret)) {
    disableSession('缺少有效的本机会话凭证，无法读取或写入。请从 DSH 重新打开审核页；直接刷新或复制页面地址不会恢复授权。');
  } else void refresh();
}
if (typeof window !== 'undefined') startReview();
