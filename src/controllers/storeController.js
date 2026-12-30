const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const SiteSetting = require('../models/SiteSetting');
const { debitWaves } = require('../services/waves');
const catalog = require('../services/cosmeticsCatalog');
const Notification = require('../models/Notification');

const TERMS = [1, 3, 6, 8, 12];
const termKey = (months) => `m${months}`;
const itemById = (id) => catalog.find((item) => item.id === String(id || ''));
const itemPrice = (item, months, pricing, itemPricing) => Number(itemPricing?.[item.id]?.[termKey(months)] ?? pricing?.[item.type]?.[termKey(months)] ?? (item.type === 'banner' ? ({ m1: 200, m3: 540, m6: 960, m8: 1200, m12: 1680 }[termKey(months)]) : 0));
const isActive = (entry) => !entry.expiresAt || new Date(entry.expiresAt) > new Date();
const hasActive = (user, id) => (user.ownedCosmetics || []).some((entry) => entry.cosmeticId === id && isActive(entry));
const expiryFrom = (months) => { const date = new Date(); date.setMonth(date.getMonth() + months); return date; };
const redirectStore = (req, res) => res.redirect('/store');
const wantsJson = (req) => String(req.get('accept') || '').includes('application/json');
const sendStoreJson = (req, res, status, payload) => wantsJson(req) ? res.status(status).json(payload) : null;
const cartSnapshot = (req) => {
  const lines = (req.session.cosmeticCart || []).map((line, index) => {
    const item = itemById(line.cosmeticId);
    return item ? { key: String(index), id: item.id, name: item.name, months: Number(line.months), price: Number(line.price || 0) } : null;
  }).filter(Boolean);
  return { lines, count: lines.length, total: lines.reduce((sum, line) => sum + line.price, 0) };
};
const safeReturnTo = (value) => { const path = String(value || ''); const id = path.slice(3).split(/[?#]/)[0]; return path.startsWith('/u/') && /^[a-f0-9]{12,32}$/i.test(id) ? path : '/store'; };

exports.store = async (req, res) => {
  const [user, settings] = await Promise.all([
    User.findById(req.session.user.id).select('name profilePicture bannerImage wavesBalance ownedCosmetics equippedAvatarCosmetic equippedBannerCosmetic').populate('ownedCosmetics.giftedBy', 'name username').lean(),
    SiteSetting.getSingleton()
  ]);
  if (!user) return res.redirect('/dashboard');
  const cart = (req.session.cosmeticCart || []).map((line, index) => {
    const item = itemById(line.cosmeticId);
    return item ? { key: String(index), item, months: Number(line.months), price: itemPrice(item, Number(line.months), settings.cosmeticPricing, settings.cosmeticItemPricing) } : null;
  }).filter(Boolean);
  const cartTotal = cart.reduce((sum, line) => sum + line.price, 0);
  const activeCosmetics = (user.ownedCosmetics || []).filter((entry) => isActive(entry) && itemById(entry.cosmeticId));
  const candidate = req.query.acquired ? itemById(req.query.acquired) : null;
  const acquired = candidate && activeCosmetics.some((entry) => entry.cosmeticId === candidate.id) ? candidate : null;
  const giftCandidate = req.query.gift ? itemById(req.query.gift) : null;
  const giftEntry = giftCandidate && activeCosmetics.find((entry) => entry.cosmeticId === giftCandidate.id && entry.source === 'gift');
  const giftReceived = giftEntry ? { item: giftCandidate, sender: giftEntry.giftedBy || null } : null;
  res.render('pages/store', {
    title: 'Crowdwide Store', pagePath: '/store', noIndex: true,
    catalog: [...catalog].sort((a, b) => ({ pfp: 0, banner: 1, bundle: 2 }[a.type] - { pfp: 0, banner: 1, bundle: 2 }[b.type])),
    storeUser: user, pricing: settings.cosmeticPricing, itemPricing: settings.cosmeticItemPricing || {},
    terms: TERMS, cart, cartTotal, acquired,
    activeCosmetics, giftReceived
  });
};

exports.addToCart = async (req, res) => {
  const item = itemById(req.body.cosmeticId);
  const months = Number(req.body.months);
  if (!item || !TERMS.includes(months)) {
    req.session.flash = { type: 'error', message: 'Choose a valid cosmetic and subscription period.' };
    return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  const settings = await SiteSetting.getSingleton();
  const owner = await User.findById(req.session.user.id).select('ownedCosmetics wavesBalance').lean();
  if (hasActive(owner || {}, item.id)) {
    req.session.flash = { type: 'error', message: 'You already own this decoration. Apply it from your collection instead.' };
    return sendStoreJson(req, res, 409, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  if ((req.session.cosmeticCart || []).some((line) => line.cosmeticId === item.id)) {
    req.session.flash = { type: 'error', message: 'That decoration is already in your cart.' };
    return sendStoreJson(req, res, 409, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  if (!itemPrice(item, months, settings.cosmeticPricing, settings.cosmeticItemPricing)) {
    req.session.flash = { type: 'error', message: 'This cosmetic is not currently available for that term.' };
    return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  req.session.cosmeticCart = (req.session.cosmeticCart || []).map((line) => {
    const existing = itemById(line.cosmeticId);
    return existing ? { ...line, price: itemPrice(existing, Number(line.months), settings.cosmeticPricing, settings.cosmeticItemPricing) } : line;
  });
  if (req.session.cosmeticCart.length >= 20) {
    req.session.flash = { type: 'error', message: 'Your cart can contain up to 20 items.' };
    return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  req.session.cosmeticCart.push({ cosmeticId: item.id, months, price: itemPrice(item, months, settings.cosmeticPricing, settings.cosmeticItemPricing) });
  req.session.flash = { type: 'success', message: `${item.name} added to your cart.` };
  return sendStoreJson(req, res, 200, { ok: true, message: req.session.flash.message, cart: cartSnapshot(req) }) || redirectStore(req, res);
};

exports.removeFromCart = (req, res) => {
  const index = Number(req.body.index);
  if (Number.isInteger(index) && index >= 0 && index < (req.session.cosmeticCart || []).length) {
    req.session.cosmeticCart.splice(index, 1);
  }
  return sendStoreJson(req, res, 200, { ok: true, message: 'Cart updated.', cart: cartSnapshot(req) }) || redirectStore(req, res);
};

exports.checkout = async (req, res) => {
  const cart = req.session.cosmeticCart || [];
  if (!cart.length) {
    req.session.flash = { type: 'error', message: 'Your cart is empty.' };
    return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  const [settings, user] = await Promise.all([
    SiteSetting.getSingleton(),
    User.findById(req.session.user.id).select('ownedCosmetics wavesBalance')
  ]);
  if (!user) return res.redirect('/dashboard');
  const lines = cart.map((line) => {
    const item = itemById(line.cosmeticId);
    const months = Number(line.months);
    return item && TERMS.includes(months) ? { item, months, price: itemPrice(item, months, settings.cosmeticPricing, settings.cosmeticItemPricing) } : null;
  });
  if (lines.some((line) => !line || !line.price)) {
    req.session.cosmeticCart = [];
    req.session.flash = { type: 'error', message: 'A cart item is no longer available. Please add it again.' };
    return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  const total = lines.reduce((sum, line) => sum + line.price, 0);
  // Friendly preflight; debitWaves remains the authoritative atomic balance check below.
  if (Number(user.wavesBalance || 0) < total) {
    req.session.flash = { type: 'error', message: `Not enough Waves. You need ${total.toLocaleString()} Waves and have ${Number(user.wavesBalance || 0).toLocaleString()}.` };
    return sendStoreJson(req, res, 402, { ok: false, message: req.session.flash.message, balance: Number(user.wavesBalance || 0), total }) || redirectStore(req, res);
  }
  if (lines.some((line) => hasActive(user, line.item.id))) {
    req.session.cosmeticCart = [];
    req.session.flash = { type: 'error', message: 'Your collection changed while this cart was open. Review your cart and try again.' };
    return sendStoreJson(req, res, 409, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
  try {
    const now = new Date();
    const inventory = lines.map(({ item, months }) => ({
      cosmeticId: item.id, acquiredAt: now, expiresAt: expiryFrom(months),
      durationMonths: months, purchaseRef: crypto.randomUUID(), source: 'purchase'
    }));
    await User.updateOne({ _id: user._id }, { $push: { ownedCosmetics: { $each: inventory } } });
    let debitedUser;
    try {
      debitedUser = await debitWaves({
        userId: user._id, amount: total,
        description: `Crowdwide Store: ${lines.length} cosmetic item(s)`,
        reason: 'Cosmetic cart checkout',
        referenceType: 'cosmetic-cart',
        referenceId: new mongoose.Types.ObjectId()
      });
    } catch (error) {
      await User.updateOne({ _id: user._id }, { $pull: { ownedCosmetics: { purchaseRef: { $in: inventory.map((entry) => entry.purchaseRef) } } } }).catch(() => {});
      throw error;
    }
    req.session.cosmeticCart = [];
    req.session.flash = { type: 'success', message: 'Purchase complete! Choose a cosmetic below and apply it to your profile.' };
    const purchased = lines.map(({ item, months }, index) => ({ id: item.id, name: item.name, type: item.type, months, expiresAt: inventory[index].expiresAt }));
    return sendStoreJson(req, res, 200, { ok: true, message: req.session.flash.message, balance: debitedUser.wavesBalance, purchased, cart: cartSnapshot(req) }) || res.redirect(`/store?acquired=${encodeURIComponent(lines[0].item.id)}`);
  } catch (error) {
    req.session.flash = { type: 'error', message: /insufficient|temporarily|not found/i.test(error.message) ? error.message : 'Checkout could not be completed. Please try again.' };
    return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || redirectStore(req, res);
  }
};

exports.gift = async (req, res) => {
  const item = itemById(req.body.cosmeticId);
  const months = Number(req.body.months);
  const username = String(req.body.recipientUsername || '').trim().toLowerCase().replace(/^@/, '');
  const fail = (message, status = 400) => {
    req.session.flash = { type: 'error', message };
    return sendStoreJson(req, res, status, { ok: false, message }) || redirectStore(req, res);
  };
  if (!item || !TERMS.includes(months) || !/^[a-z0-9_]{3,24}$/.test(username)) {
    return fail('Choose a valid decoration, duration and recipient username.');
  }
  let purchaseRef = '';
  let notificationId = null;
  let inventoryAdded = false;
  try {
    const [recipient, settings, sender] = await Promise.all([
      User.findOne({ username }).select('_id'),
      SiteSetting.getSingleton(),
      User.findById(req.session.user.id).select('_id name username')
    ]);
    if (!recipient) return fail('We could not find an account with that username.', 404);
    if (String(recipient._id) === String(req.session.user.id)) return fail('You cannot send a gift to yourself.');
    const price = itemPrice(item, months, settings.cosmeticPricing, settings.cosmeticItemPricing);
    if (!price) return fail('This decoration is not available for that duration.');
    const now = new Date();
    const expiresAt = expiryFrom(months);
    purchaseRef = crypto.randomUUID();
    const added = await User.updateOne(
      { _id: recipient._id, ownedCosmetics: { $not: { $elemMatch: { cosmeticId: item.id, $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] } } } },
      { $push: { ownedCosmetics: { cosmeticId: item.id, acquiredAt: now, expiresAt, durationMonths: months, purchaseRef, source: 'gift', giftedBy: sender._id } } }
    );
    if (!added.modifiedCount) return fail('That person already owns this decoration.');
    inventoryAdded = true;

    // Create the receiver's notification before charging. If either step fails,
    // remove both the pending notification and inventory entry.
    const notification = await Notification.create({
      recipient: recipient._id,
      actor: sender._id,
      type: 'cosmetic_gift',
      message: `sent you ${item.name} for ${months} month${months === 1 ? '' : 's'}. It is now in your Store inventory.`,
      url: `/store?gift=${encodeURIComponent(item.id)}`
    });
    notificationId = notification._id;

    let debitedUser;
    try {
      debitedUser = await debitWaves({
        userId: sender._id,
        amount: price,
        description: `Gift: ${item.name} (${months} months)`,
        reason: `Cosmetic gift to @${username}`,
        relatedUserId: recipient._id,
        referenceType: 'cosmetic-gift',
        referenceId: new mongoose.Types.ObjectId()
      });
    } catch (error) {
      await Notification.deleteOne({ _id: notificationId }).catch(() => {});
      notificationId = null;
      await User.updateOne({ _id: recipient._id }, { $pull: { ownedCosmetics: { purchaseRef } } }).catch(() => {});
      inventoryAdded = false;
      throw error;
    }

    const message = `${item.name} sent to @${username}. They have received it in their inventory and a notification naming you.`;
    req.session.flash = { type: 'success', message };
    return sendStoreJson(req, res, 200, { ok: true, message, recipient: username, item: { id: item.id, name: item.name }, months, balance: debitedUser.wavesBalance }) || redirectStore(req, res);
  } catch (error) {
    if (notificationId) await Notification.deleteOne({ _id: notificationId }).catch(() => {});
    if (inventoryAdded && purchaseRef) await User.updateOne({ username }, { $pull: { ownedCosmetics: { purchaseRef } } }).catch(() => {});
    const message = /insufficient|temporarily|suspended|balance/i.test(error.message)
      ? error.message
      : 'The gift could not be completed. No gift was delivered; please try again.';
    return fail(message);
  }
};

exports.equip = async (req, res) => {
  const item = itemById(req.body.cosmeticId);
  if (!item) {
    req.session.flash = { type: 'error', message: 'That cosmetic is not available.' };
    return redirectStore(req, res);
  }
  const activeEntry = { cosmeticId: item.id, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] };
  const owner = await User.findOne({
    _id: req.session.user.id,
    ownedCosmetics: { $elemMatch: activeEntry }
  }).select('ownedCosmetics').lean();
  const inventoryEntry = owner?.ownedCosmetics?.find((entry) => entry.cosmeticId === item.id && isActive(entry));
  const updates = {};
  if (item.type === 'pfp' || item.type === 'bundle') {
    updates.equippedAvatarCosmetic = item.id;
    updates.equippedAvatarCosmeticExpiresAt = inventoryEntry?.expiresAt || null;
  }
  if (item.type === 'banner' || item.type === 'bundle') {
    updates.equippedBannerCosmetic = item.id;
    updates.equippedBannerCosmeticExpiresAt = inventoryEntry?.expiresAt || null;
  }
  const user = inventoryEntry ? await User.findOneAndUpdate(
    { _id: req.session.user.id, ownedCosmetics: { $elemMatch: activeEntry } },
    { $set: updates }, { new: true }
  ).select('_id') : null;
  req.session.flash = user
    ? { type: 'success', message: `${item.name} applied to your profile.` }
    : { type: 'error', message: 'This cosmetic is not in your active collection.' };
  if (!user) return sendStoreJson(req, res, 400, { ok: false, message: req.session.flash.message }) || res.redirect(safeReturnTo(req.body.returnTo));
  return sendStoreJson(req, res, 200, { ok: true, message: req.session.flash.message, id: item.id, type: item.type }) || res.redirect(safeReturnTo(req.body.returnTo));
};


exports.equipAll = async (req, res) => {
  const user = await User.findById(req.session.user.id).select('ownedCosmetics').lean();
  // The newest active decoration of each kind; a kind the member does not own is left as it is.
  const newest = (type) => (user?.ownedCosmetics || []).filter(isActive)
    .map((entry) => ({ entry, item: itemById(entry.cosmeticId) })).filter((x) => x.item?.type === type)
    .sort((a, b) => new Date(b.entry.acquiredAt || 0) - new Date(a.entry.acquiredAt || 0))[0];
  const avatar = newest('pfp');
  const banner = newest('banner');
  if (!avatar && !banner) {
    const message = 'You do not have any active decorations to apply.';
    return sendStoreJson(req, res, 400, { ok: false, message }) || res.redirect('/store');
  }
  const updates = {};
  if (avatar) Object.assign(updates, { equippedAvatarCosmetic: avatar.item.id, equippedAvatarCosmeticExpiresAt: avatar.entry.expiresAt || null });
  if (banner) Object.assign(updates, { equippedBannerCosmetic: banner.item.id, equippedBannerCosmeticExpiresAt: banner.entry.expiresAt || null });
  await User.updateOne({ _id: req.session.user.id }, { $set: updates });
  const message = 'Your latest decorations have been applied.';
  req.session.flash = { type: 'success', message };
  return sendStoreJson(req, res, 200, { ok: true, message, avatarId: avatar?.item.id, bannerId: banner?.item.id }) || res.redirect('/store');
};

exports.unequip = async (req, res) => {
  const type = req.body.type === 'banner' ? 'banner' : 'avatar';
  const field = type === 'avatar' ? 'equippedAvatarCosmetic' : 'equippedBannerCosmetic';
  const expiryField = type === 'avatar' ? 'equippedAvatarCosmeticExpiresAt' : 'equippedBannerCosmeticExpiresAt';
  await User.updateOne({ _id: req.session.user.id }, { $set: { [field]: '', [expiryField]: null } });
  req.session.flash = { type: 'success', message: 'Profile decoration removed.' };
  return res.redirect(safeReturnTo(req.body.returnTo));
};
