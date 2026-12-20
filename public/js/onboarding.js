(function () {
  const root = document.querySelector('.onboarding-page');
  if (!root) return;

  const csrfToken = () => document.querySelector('meta[name="csrf-token"]')?.content || '';

  function showMessage(message, isError = false) {
    root.querySelector('.onboarding-request-message')?.remove();
    const notice = document.createElement('p');
    notice.className = 'onboarding-request-message form-note';
    notice.setAttribute('role', isError ? 'alert' : 'status');
    notice.textContent = message;
    root.prepend(notice);
  }

  function finishInPlace(result, nextUrl) {
    const section = document.createElement('section');
    section.className = 'onboarding-card onboarding-done';
    const eyebrow = document.createElement('p');
    eyebrow.className = 'eyebrow';
    eyebrow.textContent = result === 'skipped' ? 'Tour dismissed' : 'Setup complete';
    const heading = document.createElement('h1');
    heading.textContent = result === 'skipped' ? 'No problem.' : 'You are all set.';
    const copy = document.createElement('p');
    copy.className = 'onboarding-lead';
    copy.textContent = result === 'skipped' ? 'You can personalize your feed any time from the menu.' : 'Your Crowdwide feed is ready.';
    const actions = document.createElement('div');
    actions.className = 'onboarding-actions';
    const link = document.createElement('a');
    link.className = 'button button-primary';
    const destination = new URL(nextUrl, window.location.origin);
    link.href = destination.origin === window.location.origin ? destination.pathname + destination.search + destination.hash : '/dashboard';
    link.textContent = 'Continue to Crowdwide';
    actions.append(link);
    section.append(eyebrow, heading, copy, actions);
    root.replaceChildren(section);
    document.querySelector('.onboarding-header form')?.remove();
    root.removeAttribute('aria-busy');
    delete root.dataset.submitting;
    window.history.replaceState(null, '', '/welcome');
  }

  async function loadStep(url) {
    const response = await fetch(url, {
      credentials: 'same-origin',
      headers: { Accept: 'text/html' }
    });
    if (!response.ok) throw new Error('Could not load the next step.');
    const nextDocument = new DOMParser().parseFromString(await response.text(), 'text/html');
    const nextRoot = nextDocument.querySelector('.onboarding-page');
    const nextHeader = nextDocument.querySelector('.onboarding-header');
    const currentHeader = document.querySelector('.onboarding-header');
    if (!nextRoot || !nextHeader || !currentHeader) throw new Error('Could not load the next step.');
    root.replaceChildren(...Array.from(nextRoot.childNodes));
    currentHeader.replaceChildren(...Array.from(nextHeader.childNodes));
    document.title = nextDocument.title;
    window.history.replaceState(null, '', url);
    delete root.dataset.submitting;
    root.removeAttribute('aria-busy');
    window.cwPwaRefresh?.();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function goToStep(url) {
    root.setAttribute('aria-busy', 'true');
    showMessage('Loading the next step…');
    try {
      await loadStep(url);
    } catch (error) {
      root.removeAttribute('aria-busy');
      showMessage(error.message || 'Could not load the next step. Please try again.', true);
    }
  }

  document.addEventListener('submit', async (event) => {
    const form = event.target.closest('form[data-onboarding-form]');
    if (!form || !window.axios) return;
    event.preventDefault();
    if (root.dataset.submitting === 'true') return;
    if (form.action.endsWith('/welcome/follow') && !form.querySelector('input[name="follow"]:checked')) {
      goToStep('/welcome?step=3&followed=0');
      return;
    }
    root.dataset.submitting = 'true';
    const submitter = event.submitter || form.querySelector('button[type="submit"]');
    const originalMarkup = submitter?.innerHTML;
    if (submitter) {
      submitter.disabled = true;
      submitter.textContent = 'Saving…';
    }
    root.setAttribute('aria-busy', 'true');
    try {
      const { data } = await window.axios.post(form.action, new URLSearchParams(new FormData(form)), {
        headers: { 'X-CSRF-Token': csrfToken(), 'X-Requested-With': 'XMLHttpRequest' }
      });
      if (!data?.ok || !data.nextUrl) throw new Error(data?.error || 'Could not save this step.');
      (data.analyticsEvents || []).forEach((item) => {
        if (item && typeof item.name === 'string' && typeof window.gtag === 'function') {
          window.gtag('event', item.name, item.params || {});
        }
      });
      if (data.result === 'skipped' || data.result === 'finished') finishInPlace(data.result, data.nextUrl);
      else await loadStep(data.nextUrl);
    } catch (error) {
      delete root.dataset.submitting;
      root.removeAttribute('aria-busy');
      showMessage(error.message || 'Could not save this step. Please try again.', true);
      if (submitter) {
        submitter.disabled = false;
        submitter.innerHTML = originalMarkup;
      }
    }
  });

  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-onboarding-next], .onboarding-page a[href^="/welcome?"]');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    goToStep(link.href);
  });
})();
