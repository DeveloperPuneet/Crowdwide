// Reveal the page as soon as the HTML is ready. Waiting for the window "load"
// event meant a slow font, CDN script or large image kept the loading screen
// up (and the site feeling stuck) long after the content was usable.
const markPageReady = () => document.body.classList.add('page-ready');
markPageReady();
window.addEventListener('load', markPageReady);

const removeBrokenAvatar = (image) => {
  const avatar = image.closest('.avatar');
  if (!avatar) return;
  image.remove();
  avatar.classList.remove('has-image');
  avatar.classList.remove('image-loaded');
};
const adsAreDisabled = () => document.body?.dataset.adFree === 'true';
const loadApiTinyAds = () => {
  if (adsAreDisabled()) return;
  if (document.querySelector('script[data-apitiny-ads]')) return;
  const script = document.createElement('script');
  script.src = 'https://cdn.apitiny.net/scripts/v2.0/main.js';
  script.dataset.siteId = '6afab90572e32d7989c230ed';
  const hostname = window.location.hostname;
  const isLocalHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
  const isDevelopmentPreview = hostname.endsWith('.github.dev') || hostname.endsWith('.gitpod.io');
  script.dataset.testMode = String(isLocalHost || isDevelopmentPreview);
  script.dataset.apitinyAds = 'true';
  script.async = true;
  script.addEventListener('error', () => console.error('Apitiny ads could not load the ad script.'));
  document.body.append(script);
};
if (!adsAreDisabled() && document.querySelector('[ta-ad-container]')) loadApiTinyAds();

const showLoadedAvatar = (image) => {
  const avatar = image.closest('.avatar');
  if (avatar) avatar.classList.add('image-loaded');
};
// Avatar images start hidden (the initial shows) until they load. This must also run for
// anything added after the first paint - infinite-scroll feed pages, new comments, live
// chat - otherwise those profile pictures stay invisible.
const initAvatarImage = (image) => {
  if (image.dataset.avatarInit === '1') return;
  image.dataset.avatarInit = '1';
  if (image.complete) {
    if (image.naturalWidth === 0) removeBrokenAvatar(image);
    else showLoadedAvatar(image);
  } else {
    image.addEventListener('load', () => showLoadedAvatar(image), { once: true });
    image.addEventListener('error', () => removeBrokenAvatar(image), { once: true });
  }
};
const initAvatars = (root = document) => {
  if (root.matches?.('.avatar img')) initAvatarImage(root);
  root.querySelectorAll?.('.avatar img').forEach(initAvatarImage);
};
initAvatars();
if (typeof MutationObserver !== 'undefined') {
  new MutationObserver((mutations) => {
    mutations.forEach((mutation) => mutation.addedNodes.forEach((node) => { if (node.nodeType === 1) initAvatars(node); }));
  }).observe(document.body, { childList: true, subtree: true });
}
const removeBrokenCommunityAvatar = (image) => {
  const glyph = image.closest('.search-community-glyph');
  if (!glyph) return;
  image.remove();
  glyph.classList.remove('image-loaded');
};
const showLoadedCommunityAvatar = (image) => {
  const glyph = image.closest('.search-community-glyph');
  if (glyph) glyph.classList.add('image-loaded');
};
document.querySelectorAll('.search-community-avatar').forEach((image) => {
  if (image.complete) {
    if (image.naturalWidth === 0) removeBrokenCommunityAvatar(image);
    else showLoadedCommunityAvatar(image);
  } else {
    image.addEventListener('load', () => showLoadedCommunityAvatar(image), { once: true });
    image.addEventListener('error', () => removeBrokenCommunityAvatar(image), { once: true });
  }
});
document.addEventListener('error', (event) => {
  if (event.target instanceof HTMLImageElement) {
    removeBrokenAvatar(event.target);
    removeBrokenCommunityAvatar(event.target);
  }
}, true);

document.querySelectorAll('textarea[data-word-limit]').forEach((textarea) => {
  const limit = Number(textarea.dataset.wordLimit);
  const counter = textarea.form?.querySelector('[data-word-count]');
  const countWords = () => textarea.value.trim() ? textarea.value.trim().split(/\s+/).length : 0;
  const updateWordCount = () => {
    const count = countWords();
    if (counter) {
      if (counter.hasAttribute('data-word-count-remaining')) {
        const wordLabel = (total) => `${total} ${total === 1 ? 'word' : 'words'}`;
        counter.textContent = count > limit
          ? `${wordLabel(count)} used · ${wordLabel(count - limit)} over limit`
          : `${wordLabel(count)} used · ${wordLabel(limit - count)} left`;
      } else {
        counter.textContent = `${count} / ${limit} words`;
      }
      counter.classList.toggle('is-over', count > limit);
    }
    textarea.setAttribute('aria-invalid', String(count > limit));
  };
  textarea.addEventListener('input', updateWordCount);
  textarea.form?.addEventListener('submit', (event) => {
    if (countWords() <= limit) return;
    event.preventDefault();
    updateWordCount();
    textarea.focus();
  });
  updateWordCount();
});

document.querySelectorAll('[data-bio-limit]').forEach((bio) => {
  const words = bio.textContent.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 12) return;
  bio.textContent = `${words.slice(0, 12).join(' ')}…`;
});

// Web fonts are added after the page is already on screen. A <link> in <head>
// blocks rendering until the font host answers, so a slow or blocked
// fonts.googleapis.com used to leave the page blank or half-loaded (text has
// a system-font fallback and swaps once the fonts arrive).
const loadWebFonts = () => {
  if (document.querySelector('link[data-web-fonts]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.dataset.webFonts = '1';
  link.href = 'https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap';
  document.head.append(link);
};
loadWebFonts();

document.querySelectorAll('[data-warning-toggle]').forEach((toggle) => {
  toggle.addEventListener('click', () => {
    const card = toggle.closest('.has-content-warning');
    card?.classList.remove('has-content-warning');
    toggle.remove();
  });
});

// Polls close in place when their deadline passes, so an open feed does not
// keep showing an active voting control until the next page refresh.
const updatePollDeadline = (poll) => {
  if (!poll || poll.classList.contains('is-closed')) return;
  const deadline = Date.parse(poll.dataset.pollEndsAt || '');
  if (!Number.isFinite(deadline) || Date.now() < deadline) return;
  poll.classList.add('is-closed');
  const status = poll.querySelector('.poll-deadline');
  if (status) {
    status.classList.add('poll-deadline-closed');
    status.textContent = 'Poll closed';
  }
  poll.querySelectorAll('button[type="submit"]').forEach((button) => { button.disabled = true; });
  const total = poll.querySelector('[data-poll-total]');
  if (total && !total.textContent.includes('final results')) total.textContent = total.textContent.replace(/\\s*·\\s*tap a choice to see the results/, '') + ' · final results';

  // A deadline can expire while the feed is already open, so add the final
  // outcome client-side as well as rendering it on the next server request.
  if (!poll.querySelector('.poll-outcome')) {
    const options = [...poll.querySelectorAll('.poll-label')].map((label) => {
      const row = label.closest('button, p');
      return { label: label.textContent.trim(), votes: Number(row?.querySelector('span')?.textContent || 0) };
    });
    const voteCount = options.reduce((sum, option) => sum + option.votes, 0);
    const topCount = Math.max(0, ...options.map((option) => option.votes));
    const leaders = options.filter((option) => topCount > 0 && option.votes === topCount);
    const message = voteCount === 0
      ? 'No votes were cast.'
      : leaders.length > 1
        ? 'The poll ended in a tie: ' + leaders.map((option) => option.label).join(' · ') + '.'
        : 'Community choice: ' + leaders[0].label + ' · ' + Math.round((topCount / voteCount) * 100) + '% of votes.';
    const outcome = document.createElement('p');
    outcome.className = 'poll-outcome';
    outcome.setAttribute('role', 'status');
    const mark = document.createElement('span');
    mark.className = 'poll-outcome-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = '✓';
    const summary = document.createElement('span');
    summary.textContent = message;
    outcome.append(mark, summary);
    (total || poll).insertAdjacentElement('afterend', outcome);
  }
  poll.querySelector('.poll-close-form')?.remove();

};
const initPollDeadlines = (root = document) => {
  const polls = [];
  if (root.matches?.('.post-poll[data-poll-ends-at]')) polls.push(root);
  root.querySelectorAll?.('.post-poll[data-poll-ends-at]').forEach((poll) => polls.push(poll));
  polls.forEach((poll) => {
    if (poll.dataset.pollTimerInit === '1') return;
    poll.dataset.pollTimerInit = '1';
    const check = () => {
      updatePollDeadline(poll);
      if (!poll.classList.contains('is-closed')) {
        const deadline = Date.parse(poll.dataset.pollEndsAt || '');
        if (Number.isFinite(deadline)) window.setTimeout(check, Math.min(Math.max(250, deadline - Date.now()), 2147480000));
      }
    };
    check();
  });
};
initPollDeadlines();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) document.querySelectorAll('.post-poll[data-poll-ends-at]').forEach(updatePollDeadline);
});
if (typeof MutationObserver !== 'undefined') {
  new MutationObserver((mutations) => mutations.forEach((mutation) => mutation.addedNodes.forEach((node) => {
    if (node.nodeType === 1) initPollDeadlines(node);
  }))).observe(document.body, { childList: true, subtree: true });
}

const composer = document.querySelector('#composer');
if (composer) {
  const openComposer = document.querySelector('[data-composer-open]');
  const setComposerOpen = (open, { focus = true } = {}) => {
    composer.classList.toggle('composer-hidden', !open);
    openComposer?.setAttribute('aria-expanded', String(open));
    if (open) {
      composer.scrollIntoView({ behavior: 'smooth', block: 'center' });
      composer.querySelector('textarea')?.focus({ preventScroll: true });
    } else if (focus) {
      openComposer?.focus({ preventScroll: true });
    }
  };
  openComposer?.addEventListener('click', () => setComposerOpen(composer.classList.contains('composer-hidden')));
  composer.querySelector('[data-composer-close]')?.addEventListener('click', () => setComposerOpen(false));
  composer.addEventListener('keydown', (event) => { if (event.key === 'Escape') setComposerOpen(false); });
  const textarea = composer.querySelector('textarea[name="body"]');
  // "Answer" on the Question of the Day card (or ?ask=qotd from a reminder): open the
  // composer with the question and #qotd already in place.
  const fillComposer = (text) => {
    if (!textarea || !text) return;
    // Hashtags only: write above them. A starter such as "gaming context: ": write after it.
    const tagsOnly = text.trimStart().startsWith('#');
    const current = textarea.value;
    if (!current.trim()) textarea.value = tagsOnly && !text.startsWith('\n') ? `\n${text}` : text;
    else if (!current.includes(text.trim())) textarea.value = `${current.trimEnd()}\n${text}`;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    setComposerOpen(true);
    const caret = tagsOnly && !current.trim() ? 0 : textarea.value.length;
    textarea.setSelectionRange(caret, caret);
  };
  document.querySelectorAll('[data-qotd-answer]').forEach((link) => link.addEventListener('click', (event) => {
    event.preventDefault();
    fillComposer(link.dataset.prefill);
  }));
  document.querySelectorAll('[data-composer-prefill]').forEach((link) => link.addEventListener('click', (event) => {
    event.preventDefault();
    const eventField = composer.querySelector('input[name="eventId"]');
    if (eventField) eventField.value = link.dataset.eventId || '';
    if (link.dataset.composerPrefill) fillComposer(link.dataset.composerPrefill);
    else setComposerOpen(true);
  }));
  // The server has already consumed the event query to populate this composer.
  // Remove it from the address bar so a refresh/back-forward navigation cannot
  // silently seed the same event text again. Keep the hidden eventId for this post.
  const initialEventId = composer.querySelector('input[name="eventId"]')?.value;
  if (initialEventId && window.location.search) {
    const url = new URL(window.location.href);
    if (url.searchParams.get('event') === initialEventId) {
      url.searchParams.delete('event');
      window.history.replaceState(window.history.state, '', url);
    }
  }
  if (composer.dataset.prefill) fillComposer(composer.dataset.prefill);
  const typeField = composer.querySelector('[data-composer-type-field]');
  const typeSwitch = composer.querySelector('[data-composer-type-switch]');
  const typeButtons = typeSwitch ? [...typeSwitch.querySelectorAll('[data-composer-type]')] : [];
  const communitySelect = composer.querySelector('[data-community-select]');
  const questSelect = composer.querySelector('[data-quest-picker]');
  const questHint = composer.querySelector('[data-quest-hint]');
  const count = composer.querySelector('[data-word-count]');
  const progress = composer.querySelector('.word-limit-meter');
  const progressFill = composer.querySelector('[data-word-progress]');
  const suggestions = composer.querySelector('[data-hashtag-suggestions]');
  const pollFields = composer.querySelector('.poll-composer');
  const pollEndsAtField = composer.querySelector('[data-poll-ends-at]');
  const scheduledAtField = composer.querySelector('input[name="scheduledAt"]');
  const localDateTimeValue = (date) => {
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  };
  const syncPollDeadlineMinimum = () => {
    if (!pollEndsAtField) return;
    const minimum = scheduledAtField?.value || localDateTimeValue(new Date(Date.now() + 60 * 1000));
    pollEndsAtField.min = minimum;
  };
  syncPollDeadlineMinimum();
  scheduledAtField?.addEventListener('change', syncPollDeadlineMinimum);
  const limits = JSON.parse(composer.dataset.wordLimits || '{"post":60,"article":300,"poll":60}');
  const words = () => textarea.value.trim() ? textarea.value.trim().split(/\s+/).length : 0;
  const updateCount = () => {
    const total = words();
    const pollMode = typeField?.dataset.mode === 'poll';
    const detectedType = pollMode ? 'poll' : (total > limits.post ? 'article' : 'post');
    if (typeField) typeField.value = detectedType;
    const limit = detectedType === 'article' ? limits.article : limits.post;
    const label = detectedType === 'article' ? 'Article' : detectedType === 'poll' ? 'Poll' : 'Post';
    count.textContent = total + ' / ' + limit + ' words · ' + label;
    count.classList.toggle('word-limit-warning', total > limit);
    if (progress && progressFill) {
      progress.setAttribute('aria-valuemax', String(limit));
      progress.setAttribute('aria-valuenow', String(total));
      progressFill.style.width = (Math.min(100, (total / limit) * 100)) + '%';
      progress.classList.toggle('is-warning', total >= limit * 0.8 && total <= limit);
      progress.classList.toggle('is-over', total > limit);
    }
    if (pollFields) pollFields.hidden = !pollMode;
    typeButtons.forEach((button) => {
      const active = (button.dataset.composerType === 'poll') === pollMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };
  const updateQuestOptions = (source) => {
    if (!communitySelect || !questSelect) return;
    const selectedQuest = questSelect.selectedOptions[0];
    const questCommunityId = selectedQuest?.dataset.community;
    if (source === 'quest' && questSelect.value && questCommunityId) communitySelect.value = questCommunityId;
    if (source === 'community' && questSelect.value && questCommunityId !== communitySelect.value) questSelect.value = '';
    if (questHint) {
      questHint.textContent = questSelect.value
        ? 'This post will be shared with the selected quest community.'
        : questSelect.options.length > 1
          ? 'Choose one of the active quests you have joined; its community will be selected for you.'
          : 'Join an active community quest to link a post to it.';
    }
  };
  const renderSuggestions = (items) => {
    suggestions.replaceChildren(...items.map(({ tag }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `#${tag}`;
      // Replace the partial "#tag" the person is currently typing (at the
      // caret) instead of appending a new one at the end of the textarea -
      // appending was the bug: picking a suggestion left the half-typed
      // hashtag in place and tacked a second, complete one on afterward.
      button.addEventListener('click', () => {
        const caret = textarea.selectionStart;
        const before = textarea.value.slice(0, caret);
        const match = before.match(/#([a-z0-9_]*)$/i);
        const tokenStart = match ? caret - match[0].length : caret;
        textarea.focus();
        textarea.setSelectionRange(tokenStart, caret);
        textarea.setRangeText(`#${tag} `, tokenStart, caret, 'end');
        suggestions.replaceChildren();
        updateCount();
      });
      return button;
    }));
  };
  let suggestionTimer;
  let suggestionController;
  let suggestionRequest = 0;
  const clearHashtagSuggestions = () => {
    clearTimeout(suggestionTimer);
    suggestionController?.abort();
    suggestionController = null;
    suggestionRequest += 1;
    suggestions.replaceChildren();
  };
  textarea.addEventListener('input', () => {
    updateCount();
    const match = textarea.value.match(/(?:^|\s)#([a-z0-9_]*)$/i);
    if (!match || match[1].length < 2) return clearHashtagSuggestions();
    clearTimeout(suggestionTimer);
    suggestionController?.abort();
    const requestId = ++suggestionRequest;
    const prefix = match[1];
    suggestions.replaceChildren();
    suggestionTimer = setTimeout(async () => {
      const requestController = new AbortController();
      suggestionController = requestController;
      try {
        const response = await fetch(`/hashtags/suggest?q=${encodeURIComponent(prefix)}`, { signal: requestController.signal });
        if (!response.ok) throw new Error('Hashtag suggestions are unavailable.');
        const items = await response.json();
        if (requestId === suggestionRequest) renderSuggestions(items);
      } catch (error) {
        if (error.name !== 'AbortError' && requestId === suggestionRequest) {
          suggestions.textContent = 'Could not load hashtag suggestions.';
        }
      }
    }, 180);
  });
  typeButtons.forEach((button) => button.addEventListener('click', () => {
    if (typeField) typeField.dataset.mode = button.dataset.composerType === 'poll' ? 'poll' : 'auto';
    updateCount();
  }));
  communitySelect?.addEventListener('change', () => updateQuestOptions('community'));
  questSelect?.addEventListener('change', () => updateQuestOptions('quest'));
  composer.addEventListener('submit', (event) => {
    const finalType = typeField?.value || 'post';
    const finalLimit = finalType === 'article' ? limits.article : limits.post;
    if (words() > finalLimit) { event.preventDefault(); updateCount(); return; }
    composer.classList.add('composer-hidden');
  });
  updateCount();
  updateQuestOptions('quest');
}

document.querySelectorAll('[data-chat-search-toggle]').forEach((toggle) => {
  const form = document.getElementById(toggle.getAttribute('aria-controls'));
  const closeButton = form?.querySelector('[data-chat-search-close]');
  if (!form) return;

  const close = (restoreFocus = true) => {
    form.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    form.parentElement.querySelector('[data-message-search-results]')?.setAttribute('hidden', '');
    if (restoreFocus) toggle.focus();
  };
  toggle.addEventListener('click', () => {
    if (!form.hidden) {
      close();
      return;
    }
    form.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    form.querySelector('input[type="search"]')?.focus();
  });
  closeButton?.addEventListener('click', () => close());
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
});

document.querySelectorAll('[data-mention-input]').forEach((input) => {
  // The suggestion list lives in a wrapper around the input and floats over
  // whatever is below it. It is only ever in the page (and visible) while
  // there are real suggestions - no empty box, and it never squeezes the
  // input inside a flex row like the comment form.
  let wrap = input.parentElement?.classList.contains('mention-wrap') ? input.parentElement : null;
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'mention-wrap';
    input.parentNode.insertBefore(wrap, input);
    wrap.append(input);
  }
  const menu = document.createElement('div');
  menu.className = 'mention-suggestions';
  menu.setAttribute('role', 'listbox');
  menu.hidden = true;
  wrap.append(menu);
  let timer;
  let requestId = 0;
  const close = () => { menu.hidden = true; menu.replaceChildren(); };
  input.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !menu.hidden) { event.stopPropagation(); close(); } });
  input.addEventListener('input', () => {
    const before = input.value.slice(0, input.selectionStart);
    const match = before.match(/(?:^|\s)@([a-z0-9._-]*)$/i);
    if (!match || !match[1]) { clearTimeout(timer); requestId += 1; return close(); }
    clearTimeout(timer);
    const thisRequest = ++requestId;
    timer = setTimeout(() => fetch(`/users/suggest?q=${encodeURIComponent(match[1])}`).then((response) => response.json()).then((users) => {
      if (thisRequest !== requestId) return; // a newer keystroke superseded this answer
      if (!Array.isArray(users) || !users.length) return close();
      menu.replaceChildren(...users.map((user) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'option');
        const name = document.createElement('strong');
        name.textContent = user.name;
        const handle = document.createElement('span');
        handle.textContent = ` @${user.handle}`;
        button.append(name, handle);
        button.addEventListener('click', () => {
          const caret = input.selectionStart;
          const current = input.value.slice(0, caret);
          const tokenStart = current.lastIndexOf(`@${match[1]}`);
          input.focus();
          input.setSelectionRange(tokenStart, caret);
          input.setRangeText(`@${user.handle} `, tokenStart, caret, 'end');
          close();
        });
        return button;
      }));
      menu.hidden = false;
    }).catch(close), 120);
  });
  document.addEventListener('click', (event) => { if (event.target !== input && !menu.contains(event.target)) close(); });
});

document.querySelectorAll('.media-picker input[type="file"]').forEach((input) => {
  input.multiple = true;
  const label = input.closest('.media-picker');
  if (!label) return;
  const form = input.closest('form');

  // The button inside "More options" only picks files. What is attached (thumbnails, remove buttons,
  // status) lives in a strip right under the text box when the form has one, so it is visible even while
  // the options panel is closed - that is how a pasted image gets confirmed.
  const host = form?.querySelector('[data-attachments]') || label;
  label.classList.add('upload-dropzone');
  label.innerHTML = '';
  const icon = document.createElement('span');
  icon.className = 'upload-dropzone-icon';
  icon.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
  const copy = document.createElement('span');
  copy.className = 'upload-dropzone-copy';
  copy.innerHTML = '<strong>Add photo, video or audio</strong><small>Click to browse or drop files here</small>';
  const status = document.createElement('span');
  status.className = 'upload-status';
  status.setAttribute('role', 'status');
  const preview = document.createElement('div');
  preview.className = 'upload-preview';
  label.append(icon, copy, input);
  if (host === label) label.append(status, preview);
  else host.append(preview, status);

  const limits = { image: 1.5 * 1024 * 1024, video: 4 * 1024 * 1024, audio: 2 * 1024 * 1024 };
  const maxFiles = 2;
  const getKind = (file) => file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : null;
  const formatSize = (bytes) => bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  const displayName = (file) => /^image\.(png|jpe?g|gif|webp)$/i.test(file.name) ? 'Pasted image' : file.name;
  let current = [];
  let urls = [];
  let statusTimer;
  const setStatus = (message, error = false) => {
    status.textContent = message;
    status.classList.toggle('upload-status-error', error);
    status.hidden = !message;
    clearTimeout(statusTimer);
    if (message && error) statusTimer = setTimeout(() => { status.textContent = ''; status.hidden = true; }, 6000);
  };
  const render = () => {
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls = [];
    const transfer = new DataTransfer();
    current.forEach((file) => transfer.items.add(file));
    input.files = transfer.files;
    preview.replaceChildren();
    current.forEach((file, index) => {
      const kind = getKind(file);
      const item = document.createElement('div');
      item.className = `upload-preview-item upload-kind-${kind}`;
      const frame = document.createElement('div');
      frame.className = 'upload-thumb';
      const url = URL.createObjectURL(file);
      urls.push(url);
      let media;
      if (kind === 'image') { media = document.createElement('img'); media.alt = displayName(file); }
      else if (kind === 'video') { media = document.createElement('video'); media.preload = 'metadata'; media.muted = true; media.playsInline = true; }
      else { media = document.createElement('audio'); media.controls = true; }
      media.src = url;
      media.setAttribute('aria-label', displayName(file));
      frame.append(media);
      const details = document.createElement('span');
      details.className = 'upload-name';
      details.textContent = `${displayName(file)} · ${formatSize(file.size)}`;
      details.title = file.name;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'upload-remove';
      remove.setAttribute('aria-label', `Remove ${displayName(file)}`);
      remove.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      remove.addEventListener('click', (event) => {
        event.preventDefault();
        current = current.filter((_, fileIndex) => fileIndex !== index);
        render();
        setStatus(current.length ? `${current.length} file${current.length === 1 ? '' : 's'} attached.` : '');
      });
      item.append(frame, details, remove);
      preview.append(item);
    });
    host.classList.toggle('has-files', current.length > 0);
    // Alt text / caption fields only make sense once something is attached; the second set only for a second file.
    form?.querySelectorAll('[data-media-details]').forEach((node) => { node.hidden = current.length === 0; });
    const second = form?.querySelector('[data-media-meta="2"]');
    if (second) second.hidden = current.length < 2;
    form?.dispatchEvent(new CustomEvent('composer:attachments', { detail: { count: current.length } }));
  };
  // Adds to what is already attached (a second pasted image does not throw the first away).
  const addFiles = (files) => {
    const incoming = Array.from(files || []);
    if (!incoming.length) return;
    const next = [...current];
    for (const file of incoming) {
      const kind = getKind(file);
      if (!kind) return setStatus(`${file.name} is not a supported image, video, or audio file.`, true);
      if (file.size >= limits[kind]) return setStatus(`${displayName(file)} is too large (${formatSize(file.size)}). The limit for ${kind}s is ${formatSize(limits[kind])}.`, true);
      if (next.some((existing) => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) continue;
      if (next.length >= maxFiles) return setStatus(`You can attach up to ${maxFiles} files. Remove one to add another.`, true);
      next.push(file);
    }
    current = next;
    render();
    setStatus(`${current.length} file${current.length === 1 ? '' : 's'} attached.`);
    host.classList.remove('just-added');
    void host.offsetWidth;
    host.classList.add('just-added');
  };

  render();
  input.addEventListener('change', () => { addFiles(input.files); });
  const dropTarget = form || label;
  ['dragenter', 'dragover'].forEach((eventName) => dropTarget.addEventListener(eventName, (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    dropTarget.classList.add('upload-dropzone-active');
    label.classList.add('upload-dropzone-active');
  }));
  ['dragleave', 'drop'].forEach((eventName) => dropTarget.addEventListener(eventName, (event) => {
    if (eventName === 'dragleave' && dropTarget.contains(event.relatedTarget)) return;
    dropTarget.classList.remove('upload-dropzone-active');
    label.classList.remove('upload-dropzone-active');
  }));
  dropTarget.addEventListener('drop', (event) => {
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  const flashMessage = document.querySelector('.flash-error');
  if (flashMessage) setStatus(flashMessage.textContent.trim(), true);
  // Ctrl+V anywhere in the form (not just the text box) attaches a copied image.
  document.addEventListener('paste', (event) => {
    if (!form || !form.contains(document.activeElement)) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.length) return;
    event.preventDefault();
    addFiles(files);
  });
  // The page resets the form after a successful post: clear what we are showing too.
  form?.addEventListener('reset', () => setTimeout(() => { current = []; render(); setStatus(''); }, 0));
});

document.querySelectorAll('.post-card img').forEach((image) => {
  image.loading = 'lazy';
  image.decoding = 'async';
});

// Post cards: tap anywhere on the card (except its own controls) to open the post.
// Delegated, so cards added later by infinite scroll behave the same way.
const cardInteractiveSelector = 'form,button,a,input,select,textarea,video,audio,summary,details,label,.cw-player,.share-menu,.post-poll';
document.addEventListener('click', (event) => {
  // Only a plain primary click on the card's own surface opens the post. Links,
  // buttons, modified clicks (new tab) and clicks another handler already
  // dealt with must never be turned into a second navigation.
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const card = event.target.closest('.post-card[data-post-url]');
  if (!card || event.target.closest(cardInteractiveSelector)) return;
  if (String(window.getSelection?.() || '').length) return; // don't hijack text selection
  window.location.href = card.dataset.postUrl;
});

// Long bodies are clamped in the feed; offer a "Read more" link only when text is really cut off.
// It runs once at start and again on window load (images and fonts change the
// height), so it must be idempotent: it reuses the link it already added
// instead of adding a second "Read more" every time.
const enhanceCards = (root = document) => {
  root.querySelectorAll('.post-card[data-post-url] .post-body').forEach((body) => {
    const existing = body.nextElementSibling?.classList.contains('post-read-more') ? body.nextElementSibling : null;
    const clipped = body.scrollHeight > body.clientHeight + 2;
    if (!clipped) { existing?.remove(); return; }
    if (existing) return;
    const more = document.createElement('a');
    more.className = 'post-read-more';
    more.href = body.closest('.post-card').dataset.postUrl;
    more.textContent = 'Read more';
    body.after(more);
  });
};
enhanceCards();
window.addEventListener('load', () => enhanceCards());

document.querySelectorAll('.post-card audio').forEach((media) => {
  media.addEventListener('contextmenu', (event) => event.preventDefault());
});

document.querySelectorAll('[data-drawer-open]').forEach((toggle) => {
  const header = toggle.closest('header');
  const drawer = (header?.nextElementSibling?.classList.contains('nav-drawer') ? header.nextElementSibling : null) || document.querySelector('.nav-drawer');
  if (!drawer) return;
  const focusable = () => Array.from(drawer.querySelectorAll('a[href], button:not([disabled]), input:not([disabled])'));
  const previousOverflow = document.body.style.overflow;
  const open = () => {
    if (drawer.classList.contains('is-open')) return;
    drawer.inert = false;
    drawer.setAttribute('aria-hidden', 'false');
    drawer.classList.add('is-open');
    toggle.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => focusable()[0]?.focus());
  };
  const close = (restoreFocus = true) => {
    if (!drawer.classList.contains('is-open')) return;
    drawer.classList.remove('is-open');
    drawer.setAttribute('aria-hidden', 'true');
    drawer.inert = true;
    toggle.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = previousOverflow;
    if (restoreFocus) toggle.focus();
  };
  toggle.addEventListener('click', open);
  drawer.querySelectorAll('[data-drawer-close]').forEach((el) => el.addEventListener('click', close));
  drawer.querySelectorAll('a').forEach((link) => link.addEventListener('click', () => close(false)));
  document.addEventListener('keydown', (event) => {
    if (!drawer.classList.contains('is-open')) return;
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = focusable();
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  });
});

// Sidebar behaviour (home page copy and site-wide rail): both start collapsed and, when opened, float OVER the
// page behind a dimmed backdrop. The page layout never changes, so the feed is never shifted or squeezed.
// Clicking the backdrop or pressing Escape closes it, and it always starts closed on the next page load.
document.querySelectorAll('[data-sidebar-toggle]').forEach((toggle) => {
  const layout = toggle.closest('.app-layout, .settings-layout');
  if (!layout) return;
  const scrim = document.querySelector('[data-sidebar-scrim]');
  const apply = (open) => {
    layout.classList.toggle('sidebar-collapsed', !open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close sidebar' : 'Open sidebar');
    // Only the home sidebar floats over the page (it has a backdrop); settings keeps its in-grid collapse.
    if (scrim) scrim.hidden = !open;
  };
  apply(!layout.classList.contains('sidebar-collapsed'));
  toggle.addEventListener('click', () => apply(layout.classList.contains('sidebar-collapsed')));
  scrim?.addEventListener('click', () => apply(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && scrim && !layout.classList.contains('sidebar-collapsed')) { apply(false); toggle.focus(); }
  });
});

// Site-wide sidebar rail (every signed-in page except the home page, which has its own copy).
document.querySelectorAll('[data-rail-toggle]').forEach((toggle) => {
  const rail = toggle.closest('.app-rail');
  if (!rail) return;
  const scrim = document.querySelector('[data-rail-scrim]');
  const apply = (open) => {
    rail.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close sidebar' : 'Open sidebar');
    // The open rail always floats over the page, so it always gets a backdrop that closes it.
    if (scrim) scrim.hidden = !open;
  };
  apply(false);
  toggle.addEventListener('click', () => apply(!rail.classList.contains('is-open')));
  scrim?.addEventListener('click', () => apply(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && rail.classList.contains('is-open')) { apply(false); toggle.focus(); }
  });

  // Name tooltips while the rail is collapsed (icons alone are hard to tell apart).
  const tip = document.createElement('div');
  tip.className = 'rail-tip';
  tip.setAttribute('role', 'presentation');
  document.body.appendChild(tip);
  const showTip = (target) => {
    if (rail.classList.contains('is-open')) return;
    const rect = target.getBoundingClientRect();
    tip.textContent = target.getAttribute('data-tip') || '';
    tip.style.left = `${rect.right + 12}px`;
    tip.style.top = `${rect.top + rect.height / 2 - 14}px`;
    tip.classList.add('is-on');
  };
  const hideTip = () => tip.classList.remove('is-on');
  rail.addEventListener('mouseover', (event) => { const t = event.target.closest('[data-tip]'); if (t) showTip(t); });
  rail.addEventListener('mouseout', (event) => { if (event.target.closest('[data-tip]')) hideTip(); });
  rail.addEventListener('focusin', (event) => { const t = event.target.closest('[data-tip]'); if (t) showTip(t); });
  rail.addEventListener('focusout', hideTip);
  rail.querySelector('.rail-scroll')?.addEventListener('scroll', hideTip, { passive: true });
  toggle.addEventListener('click', hideTip);
});

document.querySelectorAll('.settings-nav').forEach((sidebar) => {
  const layout = sidebar.closest('.settings-layout');
  if (!layout) return;
  const toggle = document.createElement('button');
  toggle.className = 'sidebar-toggle';
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'true');
  toggle.setAttribute('aria-label', 'Close sidebar');
  toggle.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>';
  sidebar.prepend(toggle);
  toggle.addEventListener('click', () => {
    const collapsed = layout.classList.toggle('sidebar-collapsed');
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? 'Open sidebar' : 'Close sidebar');
  });
});

if (window.axios) {
  // Same-origin on purpose: the configured APP_URL can differ from the address
  // people actually use (www vs bare domain), which turned this into a blocked
  // cross-origin request.
  const heartbeat = () => window.axios.get('/health').catch(() => {});
  heartbeat();
  window.setInterval(heartbeat, 13 * 60 * 1000);
}

const asyncInteractionSelector = '.post-actions form, .post-view-actions form, .follow-form, .block-form, .mute-form, [data-async-interaction], [data-community-follow], form[action$="/like"], form[action$="/follow"]';
// Status line under a control ("Vote recorded.", or why a change was undone). Shared with optimistic.js.
const showInteractionMessage = (form, text, error = false) => {
  if (window.cwOptimistic?.notice) return window.cwOptimistic.notice(form, text, error);
  const message = document.createElement('span');
  message.className = `interaction-message${error ? ' interaction-error' : ''}`;
  message.setAttribute('role', error ? 'alert' : 'status');
  message.textContent = text;
  form.after(message);
  window.setTimeout(() => message.remove(), error ? 5000 : 2200);
};

// Drops a freshly posted comment (server-rendered HTML) into the thread.
const insertComment = (form, data) => {
  if (!data.html) return;
  const thread = document.querySelector('.post-detail-thread');
  const holder = document.createElement('div');
  holder.innerHTML = data.html;
  const comment = holder.firstElementChild;
  if (!comment) return;
  comment.classList.add('thread-comment-new');
  // Notification inbox replies are posted without a full post thread in the DOM.
  // Keep the new reply visible inside the same notification instead of silently discarding its HTML.
  if (!thread) {
    const preview = form.closest('.notification-comment-preview');
    if (!preview) return;
    comment.classList.add('notification-inline-reply-result');
    preview.append(comment);
    return;
  }
  const parent = data.parent ? thread.querySelector(`[data-comment-id="${data.parent}"]`) : null;
  if (parent) {
    parent.append(comment);
    parent.querySelector(':scope > .thread-comment-actions > .thread-reply')?.removeAttribute('open');
  } else {
    thread.append(comment); // top-level comments read oldest-first, so the new one goes last
    comment.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  document.querySelector('[data-no-comments]')?.setAttribute('hidden', '');
  if (data.commentsCount !== undefined) document.querySelectorAll('[data-comment-total]').forEach((el) => { el.textContent = data.commentsCount; });
};

// ---- Optimistic controls ---------------------------------------------------------------------------------------
// Each spec describes one kind of control: how to read its state from the page, what the state becomes after a
// tap, how to paint a state, and how to read the server's reply. cwOptimistic.run (public/js/optimistic.js)
// does the rest: instant update, in-order background requests, reconcile with the server, undo on failure.
const countOf = (el) => { const n = parseInt(String(el?.textContent || '').replace(/[^\d]/g, ''), 10); return Number.isFinite(n) ? n : 0; };
const submitButtonOf = (form) => form.querySelector('button[type="submit"]') || form.querySelector('button');
const pinnedCommentPositions = new WeakMap();
const restoreCommentPosition = (thread, comment) => {
  const parentId = comment.dataset.originalParent;
  const parent = parentId ? thread.querySelector(`[data-comment-id="${parentId}"]`) : thread;
  if (!parent) return thread.append(comment);
  const siblings = Array.from(parent.children).filter((child) => child.matches('.thread-comment'));
  const originalIndex = Number(comment.dataset.originalIndex);
  const before = Number.isInteger(originalIndex) && originalIndex >= 0
    ? siblings[Math.min(originalIndex, siblings.length)]
    : null;
  parent.insertBefore(comment, before || null);
};

const optimisticSpecs = [
  { // like a post or a comment
    match: (form) => Boolean(form.querySelector('.action-like')),
    scope: (form) => form,
    read: (form) => { const button = form.querySelector('.action-like'); return { liked: button.classList.contains('is-liked'), likes: countOf(button.querySelector('.count')) }; },
    next: (state) => ({ liked: !state.liked, likes: Math.max(0, state.likes + (state.liked ? -1 : 1)) }),
    fromServer: (data, state) => (data.liked === undefined ? null : { liked: Boolean(data.liked), likes: Number.isFinite(Number(data.likes)) ? Number(data.likes) : state.likes }),
    write: (form, state, info) => {
      const button = form.querySelector('.action-like');
      // The heart is an SVG that CSS fills when .is-liked is set.
      button.classList.toggle('is-liked', state.liked);
      button.setAttribute('aria-pressed', String(state.liked));
      const likeCount = button.querySelector('.count');
      if (likeCount) likeCount.textContent = state.likes;
      if (info.optimistic && state.liked) { button.classList.remove('just-liked'); void button.offsetWidth; button.classList.add('just-liked'); }
      if (!form.classList.contains('comment-like-form')) document.querySelectorAll('[data-like-total]').forEach((el) => { el.textContent = state.likes; });
    }
  },
  { // save / unsave a post
    match: (form) => Boolean(form.querySelector('.action-save')),
    scope: (form) => form,
    read: (form) => ({ saved: form.querySelector('.action-save').classList.contains('is-saved') }),
    next: (state) => ({ saved: !state.saved }),
    fromServer: (data) => (data.bookmarked === undefined ? null : { saved: Boolean(data.bookmarked) }),
    write: (form, state) => {
      const button = form.querySelector('.action-save');
      button.classList.toggle('is-saved', state.saved);
      button.setAttribute('aria-pressed', String(state.saved));
      const label = button.querySelector('.label');
      if (label) label.textContent = state.saved ? 'Saved' : 'Save';
    }
  },
  { // start or end an AMA without reloading the post
    match: (form) => form.hasAttribute('data-ama-toggle'),
    scope: (form) => form,
    read: (form) => ({ enabled: form.querySelector('input[name="enabled"]')?.value === 'false' }),
    next: (state) => ({ enabled: !state.enabled }),
    fromServer: (data) => (data.amaEnabled === undefined ? null : { enabled: Boolean(data.amaEnabled) }),
    write: (form, state) => {
      form.querySelector('input[name="enabled"]').value = String(!state.enabled);
      const button = submitButtonOf(form);
      const label = button.querySelector('.label');
      if (label) label.textContent = state.enabled ? 'End AMA' : 'Start AMA';
      button.setAttribute('aria-pressed', String(state.enabled));
      button.classList.toggle('is-active', state.enabled);
      const title = form.querySelector('[data-ama-control-title]');
      if (title) title.textContent = state.enabled ? 'Your AMA is live' : 'Host an AMA on this post';
      const hint = form.querySelector('[data-ama-control-hint]');
      if (hint) hint.textContent = state.enabled ? 'People can ask questions in the comments.' : 'Invite the community to ask you anything.';
      const post = document.querySelector(`#post-${CSS.escape(form.action.match(/\/posts\/([^/]+)\/ama/)?.[1] || '')}`);
      post?.querySelectorAll('[data-ama-badge]').forEach((badge) => {
        badge.hidden = !state.enabled;
        if (badge.classList.contains('post-ama-indicator')) badge.closest('.post-actions')?.classList.toggle('has-ama', state.enabled);
      });
      post?.querySelectorAll('[data-ama-answer-form]').forEach((answerForm) => {
        answerForm.hidden = !state.enabled;
        if (!state.enabled) answerForm.open = false;
      });
    }
  },
  { // follow / unfollow / cancel a follow request
    match: (form) => form.classList.contains('follow-form'),
    scope: (form) => form,
    read: (form) => {
      const button = submitButtonOf(form);
      const following = button.classList.contains('is-following');
      const requested = !following && button.textContent.trim() === 'Requested';
      // Remember what the idle label was ("Follow" or "Follow back") so unfollowing restores it exactly.
      if (!following && !requested) button.dataset.idleLabel = button.textContent.trim();
      const counter = document.querySelector(`.follower-count[data-user="${form.dataset.user}"]`);
      return { following, requested, followers: counter ? countOf(counter) : null };
    },
    next: (state, form) => {
      if (state.following || state.requested) return { following: false, requested: false, followers: state.followers === null ? null : Math.max(0, state.followers - (state.following ? 1 : 0)) };
      // A private profile turns a follow into a request; the server reply corrects it if we guessed wrong.
      if (form.dataset.private === 'true') return { following: false, requested: true, followers: state.followers };
      return { following: true, requested: false, followers: state.followers === null ? null : state.followers + 1 };
    },
    fromServer: (data, state) => (data.following === undefined ? null : { following: Boolean(data.following), requested: Boolean(data.requested), followers: data.followersCount ?? state.followers }),
    write: (form, state) => {
      const button = submitButtonOf(form);
      button.classList.toggle('is-following', state.following);
      button.setAttribute('aria-pressed', String(state.following));
      if (button.classList.contains('round-action')) {
        const name = button.dataset.followName || button.getAttribute('aria-label')?.replace(/^Follow\s+/, '') || 'person';
        button.textContent = state.following ? '✓' : '+';
        button.setAttribute('aria-label', state.following ? `Unfollow ${name}` : state.requested ? `Cancel follow request to ${name}` : `Follow ${name}`);
      } else {
        button.textContent = state.following ? 'Following' : state.requested ? 'Requested' : (button.dataset.idleLabel || 'Follow');
      }
      if (state.followers !== null) document.querySelectorAll(`.follower-count[data-user="${form.dataset.user}"]`).forEach((el) => { el.textContent = state.followers; });
    }
  },
  { // follow / unfollow a topic
    match: (form) => form.classList.contains('topic-follow-form'),
    scope: (form) => form,
    read: (form) => ({ following: form.dataset.following === 'true' }),
    next: (state) => ({ following: !state.following }),
    fromServer: (data) => (data.followedTopic === undefined ? null : { following: Boolean(data.followedTopic) }),
    write: (form, state) => {
      const button = submitButtonOf(form);
      form.dataset.following = String(state.following);
      button.textContent = state.following ? 'Following' : 'Follow';
      button.classList.toggle('button-primary', !state.following);
      button.classList.toggle('button-ghost', state.following);
      button.setAttribute('aria-pressed', String(state.following));
      button.setAttribute('aria-label', `${state.following ? 'Unfollow' : 'Follow'} topic #${form.dataset.topic}`);
    }
  },
  { // join / leave a community or manage its private join request
    match: (form) => form.hasAttribute('data-community-follow'),
    scope: (form) => form,
    read: (form) => ({
      state: form.dataset.state || 'open',
      members: countOf(document.querySelector(`[data-community-members="${form.dataset.communityId}"]`))
    }),
    next: (state, form) => ({
      state: state.state === 'joined' || state.state === 'requested'
        ? 'open'
        : form.dataset.private === 'true' ? 'requested' : 'joined',
      members: Math.max(0, state.members + (state.state === 'joined' ? -1 : state.state === 'open' && form.dataset.private !== 'true' ? 1 : 0))
    }),
    fromServer: (data, state) => (data.joined === undefined && data.requested === undefined
      ? null
      : {
          state: data.joined ? 'joined' : data.requested ? 'requested' : 'open',
          members: Number.isFinite(Number(data.membersCount)) ? Number(data.membersCount) : state.members
        }),
    write: (form, state) => {
      const button = submitButtonOf(form);
      const status = form.parentElement.querySelector('[data-community-status]');
      form.dataset.state = state.state;
      form.action = state.state === 'joined'
        ? form.dataset.leaveAction
        : state.state === 'requested' ? form.dataset.cancelAction : form.dataset.joinAction;
      button.textContent = state.state === 'joined'
        ? 'Leave community'
        : state.state === 'requested' ? 'Cancel request' : form.dataset.private === 'true' ? 'Request to join' : 'Join community';
      button.classList.toggle('button-primary', state.state === 'open');
      button.classList.toggle('button-ghost', state.state !== 'open');
      button.setAttribute('aria-label', button.textContent);
      if (status) {
        status.textContent = state.state === 'joined' ? 'Joined' : state.state === 'requested' ? 'Request pending' : '';
        status.hidden = !status.textContent;
      }
      document.querySelectorAll(`[data-community-members="${form.dataset.communityId}"]`).forEach((count) => { count.textContent = state.members; });
    }
  },
  { // block / unblock
    match: (form) => form.classList.contains('block-form'),
    scope: (form) => form,
    read: (form) => ({ blocked: submitButtonOf(form).classList.contains('is-blocked') }),
    next: (state) => ({ blocked: !state.blocked }),
    fromServer: (data) => (data.blocked === undefined ? null : { blocked: Boolean(data.blocked) }),
    write: (form, state) => { const button = submitButtonOf(form); button.classList.toggle('is-blocked', state.blocked); button.textContent = state.blocked ? 'Blocked' : 'Block'; }
  },
  { // mute / unmute
    match: (form) => form.classList.contains('mute-form'),
    scope: (form) => form,
    read: (form) => ({ muted: submitButtonOf(form).classList.contains('is-muted') }),
    next: (state) => ({ muted: !state.muted }),
    fromServer: (data) => (data.muted === undefined ? null : { muted: Boolean(data.muted) }),
    write: (form, state) => { const button = submitButtonOf(form); button.classList.toggle('is-muted', state.muted); button.textContent = state.muted ? 'Unmute' : 'Mute'; }
  },
  { // the post author's "heart" on a comment
    match: (form) => form.classList.contains('comment-author-heart-form'),
    scope: (form) => form,
    read: (form) => ({ hearted: submitButtonOf(form).classList.contains('is-selected') }),
    next: (state) => ({ hearted: !state.hearted }),
    fromServer: (data) => (data.hearted === undefined ? null : { hearted: Boolean(data.hearted) }),
    write: (form, state) => {
      const button = submitButtonOf(form);
      button.classList.toggle('is-selected', state.hearted);
      button.setAttribute('aria-pressed', String(state.hearted));
      button.title = state.hearted ? 'Remove your heart' : 'Heart this comment as the post author';
      form.closest('.thread-comment')?.classList.toggle('is-hearted', state.hearted);
      const head = form.closest('article.thread-comment')?.querySelector(':scope > .thread-comment-head');
      let badge = head?.querySelector('.author-heart-badge');
      if (state.hearted && !badge && head) {
        badge = document.createElement('span');
        badge.className = 'author-heart-badge';
        badge.title = 'Hearted by the post author';
        badge.innerHTML = button.querySelector('svg')?.outerHTML || '';
        head.append(badge);
      } else if (!state.hearted && badge) badge.remove();
    }
  },
  { // Pin a comment to the top of a post's thread.
    match: (form) => form.classList.contains('comment-pin-form'),
    scope: (form) => form.closest('.post-detail-thread'),
    read: (thread) => ({ pinnedComment: thread.querySelector('.thread-comment.is-pinned')?.dataset.commentId || null }),
    next: (state, form) => {
      const commentId = form.closest('.thread-comment')?.dataset.commentId;
      if (!commentId) return null;
      return { pinnedComment: state.pinnedComment === commentId ? null : commentId };
    },
    fromServer: (data) => (data.pinned === undefined ? null : { pinnedComment: data.pinnedComment || null }),
    write: (thread, state) => {
      const currentPin = thread.querySelector('.thread-comment.is-pinned');
      if (currentPin && currentPin.dataset.commentId !== state.pinnedComment) {
        const savedPosition = pinnedCommentPositions.get(currentPin);
        if (savedPosition?.parent?.isConnected) {
          savedPosition.parent.insertBefore(currentPin, savedPosition.nextSibling?.parentNode === savedPosition.parent ? savedPosition.nextSibling : null);
          pinnedCommentPositions.delete(currentPin);
        } else {
          restoreCommentPosition(thread, currentPin);
        }
      }

      thread.querySelectorAll('.thread-comment').forEach((comment) => {
        const pinned = comment.dataset.commentId === state.pinnedComment;
        comment.classList.toggle('is-pinned', pinned);
        const button = comment.querySelector(':scope > .thread-comment-actions .comment-pin-form > .action-pin-comment');
        if (button) {
          button.classList.toggle('is-selected', pinned);
          button.setAttribute('aria-pressed', String(pinned));
          button.querySelector('.action-pin-label').textContent = pinned ? 'Unpin' : 'Pin';
        }
        const head = comment.querySelector(':scope > .thread-comment-head');
        let badge = head?.querySelector('.pinned-comment-badge');
        if (pinned && !badge && head) {
          badge = document.createElement('span');
          badge.className = 'pinned-comment-badge';
          const icon = button?.querySelector('svg')?.cloneNode(true);
          if (icon) badge.append(icon);
          badge.append(document.createTextNode(' Pinned by publisher'));
          head.append(badge);
        } else if (!pinned && badge) badge.remove();
      });

      if (state.pinnedComment) {
        const pinned = thread.querySelector(`[data-comment-id="${state.pinnedComment}"]`);
        if (pinned && pinned.parentElement !== thread) {
          if (!pinnedCommentPositions.has(pinned)) {
            pinnedCommentPositions.set(pinned, { parent: pinned.parentElement, nextSibling: pinned.nextSibling });
          }
          thread.prepend(pinned);
        } else if (pinned && thread.firstElementChild !== pinned) {
          thread.insertBefore(pinned, thread.firstElementChild);
        }
      }
    }
  },
  { // Celebrate / Insightful / Support / Funny on a post: one choice at a time, tap again to remove
    match: (form) => Boolean(form.querySelector('[data-reaction]')) && Boolean(form.closest('.reaction-strip, .reaction-bar')),
    scope: (form) => form.closest('.reaction-strip, .reaction-bar'),
    read: (strip) => {
      const counts = {};
      let selected = null;
      strip.querySelectorAll('[data-reaction]').forEach((button) => {
        counts[button.dataset.reaction] = countOf(button.querySelector('.count'));
        if (button.classList.contains('is-selected')) selected = button.dataset.reaction;
      });
      return { selected, counts };
    },
    next: (state, form) => {
      const type = form.querySelector('[data-reaction]').dataset.reaction;
      const counts = { ...state.counts };
      if (state.selected === type) { counts[type] = Math.max(0, (counts[type] || 0) - 1); return { selected: null, counts }; }
      if (state.selected) counts[state.selected] = Math.max(0, (counts[state.selected] || 0) - 1);
      counts[type] = (counts[type] || 0) + 1;
      return { selected: type, counts };
    },
    fromServer: (data, state) => (data.reaction === undefined ? null : { selected: data.reaction || null, counts: data.counts || state.counts }),
    write: (strip, state) => {
      strip.querySelectorAll('[data-reaction]').forEach((button) => {
        const on = button.dataset.reaction === state.selected;
        button.classList.toggle('is-selected', on);
        button.setAttribute('aria-pressed', String(on));
        const count = button.querySelector('.count');
        if (count && state.counts[button.dataset.reaction] !== undefined) count.textContent = state.counts[button.dataset.reaction];
      });
    }
  },
  { // vote in a poll: one vote, no changing it afterwards
    match: (form) => Boolean(form.closest('.post-poll')) && form.querySelector('input[name="optionIndex"]'),
    scope: (form) => form.closest('.post-poll'),
    read: (poll) => {
      const buttons = [...poll.querySelectorAll('form button')];
      return { voted: buttons.some((button) => button.disabled || button.classList.contains('is-selected')), choice: buttons.findIndex((button) => button.classList.contains('is-selected')), counts: buttons.map((button) => countOf(button.querySelector('span'))) };
    },
    next: (state, form) => {
      if (state.voted) return null; // already voted: nothing to change, nothing to send
      const choice = Number(form.querySelector('input[name="optionIndex"]').value);
      const counts = state.counts.slice();
      counts[choice] = (counts[choice] || 0) + 1;
      return { voted: true, choice, counts };
    },
    fromServer: (data, state) => (data.voted === undefined ? null : (data.voted ? state : { voted: true, choice: -1, counts: state.counts.map((n, i) => (i === state.choice ? Math.max(0, n - 1) : n)) })),
    write: (poll, state) => {
      [...poll.querySelectorAll('form button')].forEach((button, index) => {
        button.disabled = state.voted;
        button.classList.toggle('is-selected', state.voted && index === state.choice);
        const span = button.querySelector('span');
        if (span && state.counts[index] !== undefined) span.textContent = state.counts[index];
      });
      // Result bars, percentages and the total follow the counts.
      const total = state.counts.reduce((sum, count) => sum + count, 0);
      poll.classList.toggle('is-voted', state.voted);
      poll.querySelectorAll('form button').forEach((button, index) => {
        const share = total ? Math.round(((state.counts[index] || 0) / total) * 100) : 0;
        button.style.setProperty('--share', `${share}%`);
        const label = button.querySelector('.poll-share');
        if (label) label.textContent = `${share}%`;
      });
      const summary = poll.querySelector('[data-poll-total]');
      if (summary) summary.textContent = `${total} ${total === 1 ? 'vote' : 'votes'}${state.voted ? '' : ' · tap a choice to see the results'}`;
    }
  }
];

const csrfHeaders = () => ({ 'X-CSRF-Token': document.querySelector('meta[name="csrf-token"]')?.content, 'X-Requested-With': 'XMLHttpRequest' });

document.addEventListener('submit', async (event) => {
  const form = event.target.closest('form');
  if (!form || !form.matches(asyncInteractionSelector) || form.matches('[data-soft]')) return;
  event.preventDefault();
  if (!window.axios || !window.cwOptimistic) {
    showInteractionMessage(form, "Couldn't save that right now. Please try again.", true);
    return;
  }

  const spec = optimisticSpecs.find((candidate) => candidate.match(form));
  if (spec) {
    // Build the request body now: it must describe THIS tap even if the form changes before it is sent.
    const body = new URLSearchParams(new FormData(form));
    const action = form.action;
    window.cwOptimistic.run(spec.scope(form), {
      read: spec.read,
      next: (state) => spec.next(state, form),
      write: spec.write,
      fromServer: spec.fromServer,
      anchor: form,
      request: async () => (await window.axios.post(action, body, { headers: csrfHeaders() })).data
    });
    return;
  }

  // Everything else (posting a comment, a reply post) creates something new, so it waits for the server's
  // copy of it and shows a disabled button meanwhile.
  if (form.dataset.pending === 'true') return;
  form.dataset.pending = 'true';
  const button = submitButtonOf(form);
  if (button) button.disabled = true;
  try {
    const response = await window.axios.post(form.action, new URLSearchParams(new FormData(form)), { headers: csrfHeaders() });
    const data = response.data;
    if (data.ok === false) return showInteractionMessage(form, data.error || 'Could not update right now.', true);
    if (data.html) {
      insertComment(form, data);
      form.reset();
      form.dispatchEvent(new CustomEvent('gif:clear', { bubbles: true }));
    }
    if (data.reply) {
      form.reset();
      showInteractionMessage(form, 'Reply published.');
    }
  } catch (error) {
    showInteractionMessage(form, window.cwOptimistic.describeError(error, 'Could not send that right now. Please try again.'), true);
  } finally {
    form.dataset.pending = 'false';
    if (button) button.disabled = false;
  }
});

const savePicker = document.querySelector('[data-save-picker-dialog]');
const savePickerQueues = new WeakMap();
const saveStatus = (text, error = false) => {
  const status = savePicker?.querySelector('[data-save-picker-status]');
  if (!status) return;
  status.textContent = text;
  status.classList.toggle('is-error', error);
};
const postSaveUpdate = (data) => {
  document.querySelectorAll(`#post-${CSS.escape(savePicker?.dataset.postId || '')} .action-save`).forEach((button) => {
    button.classList.toggle('is-saved', Boolean(data.bookmarked));
    button.setAttribute('aria-pressed', String(Boolean(data.bookmarked)));
    const label = button.querySelector('.label');
    if (label) label.textContent = data.bookmarked ? 'Saved' : 'Save';
  });
};
const queueSaveRequest = (task) => {
  const previous = savePickerQueues.get(savePicker) || Promise.resolve();
  const next = previous.then(task, task);
  savePickerQueues.set(savePicker, next);
  return next;
};

document.addEventListener('click', (event) => {
  const openButton = event.target.closest('[data-save-picker-open]');
  if (openButton && savePicker) {
    event.preventDefault();
    savePicker.showModal();
  }
  if (event.target.closest('[data-save-picker-close]')) savePicker?.close();
  if (event.target === savePicker) savePicker.close();
});

savePicker?.addEventListener('change', (event) => {
  const checkbox = event.target.closest('[data-save-base], [data-save-collection]');
  if (!checkbox || !window.axios) return;
  const isBase = checkbox.hasAttribute('data-save-base');
  const countLabel = isBase ? null : checkbox.closest('.save-picker-option')?.querySelector('small');
  const countBefore = countLabel ? Number.parseInt(countLabel.textContent, 10) || 0 : 0;
  if (isBase && !checkbox.checked) {
    savePicker.querySelectorAll('[data-save-collection]').forEach((input) => {
      if (input.checked) {
        const label = input.closest('.save-picker-option')?.querySelector('small');
        if (label) label.textContent = `${Math.max(0, (Number.parseInt(label.textContent, 10) || 0) - 1)} saved`;
      }
      input.checked = false;
    });
  } else if (!isBase && checkbox.checked) {
    savePicker.querySelector('[data-save-base]').checked = true;
  }
  const desired = checkbox.checked;
  if (!isBase && countLabel) countLabel.textContent = `${Math.max(0, countBefore + (desired ? 1 : -1))} saved`;
  postSaveUpdate({ bookmarked: isBase ? desired : (desired || savePicker.querySelector('[data-save-base]').checked) });
  saveStatus('Saving…');
  queueSaveRequest(async () => {
    try {
      const body = new URLSearchParams();
      if (isBase) body.set('saved', String(desired));
      else {
        body.set('collectionId', checkbox.dataset.saveCollection);
        body.set('add', String(desired));
      }
      const { data } = await window.axios.post(`/posts/${savePicker.dataset.postId}/bookmark`, body, { headers: csrfHeaders() });
      if (data.ok === false) throw new Error(data.error || 'Could not save this post.');
      const base = savePicker.querySelector('[data-save-base]');
      base.checked = Boolean(data.bookmarked);
      base.dataset.confirmed = String(Boolean(data.bookmarked));
      const collectionIds = data.collectionIds || [];
      const collections = data.collections || [];
      savePicker.querySelectorAll('[data-save-collection]').forEach((input) => {
        input.checked = collectionIds.includes(input.dataset.saveCollection);
        input.dataset.confirmed = String(input.checked);
        const collection = collections.find((entry) => entry.id === input.dataset.saveCollection);
        const label = input.closest('.save-picker-option')?.querySelector('small');
        if (label && collection) {
          label.textContent = `${collection.count} saved`;
          input.dataset.confirmedCount = String(collection.count);
        }
      });
      postSaveUpdate(data);
      saveStatus(data.bookmarked ? 'Saved to your library.' : 'Removed from your saved library.');
    } catch (error) {
      const base = savePicker.querySelector('[data-save-base]');
      base.checked = base.dataset.confirmed === 'true';
      savePicker.querySelectorAll('[data-save-collection]').forEach((input) => {
        input.checked = input.dataset.confirmed === 'true';
        const label = input.closest('.save-picker-option')?.querySelector('small');
        if (label && input.dataset.confirmedCount !== undefined) label.textContent = `${input.dataset.confirmedCount} saved`;
      });
      postSaveUpdate({ bookmarked: base.checked });
      saveStatus(error.message || 'Could not save this post. Try again.', true);
    }
  });
});

savePicker?.querySelector('[data-save-create]')?.addEventListener('submit', (event) => {
  const form = event.target;
  if (!window.axios) return;
  event.preventDefault();
  const input = form.elements.name;
  const name = input.value.trim();
  if (!name) return input.focus();
  const submitButton = submitButtonOf(form);
  if (submitButton?.disabled) return;
  if (submitButton) submitButton.disabled = true;
  const tempId = `pending-${Date.now()}`;
  const row = document.createElement('label');
  row.className = 'save-picker-option';
  row.dataset.pendingCollection = tempId;
  row.innerHTML = '<input type="checkbox" checked disabled><span><strong></strong><small>Creating…</small></span>';
  row.querySelector('strong').textContent = name;
  savePicker.querySelector('[data-save-picker-collections]').append(row);
  const checkbox = row.querySelector('input');
  savePicker.querySelector('[data-save-base]').checked = true;
  postSaveUpdate({ bookmarked: true });
  const body = new URLSearchParams(new FormData(form));
  input.value = '';
  saveStatus('Creating collection…');
  queueSaveRequest(async () => {
    try {
      const { data } = await window.axios.post(form.action, body, { headers: csrfHeaders() });
      if (!data.collection?.id) throw new Error(data.error || 'The collection was not created.');
      row.dataset.pendingCollection = '';
      checkbox.dataset.saveCollection = data.collection.id;
      checkbox.dataset.confirmed = 'true';
      checkbox.dataset.confirmedCount = String(data.collection.count);
      checkbox.disabled = false;
      row.querySelector('small').textContent = `${data.collection.count} saved`;
      savePicker.querySelector('[data-save-base]').dataset.confirmed = 'true';
      postSaveUpdate({ bookmarked: data.bookmarked });
      saveStatus(`Saved to ${data.collection.name}.`);
      if (submitButton) submitButton.disabled = false;
    } catch (error) {
      row.remove();
      savePicker.querySelector('[data-save-base]').checked = savePicker.querySelector('[data-save-base]').dataset.confirmed === 'true';
      postSaveUpdate({ bookmarked: savePicker.querySelector('[data-save-base]').checked });
      saveStatus(error.response?.data?.error || error.message || 'Could not create that collection.', true);
      if (submitButton) submitButton.disabled = false;
    }
  });
});

const collectionFilters = document.querySelector('[data-collection-filters]');
if (collectionFilters) {
  collectionFilters.addEventListener('click', (event) => {
    const button = event.target.closest('[data-collection-filter]');
    if (!button) return;
    collectionFilters.querySelectorAll('[data-collection-filter]').forEach((item) => {
      const active = item === button;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    const collectionId = button.dataset.collectionFilter;
    let visible = 0;
    document.querySelectorAll('[data-saved-item]').forEach((item) => {
      const ids = JSON.parse(item.dataset.collectionIds || '[]');
      const show = collectionId === 'all' || (collectionId === 'uncategorized' ? ids.length === 0 : ids.includes(collectionId));
      item.hidden = !show;
      if (show) visible += 1;
    });
    const emptyState = document.querySelector('[data-filter-empty]');
    if (emptyState) emptyState.hidden = visible > 0;
    const heading = document.querySelector('[data-saved-heading]');
    if (heading) heading.textContent = button.querySelector('strong')?.textContent || 'Saved posts';
    const count = document.querySelector('.profile-posts > .panel-heading > span');
    if (count) count.textContent = visible.toLocaleString();
  });
}

const collectionPanel = document.querySelector('.post-collections-panel');
collectionPanel?.addEventListener('submit', async (event) => {
  const form = event.target.closest('form[data-collection-action]');
  if (!form || !window.axios) return;
  event.preventDefault();
  const actionType = form.dataset.collectionAction;
  const status = collectionPanel.querySelector('[data-collection-status]');
  const statusMessage = (text, error = false) => {
    status.textContent = text;
    status.classList.toggle('is-error', error);
  };
  const row = form.closest('[data-collection-row]');
  const folderId = row?.dataset.collectionRow;
  const folder = collectionPanel.querySelector(`[data-collection-filter="${CSS.escape(folderId || '')}"]`);
  const request = () => window.axios.post(form.action, new URLSearchParams(new FormData(form)), { headers: csrfHeaders() });

  if (actionType === 'create') {
    const input = form.elements.name;
    const name = input.value.trim();
    if (!name) return input.focus();
    const submitButton = submitButtonOf(form);
    if (submitButton?.disabled) return;
    if (submitButton) submitButton.disabled = true;
    const pendingId = `pending-${Date.now()}`;
    const folderButton = document.createElement('button');
    folderButton.type = 'button';
    folderButton.className = 'post-collection-folder';
    folderButton.dataset.collectionFilter = pendingId;
    folderButton.innerHTML = '<span class="folder-glyph">Folder</span><span><strong></strong><small>0 posts</small></span>';
    folderButton.querySelector('strong').textContent = name;
    const rowNode = document.createElement('div');
    rowNode.className = 'post-collection-row';
    rowNode.dataset.collectionRow = pendingId;
    rowNode.innerHTML = '<form data-collection-action="rename" method="post"><input type="text" name="name" maxlength="40" aria-label="Collection name"><button type="submit" class="button button-ghost button-small">Rename</button></form><form data-collection-action="delete" method="post"><button type="submit" class="button button-ghost button-small">Delete</button></form><span>0 saved</span>';
    rowNode.querySelector('input[name="name"]').value = name;
    const body = new URLSearchParams(new FormData(form));
    collectionFilters.append(folderButton);
    form.before(rowNode);
    const total = collectionPanel.querySelector('[data-collection-total]');
    if (total) total.textContent = String(Number(total.textContent) + 1);
    input.value = '';
    statusMessage('Creating collection…');
    try {
      const { data } = await window.axios.post(form.action, body, { headers: csrfHeaders() });
      if (!data.collection?.id) throw new Error(data.error || 'The collection was not created.');
      folderButton.dataset.collectionFilter = data.collection.id;
      rowNode.dataset.collectionRow = data.collection.id;
      rowNode.querySelectorAll('form').forEach((item, index) => {
        item.action = `/saved/collections/${data.collection.id}/${index === 0 ? 'rename' : 'delete'}`;
      });
      folderButton.querySelector('small').textContent = '0 posts';
      statusMessage(`${data.collection.name} created.`);
      if (submitButton) submitButton.disabled = false;
    } catch (error) {
      folderButton.remove();
      rowNode.remove();
      if (total) total.textContent = String(Math.max(0, Number(total.textContent) - 1));
      input.value = name;
      statusMessage(error.response?.data?.error || 'Could not create that collection.', true);
      if (submitButton) submitButton.disabled = false;
    }
    return;
  }

  if (!row || !folder) return;
  if (actionType === 'rename') {
    const input = form.elements.name;
    const previous = folder.querySelector('strong').textContent;
    const name = input.value.trim();
    if (!name) return input.focus();
    folder.querySelector('strong').textContent = name;
    statusMessage('Renaming…');
    try {
      const { data } = await request();
      if (data.ok === false) throw new Error(data.error || 'Could not rename that collection.');
      document.querySelectorAll(`[data-folder-name="${CSS.escape(folderId)}"]`).forEach((label) => { label.textContent = name; });
      statusMessage(`${name} renamed.`);
    } catch (error) {
      folder.querySelector('strong').textContent = previous;
      input.value = previous;
      statusMessage(error.response?.data?.error || 'Could not rename that collection.', true);
    }
    return;
  }

  if (actionType === 'delete') {
    if (!window.confirm('Delete this collection? Saved posts will stay in your library.')) return;
    collectionFilters.querySelector('[data-collection-filter="all"]')?.click();
    const folderNext = folder.nextSibling;
    const rowNext = row.nextSibling;
    const total = collectionPanel.querySelector('[data-collection-total]');
    const memberships = [];
    document.querySelectorAll('[data-saved-item]').forEach((item) => {
      const ids = JSON.parse(item.dataset.collectionIds || '[]');
      if (ids.includes(folderId)) {
        const label = item.querySelector('.saved-post-folders');
        memberships.push([item, ids, label?.innerHTML]);
        const nextIds = ids.filter((id) => id !== folderId);
        item.dataset.collectionIds = JSON.stringify(nextIds);
        if (label) {
          label.replaceChildren();
          const glyph = document.createElement('span');
          glyph.className = 'folder-glyph';
          glyph.textContent = nextIds.length ? 'Folder' : 'Saved';
          label.append(glyph);
          nextIds.forEach((id) => {
            const name = collectionFilters.querySelector(`[data-collection-filter="${CSS.escape(id)}"] strong`)?.textContent;
            if (name) {
              const tag = document.createElement('span');
              tag.dataset.folderName = id;
              tag.textContent = name;
              label.append(tag);
            }
          });
          if (!nextIds.length) { const tag = document.createElement('span'); tag.textContent = 'Saved posts'; label.append(tag); }
        }
      }
    });
    folder.remove();
    row.remove();
    if (total) total.textContent = String(Math.max(0, Number(total.textContent) - 1));
    statusMessage('Deleting collection…');
    try {
      const { data } = await request();
      if (data.ok === false) throw new Error(data.error || 'Could not delete that collection.');
      statusMessage('Collection deleted. Posts remain saved.');
    } catch (error) {
      collectionFilters.insertBefore(folder, folderNext);
      collectionPanel.insertBefore(row, rowNext);
      if (total) total.textContent = String(Number(total.textContent) + 1);
      memberships.forEach(([item, ids, html]) => {
        item.dataset.collectionIds = JSON.stringify(ids);
        const label = item.querySelector('.saved-post-folders');
        if (label && html !== undefined) label.innerHTML = html;
      });
      statusMessage(error.response?.data?.error || 'Could not delete that collection.', true);
    }
  }
});

document.querySelectorAll('[data-quote-comment]').forEach((button) => {
  button.addEventListener('click', () => {
    const commentForm = document.querySelector('#comment-body')?.closest('form') || document.querySelector('.comment-form:not(.is-compact)');
    if (!commentForm) return;
    const quoteInput = commentForm.querySelector('[data-quoted-comment-input]');
    if (quoteInput) quoteInput.value = button.dataset.quoteComment;
    const textarea = commentForm.querySelector('[data-comment-input]');
    if (textarea) {
      textarea.placeholder = `Replying to ${button.dataset.quoteAuthor || 'this comment'}...`;
      textarea.focus();
      textarea.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });
});

document.querySelectorAll('[data-copy-comment-link]').forEach((link) => {
  link.addEventListener('click', async (event) => {
    event.preventDefault();
    const url = new URL(link.dataset.copyCommentLink, window.location.origin).href;
    try { await navigator.clipboard.writeText(url); } catch (error) { window.location.href = url; }
  });
});

const notificationBadge = document.querySelector('.notification-badge');
if (window.axios && notificationBadge) {
  const refreshNotifications = async () => {
    try {
      const { data } = await window.axios.get('/notifications/unread');
      notificationBadge.textContent = '';
      notificationBadge.classList.toggle('notification-dot-visible', Boolean(data.unread));
      notificationBadge.hidden = !data.unread;
      // The dot is only visual, so say it in words on the link itself (only the label changes: no announcement on every poll).
      notificationBadge.closest('a')?.setAttribute('aria-label', data.unread ? 'Notifications, you have new activity' : 'Notifications');
    } catch (error) {
      notificationBadge.hidden = true;
    }
  };
  refreshNotifications();
  window.setInterval(refreshNotifications, 60 * 1000);
}

document.querySelectorAll('form').forEach((form) => {
  if (form.method.toLowerCase() === 'post' && !form.querySelector('input[name="_csrf"]')) {
    const token = document.querySelector('meta[name="csrf-token"]')?.content;
    if (token) {
      const csrfInput = document.createElement('input');
      csrfInput.type = 'hidden';
      csrfInput.name = '_csrf';
      csrfInput.value = token;
      form.appendChild(csrfInput);
    }
  }
  form.addEventListener('submit', (event) => {
    // Wait a tick before disabling: a submit button that is disabled inside
    // its own submit event can lose its name/value (breaking "Save draft"),
    // and a submit that another handler cancelled (word limit, async
    // interaction) must not leave the button disabled.
    window.setTimeout(() => {
      if (event.defaultPrevented) return;
      const submit = event.submitter || form.querySelector('button[type="submit"]');
      if (submit) {
        submit.disabled = true;
        submit.style.opacity = '0.7';
      }
    }, 0);
  });
});

// Confirmation prompts (delete post/comment/user...). These used to be inline
// onsubmit="" attributes, which the site's Content-Security-Policy blocks, so
// the confirmation silently never appeared.
document.addEventListener('submit', (event) => {
  const message = event.target.closest?.('form[data-confirm]')?.dataset.confirm;
  if (message && !window.confirm(message)) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}, true);

// Lazy-load / infinite scroll for the home feed. Pages come from the same
// ranked list as the first page (page number, not a date cursor), so a page
// never repeats or skips posts whichever tab is open.
const feedSentinel = document.getElementById('feed-sentinel');
const feedList = document.getElementById('feed-posts');
const adAfter = Number(feedList?.dataset.adAfter);
let feedAdInserted = false;
const insertFeedAd = () => {
  if (adsAreDisabled() || feedAdInserted || !Number.isInteger(adAfter) || adAfter < 18 || !feedList) return;
  const cards = feedList.querySelectorAll(':scope > .post-card');
  if (cards.length < adAfter) return;
  const slot = document.createElement('div');
  slot.setAttribute('ta-ad-container', '');
  cards[adAfter - 1].after(slot);
  feedAdInserted = true;
  loadApiTinyAds();
};
insertFeedAd();
if (feedList && 'MutationObserver' in window) {
  new MutationObserver(insertFeedAd).observe(feedList, { childList: true });
}
if (feedSentinel && window.axios && 'IntersectionObserver' in window) {
  const endNote = document.getElementById('feed-end-note');
  let loading = false;
  let done = false;
  const finish = () => {
    done = true;
    observer.disconnect();
    if (endNote) endNote.style.display = 'block';
  };
  const observer = new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting || loading || done) return;
    loading = true;
    const nextPage = (Number(feedSentinel.dataset.page) || 1) + 1;
    const view = feedSentinel.dataset.feedView || 'for-you';
    window.axios.get(`/dashboard/feed/more?page=${nextPage}&view=${encodeURIComponent(view)}`)
      .then(({ data }) => {
        if (data.html) {
          const wrapper = document.createElement('div');
          wrapper.innerHTML = data.html;
          const existing = new Set(Array.from(feedList.querySelectorAll('.post-card')).map((card) => card.id));
          feedList.append(...Array.from(wrapper.children).filter((card) => !existing.has(card.id)));
          insertFeedAd();
          Array.from(wrapper.querySelectorAll('.post-card img')).forEach((img) => { img.loading = 'lazy'; img.decoding = 'async'; });
          initAvatars(feedList);
          enhanceCards(feedList);
        }
        feedSentinel.dataset.page = String(data.page || nextPage);
        if (data.done || !data.html) finish();
      })
      .catch(() => { done = true; observer.disconnect(); })
      .finally(() => { loading = false; });
  }, { rootMargin: '400px' });
  observer.observe(feedSentinel);
}


// Profile "Show more posts": the first 20 are rendered with the page; the rest load in pages of 20
// (also automatically as the button scrolls into view).
document.querySelectorAll('[data-profile-more]').forEach((box) => {
  const button = box.querySelector('[data-profile-more-button]');
  const note = box.querySelector('.profile-more-note');
  const list = box.closest('.profile-posts');
  if (!button || !list || !window.axios) return;
  let loading = false;
  let done = false;
  const load = () => {
    if (loading || done) return;
    loading = true;
    button.disabled = true;
    button.textContent = 'Loading…';
    const nextPage = (Number(box.dataset.page) || 1) + 1;
    window.axios.get(`${box.dataset.url}?tab=${encodeURIComponent(box.dataset.tab)}&page=${nextPage}`)
      .then(({ data }) => {
        if (data.html) {
          const wrapper = document.createElement('div');
          wrapper.innerHTML = data.html;
          const existing = new Set(Array.from(list.querySelectorAll('.post-card')).map((card) => card.id));
          const cards = Array.from(wrapper.children).filter((card) => !existing.has(card.id));
          cards.forEach((card) => box.before(card));
          initAvatars(list);
          enhanceCards(list);
        }
        box.dataset.page = String(data.page || nextPage);
        if (data.done || !data.html) {
          done = true;
          box.querySelector('[data-profile-more-button]')?.remove();
          if (note) { note.hidden = false; note.textContent = 'That is every post.'; }
          if (observer) observer.disconnect();
        }
      })
      .catch(() => { if (note) { note.hidden = false; note.textContent = 'Could not load more posts. Try again.'; } })
      .finally(() => { loading = false; button.disabled = false; button.textContent = 'Show more posts'; });
  };
  button.addEventListener('click', load);
  const observer = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => { if (entries[0].isIntersecting) load(); }, { rootMargin: '300px' }) : null;
  if (observer) observer.observe(button);
});


// "Copy" buttons next to a read-only field, e.g. the group invite link.
document.addEventListener('click', async (event) => {
  const shareButton = event.target.closest('[data-share-invite]');
  if (shareButton) {
    const status = shareButton.closest('.invite-share')?.querySelector('.invite-share-status');
    const url = shareButton.dataset.url;
    const title = shareButton.dataset.title || 'Join me on Crowdwide';
    if (!url) return;
    try {
      if (navigator.share) await navigator.share({ title, text: title, url });
      else {
        await navigator.clipboard.writeText(url);
        if (status) status.textContent = 'Invite link copied. Paste it into any app to share.';
      }
    } catch (error) {
      if (error.name !== 'AbortError' && status) status.textContent = 'Sharing was unavailable. Copy the invite link instead.';
    }
    return;
  }
  const button = event.target.closest('[data-copy-target]');
  if (!button) return;
  const field = document.querySelector(button.dataset.copyTarget);
  if (!field) return;
  const label = button.querySelector('span');
  try {
    await navigator.clipboard.writeText(field.value);
    if (label) { label.textContent = 'Copied'; window.setTimeout(() => { label.textContent = 'Copy'; }, 1600); }
  } catch (error) {
    field.select();
    if (label) label.textContent = 'Press Ctrl+C';
  }
});

// The "Comment" action on a post jumps to the comment box and focuses it.
document.addEventListener('click', (event) => {
  const link = event.target.closest('[data-focus-comment]');
  if (!link) return;
  event.preventDefault();
  const field = document.getElementById('comment-body');
  if (!field) return;
  field.scrollIntoView({ behavior: 'smooth', block: 'center' });
  field.focus({ preventScroll: true });
});

// Textareas grow with their content (up to a comfortable cap) instead of scrolling inside a tiny box.
(() => {
  const MAX_HEIGHT = Math.round(window.innerHeight * 0.7);
  const fit = (textarea) => {
    if (!textarea.isConnected || textarea.offsetParent === null) return;
    textarea.style.height = 'auto';
    const next = Math.min(textarea.scrollHeight + (textarea.offsetHeight - textarea.clientHeight), MAX_HEIGHT);
    textarea.style.height = `${next}px`;
    textarea.style.overflowY = textarea.scrollHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  };
  const setup = (textarea) => {
    if (textarea.dataset.autosize === 'on' || textarea.hasAttribute('data-no-autosize')) return;
    textarea.dataset.autosize = 'on';
    textarea.style.resize = 'none';
    textarea.addEventListener('input', () => fit(textarea));
    textarea.addEventListener('focus', () => fit(textarea));
    textarea.form?.addEventListener('reset', () => window.setTimeout(() => fit(textarea), 0));
    fit(textarea);
  };
  const scan = (root = document) => root.querySelectorAll?.('textarea').forEach(setup);
  scan();
  window.addEventListener('resize', () => document.querySelectorAll('textarea[data-autosize="on"]').forEach(fit));
  window.addEventListener('load', () => document.querySelectorAll('textarea[data-autosize="on"]').forEach(fit));
  // Re-fit hidden textareas when their container is revealed (composer, reply boxes, <details>).
  new MutationObserver((records) => {
    records.forEach((record) => {
      if (record.type === 'childList') record.addedNodes.forEach((node) => { if (node.nodeType === 1) { if (node.matches('textarea')) setup(node); scan(node); } });
      else if (record.target.querySelectorAll) record.target.querySelectorAll('textarea[data-autosize="on"]').forEach(fit);
    });
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
  document.addEventListener('toggle', (event) => event.target.querySelectorAll?.('textarea[data-autosize="on"]').forEach(fit), true);
  window.autosizeTextareas = () => document.querySelectorAll('textarea[data-autosize="on"]').forEach(fit);
})();

// Mobile bottom menu: "Post" opens the composer on the feed, or jumps to it from anywhere else.
(() => {
  const compose = document.querySelector('[data-bottom-compose]');
  const openFeedComposer = () => document.querySelector('[data-composer-open]');
  compose?.addEventListener('click', (event) => {
    const opener = openFeedComposer();
    if (opener && document.querySelector('#composer')) { event.preventDefault(); opener.click(); }
  });
  if (window.location.hash === '#composer') openFeedComposer()?.click();
})();

// Dismissible "earn Waves" tip for new members.
(() => {
  const tip = document.querySelector('[data-earn-tip]');
  if (!tip) return;
  let dismissed = false;
  try { dismissed = window.localStorage.getItem('cw-earn-tip') === '1'; } catch (error) { /* storage unavailable */ }
  tip.hidden = dismissed;
  tip.querySelector('[data-earn-tip-close]')?.addEventListener('click', () => {
    tip.hidden = true;
    try { window.localStorage.setItem('cw-earn-tip', '1'); } catch (error) { /* ignore */ }
  });
})();


document.querySelectorAll('[data-welcome-back-close]').forEach((button) => button.addEventListener('click', () => button.closest('.welcome-back-card')?.remove()));

// "Copy link" buttons (e.g. on the weekly top page).
document.querySelectorAll('[data-copy-link]').forEach((button) => button.addEventListener('click', async () => {
  const label = button.querySelector('span');
  const url = button.dataset.copyLink;
  try {
    await navigator.clipboard.writeText(url);
    if (label) { const original = label.textContent; label.textContent = 'Link copied'; setTimeout(() => { label.textContent = original; }, 2000); }
  } catch (error) {
    window.prompt('Copy this link', url);
  }
}));

// Store category and Waves price filters. Products are rendered PFP, banner, bundle.
document.querySelectorAll('[data-store-filters]').forEach((filters) => {
  const grid = document.querySelector('[data-store-products]');
  if (!grid) return;
  const category = filters.querySelector('[data-store-category]');
  const min = filters.querySelector('[data-store-min]');
  const max = filters.querySelector('[data-store-max]');
  const count = document.querySelector('[data-store-count]');
  const products = [...document.querySelectorAll('[data-store-product]')];
  const apply = () => {
    const kind = category?.value || 'all';
    const low = min?.value === '' ? 0 : Math.max(0, Number(min.value));
    const high = max?.value === '' ? Infinity : Math.max(0, Number(max.value));
    let visible = 0;
    products.forEach((product) => {
      const price = Number(product.dataset.storePrice || 0);
      const show = (kind === 'all' || product.dataset.storeType === kind) && price >= low && price <= high;
      product.hidden = !show;
      if (show) visible += 1;
    });
    document.querySelectorAll('[data-store-section]').forEach((section) => { section.hidden = !section.querySelector('[data-store-product]:not([hidden])'); });
    if (count) count.textContent = visible + ' of ' + products.length + ' decorations shown · price range uses the 1-month Waves price';
  };
  [category, min, max].forEach((control) => control?.addEventListener('input', apply));
  filters.querySelector('[data-store-reset]')?.addEventListener('click', () => {
    if (category) category.value = 'all';
    if (min) min.value = '';
    if (max) max.value = '';
    apply();
  });
  apply();
});

// Optimistic Store cart, checkout and equip actions (no page navigation).
(() => {
  const root = document.querySelector('.store-v2');
  if (!root) return;
  const cart = root.querySelector('.store-cart');
  const csrf = root.querySelector('input[name="_csrf"]')?.value || '';
  let availableBalance = Number(root.dataset.storeBalance || 0);
  const money = (value) => Number(value || 0).toLocaleString();
  const notice = (message, kind = 'success') => {
    let node = root.querySelector('[data-store-status]');
    if (!node) { node = document.createElement('div'); node.dataset.storeStatus = ''; node.setAttribute('role', 'status'); root.insertBefore(node, root.querySelector('.store-layout')); }
    node.dataset.kind = kind; node.textContent = message;
  };
  const post = async (form) => {
    const response = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) throw new Error(payload.message || 'That action could not be completed.');
    return payload;
  };
  const make = (tag, cls, value) => { const node = document.createElement(tag); if (cls) node.className = cls; if (value !== undefined) node.textContent = value; return node; };
  const readCart = () => {
    const lines = [...(cart?.querySelectorAll('[data-cart-line]') || [])].map((row, index) => ({
      key: String(index), id: row.dataset.cartId, name: row.dataset.cartName,
      months: Number(row.dataset.cartMonths), price: Number(row.dataset.cartPrice)
    })).filter((line) => line.id);
    return { lines, count: lines.length, total: lines.reduce((sum, line) => sum + line.price, 0) };
  };
  const updateCart = (snapshot) => {
    if (!cart || !snapshot) return;
    const count = cart.querySelector('[data-store-cart-count]');
    if (count) count.textContent = String(snapshot.count);
    const content = cart.querySelector('[data-store-cart-content]');
    if (!content) return;
    content.replaceChildren();
    if (!snapshot.count) {
      const empty = make('div', 'store-cart-empty');
      empty.dataset.storeCartEmpty = '';
      empty.append(make('span', '', '🛍️'), make('strong', '', 'Your cart is waiting'), make('p', '', 'Add a decoration to get started.'));
      content.append(empty);
      return;
    }
    const lines = make('div', 'store-cart-lines'); lines.dataset.storeCartLines = '';
    snapshot.lines.forEach((line) => {
      const row = make('div', 'store-cart-line'); row.dataset.cartLine = ''; row.dataset.cartId = line.id; row.dataset.cartName = line.name; row.dataset.cartMonths = String(line.months); row.dataset.cartPrice = String(line.price);
      const meta = make('div'); meta.append(make('strong', '', line.name), make('small', '', line.months + ' month' + (line.months === 1 ? '' : 's')));
      row.append(meta, make('b', '', money(line.price) + ' Waves'));
      const remove = make('form'); remove.method = 'post'; remove.action = '/store/cart/remove'; remove.dataset.storeAsync = '';
      const token = make('input'); token.type = 'hidden'; token.name = '_csrf'; token.value = csrf;
      const index = make('input'); index.type = 'hidden'; index.name = 'index'; index.value = line.key;
      const button = make('button', '', '×'); button.type = 'submit'; button.disabled = Boolean(snapshot.pending); button.setAttribute('aria-label', 'Remove ' + line.name);
      remove.append(token, index, button); row.append(remove); lines.append(row);
    });
    const total = make('div', 'store-cart-total'); total.dataset.storeCartTotal = ''; total.dataset.total = String(snapshot.total);
    total.append(make('span', '', 'Order total'), make('strong', '', money(snapshot.total) + ' Waves'));
    const review = make('div', 'store-payment-review'); review.dataset.storePaymentReview = '';
    const available = make('div'); available.append(make('span', '', 'Available balance'), make('strong', '', money(availableBalance) + ' Waves')); available.querySelector('strong').dataset.storeAvailable = '';
    const remainingValue = availableBalance - snapshot.total;
    const remaining = make('div'); remaining.append(make('span', '', 'Balance after purchase'), make('strong', '', money(remainingValue) + ' Waves')); remaining.querySelector('strong').dataset.storeRemaining = ''; if (remainingValue < 0) remaining.querySelector('strong').classList.add('is-short');
    const note = make('p', remainingValue < 0 ? 'is-short' : '', remainingValue < 0 ? 'You need more Waves before checkout.' : 'Paid from your in-app Waves balance after validation. No card details required.'); note.dataset.storePaymentNote = '';
    review.append(available, remaining, note);
    const form = make('form'); form.method = 'post'; form.action = '/store/checkout'; form.dataset.storeAsync = ''; form.dataset.storeCheckoutForm = '';
    const token = make('input'); token.type = 'hidden'; token.name = '_csrf'; token.value = csrf;
    const button = make('button', 'store-primary store-checkout', 'Review & pay · ' + money(snapshot.total) + ' Waves'); button.type = 'submit'; button.disabled = Boolean(snapshot.pending) || remainingValue < 0;
    form.append(token, button);
    content.append(lines, total, review, form);
  };
  const makeEquipForm = (id) => {
    const form = make('form'); form.method = 'post'; form.action = '/store/equip'; form.dataset.storeAsync = '';
    const token = make('input'); token.type = 'hidden'; token.name = '_csrf'; token.value = csrf;
    const cosmetic = make('input'); cosmetic.type = 'hidden'; cosmetic.name = 'cosmeticId'; cosmetic.value = id;
    const button = make('button', 'store-primary', 'Apply on my profile'); button.type = 'submit';
    form.append(token, cosmetic, button); return form;
  };
  const markOwned = (item) => {
    const card = root.querySelector('[data-store-product][data-store-id="' + CSS.escape(item.id) + '"]');
    if (!card) return;
    card.classList.add('is-owned');
    const buy = card.querySelector('.store-buy-form');
    if (buy) buy.replaceWith(makeEquipForm(item.id));
    const meta = card.querySelector('.store-product-meta');
    if (meta && !meta.querySelector('.store-owned-flag')) meta.append(make('b', 'store-owned-flag', 'OWNED'));
    const inventory = root.querySelector('[data-store-inventory]');
    if (inventory && !inventory.querySelector('[data-store-inventory-item][data-store-id="' + CSS.escape(item.id) + '"]')) {
      const tile = make('article', 'store-inventory-card'); tile.dataset.storeInventoryItem = ''; tile.dataset.storeId = item.id;
      const preview = card.querySelector('.store-product-preview')?.cloneNode(true);
      if (preview) { preview.classList.remove('store-product-preview'); preview.classList.add('store-inventory-preview'); preview.querySelector('.store-type')?.remove(); tile.append(preview); }
      const info = make('div', 'store-inventory-info');
      const typeLabel = item.type === 'pfp' ? 'PROFILE PICTURE' : item.type === 'banner' ? 'PROFILE BANNER' : 'PROFILE BUNDLE';
      info.append(make('span', 'store-inventory-type', typeLabel), make('h3', '', item.name));
      const expiry = item.expiresAt ? new Date(item.expiresAt).toLocaleDateString() : 'No expiry';
      info.append(make('small', '', item.expiresAt ? 'Expires ' + expiry : expiry), makeEquipForm(item.id));
      tile.append(info); inventory.querySelector('[data-store-empty]')?.remove(); inventory.append(tile);
    }
  };
  root.addEventListener('submit', async (event) => {
    const form = event.target.closest('form[data-store-async]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('button[type="submit"],button:not([type])');
    if (button?.disabled) return;
    const original = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Please wait…'; }
    const isAddToCart = form.action.endsWith('/cart/add');
    const previousCart = isAddToCart ? readCart() : null;
    if (isAddToCart) {
      const card = form.closest('[data-store-product]');
      const selected = form.querySelector('select[name="months"] option:checked');
      const id = form.querySelector('input[name="cosmeticId"]')?.value;
      const name = card?.querySelector('h3')?.textContent?.trim() || 'Decoration';
      const months = Number(selected?.value || 1);
      const price = Number(selected?.dataset.price || 0);
      if (id && price > 0 && previousCart.count < 20) {
        updateCart({ lines: [...previousCart.lines, { key: String(previousCart.count), id, name, months, price }], count: previousCart.count + 1, total: previousCart.total + price, pending: true });
      }
    }
    try {
      const result = await post(form);
      notice(result.message || 'Done.', 'success');
      if (form.action.endsWith('/cart/add') || form.action.endsWith('/cart/remove')) {
        updateCart(result.cart);
        if (form.action.endsWith('/cart/add') && button) button.textContent = 'Added ✓';
      } else if (form.action.endsWith('/checkout')) {
        availableBalance = Number(result.balance || 0);
        root.dataset.storeBalance = String(availableBalance);
        updateCart(result.cart);
        const balance = root.querySelector('[data-store-balance]');
        if (balance) balance.textContent = '〰 ' + money(result.balance);
        (result.purchased || []).forEach(markOwned);
        if (result.purchased?.length) {
          const prompt = make('section', 'store-apply-prompt');
          const copy = make('div'); copy.append(make('span', 'store-kicker', 'JUST ADDED TO YOUR COLLECTION'), make('h2', '', 'Your new decorations are ready!'), make('p', '', 'Choose Apply on any card to equip it instantly.'));
          prompt.append(copy); root.querySelector('.store-layout')?.before(prompt);
        }
      } else if (form.action.endsWith('/gift')) {
        const balance = root.querySelector('[data-store-balance]');
        if (balance && Number.isFinite(Number(result.balance))) balance.textContent = '〰 ' + money(result.balance);
        form.reset();
        const sendButton = button;
        if (sendButton) sendButton.textContent = 'Gift sent ✓';
        notice(result.message, 'success');
      } else if (form.action.endsWith('/equip-all')) {
        root.querySelectorAll('.store-product.is-equipped').forEach((node) => node.classList.remove('is-equipped'));
        const avatarCard = result.avatarId ? root.querySelector('[data-store-product][data-store-id="' + CSS.escape(result.avatarId) + '"]') : null;
        const bannerCard = result.bannerId ? root.querySelector('[data-store-product][data-store-id="' + CSS.escape(result.bannerId) + '"]') : null;
        avatarCard?.classList.add('is-equipped'); bannerCard?.classList.add('is-equipped');
        if (button) button.textContent = 'Applied ✓';
      } else if (form.action.endsWith('/equip')) {
        // An avatar frame and banner decor can be worn together, so only reset cards of the same kind.
        const id = form.querySelector('input[name="cosmeticId"]')?.value || '';
        const card = root.querySelector('[data-store-product][data-store-id="' + CSS.escape(id) + '"]');
        const type = card?.dataset.storeType;
        root.querySelectorAll('.store-product[data-store-type="' + type + '"]').forEach((node) => {
          node.classList.toggle('is-equipped', node === card);
          const other = node.querySelector('form[action="/store/equip"] button');
          if (other && other !== button) other.textContent = 'Apply on my profile';
        });
        if (button) button.textContent = 'Applied ✓';
      }
    } catch (error) {
      if (isAddToCart && previousCart) updateCart(previousCart);
      notice(error.message, 'error');
      if (button) button.textContent = original || 'Try again';
    } finally {
      if (button) button.disabled = false;
    }
  });
})();

// Banner decor only animates while it is on screen, so a long store page stays light.
(() => {
  if (!('IntersectionObserver' in window)) return;
  const watcher = new IntersectionObserver((entries) => entries.forEach((entry) => entry.target.classList.toggle('is-paused', !entry.isIntersecting)));
  document.querySelectorAll('.banner-decor').forEach((decor) => watcher.observe(decor));
})();
