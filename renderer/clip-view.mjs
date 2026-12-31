import { createHistory, clipKind } from './model.mjs';
const { protectedFormat, fileReference } = globalThis.NotchClipboardStore;

const $ = selector => document.querySelector(selector);
const kinds = { all: '类型', text: '文本', link: '链接', image: '图片' };

// 手动粘贴和用户开启的自动采集共用解码路径，重编码后再把 PNG 放入历史。
async function readPng(file, current = () => true) {
  if (!file || file.type !== 'image/png' || file.size < 33 || file.size > 2097152) return null;
  const head = new DataView(await file.slice(0, 24).arrayBuffer());
  if (!current()) return null;
  const width = head.getUint32(16), height = head.getUint32(20);
  if (head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a ||
      head.getUint32(8) !== 13 || head.getUint32(12) !== 0x49484452 ||
      !width || !height || width > 2048 || height > 2048) return null;
  const bitmap = await createImageBitmap(file);
  try {
    if (!current() || bitmap.width !== width || bitmap.height !== height) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!current() || !blob || blob.size > 2097152) return null;
    const ratio = Math.min(1, 80 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * ratio));
    canvas.height = Math.max(1, Math.round(height * ratio));
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = new Uint8Array(await blob.arrayBuffer());
    return current() ? { width, height, png, thumbnail: canvas.toDataURL() } : null;
  } finally {
    bitmap.close();
  }
}

export function setupClipboard({ api, element, iconButton, showNotice, collapse, active }) {
  const history = createHistory();
  const entry = $('#entry'), rows = $('#rows'), undo = $('#undo-clip'), clear = $('#clear-clips');
  const preview = $('#clip-preview'), content = $('#clip-content');
  const guide = $('#capture-guide'), toggle = $('#capture-toggle'), tab = $('[data-tab="clip"]');
  const shortcutGuide = $('#shortcut-guide'), shortcutToggle = $('#shortcut-toggle');
  const snippets = ['把长任务拆成可验证的小步', 'npm run test', '周五 · 原型体验回顾',
    'git diff --stat', 'ToDo Now 交互检查清单', '用完即收，减少打扰'];
  let sampleIndex = 0, onlyStarred = false, selected = null, kind = 'all';
  let clearTimer, undoTimer, restore, importing = null, copying = null, previewItem;
  let keyboardPreview = false, previewScroll = 0;
  let session = null, stopping = false, overloaded = false;
  function status(text) {
    $('#buffer').textContent = text;
    $('#buffer').title = text;
  }
  // 用户已转去另一项操作时，旧回执无权重排、收起或覆盖新反馈。原写入仍须保持单路。
  const pendingText = '正在复制…';
  function dismissCopy() {
    if (!copying?.current) return;
    copying.current = false;
    if ($('#buffer').textContent === pendingText) status(copying.previous);
  }
  function captureUI(on) {
    $('#island').dataset.capturing = String(on);
    tab.title = on ? '自动采集中 · 打开剪贴板可停止' : '剪贴板';
    toggle.setAttribute('aria-pressed', String(on));
    toggle.textContent = on ? '停止采集' : '自动采集';
  }
  function closeGuide(focus = true) {
    if (guide.hidden) return false;
    guide.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.textContent = '自动采集';
    status('自动采集已关闭 · 可手动添加');
    if (focus) toggle.focus({ preventScroll: true });
    return true;
  }
  function closeShortcut(focus = true) {
    if (shortcutGuide.hidden) return false;
    shortcutGuide.hidden = true;
    shortcutToggle.setAttribute('aria-expanded', 'false');
    shortcutToggle.textContent = '快捷键';
    if (focus) shortcutToggle.focus({ preventScroll: true });
    return true;
  }
  shortcutToggle.onclick = () => {
    if (!active() || closeShortcut()) return;
    closeGuide(false);
    closePreview(false);
    cancelClear();
    shortcutGuide.hidden = false;
    shortcutToggle.setAttribute('aria-expanded', 'true');
    shortcutToggle.textContent = '返回列表';
  };
  api.onClipShortcut(({ key, result }) => {
    const ok = result === 'registered' || result === 'received';
    const label = key === 'shift' ? '⌘⇧V' : '⌘⌥⇧V';
    for (const button of shortcutGuide.querySelectorAll('[data-combo]')) {
      const off = button.dataset.combo === 'off';
      button.disabled = off ? !key : !!key;
      if (!off) button.setAttribute('aria-pressed', String(ok && button.dataset.combo === key));
    }
    shortcutToggle.classList.toggle('enabled', ok);
    shortcutToggle.title = ok ? label + (result === 'registered' ? ' 已注册 · 待试按' : ' 已收到按键') : '跨应用快捷键';
    const message = $('#shortcut-result');
    message.dataset.error = String(!['registered','received','disabled','interrupted'].includes(result));
    message.textContent = ({
      registered: label + ' 已注册 · 待试按，其他应用也可能响应',
      received: label + ' 已收到按键 · 如有冲突请停用再换组合',
      disabled: '跨应用快捷键已停用',
      conflict: '组合被占用或不可用，可选另一组',
      interrupted: '系统或窗口中断 · 快捷键已停用',
      'release-failed': '停止响应，释放失败 · 请重试或退出应用'
    })[result] || '未能启用 · 窗口内仍可用 ⌘⇧V';
  });
  function invalidate() {
    if (session) session.queue.length = 0;
    session = null;
  }
  function stopCapture() {
    // 先在本页失效，再请求主进程停止。不接收已经排队的条目或图片解码结果。
    dismissCopy();
    invalidate();
    stopping = true;
    toggle.textContent = '停止中…';
    api.stopCapture();
  }
  toggle.onclick = () => {
    if (stopping) return;
    if (session !== null) return stopCapture();
    if (!active() || closeGuide()) return;
    closeShortcut(false);
    closePreview(false);
    cancelClear();
    guide.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    toggle.textContent = '取消';
    status('默认关闭 · 开启后左侧亮橙点');
  };
  function discardImports() {
    importing = null;
    // 已收到但还在解码或排队的旧内容不应在删除后回填。保留当前采集开关和后续新内容。
    if (session) {
      session.revision++;
      session.queue.length = 0;
      api.discardCapture(session.id);
    }
  }
  async function receive({ id, value, written }, current) {
    if (session?.id !== id || !current()) return;
    let record;
    if (typeof value === 'string') record = history.add(value, true);
    else if (value instanceof Uint8Array) {
      const picture = await readPng(new Blob([value], { type: 'image/png' }), current);
      if (!current()) return;
      if (!picture) return status('已跳过无法显示的图片');
      if (written) {
        // readPng 与历史图片共用相同的画布编码。只对写回后字节不同的首张图片额外计算一次。
        const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', picture.png));
        if (!current() || 'png:' + bytes.toHex() === written) return;
      }
      record = history.addImage(picture, true);
      if (!record) return status('图片空间已满 · 请移除部分图片');
    }
    if (!record) return;
    // 不调用手动保存的 saved()，保留筛选、草稿、预览和键盘焦点。
    if (!previewItem) status('已采集 · 仅本次运行');
    render(true);
  }
  async function processQueue(owner) {
    if (owner.busy) return;
    owner.busy = true;
    while (session === owner && owner.queue.length) {
      const revision = owner.revision;
      const current = () => session === owner && owner.revision === revision && !stopping;
      try { await receive(owner.queue.shift(), current); }
      catch { if (current()) status('图片解码失败 · 已跳过'); }
    }
    owner.busy = false;
  }
  api.onCapture(message => {
    const { id, phase, reason } = message;
    if (phase === 'entry') {
      // 删除前已发出、仍在 IPC 队列里的条目也要作废。
      if (!session || session.id !== id || message.batch !== session.revision || stopping) return;
      // 解码卡住时最多等待两条，避免无限持有系统内容。过载后需要再次手动开启。
      if (session.queue.length >= 2) {
        overloaded = true;
        return stopCapture();
      }
      session.queue.push(message);
      void processQueue(session);
      return;
    }
    if (phase === 'blocked') {
      dismissCopy();
      return status(reason === 'writing' ? '复制尚未确认 · 暂不能采集' : '请在已聚焦的剪贴板页确认');
    }
    if (phase === 'off') {
      dismissCopy();
      stopping = false;
      invalidate();
      captureUI(false);
      status(overloaded ? '处理积压 · 已停止采集' : ({
        failed: '读取失败 · 已停用，可手动重试',
        timeout: '读取超时 · 已停用',
        'write-timeout': '复制未确认 · 采集已停用',
        interrupted: '系统或窗口中断 · 采集已停止'
      })[reason] || '已停用 · 保留本次历史');
      overloaded = false;
      return;
    }
    if (stopping) return;
    if (phase === 'starting') {
      closeGuide(false);
      session = { id, queue: [], busy: false, revision: 0 };
      captureUI(true);
      status('正在比对当前内容…');
    } else if (phase === 'on' && session?.id === id) {
      status(({
        ready: '采集中 · 仅记录新内容',
        protected: '已跳过受保护内容',
        limit: '已跳过超出限制的内容',
        invalid: '已跳过无效图片'
      })[reason] || '采集中');
    }
  });
  function cancelClear() {
    clearTimeout(clearTimer);
    clearTimer = null;
    clear.textContent = onlyStarred ? '清除收藏项' : '清除普通项';
    clear.removeAttribute('aria-label');
  }
  function forgetUndo() {
    clearTimeout(undoTimer);
    restore = null;
    undo.hidden = true;
  }
  function cancelTransient() {
    dismissCopy();
    importing = null;
    closeGuide(false);
    closeShortcut(false);
    closePreview(false);
    cancelClear();
    forgetUndo();
  }
  async function copyItem(item) {
    if (!item || !active() || !guide.hidden || !shortcutGuide.hidden) return;
    if (copying) {
      if (copying.id !== item.id) dismissCopy();
      return showNotice('上次写入未完成 · 请稍候');
    }
    const request = copying = { current: true, id: item.id, previous: $('#buffer').textContent };
    const relevant = () => request.current && active() &&
      (previewItem === item || history.list().some(row => row.id === item.id));
    status(pendingText);
    try {
      const result = await api.copy(item.png || item.text);
      if (!relevant()) return;
      if (result === 'busy') return status('上次写入未完成 · 请稍候');
      if (result === 'unconfirmed') return status('系统未确认复制 · 请先核对');
      if (result !== true) return status('复制失败 · 已保留原条目');
      history.moveFirst(item.id);
      status('已复制 · 可在原应用中粘贴');
      render();
      if (active()) collapse('copied');
    } catch {
      if (relevant()) status('复制失败 · 请重试');
    } finally {
      dismissCopy();
      copying = null;
    }
  }
  function copyClick(event, item) {
    if (event.isTrusted && event.detail <= 1 && !event.altKey && !event.ctrlKey &&
        !event.shiftKey && !event.metaKey) return copyItem(item);
  }
  function closePreview(restoreFocus = true) {
    if (!previewItem) return false;
    dismissCopy();
    previewItem = null;
    preview.hidden = true;
    content.replaceChildren();
    if ($('#buffer').textContent === '已暂存到岛内 · Esc 返回列表') status('已暂存到岛内 · 可选择复制');
    if (restoreFocus) {
      if (keyboardPreview) rows.scrollTop = previewScroll;
      const button = rows.querySelector(keyboardPreview ? '.selected .copy' : '.selected .take');
      (button || entry).focus({ preventScroll: true });
      button?.scrollIntoView({block:'nearest'});
    }
    keyboardPreview = false;
    return true;
  }
  async function showPreview(item, keyboard = false) {
    if (!active()) return;
    dismissCopy();
    keyboardPreview = keyboard;
    previewScroll = rows.scrollTop;
    selected = item.id;
    if (!keyboard) history.moveFirst(selected);
    status('已暂存到岛内 · Esc 返回列表');
    render();
    rows.scrollTop = 0;
    previewItem = item;
    preview.hidden = false;
    $('#preview-kind').textContent = item.png ? item.text : kinds[clipKind(item)] + ' · 仅预览';
    content.textContent = item.png ? '正在显示图片…' : item.text;
    content.scrollTop = 0;
    content.focus({ preventScroll: true });
    if (!item.png) return;
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([item.png], { type: 'image/png' }));
      if (previewItem !== item || !active()) return;
      const canvas = element('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      canvas.setAttribute('aria-label', item.text);
      content.replaceChildren(canvas);
    } catch {
      if (previewItem === item) content.textContent = '图片预览失败，原条目已保留';
    } finally {
      bitmap?.close();
    }
  }
  $('#back-to-clips').onclick = () => closePreview();
  $('#copy-preview').onclick = event => copyClick(event, previewItem);
  function focusNear(index, selector) {
    const row = rows.children[index] || rows.children[index - 1];
    (row?.querySelector(selector) || entry).focus({ preventScroll: true });
  }
  function render(keepFocus = false) {
    const focused = keepFocus === true && document.activeElement.closest('.clip-item');
    const previous = focused && { id: focused.dataset.id, index: [...focused.children].indexOf(document.activeElement) };
    const scrollTop = rows.scrollTop;
    cancelClear();
    $('#all').setAttribute('aria-pressed', String(!onlyStarred));
    $('#starred').setAttribute('aria-pressed', String(onlyStarred));
    $('#clip-filter').textContent = kinds[kind];
    $('#clip-filter').setAttribute('aria-label', '切换类型筛选 · ' + (kind === 'all' ? '全部' : kinds[kind]));
    $('#clip-filter').classList.toggle('filtered', kind !== 'all');
    const items = history.list();
    clear.hidden = !items.some(item => item.starred === onlyStarred);
    if (!items.some(item => item.id === selected)) selected = null;
    const list = history.list(onlyStarred, entry.value, kind);
    const nodes = list.map((item, index) => {
      const row = element('div', 'clip-item');
      row.dataset.id = item.id;
      row.dataset.kind = clipKind(item);
      row.classList.toggle('selected', item.id === selected);
      const take = element('button', 'take');
      take.title = '暂存并预览 · Esc 返回';
      if (item.png) {
        const img = element('img', 'thumbnail');
        img.src = item.thumbnail;
        img.alt = '';
        take.append(img);
      } else {
        take.append(element('b', '', row.dataset.kind === 'link' ? '链接' : String(index + 1).padStart(2, '0')));
      }
      take.append(element('span', '', item.text));
      take.onclick = () => showPreview(item);
      const star = iconButton('star', item.starred ? '取消收藏' : '收藏');
      star.setAttribute('aria-pressed', String(item.starred));
      star.onclick = () => {
        history.star(item.id);
        render();
        focusNear(index, '[aria-pressed]');
      };
      const remove = iconButton('x', '移除');
      remove.onclick = () => {
        discardImports();
        forgetUndo();
        restore = history.remove(item.id);
        undo.hidden = false;
        undoTimer = setTimeout(forgetUndo, 5000);
        status(item.id === selected ? '岛内暂存已清空' : '已移除一项');
        render();
        focusNear(index, '.copy');
      };
      const copy = element('button', 'add copy', '复制');
      copy.title = '覆盖系统剪贴板并收起';
      copy.onclick = event => copyClick(event, item);
      row.append(take, copy, star, remove);
      return row;
    });
    if (!nodes.length) nodes.push(element('p', '', entry.value || kind !== 'all' ? '无匹配项 · 请调整搜索或类型' :
      onlyStarred ? '还没有收藏，点击星标即可保留' : '输入后回车保存，或按 ⌘V 添加文本或 PNG'));
    rows.replaceChildren(...nodes);
    if (keepFocus === true) {
      rows.scrollTop = scrollTop;
      if (previous) {
        const row = nodes.find(node => node.dataset.id === previous.id);
        (row?.children[previous.index] || entry).focus({ preventScroll: true });
      }
    }
  }
  function saved() {
    entry.value = '';
    onlyStarred = false;
    kind = 'all';
    status('已保存到本次会话 · 退出后清空');
    render();
    rows.scrollTop = 0;
  }
  function saveEntry(value) {
    dismissCopy();
    if (!history.add(value)) return showNotice('请输入 1 到 4096 个字符的普通文本');
    saved();
  }
  $('#all').onclick = () => { onlyStarred = false; kind = 'all'; render(); };
  $('#starred').onclick = () => { onlyStarred = true; render(); };
  $('#clip-filter').onclick = () => {
    const keys = Object.keys(kinds);
    kind = keys[(keys.indexOf(kind) + 1) % keys.length];
    render();
  };
  document.addEventListener('paste', async event => {
    if (!active()) return;
    dismissCopy();
    event.preventDefault();
    if (previewItem || !guide.hidden || !shortcutGuide.hidden) return showNotice('请先返回列表，再添加新内容');
    const data = event.clipboardData;
    if (!data || data.types.some(protectedFormat)) {
      return showNotice('已跳过受保护内容');
    }
    if (entry.value) return showNotice('请先保存或清空输入框，再粘贴');
    if (importing) return showNotice('正在处理上一张图片');
    const items = Array.from(data.items);
    const files = items.filter(item => item.kind === 'file');
    if (items.some(item => protectedFormat(item.type)) || files.length > 1 ||
        (data.types.includes('Files') && !files.length) || (files.length && files[0].type !== 'image/png')) {
      return showNotice('已跳过受保护内容或不支持的文件');
    }
    const image = files[0];
    if (image) {
      const request = importing = {};
      const current = () => importing === request && active();
      const initialKind = kind, initialStarred = onlyStarred;
      try {
        const picture = await readPng(image.getAsFile(), current);
        if (!current() || previewItem || !guide.hidden || !shortcutGuide.hidden || entry.value) return;
        if (!picture) return showNotice('仅支持 2 MiB 内、长边不超过 2048 的 PNG');
        // 解码可能跨过用户的筛选或方向键操作。重复图片沿用原 ID，重绘后焦点跟随原条目。
        if (!history.addImage(picture, true)) return showNotice('图片已达 12 MiB 上限，请先移除部分图片');
        if (kind !== initialKind || onlyStarred !== initialStarred || rows.contains(document.activeElement)) {
          status('已保存到本次会话 · 退出后清空');
          render(true);
        } else saved();
      } catch {
        if (current()) showNotice('图片无法解码');
      } finally {
        if (importing === request) importing = null;
      }
    } else if (data.types.includes('text/plain')) {
      const text = data.getData('text/plain');
      if (fileReference(text)) return showNotice('已跳过文件地址');
      saveEntry(text);
    } else showNotice('仅支持普通文本、链接和 PNG');
  });
  undo.onclick = () => {
    status(restore?.() ? '已恢复条目及收藏状态' : '条目重复或空间不足，无法恢复');
    forgetUndo();
    render();
  };
  clear.onclick = () => {
    if (!clearTimer) {
      clear.textContent = onlyStarred ? '确认删除全部收藏项' : '确认清除全部普通项';
      const count = history.list().filter(item => item.starred === onlyStarred).length;
      clear.setAttribute('aria-label', clear.textContent + '，共 ' + count + ' 条，含筛选外的条目，不可撤销');
      clearTimer = setTimeout(cancelClear, 3000);
      return;
    }
    discardImports();
    forgetUndo();
    if (onlyStarred) {
      history.clearStarred();
      status('已删除收藏项 · 普通项已保留');
    } else {
      history.clearUnstarred();
      status('已清除普通项 · 收藏已保留');
    }
    render();
  };
  entry.oninput = () => { dismissCopy(); render(); };
  // 只跟随主动操作，不因后台采集更新列表及恢复焦点而取消正在等待的回执。
  $('#clip').addEventListener('click', event => {
    if (event.target.closest('button,input') && !event.target.closest('.copy,#copy-preview')) dismissCopy();
  }, true);
  function itemFor(button) {
    const id = button.closest('.clip-item').dataset.id;
    return history.list().find(row => String(row.id) === id);
  }
  function navigateClips(event) {
    const fromBody = event.target === document.body;
    if (event.isComposing || !active() || !guide.hidden || !shortcutGuide.hidden ||
        (!fromBody && !$('#clip').contains(event.target))) return;
    if (event.key === 'Tab') dismissCopy();
    const enter = event.key === 'Enter';
    const modified = event.altKey || event.ctrlKey || event.shiftKey;
    const copyButton = event.target.matches('.copy,#copy-preview');
    // 拒绝额外修饰键时也取消按钮默认激活，避免浏览器合成第二次点击。
    if (enter && (modified || (event.metaKey && !copyButton && event.target !== (previewItem ? content : entry)))) {
      if (!fromBody) event.preventDefault();
      return;
    }
    if (previewItem) {
      if (enter && (event.target === $('#copy-preview') || (event.metaKey && event.target === content))) {
        event.preventDefault();
        if (event.isTrusted && !event.repeat) copyItem(previewItem);
      }
      return;
    }
    const buttons = Array.from(rows.querySelectorAll('.copy'));
    if (event.key === 'Enter' && buttons.includes(event.target)) {
      // 直接操作已选中的按钮，不依赖系统把回车转成第二次点击。
      event.preventDefault();
      if (event.isTrusted && !event.repeat) copyItem(itemFor(event.target));
    } else if (event.key === 'Enter' && event.target === entry) {
      event.preventDefault();
      if (event.repeat) return;
      if (event.metaKey) {
        if (!buttons.length) return status('没有匹配条目 · 未复制');
        if (event.isTrusted) copyItem(itemFor(buttons[0]));
      } else saveEntry(entry.value);
    } else if (event.key === ' ' && buttons.includes(event.target)) {
      event.preventDefault();
      const item = itemFor(event.target);
      if (!event.repeat && !modified && !event.metaKey && item) showPreview(item,true);
    } else if (!modified && !event.metaKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const row = event.target.closest('.clip-item');
      if (!fromBody && !row && event.target !== entry) return;
      event.preventDefault();
      dismissCopy();
      const index = row ? buttons.indexOf(row.querySelector('.copy')) : -1;
      const next = event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : index - 1;
      (buttons[next] || entry).focus();
    }
  }
  // 复制动作必须在预加载层的文档冒泡监听清掉本次按键前同步发起。
  $('#clip').addEventListener('keydown', navigateClips);
  document.addEventListener('keydown', event => {
    if (event.target === document.body && ['ArrowUp','ArrowDown'].includes(event.key)) navigateClips(event);
  });
  $('#save').onclick = () => saveEntry(entry.value);
  $('#add').onclick = () => saveEntry(snippets[sampleIndex++ % snippets.length]);
  render();
  return { cancelTransient, closePreview, closeGuide: () => closeGuide() || closeShortcut(),
    focus: () => entry.focus({ preventScroll: true }) };
}
