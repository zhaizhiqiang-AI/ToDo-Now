const $ = selector => document.querySelector(selector);
const feedMessages = {
  waiting: '等待事件', ready: '已收到额度', expired: '采样已过期', interrupted: '中断后已关闭',
  context: '仅上下文', task: '仅任务状态', reset: '周期已重置', file: '采用快照',
  failed: '异常停用', invalid: '时间无效', off: '已关闭'
};

export function updateFeeds(feeds = {}, feedStates = {}) {
  let count = 0;
  for (const id of ['codex']) {
    const feed = feeds[id];
    const enabled = feed?.enabled === true;
    if (enabled) count++;
    const button = $('[data-feed="' + id + '"]');
    const state = $('#feed-' + id);
    const reason = feedStates[id] || 'off';
    button.setAttribute('aria-pressed', String(enabled));
    button.textContent = enabled ? '停用' : '开启接收';
    button.setAttribute('aria-label', 'Codex' + ' · ' + button.textContent);
    state.textContent = feedMessages[reason] || '不可用';
    state.title = reason === 'file' ? '已收到上报，当前显示更新的文件快照' :
      reason === 'waiting' ? '接收已开启，尚未收到本机上报' : state.textContent;
    state.dataset.state = reason;
  }
  $('#feed-config').textContent = count ? '自动接收 · ' + count + ' ›' : '自动接收 ›';
  $('#source-state').classList.toggle('has-feed', !!count);
  return count;
}

const results = {
  off: '已停用。再次操作前需手动启用。',
  preparing: '正在校验随附的播放助手…',
  ready: '已启用 · 助手校验通过，尚未发送指令',
  sending: '正在发送指令…',
  acknowledged: '播放器已应答 · 未读取播放状态',
  denied: '缺少已有自动化权限，控制已停用。未请求新权限。',
  'not-running': '目标未运行或未就绪，控制已停用。未尝试打开应用。',
  ambiguous: '存在多个实例或安装位置不符，已停用。',
  unsupported: '未找到匹配的控制指令，已停用。',
  changed: '目标进程已变化，未发送指令，已停用。',
  timeout: '等待超时，结果未知。已停用，未重发。',
  interrupted: '系统或窗口中断，已停用。',
  idle: '已闲置两分钟，控制已停用。',
  'helper-missing': '缺少播放助手或校验清单。请补齐构建文件后再启用。',
  'helper-platform': '播放助手需要 macOS 13 或更高版本。外部控制已停用。',
  'helper-arch': '架构不兼容。请使用 Apple Silicon 的 arm64 应用和助手。',
  'helper-version': '播放助手版本与应用不匹配。请使用配套构建。',
  'helper-unsafe': '助手路径或文件权限异常，已阻止执行。',
  'helper-invalid': '播放助手校验失败，已停用。请检查配套构建。',
  'helper-changed': '助手文件已变更，未发送指令。请重新核对后启用。',
  'helper-timeout': '校验播放助手超时，控制已停用。',
  failed: '操作失败，结果未知。已停用，未重发。'
};
const description = $('#remote-description').textContent;
const initial = $('#remote-result').textContent;
export function updateRemote({ player, busy, result, unconfirmed } = {}) {
  const actions = $('#remote-actions');
  const name = player === 'apple' ? 'Apple Music' : player === 'spotify' ? 'Spotify' : '';
  $('#remote-title').textContent = name || '外部播放控制';
  $('#remote-tag').textContent = name ? (busy ? '处理中' : '本页控制') : result ? '已关闭' : '默认关闭';
  $('#remote-description').textContent = name
    ? '⌘⇧J / K / L 操作所选播放器。离开本页、失焦或闲置两分钟即停用。播放器可能自行联网。'
    : description;
  $('#remote-options').hidden = !!name;
  $('#remote-stop').hidden = !name;
  actions.hidden = !name;
  actions.dataset.target = player || '';
  actions.dataset.busy = String(!name || !!busy);
  for (const button of actions.querySelectorAll('button')) button.disabled = !name || !!busy;
  const status = $('#remote-result');
  status.textContent = unconfirmed
    ? (result === 'interrupted' ? '系统或窗口中断，已停用。' : '已停用。') + '上一条指令结果未知，未重发。'
    : result ? results[result] || results.failed : initial;
  status.dataset.error = String(!!unconfirmed || (!!result && !['off','ready','preparing','sending','acknowledged'].includes(result)));
}
