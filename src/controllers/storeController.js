const User = require('../models/User');
const { debitWaves } = require('../services/waves');
const catalog = require('../services/cosmeticsCatalog');

const byId = (id) => catalog.find((item) => item.id === String(id || ''));
const owned = (user, id) => (user.ownedCosmetics || []).some((entry) => entry.cosmeticId === id);

exports.store = async (req, res) => {
  const user = await User.findById(req.session.user.id).select('wavesBalance ownedCosmetics equippedAvatarCosmetic equippedBannerCosmetic').lean();
  if (!user) return res.redirect('/dashboard');
  res.render('pages/store', {
    title: 'Crowdwide Store',
    pagePath: '/store',
    noIndex: true,
    catalog,
    storeUser: user
  });
};

exports.purchase = async (req, res) => {
  const item = byId(req.body.cosmeticId);
  if (!item) {
    req.session.flash = { type: 'error', message: 'That cosmetic is not available.' };
    return res.redirect('/store');
  }
  try {
    const user = await User.findById(req.session.user.id).select('ownedCosmetics');
    if (!user) throw new Error('Account not found.');
    if (owned(user, item.id)) throw new Error('You already own this cosmetic.');
    await debitWaves({
      userId: user._id,
      amount: item.price,
      description: `Crowdwide Store: ${item.name}`,
      reason: 'Cosmetic purchase',
      referenceType: 'cosmetic',
      referenceId: item.id
    });
    await User.updateOne(
      { _id: user._id, 'ownedCosmetics.cosmeticId': { $ne: item.id } },
      { $push: { ownedCosmetics: { cosmeticId: item.id, acquiredAt: new Date(), source: 'purchase' } } }
    );
    req.session.flash = { type: 'success', message: `${item.name} added to your collection. Equip it whenever you're ready.` };
  } catch (error) {
    req.session.flash = { type: 'error', message: /insufficient|temporarily|already own|not found/i.test(error.message) ? error.message : 'The purchase could not be completed. Please try again.' };
  }
  return res.redirect('/store');
};

exports.gift = async (req, res) => {
  const item = byId(req.body.cosmeticId);
  const username = String(req.body.recipientUsername || '').trim().toLowerCase().replace(/^@/, '');
  if (!item || !/^[a-z0-9_]{3,24}$/.test(username)) {
    req.session.flash = { type: 'error', message: 'Choose a valid cosmetic and recipient username.' };
    return res.redirect('/store');
  }
  try {
    const recipient = await User.findOne({ username }).select('_id ownedCosmetics');
    if (!recipient) throw new Error('No account was found with that username.');
    if (String(recipient._id) === String(req.session.user.id)) throw new Error('You cannot gift a cosmetic to yourself.');
    if (owned(recipient, item.id)) throw new Error('That person already owns this cosmetic.');
    await debitWaves({
      userId: req.session.user.id,
      amount: item.price,
      description: `Gift: ${item.name}`,
      reason: `Cosmetic gift to @${username}`,
      relatedUserId: recipient._id,
      referenceType: 'cosmetic-gift',
      referenceId: item.id
    });
    const result = await User.updateOne(
      { _id: recipient._id, 'ownedCosmetics.cosmeticId': { $ne: item.id } },
      { $push: { ownedCosmetics: { cosmeticId: item.id, acquiredAt: new Date(), source: 'gift' } } }
    );
    if (!result.modifiedCount) throw new Error('The gift could not be delivered because the recipient already owns it.');
    req.session.flash = { type: 'success', message: `${item.name} was gifted to @${username}!` };
  } catch (error) {
    req.session.flash = { type: 'error', message: /insufficient|temporarily|already owns|yourself|username|account/i.test(error.message) ? error.message : 'The gift could not be completed. Please try again.' };
  }
  return res.redirect('/store');
};

exports.equip = async (req, res) => {
  const item = byId(req.body.cosmeticId);
  if (!item) {
    req.session.flash = { type: 'error', message: 'That cosmetic is not available.' };
    return res.redirect('/store');
  }
  const field = item.type === 'avatar' ? 'equippedAvatarCosmetic' : 'equippedBannerCosmetic';
  const user = await User.findOneAndUpdate(
    { _id: req.session.user.id, 'ownedCosmetics.cosmeticId': item.id },
    { $set: { [field]: item.id } },
    { new: true }
  ).select('_id');
  req.session.flash = user
    ? { type: 'success', message: `${item.name} is now equipped.` }
    : { type: 'error', message: 'Purchase this cosmetic before equipping it.' };
  return res.redirect('/store');
};

exports.unequip = async (req, res) => {
  const type = req.body.type === 'banner' ? 'banner' : 'avatar';
  await User.updateOne({ _id: req.session.user.id }, { $set: { [type === 'avatar' ? 'equippedAvatarCosmetic' : 'equippedBannerCosmetic']: '' } });
  req.session.flash = { type: 'success', message: 'Cosmetic unequipped.' };
  return res.redirect('/store');
};
