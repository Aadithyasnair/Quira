/* ============================================================
   app.js — Quira Core Logic  v3
   Storage: IndexedDB via db.js (no file-text persisted)
   ============================================================ */

// ── Constants & State ────────────────────────────────────────
const OLLAMA_DEFAULT = 'http://localhost:11434';
const APP_NAME       = 'Quira';

let state = {
  conversations: [],
  activeConvId:  null,
  settings: {
    serverUrl:    OLLAMA_DEFAULT,
    systemPrompt: 'You are Quira, a knowledgeable, helpful, and thoughtful AI assistant. You provide clear, accurate, and well-structured responses. When answering questions involving mathematics, use LaTeX notation enclosed in $...$ for inline math and $$...$$ for display math. Format code in fenced code blocks with the appropriate language tag.',
    temperature:  0.7,
    maxTokens:    4096,
    theme:        'dark', // 'dark' or 'light'
  },
};

let currentAbortController = null;
let fileContext      = null;   // {name, text, type} — in-memory only, NEVER persisted
let availableModels  = [];
let selectedModel    = '';

// ── Background Downloads State ──────────────────────────────
let activeDownloads = {}; // key: modelName, value: { name, status, completed, total, error }

// Smart scroll: only auto-scroll if user is already near the bottom
let autoScrollEnabled = true;

// ── DOM References ───────────────────────────────────────────
const $ = id => document.getElementById(id);
const welcomeScreen     = $('welcomeScreen');
const messagesContainer = $('messagesContainer');
const messagesList      = $('messagesList');
const messageInput      = $('messageInput');
const sendBtn           = $('sendBtn');
const modelSelect       = $('modelSelect');
const conversationsList = $('conversationsList');
const statusDot         = $('statusDot');
const statusText        = $('statusText');
const pdfPreviewBar     = $('pdfPreviewBar');
const pdfFileName       = $('pdfFileName');
const pdfRemoveBtn      = $('pdfRemoveBtn');
const pdfInput          = $('pdfInput');

// Download modal references
const modelsModal       = $('modelsModal');
const activeDownloadsList = $('activeDownloadsList');
const downloadBadge     = $('downloadBadge');

// ── Markdown / Highlight / KaTeX Setup ──────────────────────
document.addEventListener('DOMContentLoaded', () => {
  marked.setOptions({ breaks: true, gfm: true });

  // Custom renderer — syntax-highlighted code blocks with copy button
  const renderer = new marked.Renderer();
  renderer.code = (code, lang) => {
    const language = lang || 'text';
    let highlighted = code;
    try {
      highlighted = hljs.getLanguage(language)
        ? hljs.highlight(code, { language }).value
        : hljs.highlightAuto(code).value;
    } catch {}
    return `
      <div class="code-block-wrapper">
        <div class="code-block-header">
          <span class="code-lang-tag">${escapeHtml(language)}</span>
          <button class="code-copy-btn">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
            Copy
          </button>
        </div>
        <pre><code>${highlighted}</code></pre>
      </div>`;
  };
  marked.use({ renderer });

  init();
});

// ── Init ─────────────────────────────────────────────────────
async function init() {
  await loadState();        // async — reads from IndexedDB
  bindEvents();
  renderConversationList();
  if (state.activeConvId) loadConversation(state.activeConvId);
  await checkServer();
  await fetchModels();
  applySettings();
}

// ── Persistence (IndexedDB) ──────────────────────────────────
// ─────────────────────────────────────────────────────────────
// STORAGE DESIGN:
//   • Only display text is saved — file/PDF content is stripped before saving.
//     A single PDF analysis message might be 200KB in memory but <1KB on disk.
//   • Assistant responses are saved in full (they're the valuable content).
//   • Each message stores: role, content (display only), fileName, fileType,
//     model, timestamp.
//   • IndexedDB quota: managed by browser, typically 50%+ of available disk.
//     You won't hit a hard limit like localStorage's 5MB.
// ─────────────────────────────────────────────────────────────

async function loadState() {
  try {
    const conversations = await dbGet('conversations');
    const settings      = await dbGet('settings');
    const activeConvId  = await dbGet('activeConvId');
    if (conversations) state.conversations = conversations;
    if (settings)      state.settings      = { ...state.settings, ...settings };
    if (activeConvId)  state.activeConvId  = activeConvId;
  } catch (err) {
    console.warn('[Quira] Could not load from IndexedDB, trying localStorage fallback:', err);
    try {
      // One-time migration from old localStorage data
      const old = JSON.parse(localStorage.getItem('myai_state') || '{}');
      if (old.conversations) state.conversations = old.conversations;
      if (old.settings)      state.settings      = { ...state.settings, ...old.settings };
      if (old.activeConvId)  state.activeConvId  = old.activeConvId;
      // Migrate to IndexedDB and clear localStorage
      await saveState();
      localStorage.removeItem('myai_state');
      console.info('[Quira] Migrated from localStorage → IndexedDB');
    } catch {}
  }
}

/**
 * Save state to IndexedDB.
 * Key behaviour: file text is STRIPPED from user messages before saving.
 * Only the display text (what the user typed) is persisted.
 */
async function saveState() {
  try {
    await dbSet('conversations', conversationsForStorage());
    await dbSet('settings',      state.settings);
    await dbSet('activeConvId',  state.activeConvId);
  } catch (err) {
    console.error('[Quira] Save failed:', err);
  }
}

/**
 * Return a storage-efficient version of all conversations.
 * File/PDF text is stripped — only display content is kept.
 */
function conversationsForStorage() {
  return state.conversations.map(conv => ({
    id:        conv.id,
    title:     conv.title,
    model:     conv.model,
    createdAt: conv.createdAt,
    messages:  conv.messages.map(msgForStorage),
  }));
}

/**
 * Convert a single message to its lean, storable form.
 * User messages: save only display text (strips any attached file blob).
 * AI messages: save full content (that's the useful output).
 */
function msgForStorage(msg) {
  if (msg.role === 'user') {
    return {
      role:           'user',
      content:        msg.displayContent || msg.content,   // NO file text
      displayContent: msg.displayContent || msg.content,
      fileName:       msg.fileName  ?? null,
      fileType:       msg.fileType  ?? null,
      timestamp:      msg.timestamp,
    };
  }
  // assistant / system — save as-is
  return {
    role:      msg.role,
    content:   msg.content,
    model:     msg.model   ?? null,
    timestamp: msg.timestamp,
  };
}

// ── Server Health ────────────────────────────────────────────
async function checkServer() {
  try {
    const r = await fetch(`${state.settings.serverUrl}/api/tags`,
                          { signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      statusDot.className  = 'status-dot online';
      statusText.textContent = 'Connected';
      return true;
    }
  } catch {}
  statusDot.className  = 'status-dot error';
  statusText.textContent = 'Offline';
  return false;
}

// ── Models ───────────────────────────────────────────────────
async function fetchModels() {
  const refreshBtn = $('refreshModels');
  refreshBtn.classList.add('spinning');
  try {
    const r = await fetch(`${state.settings.serverUrl}/api/tags`,
                          { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error();
    const data = await r.json();
    availableModels = (data.models || []).map(m => m.name);
    populateModelSelect();
  } catch {
    modelSelect.innerHTML = '<option value="">No models found</option>';
    showToast('Could not fetch models. Is Ollama running?', 'error');
  } finally {
    refreshBtn.classList.remove('spinning');
  }
}

function populateModelSelect() {
  const current = selectedModel ||
    (state.conversations.find(c => c.id === state.activeConvId) || {}).model;
  modelSelect.innerHTML = '';
  if (availableModels.length === 0) {
    modelSelect.innerHTML = '<option value="">No models available</option>';
    return;
  }
  availableModels.forEach(m => {
    const opt = document.createElement('option');
    opt.value = m; opt.textContent = m;
    if (m === current) opt.selected = true;
    modelSelect.appendChild(opt);
  });
  selectedModel = modelSelect.value;
}

// ── Event Bindings ───────────────────────────────────────────
function bindEvents() {
  // Send
  sendBtn.addEventListener('click', handleSend);
  messageInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
  });
  messageInput.addEventListener('input', () => {
    autoResize(messageInput);
    sendBtn.disabled = messageInput.value.trim() === '' && !fileContext;
  });

  // Smart scroll — track manual scroll-up
  messagesContainer.addEventListener('scroll', () => {
    const el = messagesContainer;
    autoScrollEnabled = (el.scrollHeight - el.scrollTop - el.clientHeight) < 80;
  });

  // New chat
  $('newChatBtn').addEventListener('click', startNewConversation);

  // File attach
  $('attachBtn').addEventListener('click', () => pdfInput.click());
  pdfInput.addEventListener('change', handleFileUpload);
  pdfRemoveBtn.addEventListener('click', clearFile);

  // Model select
  modelSelect.addEventListener('change', () => { selectedModel = modelSelect.value; });

  // Refresh models
  $('refreshModels').addEventListener('click', async () => {
    await checkServer();
    await fetchModels();
  });

  // Suggestion cards
  document.querySelectorAll('.suggestion-card').forEach(card => {
    card.addEventListener('click', () => {
      messageInput.value = card.dataset.prompt;
      autoResize(messageInput);
      sendBtn.disabled = false;
      handleSend();
    });
  });

  // Settings
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsClose').addEventListener('click', closeSettings);
  $('settingsCancel').addEventListener('click', closeSettings);
  $('settingsSave').addEventListener('click', saveSettings);
  $('settingsModal').addEventListener('click', e => {
    if (e.target === $('settingsModal')) closeSettings();
  });

  // Manage Models Modal
  $('manageModelsBtn').addEventListener('click', openModelsModal);
  $('modelsClose').addEventListener('click', closeModelsModal);
  $('modelsModal').addEventListener('click', e => {
    if (e.target === $('modelsModal')) closeModelsModal();
  });
  
  $('pullModelNameSelect').addEventListener('change', () => {
    const val = $('pullModelNameSelect').value;
    const isCustom = val === 'custom';
    $('pullModelNameInput').style.display = isCustom ? 'block' : 'none';
    
    if (isCustom) {
      // For custom inputs, we show custom tag field and hide tags dropdown
      $('pullModelTagSelect').parentElement.style.display = 'none';
      $('pullModelCustomTag').style.display = 'block';
    } else if (val === '') {
      // Empty selection
      $('pullModelTagSelect').parentElement.style.display = 'block';
      $('pullModelTagSelect').innerHTML = '<option value="">-- Select a tag --</option>';
      $('pullModelCustomTag').style.display = 'none';
    } else {
      // Popular model selected
      $('pullModelTagSelect').parentElement.style.display = 'block';
      $('pullModelCustomTag').style.display = 'none';
      fetchRemoteTags(val);
    }
  });

  $('pullModelTagSelect').addEventListener('change', () => {
    const val = $('pullModelTagSelect').value;
    $('pullModelCustomTag').style.display = val === 'custom' ? 'block' : 'none';
  });
  
  $('pullModelActionBtn').addEventListener('click', startModelPull);

  // Temperature range display
  $('temperature').addEventListener('input', e => {
    $('temperatureValue').textContent = parseFloat(e.target.value).toFixed(2);
  });

  // Clear all data button
  $('clearAllData').addEventListener('click', async () => {
    if (!confirm('Delete ALL conversations and settings? This cannot be undone.')) return;

    // 1. Clear in-memory state first
    state.conversations = [];
    state.activeConvId  = null;
    state.settings = {
      serverUrl:    OLLAMA_DEFAULT,
      systemPrompt: state.settings.systemPrompt, // keep prompt preference
      temperature:  0.7,
      maxTokens:    4096,
      theme:        state.settings.theme || 'dark',
    };

    // 2. Wipe IndexedDB entirely
    await dbClearAll();

    // 3. Write back the minimal empty state so the DB is not blank
    //    (a blank DB is fine but writing confirms the clear worked)
    await saveState();

    // 4. Update UI
    startNewConversation();
    showToast('All data cleared.', 'success');

    // 5. Delay storage estimate refresh — browsers compact IndexedDB lazily;
    //    the number may not drop instantly, which is normal browser behaviour.
    $('storageInfo').textContent = 'Recalculating… (may take a few seconds)';
    setTimeout(updateStorageDisplay, 1500);
  });

  // Theme toggle button
  $('themeToggleBtn').addEventListener('click', toggleTheme);
  $('sidebarToggle').addEventListener('click', toggleSidebar);

  // Dynamic delegation for markdown code block copy buttons
  document.addEventListener('click', e => {
    const btn = e.target.closest('.code-copy-btn');
    if (btn) {
      copyCode(btn);
    }
  });

  // Dynamic delegation for conversation deletion buttons
  conversationsList.addEventListener('click', e => {
    const deleteBtn = e.target.closest('.conv-delete');
    if (deleteBtn) {
      e.stopPropagation();
      const convItem = deleteBtn.closest('.conv-item');
      if (convItem) {
        const id = convItem.dataset.id;
        deleteConversation(id, e);
      }
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') { e.preventDefault(); startNewConversation(); }
    if (e.key === 'Escape') { closeSettings(); closeSidebar(); }
  });
}

function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 200) + 'px';
}

// ── Send Message ─────────────────────────────────────────────
async function handleSend() {
  // Stop mode — abort current stream
  if (currentAbortController) {
    currentAbortController.abort();
    currentAbortController = null;
    resetSendBtn();
    return;
  }

  const text = messageInput.value.trim();
  if (!text && !fileContext) return;
  if (!selectedModel) { showToast('Please select a model first.', 'error'); return; }

  // Build in-memory API content (includes file text — NEVER saved to DB)
  let apiContent = text;
  let attachedFileName = null;
  if (fileContext) {
    attachedFileName = fileContext.name;
    const filePrefix = fileContext.type === 'image'
      ? `[Image: ${fileContext.name}]\n(Analyze or describe this image.)\n\n---\n\n`
      : `[File: ${fileContext.name}]\n\n${fileContext.text}\n\n---\n\n`;
    apiContent = filePrefix + text;
  }

  if (!state.activeConvId) createConversation();

  const conv = getActiveConv();
  conv.model = selectedModel;

  // Message object — apiContent is in-memory only, not stored
  const userMsg = {
    role:           'user',
    content:        apiContent,      // used for API call this session
    displayContent: text,            // what the user typed
    fileName:       attachedFileName,
    fileType:       fileContext?.type ?? null,
    timestamp:      Date.now(),
  };
  conv.messages.push(userMsg);

  // Auto-title from first message
  if (conv.messages.filter(m => m.role === 'user').length === 1) {
    conv.title = (text || `File: ${attachedFileName}`).slice(0, 52);
  }

  // Reset input
  messageInput.value = '';
  messageInput.style.height = 'auto';
  sendBtn.disabled = true;
  clearFile();

  showChat();
  renderUserMessage(userMsg);
  renderConversationList();
  saveState();  // saves WITHOUT file text

  await streamAssistantReply(conv);
}

// ── Streaming ────────────────────────────────────────────────
async function streamAssistantReply(conv) {
  const model = selectedModel || conv.model;
  const assistantRow = createAssistantPlaceholder(model);
  const bodyEl = assistantRow.querySelector('.message-body');

  enterStopMode();

  let fullContent = '';
  currentAbortController = new AbortController();

  try {
    const resp = await fetch(`${state.settings.serverUrl}/api/chat`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      signal:  currentAbortController.signal,
      body: JSON.stringify({
        model,
        messages: buildApiMessages(conv),
        stream:   true,
        options:  {
          temperature: state.settings.temperature,
          num_predict: state.settings.maxTokens,
        },
      }),
    });

    if (!resp.ok) {
      const err = await resp.text();
      throw new Error(err || `HTTP ${resp.status}`);
    }

    const reader  = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const json  = JSON.parse(line);
          const token = json?.message?.content || '';
          fullContent += token;
          renderStreamingContent(bodyEl, fullContent);
          if (json.done) break;
        } catch {}
      }
    }

    renderFinalContent(bodyEl, fullContent);
    renderMath(assistantRow);

  } catch (err) {
    if (err.name === 'AbortError') {
      renderFinalContent(bodyEl, fullContent || '*Response stopped.*');
      renderMath(assistantRow);
    } else {
      bodyEl.innerHTML = `<span style="color:#ef4444;">⚠ Error: ${escapeHtml(err.message)}</span>`;
      showToast(`Error: ${err.message}`, 'error');
    }
  } finally {
    currentAbortController = null;
    resetSendBtn();
    assistantRow.querySelector('.streaming-cursor')?.remove();
    addMessageActions(assistantRow, fullContent);

    if (fullContent) {
      conv.messages.push({
        role:      'assistant',
        content:   fullContent,
        model,
        timestamp: Date.now(),
      });
      saveState();
    }
  }
}

let renderThrottle = null;
function renderStreamingContent(el, content) {
  if (renderThrottle) return;
  renderThrottle = requestAnimationFrame(() => {
    renderThrottle = null;
    el.innerHTML = DOMPurify.sanitize(marked.parse(content))
                 + '<span class="streaming-cursor"></span>';
    scrollToBottom();
  });
}

function renderFinalContent(el, content) {
  el.innerHTML = DOMPurify.sanitize(marked.parse(content));
  scrollToBottom(true);
}

function renderMath(el) {
  if (window.renderMathInElement) {
    renderMathInElement(el, {
      delimiters: [
        { left: '$$', right: '$$', display: true  },
        { left: '$',  right: '$',  display: false },
        { left: '\\[', right: '\\]', display: true  },
        { left: '\\(', right: '\\)', display: false },
      ],
      throwOnError: false,
    });
  }
  scrollToBottom(true);
}

// ── Message Rendering ────────────────────────────────────────
function createAssistantPlaceholder(model) {
  const row = document.createElement('div');
  row.className = 'message-row assistant';
  row.innerHTML = `
    <div class="message-avatar ai-avatar">Q</div>
    <div class="message-content-wrapper">
      <div class="message-sender">
        Quira <span class="message-model-tag">${escapeHtml(model)}</span>
      </div>
      <div class="message-body">
        <div class="thinking-indicator">
          <div class="thinking-dots"><span></span><span></span><span></span></div>
          <span>Thinking…</span>
        </div>
      </div>
    </div>`;
  messagesList.appendChild(row);
  autoScrollEnabled = true;
  scrollToBottom(true);
  return row;
}

function renderUserMessage(msg) {
  const row = document.createElement('div');
  row.className = 'message-row user';

  let fileBadge = '';
  if (msg.fileName) {
    const isImg = msg.fileType === 'image';
    fileBadge = `<div class="file-badge">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13">
        ${isImg
          ? '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>'
          : '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'}
      </svg>
      ${escapeHtml(msg.fileName)}
    </div>`;
  }

  const displayText = (msg.displayContent || '').trim();

  row.innerHTML = `
    <div class="message-avatar user-avatar">U</div>
    <div class="message-content-wrapper">
      <div class="message-sender">You</div>
      <div class="user-bubble">${fileBadge}${displayText ? escapeHtml(displayText) : ''}</div>
    </div>`;
  messagesList.appendChild(row);
  autoScrollEnabled = true;
  scrollToBottom(true);
}

function renderAssistantMessage(msg) {
  const row = document.createElement('div');
  row.className = 'message-row assistant';
  row.innerHTML = `
    <div class="message-avatar ai-avatar">Q</div>
    <div class="message-content-wrapper">
      <div class="message-sender">
        Quira <span class="message-model-tag">${escapeHtml(msg.model || '')}</span>
      </div>
      <div class="message-body">${DOMPurify.sanitize(marked.parse(msg.content))}</div>
    </div>`;
  messagesList.appendChild(row);
  addMessageActions(row, msg.content);
  renderMath(row);
}

function addMessageActions(row, content) {
  const wrapper = row.querySelector('.message-content-wrapper');
  const actions = document.createElement('div');
  actions.className = 'message-actions';
  
  const btn = document.createElement('button');
  btn.className = 'msg-action-btn';
  btn.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
    </svg>
    Copy`;
  
  btn.addEventListener('click', () => {
    navigator.clipboard.writeText(content).then(() => {
      const orig = btn.innerHTML;
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
        stroke-width="2.5" width="11" height="11"><polyline points="20 6 9 17 4 12"/></svg> Copied!`;
      setTimeout(() => { btn.innerHTML = orig; }, 2000);
    });
  });

  actions.appendChild(btn);
  wrapper.appendChild(actions);
}

// ── Conversation Management ───────────────────────────────────
function createConversation() {
  const id = 'conv_' + Date.now();
  const conv = { id, title: 'New conversation', messages: [], model: selectedModel, createdAt: Date.now() };
  state.conversations.unshift(conv);
  state.activeConvId = id;
  return conv;
}

function getActiveConv() {
  return state.conversations.find(c => c.id === state.activeConvId);
}

/**
 * Build the message array for the Ollama API.
 * Uses in-memory `content` (which may include file text) for the current session.
 * Loaded conversations only have display text — that's intentional.
 */
function buildApiMessages(conv) {
  const msgs = [];
  if (state.settings.systemPrompt) {
    msgs.push({ role: 'system', content: state.settings.systemPrompt });
  }
  conv.messages.forEach(m => msgs.push({ role: m.role, content: m.content }));
  return msgs;
}

function startNewConversation() {
  state.activeConvId = null;
  messagesList.innerHTML = '';
  showWelcome();
  renderConversationList();
  messageInput.focus();
  clearFile();
}

function loadConversation(id) {
  const conv = state.conversations.find(c => c.id === id);
  if (!conv) return;
  state.activeConvId = id;
  selectedModel = conv.model || availableModels[0] || '';
  if (selectedModel) modelSelect.value = selectedModel;

  messagesList.innerHTML = '';
  showChat();
  conv.messages.forEach(m => {
    if (m.role === 'user') renderUserMessage(m);
    else                   renderAssistantMessage(m);
  });
  renderConversationList();
  scrollToBottom(true);
}

function deleteConversation(id, e) {
  e.stopPropagation();
  state.conversations = state.conversations.filter(c => c.id !== id);
  if (state.activeConvId === id) {
    state.activeConvId = null;
    messagesList.innerHTML = '';
    showWelcome();
  }
  saveState();
  renderConversationList();
}

function renderConversationList() {
  if (state.conversations.length === 0) {
    conversationsList.innerHTML =
      '<div class="conv-empty">No conversations yet.<br/>Start one above!</div>';
    return;
  }
  conversationsList.innerHTML = '';
  state.conversations.forEach(conv => {
    const item = document.createElement('div');
    item.className = `conv-item${conv.id === state.activeConvId ? ' active' : ''}`;
    item.dataset.id = conv.id;
    item.innerHTML = `
      <span class="conv-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
        </svg>
      </span>
      <span class="conv-title">${escapeHtml(conv.title)}</span>
      <button class="conv-delete" title="Delete">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="3 6 5 6 21 6"/>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
          <path d="M10 11v6M14 11v6"/>
        </svg>
      </button>`;
    item.addEventListener('click', () => loadConversation(conv.id));
    conversationsList.appendChild(item);
  });
}

// ── File Handling ────────────────────────────────────────────
const TEXT_EXTENSIONS = [
  '.txt', '.md', '.markdown', '.rst',
  '.py', '.js', '.ts', '.jsx', '.tsx', '.mjs',
  '.html', '.css', '.scss', '.json', '.yaml', '.yml',
  '.xml', '.csv', '.sql', '.sh', '.bash', '.zsh',
  '.c', '.cpp', '.h', '.java', '.go', '.rs', '.rb',
  '.php', '.swift', '.kt', '.dart', '.r', '.m',
  '.toml', '.ini', '.cfg', '.env', '.log',
];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'];

async function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;
  pdfInput.value = '';

  const ext    = '.' + file.name.split('.').pop().toLowerCase();
  const isPdf  = file.type === 'application/pdf';
  const isText = TEXT_EXTENSIONS.includes(ext) || file.type.startsWith('text/');
  const isImg  = IMAGE_EXTENSIONS.includes(ext) || file.type.startsWith('image/');

  if (!isPdf && !isText && !isImg) {
    showToast(`Unsupported type: ${ext}`, 'error');
    return;
  }

  try {
    let text = '', type = 'file';

    if (isPdf) {
      showToast('Reading PDF…');
      text = await extractPdfText(file);
      type = 'pdf';
    } else if (isText) {
      showToast('Reading file…');
      text = await readTextFile(file);
      type = 'text';
    } else if (isImg) {
      text = `(Image: ${file.name})`;
      type = 'image';
    }

    fileContext = { name: file.name, text, type };
    pdfFileName.textContent = file.name;
    pdfPreviewBar.style.display = 'flex';
    sendBtn.disabled = false;
    showToast(`Loaded: ${file.name}`, 'success');
    messageInput.placeholder = `Ask about ${file.name}…`;
    messageInput.focus();
  } catch (err) {
    showToast('Could not read file: ' + err.message, 'error');
  }
}

function readTextFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = e  => resolve(e.target.result);
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsText(file, 'UTF-8');
  });
}

async function extractPdfText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async e => {
      try {
        const pdfjsLib  = await loadPdfJs();
        const pdf       = await pdfjsLib.getDocument({ data: e.target.result }).promise;
        let text = '';
        for (let i = 1; i <= pdf.numPages; i++) {
          const page    = await pdf.getPage(i);
          const content = await page.getTextContent();
          text += `\n[Page ${i}]\n${content.items.map(x => x.str).join(' ')}\n`;
        }
        resolve(text.trim());
      } catch (err) { reject(err); }
    };
    reader.onerror = () => reject(new Error('FileReader error'));
    reader.readAsArrayBuffer(file);
  });
}

let pdfJsInstance = null;
async function loadPdfJs() {
  if (pdfJsInstance) return pdfJsInstance;
  const lib = await import('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.0.379/pdf.worker.min.mjs';
  pdfJsInstance = lib;
  return lib;
}

function clearFile() {
  fileContext = null;
  pdfPreviewBar.style.display = 'none';
  pdfInput.value = '';
  messageInput.placeholder = 'Message Quira…';
  if (!messageInput.value.trim()) sendBtn.disabled = true;
}

// ── Settings ─────────────────────────────────────────────────
function applySettings() {
  $('serverUrl').value    = state.settings.serverUrl;
  $('systemPrompt').value = state.settings.systemPrompt;
  $('temperature').value  = state.settings.temperature;
  $('temperatureValue').textContent = parseFloat(state.settings.temperature).toFixed(2);
  $('maxTokens').value    = state.settings.maxTokens;
  
  // Apply theme class to body
  if (state.settings.theme === 'light') {
    document.body.classList.add('light');
    $('themeIconSun').style.display = 'none';
    $('themeIconMoon').style.display = 'block';
  } else {
    document.body.classList.remove('light');
    $('themeIconSun').style.display = 'block';
    $('themeIconMoon').style.display = 'none';
  }
}

function toggleTheme() {
  if (document.body.classList.contains('light')) {
    state.settings.theme = 'dark';
  } else {
    state.settings.theme = 'light';
  }
  applySettings();
  saveState();
}

async function openSettings() {
  applySettings();
  $('settingsModal').style.display = 'flex';
  await updateStorageDisplay();
}

function closeSettings() { $('settingsModal').style.display = 'none'; }

function saveSettings() {
  state.settings.serverUrl    = $('serverUrl').value.trim().replace(/\/$/, '');
  state.settings.systemPrompt = $('systemPrompt').value.trim();
  state.settings.temperature  = parseFloat($('temperature').value);
  state.settings.maxTokens    = parseInt($('maxTokens').value, 10);
  saveState();
  closeSettings();
  showToast('Settings saved!', 'success');
  checkServer();
  fetchModels();
}

// ── Model Downloader (Pull API) ───────────────────────────────
function openModelsModal() {
  modelsModal.style.display = 'flex';
  renderActiveDownloads();
}

function closeModelsModal() {
  modelsModal.style.display = 'none';
}

function updateDownloadBadge() {
  const activeCount = Object.keys(activeDownloads).length;
  downloadBadge.style.display = activeCount > 0 ? 'block' : 'none';
}

function renderActiveDownloads() {
  const listEl = activeDownloadsList;
  const noDownloadsEl = $('noActiveDownloads');
  
  // Clear list children (except baseline message)
  const items = listEl.querySelectorAll('.downloading-item-card');
  items.forEach(el => el.remove());
  
  const activeKeys = Object.keys(activeDownloads);
  if (activeKeys.length === 0) {
    noDownloadsEl.style.display = 'block';
    return;
  }
  noDownloadsEl.style.display = 'none';

  activeKeys.forEach(key => {
    const dl = activeDownloads[key];
    const card = document.createElement('div');
    card.className = 'downloading-item-card';
    
    // Calculate percentage
    let pctText = '0%';
    let fillWidth = '0%';
    let detailText = dl.status || 'Starting…';

    if (dl.total && dl.completed) {
      const pct = ((dl.completed / dl.total) * 100).toFixed(1);
      pctText = `${pct}%`;
      fillWidth = `${pct}%`;
      
      const compGB = (dl.completed / 1024 / 1024 / 1024).toFixed(2);
      const totalGB = (dl.total / 1024 / 1024 / 1024).toFixed(2);
      
      let speedAndEta = '';
      if (dl.speedText) speedAndEta += ` · ${dl.speedText}`;
      if (dl.etaText)   speedAndEta += ` · ${dl.etaText}`;

      detailText = `${compGB} GB / ${totalGB} GB${speedAndEta} (${dl.status})`;
    }

    card.innerHTML = `
      <div class="downloading-item-header">
        <span class="downloading-item-name">${escapeHtml(dl.name)}</span>
        <span class="downloading-item-status ${dl.error ? 'download-error-msg' : ''}">
          ${dl.error ? 'Error' : pctText}
        </span>
      </div>
      <div class="download-progress-bar-wrapper">
        <div class="download-progress-bar-fill" style="width: ${fillWidth};"></div>
      </div>
      <div class="download-progress-text-row">
        <span>${escapeHtml(detailText)}</span>
      </div>
    `;
    listEl.appendChild(card);
  });
}

async function fetchRemoteTags(modelName) {
  const select = $('pullModelTagSelect');
  select.disabled = true;
  select.innerHTML = '<option value="">Loading tags from library…</option>';
  
  try {
    const r = await fetch(`/api/remote-tags?model=${encodeURIComponent(modelName)}`);
    if (!r.ok) throw new Error(`Status ${r.status}`);
    const data = await r.json();
    
    if (data.error) throw new Error(data.error);
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('No tags found in registry.');
    }
    
    select.innerHTML = '';
    
    // Add remote tags options
    data.forEach(item => {
      const opt = document.createElement('option');
      opt.value = item.tag;
      opt.textContent = `${item.tag} (${item.size}) — ${item.time}`;
      // auto-select latest if present
      if (item.tag === 'latest') opt.selected = true;
      select.appendChild(opt);
    });
    
    // Add custom tag options
    const customOpt = document.createElement('option');
    customOpt.value = 'custom';
    customOpt.textContent = 'Custom Tag...';
    select.appendChild(customOpt);
    
  } catch (err) {
    select.innerHTML = `<option value="">Error: ${escapeHtml(err.message)}</option>`;
    showToast(`Could not load tags: ${err.message}`, 'error');
  } finally {
    select.disabled = false;
  }
}

async function startModelPull() {
  const selectVal = $('pullModelNameSelect').value;
  if (!selectVal) {
    showToast('Please select a model first.', 'error');
    return;
  }
  
  let modelName = selectVal;
  let activeTag = '';
  
  if (selectVal === 'custom') {
    modelName = $('pullModelNameInput').value.trim();
    if (!modelName) {
      showToast('Please enter custom model name.', 'error');
      return;
    }
    activeTag = $('pullModelCustomTag').value.trim();
    if (!activeTag) {
      showToast('Please enter tag name.', 'error');
      return;
    }
  } else {
    // Selected popular model name
    const tagSelect = $('pullModelTagSelect').value;
    if (!tagSelect) {
      showToast('Please select a model tag.', 'error');
      return;
    }
    if (tagSelect === 'custom') {
      activeTag = $('pullModelCustomTag').value.trim();
      if (!activeTag) {
        showToast('Please enter a custom tag.', 'error');
        return;
      }
    } else {
      activeTag = tagSelect;
    }
  }

  const modelIdentifier = `${modelName}:${activeTag}`;
  if (activeDownloads[modelIdentifier]) {
    showToast('This model is already downloading.', 'error');
    return;
  }

  // Clear inputs
  $('pullModelNameSelect').value = '';
  $('pullModelNameInput').value = '';
  $('pullModelNameInput').style.display = 'none';
  $('pullModelTagSelect').innerHTML = '<option value="">-- Select a tag --</option>';
  $('pullModelCustomTag').value = '';
  $('pullModelCustomTag').style.display = 'none';

  showToast(`Pulling ${modelIdentifier} in background…`, 'success');
  
  // Start pulling
  activeDownloads[modelIdentifier] = {
    name: modelIdentifier,
    status: 'Initiating request…',
    completed: 0,
    total: 0,
    startTime: Date.now(),
    speedText: '',
    etaText: '',
    error: null
  };

  updateDownloadBadge();
  if (modelsModal.style.display === 'flex') {
    renderActiveDownloads();
  }

  // Execute background stream reader
  runBackgroundPullStream(modelIdentifier);
}

async function runBackgroundPullStream(modelIdentifier) {
  try {
    const url = `${state.settings.serverUrl}/api/pull`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelIdentifier, stream: true })
    });

    if (!resp.ok) {
      throw new Error(`Ollama returned status ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep leftovers for next chunk

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const json = JSON.parse(line);
          
          // Update downloading state
          if (activeDownloads[modelIdentifier]) {
            const dl = activeDownloads[modelIdentifier];
            dl.status = json.status || 'Downloading…';
            if (json.completed !== undefined) {
              dl.completed = json.completed;
            }
            if (json.total !== undefined) {
              dl.total = json.total;
            }
            
            // Calculate speed and ETA
            if (dl.total && dl.completed && dl.startTime) {
              const elapsedSeconds = (Date.now() - dl.startTime) / 1000;
              if (elapsedSeconds > 0.5) {
                const speedBytesSec = dl.completed / elapsedSeconds;
                
                // Human readable speed
                let speedStr = '';
                if (speedBytesSec > 1024 * 1024 * 1024) {
                  speedStr = `${(speedBytesSec / 1024 / 1024 / 1024).toFixed(1)} GB/s`;
                } else if (speedBytesSec > 1024 * 1024) {
                  speedStr = `${(speedBytesSec / 1024 / 1024).toFixed(1)} MB/s`;
                } else {
                  speedStr = `${(speedBytesSec / 1024).toFixed(0)} KB/s`;
                }
                dl.speedText = speedStr;
                
                // Human readable ETA
                const remainingBytes = dl.total - dl.completed;
                if (remainingBytes > 0) {
                  const etaSeconds = remainingBytes / speedBytesSec;
                  if (etaSeconds > 3600) {
                    const h = Math.floor(etaSeconds / 3600);
                    const m = Math.floor((etaSeconds % 3600) / 60);
                    dl.etaText = `${h}h ${m}m remaining`;
                  } else if (etaSeconds > 60) {
                    const m = Math.floor(etaSeconds / 60);
                    const s = Math.floor(etaSeconds % 60);
                    dl.etaText = `${m}m ${s}s remaining`;
                  } else {
                    dl.etaText = `${Math.ceil(etaSeconds)}s remaining`;
                  }
                } else {
                  dl.etaText = 'Writing manifest…';
                }
              }
            }
            
            // Check success
            if (json.status === 'success') {
              showToast(`Model ${modelIdentifier} downloaded successfully!`, 'success');
              delete activeDownloads[modelIdentifier];
              await fetchModels(); // refresh models selection
              break;
            }
          }
        } catch (e) {
          // ignore parse errors on broken JSON chunks
        }
      }

      // Re-render active downloads list if modal is open
      if (modelsModal.style.display === 'flex') {
        renderActiveDownloads();
      }
    }

  } catch (err) {
    showToast(`Failed to pull ${modelIdentifier}: ${err.message}`, 'error');
    if (activeDownloads[modelIdentifier]) {
      activeDownloads[modelIdentifier].error = true;
      activeDownloads[modelIdentifier].status = err.message;
      if (modelsModal.style.display === 'flex') {
        renderActiveDownloads();
      }
      // Leave in list for 6 seconds so they see the error, then clean up
      setTimeout(() => {
        delete activeDownloads[modelIdentifier];
        updateDownloadBadge();
        if (modelsModal.style.display === 'flex') {
          renderActiveDownloads();
        }
      }, 6000);
    }
  } finally {
    // If successfully pulled or exited loops
    if (activeDownloads[modelIdentifier] && activeDownloads[modelIdentifier].status === 'success') {
      delete activeDownloads[modelIdentifier];
    }
    updateDownloadBadge();
    if (modelsModal.style.display === 'flex') {
      renderActiveDownloads();
    }
  }
}

async function updateStorageDisplay() {
  const el = $('storageInfo');
  if (!el) return;
  const convCount = state.conversations.length;
  const msgCount  = state.conversations.reduce((s, c) => s + c.messages.length, 0);
  const est = await dbEstimateStorage();
  if (est) {
    el.textContent =
      `${convCount} conversations · ${msgCount} messages · ${est.usedMB} MB used of ~${est.quotaMB} MB quota (${est.pct}%)`;
  } else {
    el.textContent = `${convCount} conversations · ${msgCount} messages`;
  }
}

// ── UI Helpers ───────────────────────────────────────────────
function showWelcome() {
  welcomeScreen.style.display     = 'flex';
  messagesContainer.style.display = 'none';
}

function showChat() {
  welcomeScreen.style.display     = 'none';
  messagesContainer.style.display = 'block';
}

function scrollToBottom(force = false) {
  if (!force && !autoScrollEnabled) return;
  requestAnimationFrame(() => {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  });
}

function enterStopMode() {
  sendBtn.disabled = false;
  sendBtn.classList.add('stop-mode');
  sendBtn.title = 'Stop generating';
  sendBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor">
    <rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;
}

function resetSendBtn() {
  sendBtn.classList.remove('stop-mode');
  sendBtn.title = 'Send message';
  sendBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
    <line x1="12" y1="19" x2="12" y2="5"/>
    <polyline points="5 12 12 5 19 12"/>
  </svg>`;
  sendBtn.disabled = messageInput.value.trim() === '' && !fileContext;
}

// ── Toast Notifications ──────────────────────────────────────
let toastContainer;
function showToast(msg, type = '') {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }
  const toast = document.createElement('div');
  toast.className = `toast${type ? ' ' + type : ''}`;
  toast.textContent = msg;
  toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 300);
  }, 2700);
}

// ── Copy Helpers ─────────────────────────────────────────────
function copyCode(btn) {
  const code = btn.closest('.code-block-wrapper').querySelector('pre code');
  navigator.clipboard.writeText(code.innerText).then(() => {
    btn.classList.add('copied');
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
      <polyline points="20 6 9 17 4 12"/></svg> Copied!`;
    setTimeout(() => {
      btn.classList.remove('copied');
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
      </svg> Copy`;
    }, 2000);
  });
}

function copyText(btn, text) {
  navigator.clipboard.writeText(text).then(() => {
    const orig = btn.innerHTML;
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="2.5" width="13" height="13"><polyline points="20 6 9 17 4 12"/></svg> Copied!`;
    setTimeout(() => { btn.innerHTML = orig; }, 2000);
  });
}

// ── Sidebar (mobile) ─────────────────────────────────────────
let sidebarOverlay;
function toggleSidebar() {
  const sidebar = $('sidebar');
  if (sidebar.classList.contains('open')) { closeSidebar(); return; }
  sidebar.classList.add('open');
  if (!sidebarOverlay) {
    sidebarOverlay = document.createElement('div');
    sidebarOverlay.className = 'sidebar-overlay';
    document.body.appendChild(sidebarOverlay);
    sidebarOverlay.addEventListener('click', closeSidebar);
  }
  sidebarOverlay.classList.add('visible');
}
function closeSidebar() {
  $('sidebar').classList.remove('open');
  sidebarOverlay?.classList.remove('visible');
}

// ── Utilities ────────────────────────────────────────────────
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
