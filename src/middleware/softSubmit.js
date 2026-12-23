// Forms marked data-soft (public/js/soft-forms.js) submit in the background. The route handlers stay
// exactly as they are: their redirect + flash message is turned into a small JSON answer, so the page
// is neither reloaded nor rendered a second time.
const pathOf = (value) => {
  try { return new URL(value, 'http://local').pathname; } catch (error) { return ''; }
};

function softSubmit(req, res, next) {
  if (req.method !== 'POST' || req.get('X-Soft-Submit') !== '1') return next();
  res.redirect = (first, second) => {
    let location = typeof first === 'number' ? second : first;
    if (location === 'back') location = req.get('referer') || '/';
    const flash = req.session?.flash;
    const samePage = pathOf(location) === pathOf(req.get('referer') || '');
    // Staying put: the message is shown now. Moving on: leave it for the next page.
    if (samePage && req.session) delete req.session.flash;
    return res.json({ ok: flash?.type !== 'error', message: flash?.message || '', location, samePage });
  };
  return next();
}

module.exports = softSubmit;
